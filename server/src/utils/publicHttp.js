import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { validatePublicUrl } from '../middleware/ssrfGuard.js';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function requestOnce(parsedUrl, resolvedIp, { body, headers, maxBytes, method, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const requestStartedAt = performance.now();
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    };

    const request = transport.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || undefined,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        headers: {
          'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Encoding': 'identity',
          ...headers,
        },
        servername: net.isIP(parsedUrl.hostname) ? undefined : parsedUrl.hostname,
        lookup: (_hostname, options, callback) => {
          if (options && typeof options === 'object' && options.all) {
            return callback(null, [{ address: resolvedIp, family: 4 }]);
          }
          return callback(null, resolvedIp, 4);
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const ttfbMs = Math.round(performance.now() - requestStartedAt);
        const chunks = [];
        let bytesRead = 0;

        response.on('data', (chunk) => {
          const remaining = maxBytes - bytesRead;
          if (remaining > 0) {
            const slice = chunk.subarray(0, remaining);
            chunks.push(slice);
            bytesRead += slice.length;
          }

          if (chunk.length > remaining) {
            const result = {
              statusCode: response.statusCode,
              headers: response.headers,
              location: response.headers.location,
              body: Buffer.concat(chunks).toString('utf8'),
              ttfbMs,
              truncated: true,
            };
            finish(null, result);
            response.destroy();
          }
        });

        response.on('end', () => {
          finish(null, {
            statusCode: response.statusCode,
            headers: response.headers,
            location: response.headers.location,
            body: Buffer.concat(chunks).toString('utf8'),
            ttfbMs,
          });
        });

        response.on('error', (err) => finish(err));
      }
    );

    request.setTimeout(timeoutMs, () => request.destroy(new Error('Request timed out')));
    request.on('error', (err) => finish(err));
    if (body !== undefined) request.write(body);
    request.end();
  });
}

export async function resolveSafeRedirectUrl(
  locationHeader,
  currentUrl,
  validator = validatePublicUrl
) {
  let nextUrl;
  try {
    nextUrl = new URL(String(locationHeader || '').trim(), currentUrl);
  } catch {
    throw new Error('Invalid redirect location header');
  }

  await validator(nextUrl.toString());
  return nextUrl;
}

/**
 * Fetches a public HTTP(S) URL with validated, pinned IPv4 connections and safe redirects.
 */
export async function fetchPublicHttp(
  url,
  {
    body,
    headers = {},
    maxBytes = 250 * 1024,
    method = 'GET',
    timeoutMs = 8000,
    maxRedirects = 5,
  } = {}
) {
  let currentUrl;
  try {
    currentUrl = new URL(String(url).trim());
  } catch {
    throw new Error('Invalid live URL format');
  }

  let currentMethod = method;
  let currentBody = body;

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
    const target = await validatePublicUrl(currentUrl.toString());
    const resolvedIp = target.resolvedIps.find((ip) => net.isIPv4(ip));
    if (!resolvedIp) {
      throw new Error('Target does not resolve to a public IPv4 address supported for verification');
    }

    const response = await requestOnce(target.parsed, resolvedIp, {
      body: currentBody,
      headers,
      maxBytes,
      method: currentMethod,
      timeoutMs,
    });

    if (!REDIRECT_STATUSES.has(response.statusCode) || !response.location) {
      return { ...response, url: currentUrl.toString() };
    }

    if (redirectCount === maxRedirects) {
      throw new Error('Too many redirects while checking the live URL');
    }

    if (
      response.statusCode === 303 ||
      ((response.statusCode === 301 || response.statusCode === 302) && currentMethod === 'POST')
    ) {
      currentMethod = 'GET';
      currentBody = undefined;
    }

    currentUrl = await resolveSafeRedirectUrl(response.location, currentUrl);
  }

  throw new Error('Could not fetch the public URL');
}
