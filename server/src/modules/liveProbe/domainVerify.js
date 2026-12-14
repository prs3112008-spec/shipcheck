import { fetchPublicHttp } from '../../utils/publicHttp.js';

/**
 * Fetches a public live URL and checks for its ShipCheck ownership meta tag.
 */
export async function verifyDomainOwnership(liveUrl, expectedToken) {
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

  let response;
  try {
    response = await fetchPublicHttp(liveUrl, {
      headers: {
        'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
  } catch (err) {
    return {
      verified: false,
      statusCode: null,
      reason: err.message,
    };
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    return {
      verified: false,
      statusCode: response.statusCode,
      reason: `Site returned HTTP ${response.statusCode} instead of 200 OK`,
    };
  }

  // The shared HTTP helper limits the response body to the first 250 KB.
  const metaTagRegex = /<meta\b[^>]*>/gi;
  const metaTags = response.body.match(metaTagRegex) || [];

  for (const tag of metaTags) {
    const nameMatch = tag.match(/\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const metaName = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim().toLowerCase();
    const metaContent = (contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? '').trim();

    if (metaName === 'shipcheck-verify' && metaContent === expectedToken.trim()) {
      return {
        verified: true,
        statusCode: response.statusCode,
        reason: 'Ownership meta tag verified',
      };
    }
  }

  return {
    verified: false,
    statusCode: response.statusCode,
    reason: 'Meta tag <meta name="shipcheck-verify" content="..."> was not found in <head>',
  };
}
