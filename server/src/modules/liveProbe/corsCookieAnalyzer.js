import { fetchPublicHttp } from '../../utils/publicHttp.js';

const ARBITRARY_PROBE_ORIGIN = 'https://shipcheck-cors-probe.invalid';
const AUTH_COOKIE_PATTERN =
  /(?:^|[_.-])(session|sess|sid|token|jwt|auth|refresh|connect\.sid|phpsessid|xsrf|csrf|id_token|access_token)(?:$|[_.-])/i;

function getHeaderCaseInsensitive(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    const val = headers.get(name);
    return val === null || val === undefined ? null : String(val);
  }
  const value = headers[String(name).toLowerCase()];
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

/**
 * Extracts raw Set-Cookie header strings without splitting on Expires GMT commas.
 */
export function extractSetCookieHeaders(headers) {
  if (!headers) return [];

  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list)) {
      return list.map((item) => String(item).trim()).filter(Boolean);
    }
  }

  const raw = headers['set-cookie'];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    // Split combined Set-Cookie strings only at comma boundaries starting a new cookie=value pair
    return raw
      .split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=[^;,\r\n]*)/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return [];
}

/**
 * Parses cookie name and security flags ONLY; never stores or exposes raw cookie values.
 */
export function parseSetCookieHeader(rawCookie) {
  const parts = String(rawCookie || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;
  const eqIndex = parts[0].indexOf('=');
  if (eqIndex <= 0) return null;

  const name = parts[0].slice(0, eqIndex).trim();
  if (!name) return null;

  let httpOnly = false;
  let secure = false;
  let sameSite = null;

  for (const attr of parts.slice(1)) {
    const lower = attr.toLowerCase();
    if (lower === 'httponly') {
      httpOnly = true;
    } else if (lower === 'secure') {
      secure = true;
    } else if (lower.startsWith('samesite=')) {
      const value = lower.slice('samesite='.length).trim();
      if (value === 'strict' || value === 'lax' || value === 'none') {
        sameSite = value;
      }
    }
  }

  return {
    name,
    isAuthLike: AUTH_COOKIE_PATTERN.test(name),
    httpOnly,
    secure,
    sameSite,
  };
}

/**
 * Evaluates CORS response headers across untrusted arbitrary and null Origin probes.
 */
export function analyzeCorsHeaders({
  probeOrigin,
  acao,
  acac,
  contentType = '',
  targetUrl = '',
} = {}) {
  const normalizedAcao = String(acao || '').trim();
  if (!normalizedAcao) return [];

  const allowCredentials = String(acac || '').trim().toLowerCase() === 'true';
  const findings = [];

  if (normalizedAcao === '*' && allowCredentials) {
    findings.push({
      module: 'liveProbe',
      severity: 'high',
      title: 'Insecure CORS configuration (* with Allow-Credentials: true)',
      description:
        'Returning Access-Control-Allow-Origin: * alongside Access-Control-Allow-Credentials: true is insecure and signals overly permissive credential sharing.',
      target_location: targetUrl,
      remediation_hint:
        'Replace wildcard * with an explicit trusted origin allowlist before enabling Access-Control-Allow-Credentials: true.',
    });
  } else if (probeOrigin === 'null' && normalizedAcao === 'null') {
    findings.push({
      module: 'liveProbe',
      severity: allowCredentials ? 'high' : 'medium',
      title: allowCredentials
        ? 'Origin "null" trusted with Access-Control-Allow-Credentials: true'
        : 'Origin "null" allowed in Access-Control-Allow-Origin',
      description:
        'Sandboxed iframes and local files can forge Origin: null requests to read responses cross-origin.',
      target_location: targetUrl,
      remediation_hint:
        'Never allowlist "null" in Access-Control-Allow-Origin; match strictly against explicit HTTPS production origins.',
    });
  } else if (probeOrigin !== 'null' && normalizedAcao === probeOrigin) {
    findings.push({
      module: 'liveProbe',
      severity: allowCredentials ? 'critical' : 'medium',
      title: allowCredentials
        ? 'Arbitrary Origin reflected with Allow-Credentials: true'
        : 'Arbitrary Origin reflected in Access-Control-Allow-Origin',
      description: allowCredentials
        ? 'The server echoed an untrusted Origin header with Access-Control-Allow-Credentials: true, allowing any external website to read authenticated user responses.'
        : 'The server blindly reflected an untrusted Origin header back in Access-Control-Allow-Origin.',
      target_location: targetUrl,
      remediation_hint:
        'Validate incoming Origin headers against an explicit production domain allowlist instead of echoing request Origin headers.',
    });
  } else if (normalizedAcao === '*' && String(contentType).toLowerCase().includes('application/json')) {
    findings.push({
      module: 'liveProbe',
      severity: 'low',
      title: 'Wildcard CORS (*) enabled on JSON endpoint',
      description:
        'This JSON endpoint sends Access-Control-Allow-Origin: *. Verify it only serves non-sensitive public data.',
      target_location: targetUrl,
      remediation_hint:
        'Confirm wildcard CORS is intentional for public read-only API data, or restrict Origin to trusted frontend domains.',
    });
  }

  return findings;
}

/**
 * Evaluates Set-Cookie headers for missing HttpOnly, Secure, and SameSite protections.
 * Cookie values are never stored or included in output.
 */
export function analyzeSetCookies(rawCookies = [], { isHttps = true, targetUrl = '' } = {}) {
  const parsedCookies = [];
  const seenNames = new Set();
  const findings = [];

  for (const raw of Array.isArray(rawCookies) ? rawCookies : []) {
    const parsed = parseSetCookieHeader(raw);
    if (!parsed) continue;
    const dedupeKey = parsed.name.toLowerCase();
    if (seenNames.has(dedupeKey)) continue;
    seenNames.add(dedupeKey);
    parsedCookies.push(parsed);

    const authSeverity = parsed.isAuthLike ? 'medium' : 'low';

    if (!parsed.httpOnly) {
      findings.push({
        module: 'liveProbe',
        severity: authSeverity,
        title: `Cookie "${parsed.name}" missing HttpOnly flag`,
        description: `The "${parsed.name}" cookie can be read by client-side JavaScript (document.cookie), increasing session theft impact if XSS occurs.`,
        target_location: targetUrl,
        remediation_hint: `Set the HttpOnly flag on "${parsed.name}" unless client-side JS explicitly needs to read it.`,
      });
    }

    if (isHttps && !parsed.secure) {
      findings.push({
        module: 'liveProbe',
        severity: authSeverity,
        title: `Cookie "${parsed.name}" missing Secure flag over HTTPS`,
        description: `The "${parsed.name}" cookie lacks the Secure attribute and may be transmitted over unencrypted HTTP.`,
        target_location: targetUrl,
        remediation_hint: `Add the Secure attribute to "${parsed.name}" so browsers only send it over HTTPS.`,
      });
    }

    if (!parsed.sameSite) {
      findings.push({
        module: 'liveProbe',
        severity: 'low',
        title: `Cookie "${parsed.name}" missing SameSite attribute`,
        description: `The "${parsed.name}" cookie does not declare SameSite (Lax or Strict), weakening cross-site request forgery protection.`,
        target_location: targetUrl,
        remediation_hint: `Set SameSite=Lax (or SameSite=Strict) on "${parsed.name}".`,
      });
    } else if (parsed.sameSite === 'none' && !parsed.secure) {
      findings.push({
        module: 'liveProbe',
        severity: 'medium',
        title: `Cookie "${parsed.name}" sets SameSite=None without Secure`,
        description:
          'Modern browsers reject SameSite=None cookies that do not set the Secure attribute.',
        target_location: targetUrl,
        remediation_hint: `Add Secure alongside SameSite=None on "${parsed.name}" (or switch to SameSite=Lax).`,
      });
    }
  }

  return {
    cookies: parsedCookies,
    findings,
  };
}

/**
 * Probes CORS and Set-Cookie behavior cleanly via SSRF-guarded fetchPublicHttp.
 */
export async function auditCorsAndCookies(liveUrl, { fetchHttp = fetchPublicHttp } = {}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(liveUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error('Unsupported protocol');
    }
  } catch {
    return {
      score: 100,
      findings: [],
      corsSummary: { tested: false, issuesCount: 0 },
      cookieSummary: { inspectedCount: 0, issuesCount: 0, cookies: [] },
    };
  }

  const probeOrigins = [ARBITRARY_PROBE_ORIGIN, 'null'];
  const responses = await Promise.all(
    probeOrigins.map(async (probeOrigin) => {
      try {
        const res = await fetchHttp(liveUrl, {
          method: 'GET',
          headers: { Origin: probeOrigin },
          maxBytes: 16 * 1024,
          timeoutMs: 5000,
        });
        return { probeOrigin, res };
      } catch {
        return { probeOrigin, res: null };
      }
    })
  );

  const findings = [];
  const seenTitles = new Set();
  const rawCookieStrings = [];
  let tested = false;
  let finalIsHttps = parsedUrl.protocol === 'https:';

  for (const { probeOrigin, res } of responses) {
    if (!res) continue;
    tested = true;
    try {
      if (res.url) {
        finalIsHttps = new URL(res.url).protocol === 'https:';
      }
    } catch {
      // Keep initial protocol flag
    }

    const corsIssues = analyzeCorsHeaders({
      probeOrigin,
      acao: getHeaderCaseInsensitive(res.headers, 'access-control-allow-origin'),
      acac: getHeaderCaseInsensitive(res.headers, 'access-control-allow-credentials'),
      contentType: getHeaderCaseInsensitive(res.headers, 'content-type') || '',
      targetUrl: liveUrl,
    });

    for (const issue of corsIssues) {
      if (!seenTitles.has(issue.title)) {
        seenTitles.add(issue.title);
        findings.push(issue);
      }
    }

    rawCookieStrings.push(...extractSetCookieHeaders(res.headers));
  }

  const corsIssuesCount = findings.length;
  const cookieAnalysis = analyzeSetCookies(rawCookieStrings, {
    isHttps: finalIsHttps,
    targetUrl: liveUrl,
  });
  findings.push(...cookieAnalysis.findings);

  let penalty = 0;
  for (const finding of findings) {
    if (finding.severity === 'critical') penalty += 35;
    else if (finding.severity === 'high') penalty += 20;
    else if (finding.severity === 'medium') penalty += 10;
    else if (finding.severity === 'low') penalty += 5;
  }

  return {
    score: Math.max(0, 100 - penalty),
    findings,
    corsSummary: {
      tested,
      issuesCount: corsIssuesCount,
    },
    cookieSummary: {
      inspectedCount: cookieAnalysis.cookies.length,
      issuesCount: cookieAnalysis.findings.length,
      cookies: cookieAnalysis.cookies,
    },
  };
}
