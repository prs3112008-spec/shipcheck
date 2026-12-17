import { fetchPublicHttp } from '../../utils/publicHttp.js';

function getNormalizedHeader(headers, headerName) {
  if (!headers || typeof headers !== 'object') return '';
  const target = headerName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === target) {
      if (Array.isArray(value)) {
        return String(value[0] || '').trim();
      }
      return String(value || '').trim();
    }
  }
  return '';
}

/**
 * Checks whether an HTTP response verifies ownership via X-ShipCheck-Verify header,
 * HTML <meta name="shipcheck-verify">, or exact plain-text body (.well-known file).
 */
export function matchDomainVerificationResponse({
  expectedToken,
  statusCode,
  headers = {},
  body = '',
  allowPlainBody = false,
}) {
  const token = typeof expectedToken === 'string' ? expectedToken.trim() : '';
  if (!token) return { verified: false, method: null };

  if (statusCode >= 200 && statusCode < 300) {
    const headerToken = getNormalizedHeader(headers, 'x-shipcheck-verify');
    if (headerToken && headerToken === token) {
      return {
        verified: true,
        method: 'header',
        reason: 'Ownership verified via X-ShipCheck-Verify HTTP header',
      };
    }

    const bodyText = String(body || '');
    if (allowPlainBody && statusCode === 200 && bodyText.trim() === token) {
      return {
        verified: true,
        method: 'well-known',
        reason: 'Ownership verified via /.well-known/shipcheck-verify.txt',
      };
    }

    // Check HTML <meta name="shipcheck-verify" content="..." /> in first 250 KB
    const metaTagRegex = /<meta\b[^>]*>/gi;
    const metaTags = bodyText.match(metaTagRegex) || [];
    for (const tag of metaTags) {
      const nameMatch = tag.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
      const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
      const metaName = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim().toLowerCase();
      const metaContent = (contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '').trim();

      if (metaName === 'shipcheck-verify' && metaContent === token) {
        return {
          verified: true,
          method: 'meta',
          reason: 'Ownership meta tag verified',
        };
      }
    }
  }

  return { verified: false, method: null };
}

/**
 * Fetches a public live URL and checks HTML <meta name="shipcheck-verify">,
 * HTTP header X-ShipCheck-Verify, or GET <origin>/.well-known/shipcheck-verify.txt.
 */
export async function verifyDomainOwnership(
  liveUrl,
  expectedToken,
  { fetchFn = fetchPublicHttp } = {}
) {
  if (
    typeof liveUrl !== 'string' ||
    !liveUrl.trim() ||
    typeof expectedToken !== 'string' ||
    !expectedToken.trim()
  ) {
    return {
      verified: false,
      statusCode: null,
      reason: 'Missing live URL or verification token',
    };
  }

  let parsedOrigin;
  try {
    parsedOrigin = new URL(liveUrl.trim()).origin;
  } catch {
    return {
      verified: false,
      statusCode: null,
      reason: 'Invalid live URL format',
    };
  }

  let response;
  try {
    response = await fetchFn(liveUrl, {
      headers: {
        'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9',
      },
    });
  } catch (err) {
    return {
      verified: false,
      statusCode: null,
      reason: err.message,
    };
  }

  const primaryMatch = matchDomainVerificationResponse({
    expectedToken,
    statusCode: response.statusCode,
    headers: response.headers,
    body: response.body,
    allowPlainBody: false,
  });

  if (primaryMatch.verified) {
    return {
      verified: true,
      statusCode: response.statusCode,
      method: primaryMatch.method,
      reason: primaryMatch.reason,
    };
  }

  // Fallback for API backends: GET <origin>/.well-known/shipcheck-verify.txt (with SSRF checks)
  try {
    const wellKnownUrl = new URL('/.well-known/shipcheck-verify.txt', parsedOrigin).toString();
    const wellKnownRes = await fetchFn(wellKnownUrl, {
      headers: {
        'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
        Accept: 'text/plain, */*;q=0.8',
      },
    });

    const wellKnownMatch = matchDomainVerificationResponse({
      expectedToken,
      statusCode: wellKnownRes.statusCode,
      headers: wellKnownRes.headers,
      body: wellKnownRes.body,
      allowPlainBody: true,
    });

    if (wellKnownMatch.verified) {
      return {
        verified: true,
        statusCode: wellKnownRes.statusCode,
        method: wellKnownMatch.method,
        reason: wellKnownMatch.reason,
      };
    }
  } catch {
    // Keep reporting the primary URL status/failure clearly if .well-known fallback fails
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    return {
      verified: false,
      statusCode: response.statusCode,
      reason: `Site returned HTTP ${response.statusCode} instead of 200 OK`,
    };
  }

  return {
    verified: false,
    statusCode: response.statusCode,
    reason:
      'Verification token not found in <meta name="shipcheck-verify">, X-ShipCheck-Verify header, or /.well-known/shipcheck-verify.txt',
  };
}
