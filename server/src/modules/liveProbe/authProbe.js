import net from 'node:net';

const MAX_PROBE_PATHS = 5;
const PROBE_TIMEOUT_MS = 6000;

const SECRET_OR_TRACE_PATTERNS = [
  { label: 'Raw Node.js stack trace', regex: /\bat\s+(?:Object\.|Module\.|Function\.|async\s+)?[\w.<>]+\s+\([^)]+:\d+:\d+\)/ },
  { label: 'Database connection string', regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'<>]+/i },
  { label: 'SQL error message', regex: /\b(?:SQLSTATE\[|syntax error at or near|unterminated quoted string|ORA-\d{5})\b/i },
  { label: 'Private API key or token', regex: /\b(?:sk-[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{30,})\b/ },
];

function isBlockedHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  } else if (ipVersion === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  }

  return false;
}

function normalizeProtectedPaths(rawPaths) {
  if (!Array.isArray(rawPaths)) return [];
  const unique = new Set();

  for (const raw of rawPaths) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    // Reject protocol-relative or whitespace-containing paths
    if (withSlash.startsWith('//') || /\s/.test(withSlash)) continue;
    unique.add(withSlash);
    if (unique.size >= MAX_PROBE_PATHS) break;
  }

  return Array.from(unique);
}

function looksLikeSpaHtmlShell(contentType, bodyText) {
  if (!String(contentType || '').toLowerCase().includes('text/html')) return false;
  const sample = String(bodyText || '').slice(0, 1500).toLowerCase();
  return sample.includes('<!doctype html') || sample.includes('<div id="root"') || sample.includes('<div id="app"');
}

function detectSensitiveLeak(bodyText) {
  const sample = String(bodyText || '').slice(0, 8000);
  for (const pattern of SECRET_OR_TRACE_PATTERNS) {
    if (pattern.regex.test(sample)) {
      return pattern.label;
    }
  }
  return null;
}

async function safeFetchProbe(targetUrl, bearerToken = '') {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': 'ShipCheck-Security-Probe/2.0',
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const response = await fetch(targetUrl, {
    method: 'GET',
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });

  const contentType = response.headers.get('content-type') || '';
  const cacheControl = response.headers.get('cache-control') || '';
  const text = await response.text();

  return {
    status: response.status,
    contentType,
    cacheControl,
    bodyText: text.slice(0, 12000),
  };
}

/**
 * Probes declared protected routes for broken access control (unauthenticated 200s)
 * and—only when domain ownership is verified—tests authenticated responses for
 * 5xx crashes, leaked stack traces/secrets, and missing Cache-Control: no-store.
 *
 * Ephemeral bearerToken is never logged or included in returned findings/meta.
 */
export async function runAuthenticatedProbe({
  baseUrl,
  isDomainVerified = false,
  protectedPaths = [],
  bearerToken = '',
} = {}) {
  const findings = [];
  const cleanPaths = normalizeProtectedPaths(protectedPaths);
  const cleanToken = typeof bearerToken === 'string' ? bearerToken.trim() : '';

  if (!baseUrl || cleanPaths.length === 0) {
    return {
      findings,
      meta: {
        probed_paths_count: 0,
        authenticated_probe_ran: false,
      },
    };
  }

  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    return {
      findings,
      meta: {
        probed_paths_count: 0,
        authenticated_probe_ran: false,
      },
    };
  }

  if (!['http:', 'https:'].includes(parsedBase.protocol) || isBlockedHost(parsedBase.hostname)) {
    return {
      findings,
      meta: {
        probed_paths_count: 0,
        authenticated_probe_ran: false,
      },
    };
  }

  if (cleanToken && !isDomainVerified) {
    findings.push({
      module: 'liveProbe',
      severity: 'info',
      title: 'Authenticated token probe skipped (domain not verified)',
      description:
        'An ephemeral Bearer token was supplied, but ShipCheck never transmits session tokens to unverified domains. Passive unauthenticated route checks were still executed.',
      target_location: parsedBase.origin,
      remediation_hint:
        'Add the shipcheck-verify meta tag to your site and click Verify Tag before running authenticated token probes.',
      ai_fix_prompt:
        'Add the ShipCheck domain verification <meta name="shipcheck-verify" content="..."> tag to the <head> of the production site so authenticated route probes can run safely.',
    });
  }

  let probedCount = 0;
  let authenticatedProbeRan = false;

  for (const path of cleanPaths) {
    let targetUrl;
    try {
      targetUrl = new URL(path, parsedBase.origin);
    } catch {
      continue;
    }

    // Strict same-origin guard so tokens or probes never leave the target origin
    if (targetUrl.origin !== parsedBase.origin) {
      continue;
    }

    probedCount += 1;

    // 1. Unauthenticated baseline check (detects missing auth middleware)
    try {
      const unauthRes = await safeFetchProbe(targetUrl.toString());
      const leakLabel = detectSensitiveLeak(unauthRes.bodyText);

      if (leakLabel) {
        findings.push({
          module: 'liveProbe',
          severity: 'high',
          title: `Sensitive data exposed on ${path} (${leakLabel})`,
          description: `An unauthenticated request to ${path} returned HTTP ${unauthRes.status} containing a ${leakLabel.toLowerCase()}.`,
          target_location: path,
          remediation_hint:
            'Disable verbose error stack traces in production and strip secrets or internal database details from HTTP responses.',
          ai_fix_prompt: `Fix this HIGH issue on ${path}: an unauthenticated request exposed a ${leakLabel.toLowerCase()}. Ensure production error handlers return generic error messages without stack traces, SQL errors, or secrets.`,
        });
      }

      if (
        unauthRes.status >= 200 &&
        unauthRes.status < 300 &&
        !looksLikeSpaHtmlShell(unauthRes.contentType, unauthRes.bodyText)
      ) {
        findings.push({
          module: 'liveProbe',
          severity: 'high',
          title: `Broken access control: ${path} returned HTTP ${unauthRes.status} without authentication`,
          description: `Route ${path} was marked as a protected route, but responded with HTTP ${unauthRes.status} when requested without an Authorization header.`,
          target_location: path,
          remediation_hint:
            'Enforce authentication middleware (e.g., JWT verification or session guard) on this route and return 401 Unauthorized when no valid credential is provided.',
          ai_fix_prompt: `Fix this HIGH broken access control issue on ${path}: unauthenticated GET requests currently return HTTP ${unauthRes.status}. Add server-side authentication middleware to require a valid session/JWT and return 401 Unauthorized for anonymous requests.`,
        });
      }
    } catch {
      // Network timeout or connection reset on individual route; skip gracefully
    }

    // 2. Verified-domain authenticated probe (ephemeral Bearer token, never stored)
    if (isDomainVerified && cleanToken) {
      authenticatedProbeRan = true;
      try {
        const authRes = await safeFetchProbe(targetUrl.toString(), cleanToken);
        const authLeak = detectSensitiveLeak(authRes.bodyText);

        if (authRes.status >= 500) {
          findings.push({
            module: 'liveProbe',
            severity: 'high',
            title: `Authenticated request to ${path} triggered HTTP ${authRes.status}`,
            description: `Sending an authenticated GET request to ${path} resulted in a server error (HTTP ${authRes.status}), indicating an unhandled exception or authorization crash.`,
            target_location: path,
            remediation_hint:
              'Inspect server logs for unhandled exceptions on this authenticated route and return clean 403/400 responses instead of 500 errors.',
            ai_fix_prompt: `Fix this HIGH issue on ${path}: authenticated requests return HTTP ${authRes.status}. Add proper input/role validation and error handling so invalid or unauthorized requests return 403 Forbidden instead of crashing with a 5xx status.`,
          });
        }

        if (authLeak) {
          findings.push({
            module: 'liveProbe',
            severity: 'high',
            title: `Authenticated response on ${path} leaked ${authLeak}`,
            description: `An authenticated request to ${path} returned HTTP ${authRes.status} with ${authLeak.toLowerCase()} in the payload.`,
            target_location: path,
            remediation_hint:
              'Sanitize response DTOs and disable detailed stack traces in production.',
            ai_fix_prompt: `Fix this HIGH data exposure issue on ${path}: authenticated responses expose ${authLeak.toLowerCase()}. Filter sensitive fields from the response serializer and suppress stack traces in production.`,
          });
        }

        if (
          authRes.status >= 200 &&
          authRes.status < 300 &&
          !String(authRes.cacheControl).toLowerCase().includes('no-store')
        ) {
          findings.push({
            module: 'liveProbe',
            severity: 'low',
            title: `Authenticated endpoint ${path} missing Cache-Control: no-store`,
            description: `Authenticated response from ${path} did not include Cache-Control: no-store, which can allow shared proxies or browser caches to retain private user data.`,
            target_location: path,
            remediation_hint:
              'Set Cache-Control: no-store on authenticated API responses containing user-specific or sensitive data.',
            ai_fix_prompt: `Fix this LOW security header issue on ${path}: add "Cache-Control: no-store" to authenticated API responses so private user data is not cached by browsers or intermediaries.`,
          });
        }
      } catch {
        // Ignore transient network errors during probe
      }
    }
  }

  return {
    findings,
    meta: {
      probed_paths_count: probedCount,
      authenticated_probe_ran: authenticatedProbeRan,
    },
  };
}
