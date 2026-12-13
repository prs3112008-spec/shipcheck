import { validatePublicUrl } from '../../middleware/ssrfGuard.js';
import { inspectBrandAttribution, inspectCookieConsent } from '../liveProbe/privacyAndAttribution.js';
import { fetchPublicHttp } from '../../utils/publicHttp.js';

const MAX_LINKS = 10;
const LINK_CONCURRENCY = 3;
const MAX_IMAGES = 10;
const IMAGE_CONCURRENCY = 4;
const HEAVY_IMAGE_BYTES = 512_000;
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

function collectSameOriginImages(html, pageUrl) {
  const page = new URL(pageUrl);
  const images = [];
  const seen = new Set();

  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const src = parseAttributes(match[0]).get('src');
    if (!src) continue;

    try {
      const image = new URL(src, page);
      if (
        (image.protocol !== 'http:' && image.protocol !== 'https:') ||
        image.origin !== page.origin
      ) {
        continue;
      }

      image.hash = '';
      if (seen.has(image.href)) continue;
      seen.add(image.href);
      images.push(image.href);
      if (images.length === MAX_IMAGES) break;
    } catch {
      // Ignore malformed image URLs; they cannot be requested safely.
    }
  }

  return images;
}

async function checkImageSize(url) {
  try {
    const validated = await validatePublicUrl(url);
    const response = await fetchPublicHttp(validated.url, {
      method: 'HEAD',
      maxBytes: 0,
      timeoutMs: 2000,
      headers: { Accept: 'image/*' },
    });
    if (response.statusCode < 200 || response.statusCode >= 300) return null;

    const rawLength = response.headers['content-length'];
    const contentLength = Number.parseInt(
      Array.isArray(rawLength) ? rawLength[0] : rawLength,
      10
    );
    return Number.isFinite(contentLength) ? { url, contentLength } : null;
  } catch (error) {
    return { url, error };
  }
}

async function checkImageSizes(urls) {
  const results = [];
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < urls.length) {
      const url = urls[nextIndex];
      nextIndex += 1;
      const result = await checkImageSize(url);
      if (result) results.push(result);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(IMAGE_CONCURRENCY, urls.length) }, () => worker())
  );
  return results;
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
  const cookieConsent = inspectCookieConsent(html, response.headers);
  const brandAttribution = inspectBrandAttribution(html);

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
    cookieConsent: cookieConsent.passed,
    brandAttribution: brandAttribution.passed,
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

  if (!cookieConsent.passed) {
    addFinding(findings, {
      severity: cookieConsent.hasTrackingScript ? 'medium' : 'low',
      title: 'Cookie tracking detected without consent banner',
      description: 'The page sets cookies or loads analytics/tracking scripts without a detectable cookie consent notice.',
      target: finalUrl,
      remediation: 'Add a visible cookie consent banner and preferences flow before initializing non-essential analytics or tracking.',
    });
  }
  if (!brandAttribution.passed) {
    addFinding(findings, {
      severity: 'low',
      title: 'Third-party brand assets used without trademark attribution',
      description: 'Third-party brand names appear in image or SVG labels, but the page lacks a trademark or affiliation disclaimer.',
      target: finalUrl,
      remediation: 'Add an appropriate trademark and affiliation disclaimer to the page footer, or remove brand assets that imply endorsement.',
    });
  }

  const imageResults = await checkImageSizes(collectSameOriginImages(html, finalUrl));
  const heavyImages = imageResults.filter(
    (result) => result.contentLength > HEAVY_IMAGE_BYTES
  );
  for (const image of imageResults) {
    if (image.error) {
      addFinding(findings, {
        severity: 'low',
        title: 'Unable to verify image asset size',
        description: `The image size could not be safely checked: ${image.error.message}`,
        target: image.url,
        remediation: 'Confirm the image is reachable on the same public origin and returns a Content-Length header.',
      });
    } else if (image.contentLength > HEAVY_IMAGE_BYTES) {
      addFinding(findings, {
        severity: 'medium',
        title: 'Heavy image asset exceeds 500 KB',
        description: `The image reports ${image.contentLength.toLocaleString()} bytes, exceeding the 512,000-byte (500 KB) optimization threshold.`,
        target: image.url,
        remediation: 'Convert the image to WebP or AVIF, or compress and resize it to reduce transfer size.',
      });
    }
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
    heavyImages: heavyImages.map(({ url, contentLength }) => ({ url, contentLength })),
    ...(pageSpeed ? { ...pageSpeed } : {}),
    findings,
  };
}
