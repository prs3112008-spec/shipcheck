import { fetchPublicHttp } from '../../utils/publicHttp.js';
import { parseHtmlMetadata } from './htmlMetaParser.js';
import { inspectBrandAttribution, inspectCookieConsent } from './privacyAndAttribution.js';

function isSuccessful(response) {
  return response.statusCode >= 200 && response.statusCode < 300;
}

function addCheckFailure(findings, title, target, err) {
  findings.push({
    module: 'liveProbe',
    severity: 'low',
    title,
    description: `The check could not be completed: ${err.message}`,
    target_location: target,
    remediation_hint: 'Confirm the target is reachable and allows the audit request.',
  });
}

async function probeRouteExists(origin, paths) {
  let lastError;

  for (const routePath of paths) {
    try {
      const response = await fetchPublicHttp(`${origin}${routePath}`, {
        timeoutMs: 4000,
      });
      if (isSuccessful(response)) return { exists: true, error: null };
    } catch (err) {
      lastError = err;
    }
  }

  return { exists: false, error: lastError || null };
}

function buildUnexpectedNotFoundCopy(origin, notFoundPath, notFoundRes) {
  const statusCode = Number(notFoundRes?.statusCode);
  const contentType = String(notFoundRes?.headers?.['content-type'] || '').toLowerCase();

  if (statusCode === 502 || statusCode === 503 || statusCode === 504) {
    return {
      title: 'Unknown routes return HTTP 5xx (Service Unavailable) instead of 404',
      description: `Requesting a nonexistent path returned HTTP ${statusCode} (service/upstream unavailable) instead of 404. This typically indicates a cold-starting backend (e.g., Render free-tier spin-down), an overloaded upstream process, or a proxy/health-check failure rather than SPA routing.`,
      remediation_hint:
        'Check server availability, cold-start latency, and health/uptime logs (e.g., Render service events and memory/CPU limits), ensure your /health endpoint responds quickly, and verify a terminal 404 handler runs once the server is warm.',
      ai_fix_prompt: `Unknown path ${origin}${notFoundPath} returned HTTP ${statusCode} instead of 404. Treat this as a server availability, cold-start, or upstream proxy issue (such as Render free-tier spin-down, crashed worker, or overloaded upstream) rather than a Vite/Vercel SPA catch-all rewrite. Inspect runtime health and uptime logs, make sure your startup and /health endpoint do not block, and verify your server registers a catch-all 404 handler after all routes once warm.`,
    };
  }

  if (statusCode === 200 && (!contentType || contentType.includes('html'))) {
    return {
      title: `Unknown routes return HTTP ${statusCode} instead of 404`,
      description:
        'Requesting a nonexistent path returned HTTP 200. On static/SPA hosts (e.g., Vite + Vercel catch-all rewrites), unknown paths serve index.html with 200 OK—treat as expected for client-routed SPAs or configure server/edge-level 404 status handling.',
      remediation_hint:
        'Configure server/edge-level 404 responses (e.g., Express/Next.js 404 handler or explicit edge routes) instead of a catch-all 200 rewrite; note that a client-side React Router "*" route alone will not change the HTTP status code on Vite/Vercel SPAs.',
      ai_fix_prompt: `Unknown path ${origin}${notFoundPath} returned HTTP ${statusCode} instead of 404. Do NOT assume a client-side React Router "*" route changes the HTTP status code on a Vite/Vercel SPA—catch-all rewrites in vercel.json still return 200 OK from the edge. If true HTTP 404 responses are required for SEO, configure server- or edge-level 404 status handling; otherwise keep a client-side 404 view as intentional SPA catch-all routing.`,
    };
  }

  return {
    title: `Unknown routes return HTTP ${statusCode} instead of 404`,
    description: `Requesting a nonexistent path returned HTTP ${statusCode} instead of 404. Ensure unknown API or application routes fall through to an explicit 404 handler instead of returning ${statusCode}.`,
    remediation_hint: `Configure an explicit server- or edge-level 404 handler for unknown paths so unmatched routes return HTTP 404 instead of ${statusCode}.`,
    ai_fix_prompt: `Unknown path ${origin}${notFoundPath} returned HTTP ${statusCode} instead of 404. Inspect your backend/edge router and error middleware so unmatched routes return an explicit HTTP 404 Not Found response instead of ${statusCode}.`,
  };
}

/**
 * Audits public launch readiness essentials: metadata, social previews, legal pages, and 404 handling.
 */
export async function auditTrustAndLegal(liveUrl) {
  const findings = [];
  const checks = {
    hasTitle: false,
    hasDescription: false,
    hasOgTags: false,
    hasFavicon: false,
    hasPrivacyPolicy: false,
    hasTerms: false,
    hasCustom404: false,
    cookieConsent: false,
    brandAttribution: false,
  };

  let origin;
  try {
    origin = new URL(liveUrl).origin;
  } catch {
    return {
      score: 0,
      checks,
      findings: [
        {
          module: 'liveProbe',
          severity: 'high',
          title: 'Invalid live URL provided',
          description: 'Unable to parse the live URL as a valid HTTP/HTTPS URL.',
          target_location: String(liveUrl || ''),
          remediation_hint: 'Provide a full deployment URL starting with https://',
        },
      ],
    };
  }

  let htmlResponse;
  try {
    htmlResponse = await fetchPublicHttp(liveUrl, {
      maxBytes: 300 * 1024,
      timeoutMs: 8000,
    });
  } catch (err) {
    return {
      score: 0,
      checks,
      findings: [
        {
          module: 'liveProbe',
          severity: 'high',
          title: 'Live deployment unreachable during trust and legal audit',
          description: `Could not fetch the public target: ${err.message}`,
          target_location: liveUrl,
          remediation_hint: 'Ensure your deployment is live and responds within 8 seconds.',
        },
      ],
    };
  }

  const html = htmlResponse.body;
  const cookieConsent = inspectCookieConsent(html, htmlResponse.headers);
  checks.cookieConsent = cookieConsent.passed;
  if (!cookieConsent.passed) {
    findings.push({
      module: 'liveProbe',
      severity: cookieConsent.hasTrackingScript ? 'medium' : 'low',
      title: 'Cookie tracking detected without consent banner',
      description: 'The page sets cookies or loads analytics/tracking scripts without a detectable cookie consent notice.',
      target_location: liveUrl,
      remediation_hint: 'Add a visible cookie consent banner and preferences flow before initializing non-essential analytics or tracking.',
      ai_fix_prompt: `Add a visible cookie-consent experience to ${liveUrl} and gate non-essential analytics/tracking until consent is granted.`,
    });
  }

  const brandAttribution = inspectBrandAttribution(html);
  checks.brandAttribution = brandAttribution.passed;
  if (!brandAttribution.passed) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Third-party brand assets used without trademark attribution',
      description: 'Third-party brand names appear in image or SVG labels, but the page lacks a trademark or affiliation disclaimer.',
      target_location: liveUrl,
      remediation_hint: 'Add an appropriate trademark and affiliation disclaimer to the page footer, or remove brand assets that imply endorsement.',
      ai_fix_prompt: `Review third-party brand assets on ${liveUrl} and add a suitable trademark/affiliation disclaimer in the footer without implying endorsement.`,
    });
  }

  // 1. Page <title> & <meta name="description">
  const metadata = parseHtmlMetadata(html);
  checks.hasTitle = Boolean(metadata.title);
  if (!checks.hasTitle) {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing or empty HTML <title> tag',
      description: 'Search engines and browser tabs rely on <title> to identify your app.',
      target_location: liveUrl,
      remediation_hint: 'Add a descriptive <title>Your App Name — Tagline</title> inside index.html <head>.',
    });
  }

  checks.hasDescription = Boolean(metadata.description);
  if (!checks.hasDescription) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Missing <meta name="description"> tag',
      description: 'No SEO meta description found on the landing page.',
      target_location: liveUrl,
      remediation_hint: 'Add <meta name="description" content="..."> inside <head> for search engine snippets.',
    });
  }

  // 2. Open Graph social share tags
  const hasOgTitle = Boolean(metadata.ogTitle);
  const hasOgDescription = Boolean(metadata.ogDescription);
  const hasOgImage = Boolean(metadata.ogImage);
  checks.hasOgTags = hasOgTitle && hasOgDescription && hasOgImage;
  if (!checks.hasOgTags) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Incomplete Open Graph social preview tags (og:title / og:description / og:image)',
      description: 'Links shared on LinkedIn, WhatsApp, X, or Discord will lack a complete rich preview card.',
      target_location: liveUrl,
      remediation_hint: 'Add og:title, og:description, and og:image meta tags to your HTML <head>.',
    });
  }

  // 3. Favicon check (HTML <link rel="icon"> or /favicon.ico)
  const hasIconLink = /<link\b[^>]*rel\s*=\s*["'][^"']*icon[^"']*["']/i.test(html);
  let faviconError;
  if (hasIconLink) {
    checks.hasFavicon = true;
  } else {
    try {
      const favRes = await fetchPublicHttp(`${origin}/favicon.ico`, {
        method: 'HEAD',
        maxBytes: 0,
        timeoutMs: 4000,
      });
      checks.hasFavicon = isSuccessful(favRes);
    } catch (err) {
      faviconError = err;
    }

    if (!checks.hasFavicon && faviconError) {
      addCheckFailure(findings, 'Unable to check favicon availability', `${origin}/favicon.ico`, faviconError);
    }
  }
  if (!checks.hasFavicon && !faviconError) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Missing favicon (/favicon.ico or <link rel="icon">)',
      description: 'Browser tabs will display a generic blank page icon instead of your brand mark.',
      target_location: `${origin}/favicon.ico`,
      remediation_hint: 'Place favicon.ico or favicon.svg in your public/ folder and link it in index.html.',
    });
  }

  // 4. Privacy Policy & Terms of Service check (HTML links OR standard routes)
  const hasPrivacyLinkInHtml = /href\s*=\s*["'][^"']*privacy[^"']*["']/i.test(html);
  const hasTermsLinkInHtml = /href\s*=\s*["'][^"']*(?:terms|tos)[^"']*["']/i.test(html);

  const privacyProbe = hasPrivacyLinkInHtml
    ? { exists: false, error: null }
    : await probeRouteExists(origin, ['/privacy-policy', '/privacy']);
  const termsProbe = hasTermsLinkInHtml
    ? { exists: false, error: null }
    : await probeRouteExists(origin, ['/terms', '/terms-of-service']);

  checks.hasPrivacyPolicy = hasPrivacyLinkInHtml || privacyProbe.exists;
  checks.hasTerms = hasTermsLinkInHtml || termsProbe.exists;

  if (!checks.hasPrivacyPolicy) {
    if (privacyProbe.error) {
      addCheckFailure(findings, 'Unable to check Privacy Policy routes', `${origin}/privacy-policy`, privacyProbe.error);
    } else {
      findings.push({
        module: 'liveProbe',
        severity: 'medium',
        title: 'Missing Privacy Policy page or footer link',
        description: 'Public web apps collecting user emails, analytics, or local data need an accessible Privacy Policy.',
        target_location: `${origin}/privacy-policy`,
        remediation_hint: 'Create a /privacy-policy route and link it visibly in your app footer.',
      });
    }
  }

  if (!checks.hasTerms) {
    if (termsProbe.error) {
      addCheckFailure(findings, 'Unable to check Terms of Service routes', `${origin}/terms`, termsProbe.error);
    } else {
      findings.push({
        module: 'liveProbe',
        severity: 'low',
        title: 'Missing Terms of Service page or footer link',
        description: 'No /terms route or Terms link detected on the public landing page.',
        target_location: `${origin}/terms`,
        remediation_hint: 'Add a /terms page outlining acceptable use and link it in your footer.',
      });
    }
  }

  // 5. Custom 404 check on a guaranteed nonexistent route
  const notFoundPath = '/shipcheck-nonexistent-route-404-probe';
  try {
    const notFoundRes = await fetchPublicHttp(`${origin}${notFoundPath}`, {
      timeoutMs: 5000,
    });
    checks.hasCustom404 = notFoundRes.statusCode === 404;
    if (!checks.hasCustom404) {
      const notFoundCopy = buildUnexpectedNotFoundCopy(origin, notFoundPath, notFoundRes);
      findings.push({
        module: 'liveProbe',
        severity: 'low',
        title: notFoundCopy.title,
        description: notFoundCopy.description,
        target_location: `${origin}${notFoundPath}`,
        remediation_hint: notFoundCopy.remediation_hint,
        ai_fix_prompt: notFoundCopy.ai_fix_prompt,
      });
    }
  } catch (err) {
    addCheckFailure(findings, 'Unable to check custom 404 handling', `${origin}${notFoundPath}`, err);
  }

  let penalty = 0;
  for (const f of findings) {
    penalty += f.severity === 'medium' ? 12 : 6;
  }

  return {
    score: Math.max(0, 100 - penalty),
    checks,
    findings,
  };
}
