import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';
import test from 'node:test';

let fixturePort = 0;

const mockPublicHttpModule = `data:text/javascript,${encodeURIComponent(`
  export async function fetchPublicHttp(rawUrl, options = {}) {
    const parsed = new URL(String(rawUrl).trim());
    const target = new URL(\`\${parsed.pathname}\${parsed.search}\`, 'http://127.0.0.1:' + globalThis.__shipcheckLiveProbeTestPort);
    const response = await fetch(target, {
      method: options.method || 'GET',
      headers: {
        ...(options.headers || {}),
        'x-test-host': parsed.hostname,
      },
      body: options.body,
    });
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const body = options.method === 'HEAD' ? '' : await response.text();
    return {
      statusCode: response.status,
      headers,
      body,
      url: parsed.toString(),
      ttfbMs: 5,
    };
  }
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = new URL(specifier, context.parentURL);
    if (
      (context.parentURL?.endsWith('/modules/liveProbe/trustAndLegal.js') ||
        context.parentURL?.endsWith('/modules/liveProbe/edgeAndHeaders.js')) &&
      resolved.pathname.endsWith('/utils/publicHttp.js')
    ) {
      return { url: mockPublicHttpModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { auditTrustAndLegal } = await import('./trustAndLegal.js');
const { auditEdgeAndHeaders } = await import('./edgeAndHeaders.js');
const { matchDomainVerificationResponse, verifyDomainOwnership } = await import('./domainVerify.js');

const fixtureServer = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  const hostHeader = String(request.headers['x-test-host'] || '');

  if (pathname === '/shipcheck-nonexistent-route-404-probe') {
    if (hostHeader === 'coldstart-api.onrender.com') {
      response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end('{"error":"Service Unavailable"}');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body>SPA Fallback</body></html>');
    return;
  }

  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Strict-Transport-Security': 'max-age=31536000',
    'Content-Security-Policy': "default-src 'self'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
  };
  if (hostHeader.endsWith('.vercel.app')) {
    headers['x-vercel-id'] = 'bom1::test';
  } else if (hostHeader.endsWith('.onrender.com')) {
    headers['x-render-origin-server'] = 'render';
  }

  response.writeHead(200, headers);
  response.end(`<!doctype html>
    <html>
      <head>
        <title>CloudPulse API</title>
        <meta content="Short" name="description" />
        <meta content="OG Title" property="og:title" />
        <meta content="OG Desc" property="og:description" />
        <meta content="https://example.com/og.png" property="og:image" />
        <link rel="icon" href="/icon.svg" />
      </head>
      <body>
        <footer>
          <a href="/privacy-policy">Privacy</a>
          <a href="/terms">Terms</a>
        </footer>
      </body>
    </html>`);
});

await new Promise((resolve, reject) => {
  fixtureServer.once('error', reject);
  fixtureServer.listen(0, '127.0.0.1', () => {
    fixturePort = fixtureServer.address().port;
    globalThis.__shipcheckLiveProbeTestPort = fixturePort;
    resolve();
  });
});

test.after(
  () =>
    new Promise((resolve, reject) => {
      fixtureServer.close((error) => (error ? reject(error) : resolve()));
    })
);

test('auditTrustAndLegal parses reversed meta tags and avoids misleading SPA React Router 404 advice', async () => {
  const result = await auditTrustAndLegal('https://cloudpulse-api.vercel.app/');

  assert.equal(result.checks.hasTitle, true);
  assert.equal(result.checks.hasDescription, true);
  assert.equal(result.checks.hasOgTags, true);
  assert.equal(result.checks.hasCustom404, false);

  const soft404 = result.findings.find((f) =>
    f.title.includes('Unknown routes return HTTP 200 instead of 404')
  );
  assert.ok(soft404);
  assert.match(soft404.remediation_hint, /server\/edge-level 404/i);
  assert.match(soft404.ai_fix_prompt, /vercel\.json/i);
  assert.match(soft404.ai_fix_prompt, /Do NOT assume a client-side React Router/i);
});

test('auditTrustAndLegal tailors 503 unknown-route guidance toward cold-start and uptime logs with a stable 5xx title', async () => {
  const result = await auditTrustAndLegal('https://coldstart-api.onrender.com/');

  assert.equal(result.checks.hasCustom404, false);
  const unavailable503 = result.findings.find((f) =>
    f.title.includes('Unknown routes return HTTP 5xx (Service Unavailable) instead of 404')
  );
  assert.ok(unavailable503);
  assert.match(unavailable503.description, /HTTP 503/i);
  assert.match(unavailable503.description, /cold-starting|unavailable/i);
  assert.match(unavailable503.remediation_hint, /health\/uptime logs|cold-start/i);
  assert.match(unavailable503.ai_fix_prompt, /cold-start|uptime logs|spin-down/i);
  assert.doesNotMatch(unavailable503.remediation_hint, /React Router|catch-all 200 rewrite/i);
  assert.doesNotMatch(unavailable503.ai_fix_prompt, /catch-all rewrites in vercel\.json/i);
});

test('auditEdgeAndHeaders suppresses Cloudflare warning on .vercel.app and .onrender.com hosts', async () => {
  const vercelRes = await auditEdgeAndHeaders('https://cloudpulse-api.vercel.app/');
  assert.equal(vercelRes.headersSummary.edgeProvider, 'Vercel Edge');
  assert.equal(
    vercelRes.findings.some((f) => f.title.includes('Cloudflare Edge Proxy / WAF not detected')),
    false
  );

  const renderRes = await auditEdgeAndHeaders('https://shipcheck-api.onrender.com/');
  assert.equal(renderRes.headersSummary.edgeProvider, 'Render');
  assert.equal(
    renderRes.findings.some((f) => f.title.includes('Cloudflare Edge Proxy / WAF not detected')),
    false
  );

  const customDomainRes = await auditEdgeAndHeaders('https://app.example.com/');
  const cfFinding = customDomainRes.findings.find((f) =>
    f.title.includes('Cloudflare Edge Proxy / WAF not detected')
  );
  assert.ok(cfFinding);
  assert.equal(/₹0/.test(cfFinding.description), false);
});

test('verifyDomainOwnership accepts meta tags, X-ShipCheck-Verify header, and .well-known file fallback', async () => {
  const token = 'tok_api_verify_123456';

  assert.equal(
    matchDomainVerificationResponse({
      expectedToken: token,
      statusCode: 200,
      body: `<head><meta content="${token}" name="shipcheck-verify" /></head>`,
    }).verified,
    true
  );

  const headerVerified = await verifyDomainOwnership('https://api.example.com/health', token, {
    fetchFn: async () => ({
      statusCode: 200,
      headers: { 'x-shipcheck-verify': token },
      body: '{"ok":true}',
    }),
  });
  assert.equal(headerVerified.verified, true);
  assert.equal(headerVerified.method, 'header');

  const wellKnownCalls = [];
  const wellKnownVerified = await verifyDomainOwnership('https://api.example.com/v1', token, {
    fetchFn: async (targetUrl) => {
      wellKnownCalls.push(targetUrl);
      if (targetUrl.endsWith('/.well-known/shipcheck-verify.txt')) {
        return { statusCode: 200, headers: {}, body: `${token}\n` };
      }
      return { statusCode: 404, headers: {}, body: '{"error":"Not found"}' };
    },
  });
  assert.equal(wellKnownVerified.verified, true);
  assert.equal(wellKnownVerified.method, 'well-known');
  assert.equal(wellKnownCalls[1], 'https://api.example.com/.well-known/shipcheck-verify.txt');

  const failed = await verifyDomainOwnership('https://api.example.com/', token, {
    fetchFn: async () => ({ statusCode: 200, headers: {}, body: '{"ok":true}' }),
  });
  assert.equal(failed.verified, false);
});
