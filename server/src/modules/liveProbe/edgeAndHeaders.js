import { fetchPublicHttp } from '../../utils/publicHttp.js';

/**
 * Audits HTTPS enforcement, Cloudflare/edge proxy headers, security headers (HSTS, CSP,
 * X-Frame-Options, X-Content-Type-Options, Referrer-Policy), and overly permissive CORS.
 */
export async function auditEdgeAndHeaders(liveUrl, { skipCors = false } = {}) {
  const findings = [];
  const headersSummary = {};

  let parsedUrl;
  try {
    parsedUrl = new URL(liveUrl);
  } catch {
    return {
      score: 0,
      headersSummary,
      findings: [
        {
          module: 'liveProbe',
          severity: 'high',
          title: 'Invalid live URL provided',
          description: `Unable to parse "${liveUrl}" as a valid HTTP/HTTPS URL.`,
          target_location: liveUrl,
          remediation_hint: 'Provide a full deployment URL starting with https://',
        },
      ],
    };
  }

  let response;
  try {
    response = await fetchPublicHttp(liveUrl, {
      headers: {
        'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
        Origin: 'https://evil-untrusted-origin.example',
      },
    });
  } catch (err) {
    return {
      score: 0,
      headersSummary,
      findings: [
        {
          module: 'liveProbe',
          severity: 'high',
          title: 'Live deployment unreachable during header audit',
          description: `Failed to fetch the public target: ${err.message}`,
          target_location: liveUrl,
          remediation_hint: 'Ensure your deployment is live and responds within 8 seconds.',
        },
      ],
    };
  }

  const h = {
    get(name) {
      const value = response.headers[name.toLowerCase()];
      if (Array.isArray(value)) return value.join(', ');
      return value === undefined ? null : String(value);
    },
  };
  const serverHeader = h.get('server') || '';
  const cfRay = h.get('cf-ray');
  const xVercelId = h.get('x-vercel-id');
  const xRenderOrigin = h.get('x-render-origin-server');

  const isCloudflare = Boolean(cfRay || serverHeader.toLowerCase().includes('cloudflare'));
  const edgeProvider = isCloudflare
    ? 'Cloudflare'
    : xVercelId
      ? 'Vercel Edge'
      : xRenderOrigin
        ? 'Render'
        : serverHeader || 'Unknown';

  headersSummary.statusCode = response.statusCode;
  headersSummary.edgeProvider = edgeProvider;
  headersSummary.isCloudflare = isCloudflare;

  // 1. Check HTTPS on both the requested URL and its final redirect target
  const finalUrl = new URL(response.url);
  const requestHost = parsedUrl.hostname.toLowerCase();
  const finalHost = finalUrl.hostname.toLowerCase();
  const isManagedPaasHost =
    requestHost.endsWith('.vercel.app') ||
    requestHost.endsWith('.onrender.com') ||
    finalHost.endsWith('.vercel.app') ||
    finalHost.endsWith('.onrender.com');
  if (parsedUrl.protocol !== 'https:' || finalUrl.protocol !== 'https:') {
    findings.push({
      module: 'liveProbe',
      severity: 'high',
      title: 'Site is not using HTTPS',
      description: `The requested URL or its redirect target uses unencrypted HTTP, exposing session tokens and user data in transit.`,
      target_location: liveUrl,
      remediation_hint: 'Enable HTTPS / automatic SSL certificate redirection on your hosting provider (Vercel, Render, or Cloudflare).',
    });
  }

  // 2. Check Cloudflare proxy / edge DDoS protection (skip on managed PaaS subdomains that cannot use Cloudflare DNS)
  if (!isCloudflare && !isManagedPaasHost) {
    findings.push({
      module: 'liveProbe',
      severity: 'info',
      title: `Cloudflare Edge Proxy / WAF not detected (Active edge: ${edgeProvider})`,
      description: 'Traffic is served without Cloudflare proxy headers (cf-ray). Placing a custom domain behind Cloudflare DNS/proxy adds DDoS mitigation, bot protection, and edge caching.',
      target_location: liveUrl,
      remediation_hint: 'Route your custom domain through Cloudflare (Proxied orange-cloud DNS) for WAF and DDoS protection.',
    });
  }

  // 3. Strict-Transport-Security (HSTS)
  const hsts = h.get('strict-transport-security');
  headersSummary.hsts = Boolean(hsts);
  if (!hsts && finalUrl.protocol === 'https:') {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing Strict-Transport-Security (HSTS) header',
      description: 'Without HSTS, browsers may allow protocol downgrade attacks on first connection.',
      target_location: liveUrl,
      remediation_hint: 'Add header: Strict-Transport-Security: max-age=31536000; includeSubDomains; preload',
    });
  }

  // 4. Content-Security-Policy (CSP)
  const csp = h.get('content-security-policy');
  const cspReportOnly = h.get('content-security-policy-report-only');
  headersSummary.csp = Boolean(csp);
  headersSummary.cspReportOnly = Boolean(cspReportOnly);
  if (!csp && cspReportOnly) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Content-Security-Policy is in Report-Only mode (not enforcing)',
      description:
        'A Content-Security-Policy-Report-Only header is active, so violations are logged without blocking live scripts or assets. Once browser console reports look clean, promote it to an enforcing Content-Security-Policy header.',
      target_location: liveUrl,
      remediation_hint:
        'Review browser console CSP violation reports on your deployment, then rename Content-Security-Policy-Report-Only to Content-Security-Policy in vercel.json or server headers.',
    });
  } else if (!csp) {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing Content-Security-Policy (CSP) header',
      description: 'No CSP header detected, increasing exposure to Cross-Site Scripting (XSS) and unauthorized script injection.',
      target_location: liveUrl,
      remediation_hint: 'Configure a Content-Security-Policy header via Helmet (Express) or vercel.json headers.',
    });
  }

  // 5. Clickjacking protection (X-Frame-Options or CSP frame-ancestors)
  const xfo = h.get('x-frame-options');
  const hasFrameAncestors = Boolean(csp && csp.toLowerCase().includes('frame-ancestors'));
  headersSummary.clickjackingProtected = Boolean(xfo || hasFrameAncestors);
  if (!xfo && !hasFrameAncestors) {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing clickjacking protection (X-Frame-Options / frame-ancestors)',
      description: 'Your site can be embedded inside hidden third-party iframes for clickjacking attacks.',
      target_location: liveUrl,
      remediation_hint: 'Set "X-Frame-Options: DENY" (or "SAMEORIGIN") in your server or vercel.json headers.',
    });
  }

  // 6. X-Content-Type-Options
  const xcto = h.get('x-content-type-options');
  headersSummary.nosniff = xcto?.toLowerCase() === 'nosniff';
  if (xcto?.toLowerCase() !== 'nosniff') {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Missing X-Content-Type-Options: nosniff header',
      description: 'Browsers may MIME-sniff responses away from the declared Content-Type.',
      target_location: liveUrl,
      remediation_hint: 'Add header: X-Content-Type-Options: nosniff',
    });
  }

  // 7. Wildcard / reflected CORS check (skipped when dedicated corsCookieAnalyzer runs in full scans)
  const acao = h.get('access-control-allow-origin');
  const acac = h.get('access-control-allow-credentials');
  headersSummary.corsOrigin = acao || null;
  if (!skipCors) {
    if (acao === '*' && acac?.toLowerCase() === 'true') {
      findings.push({
        module: 'liveProbe',
        severity: 'critical',
        title: 'Insecure CORS configuration (* with Allow-Credentials: true)',
        description: 'Combining wildcard origin with credentials allows cross-origin sites to read authenticated responses.',
        target_location: liveUrl,
        remediation_hint: 'Restrict Access-Control-Allow-Origin to your exact frontend domain whitelist.',
      });
    } else if (acao === 'https://evil-untrusted-origin.example') {
      findings.push({
        module: 'liveProbe',
        severity: 'high',
        title: 'Arbitrary Origin reflection in Access-Control-Allow-Origin',
        description: 'The server blindly reflected an untrusted Origin header back in Access-Control-Allow-Origin.',
        target_location: liveUrl,
        remediation_hint: 'Validate incoming Origin headers against an explicit allowlist before setting Access-Control-Allow-Origin.',
      });
    }
  }

  // 8. Technology stack fingerprinting (X-Powered-By)
  const poweredBy = h.get('x-powered-by');
  if (poweredBy) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: `Server framework leaked via X-Powered-By (${poweredBy})`,
      description: `The "X-Powered-By: ${poweredBy}" header advertises your backend framework version to automated scanners.`,
      target_location: liveUrl,
      remediation_hint: 'Disable X-Powered-By (in Express, use app.disable("x-powered-by") or helmet()).',
    });
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'critical') penalty += 35;
    else if (f.severity === 'high') penalty += 20;
    else if (f.severity === 'medium') penalty += 10;
    else if (f.severity === 'low') penalty += 5;
  }

  return {
    score: Math.max(0, 100 - penalty),
    headersSummary,
    findings,
  };
}
