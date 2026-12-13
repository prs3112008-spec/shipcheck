import { validatePublicUrl } from '../../middleware/ssrfGuard.js';
import { fetchPublicHttp } from '../../utils/publicHttp.js';

const MAX_LINKS = 10;
const LINK_CONCURRENCY = 3;
const PAGE_SIZE_LIMIT = 2 * 1024 * 1024;
const PSI_TIMEOUT_MS = 10_000;

function decodeCodePoint(code, radix) {
  const value = Number.parseInt(code, radix);
  return Number.isInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : '';
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => decodeCodePoint(code, 16))
    .replace(/&#(\d+);/g, (_match, code) => decodeCodePoint(code, 10));
}

function parseAttributes(tag) {
  const attributes = new Map();
  const attributePattern =
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const tagNameEnd = tag.search(/\s|\/?>/);
  const attributeText = tagNameEnd < 0 ? '' : tag.slice(tagNameEnd);

  for (const match of attributeText.matchAll(attributePattern)) {
    attributes.set(
      match[1].toLowerCase(),
      decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
    );
  }

  return attributes;
}

function addFinding(findings, { severity, title, description, target, remediation }) {
  findings.push({
    module: 'uiPolish',
    severity,
    title,
    description,
    target_location: target,
    remediation_hint: remediation,
    ai_fix_prompt: `Fix this ${severity} launch-readiness issue on ${target}: ${title}. ${remediation}`,
  });
}

function collectMeta(html) {
  const meta = new Map();
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = parseAttributes(tag[0]);
    const key = (attributes.get('name') || attributes.get('property') || '').toLowerCase();
    if (key) meta.set(key, (attributes.get('content') || '').trim());
  }
  return meta;
}

function collectSameOriginLinks(html, pageUrl) {
  const page = new URL(pageUrl);
  const links = [];
  const seen = new Set();

  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = parseAttributes(match[0]).get('href');
    if (!href) continue;

    try {
      const link = new URL(href, page);
      if (
        (link.protocol !== 'http:' && link.protocol !== 'https:') ||
        link.origin !== page.origin ||
        seen.has(link.href)
      ) {
        continue;
      }

      seen.add(link.href);
      links.push(link.href);
      if (links.length === MAX_LINKS) break;
    } catch {
      // Ignore malformed hrefs; they cannot be requested safely.
    }
  }

  return links;
}

async function checkLink(url) {
  try {
    let response = await fetchPublicHttp(url, { method: 'HEAD', maxBytes: 1024, timeoutMs: 5000 });
    if ([403, 405, 501].includes(response.statusCode)) {
      response = await fetchPublicHttp(url, { method: 'GET', maxBytes: 1024, timeoutMs: 5000 });
    }

    return response.statusCode === 404 || response.statusCode >= 500
      ? { url, statusCode: response.statusCode }
      : null;
  } catch (error) {
    return { url, error };
  }
}

async function checkLinks(urls) {
  const brokenLinks = [];
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < urls.length) {
      const url = urls[nextIndex];
      nextIndex += 1;
      const result = await checkLink(url);
      if (result) brokenLinks.push(result);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(LINK_CONCURRENCY, urls.length) }, () => worker())
  );
  return brokenLinks;
}

async function queryPageSpeed(url) {
  if (!process.env.PAGESPEED_API_KEY) return undefined;

  const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  endpoint.searchParams.set('url', url);
  endpoint.searchParams.set('strategy', 'mobile');
  endpoint.searchParams.set('key', process.env.PAGESPEED_API_KEY);

  try {
    const response = await fetchPublicHttp(endpoint.toString(), {
      timeoutMs: PSI_TIMEOUT_MS,
      maxBytes: 2 * 1024 * 1024,
      headers: { Accept: 'application/json' },
    });
    if (response.statusCode < 200 || response.statusCode >= 300) return undefined;

    const result = JSON.parse(response.body);
    const audits = result.lighthouseResult?.audits || {};
    const score = result.lighthouseResult?.categories?.performance?.score;
    return {
      ...(Number.isFinite(score) ? { performanceScore: Math.round(score * 100) } : {}),
      ...(Number.isFinite(audits['largest-contentful-paint']?.numericValue)
        ? { lcpMs: Math.round(audits['largest-contentful-paint'].numericValue) }
        : {}),
      ...(Number.isFinite(audits['cumulative-layout-shift']?.numericValue)
        ? { cls: audits['cumulative-layout-shift'].numericValue }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Audits the public page's launch polish, SEO metadata, performance signals, and internal links.
 */
export async function runPolishAudit(targetUrl) {
  const validatedTarget = await validatePublicUrl(targetUrl);
  const response = await fetchPublicHttp(validatedTarget.url, {
    maxBytes: PAGE_SIZE_LIMIT,
    timeoutMs: 10_000,
  });
  const finalUrl = response.url;
  const html = response.body;
  const findings = [];
  const meta = collectMeta(html);
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, '')).trim() : '';

  if (!title) {
    addFinding(findings, {
      severity: 'medium',
      title: 'Missing or empty page title',
      description: 'Search engines and browser tabs need a descriptive HTML title.',
      target: finalUrl,
      remediation: 'Add a concise, unique <title> in the document head.',
    });
  }
  for (const [key, label, remediation] of [
    ['description', 'meta description', 'Add a non-empty <meta name="description" content="..."> tag.'],
    ['viewport', 'viewport meta tag', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.'],
    ['og:title', 'Open Graph title', 'Add a non-empty <meta property="og:title" content="..."> tag.'],
    ['og:description', 'Open Graph description', 'Add a non-empty <meta property="og:description" content="..."> tag.'],
  ]) {
    if (!meta.get(key)) {
      addFinding(findings, {
        severity: key.startsWith('og:') ? 'low' : 'medium',
        title: `Missing or empty ${label}`,
        description: `The page does not provide a usable ${label}.`,
        target: finalUrl,
        remediation,
      });
    }
  }

  const imagesWithoutAlt = [...html.matchAll(/<img\b[^>]*>/gi)].filter((match) => {
    const alt = parseAttributes(match[0]).get('alt');
    return alt === undefined || !alt.trim();
  }).length;
  const checks = {
    title: Boolean(title),
    description: Boolean(meta.get('description')),
    viewport: Boolean(meta.get('viewport')),
    ogTitle: Boolean(meta.get('og:title')),
    ogDescription: Boolean(meta.get('og:description')),
    imageAlt: imagesWithoutAlt === 0,
  };
  if (imagesWithoutAlt > 0) {
    addFinding(findings, {
      severity: 'medium',
      title: 'Images are missing alternative text',
      description: `${imagesWithoutAlt} image${imagesWithoutAlt === 1 ? '' : 's'} have no non-empty alt text, reducing accessibility and image context for search engines.`,
      target: finalUrl,
      remediation: 'Add concise, descriptive alt text to informative images; use alt="" only for decorative images.',
    });
  }

  const checkedLinks = await checkLinks(collectSameOriginLinks(html, finalUrl));
  const brokenLinks = checkedLinks.filter((link) => link.statusCode !== undefined);
  for (const link of checkedLinks) {
    if (link.error) {
      addFinding(findings, {
        severity: 'low',
        title: 'Internal link could not be verified',
        description: `The link could not be safely checked: ${link.error.message}`,
        target: link.url,
        remediation: 'Confirm the link is reachable and does not redirect to a restricted destination.',
      });
      continue;
    }

    addFinding(findings, {
      severity: 'medium',
      title: `Broken internal link (HTTP ${link.statusCode})`,
      description: `An internal link returned HTTP ${link.statusCode}: ${link.url}`,
      target: link.url,
      remediation: 'Correct the href or restore the linked page so it returns a successful response.',
    });
  }

  if (response.ttfbMs > 2000) {
    addFinding(findings, {
      severity: 'medium',
      title: 'Slow initial page response',
      description: `The server took ${response.ttfbMs} ms to begin responding.`,
      target: finalUrl,
      remediation: 'Reduce server-side work on the initial request and use caching or a CDN where appropriate.',
    });
  }
  const htmlBytes = Buffer.byteLength(html, 'utf8');
  if (response.truncated) {
    addFinding(findings, {
      severity: 'low',
      title: 'HTML response exceeds the audit size limit',
      description: `The HTML response is at least ${htmlBytes} bytes and was truncated at the ${PAGE_SIZE_LIMIT}-byte audit limit.`,
      target: finalUrl,
      remediation: 'Reduce the HTML payload and defer non-critical content.',
    });
  }

  const pageSpeed = await queryPageSpeed(finalUrl);
  if (pageSpeed?.performanceScore !== undefined && pageSpeed.performanceScore < 50) {
    addFinding(findings, {
      severity: 'medium',
      title: 'Low mobile PageSpeed performance score',
      description: `Google PageSpeed Insights reported a mobile performance score of ${pageSpeed.performanceScore}/100.`,
      target: finalUrl,
      remediation: 'Use the PageSpeed Insights opportunities to reduce render-blocking resources and improve loading performance.',
    });
  }
  if (pageSpeed?.lcpMs > 4000) {
    addFinding(findings, {
      severity: 'medium',
      title: 'Slow Largest Contentful Paint',
      description: `Mobile Largest Contentful Paint was ${pageSpeed.lcpMs} ms.`,
      target: finalUrl,
      remediation: 'Optimize the largest above-the-fold image or element and reduce render-blocking work.',
    });
  }
  if (pageSpeed?.cls > 0.25) {
    addFinding(findings, {
      severity: 'low',
      title: 'High Cumulative Layout Shift',
      description: `Mobile Cumulative Layout Shift was ${pageSpeed.cls}.`,
      target: finalUrl,
      remediation: 'Reserve space for images, embeds, and dynamic content to prevent layout movement.',
    });
  }

  return {
    url: finalUrl,
    html,
    ttfbMs: response.ttfbMs,
    htmlBytes,
    checks,
    brokenLinks,
    ...(pageSpeed ? { ...pageSpeed } : {}),
    findings,
  };
}
