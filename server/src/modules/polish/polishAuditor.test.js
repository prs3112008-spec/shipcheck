import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';
import test from 'node:test';

const localValidationModule = `data:text/javascript,${encodeURIComponent(`
  export async function validatePublicUrl(rawUrl) {
    const parsed = new URL(String(rawUrl).trim());
    if (parsed.hostname !== '127.0.0.1') {
      throw new Error('The polish-auditor test only permits its local test server');
    }
    return { url: parsed.toString(), parsed, resolvedIps: ['127.0.0.1'] };
  }
`)}`;
const unavailableGeminiModule = `data:text/javascript,${encodeURIComponent(`
  export async function generateStructuredJson() {
    throw new Error('Gemini is unavailable in this local test');
  }
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = new URL(specifier, context.parentURL);
    if (resolved.pathname.endsWith('/middleware/ssrfGuard.js')) {
      return { url: localValidationModule, shortCircuit: true };
    }
    if (
      context.parentURL?.endsWith('/modules/polish/copyAuditor.js') &&
      resolved.pathname.endsWith('/config/gemini.js')
    ) {
      return { url: unavailableGeminiModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { runPolishAudit } = await import('./polishAuditor.js');
const { auditPageCopy } = await import('./copyAuditor.js');

const fixtures = {
  '/missing-meta': `
    <!doctype html>
    <html><head><title> </title>
      <meta name="description" content=" ">
    </head><body><img src="/hero.png"><img src="/decoration.png" alt="">
    </body></html>
  `,
  '/links': `
    <!doctype html>
    <html><head><title>Ready</title>
      <meta name="description" content="Ready">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Ready">
      <meta property="og:description" content="Ready">
    </head><body><a href="/missing-page">Missing page</a>
      <a href="/server-error">Server error</a>
      <a href="/head-fallback">HEAD fallback</a>
      <a href="https://example.com/">External link</a>
    </body></html>
  `,
};

const fixtureServer = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (pathname === '/missing-page') {
    response.writeHead(404);
    response.end();
    return;
  }
  if (pathname === '/server-error') {
    response.writeHead(500);
    response.end();
    return;
  }
  if (pathname === '/head-fallback' && request.method === 'HEAD') {
    response.writeHead(405);
    response.end();
    return;
  }
  if (pathname === '/head-fallback') {
    response.writeHead(404);
    response.end();
    return;
  }

  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(fixtures[pathname] || '<!doctype html><title>Fixture</title>');
});

await new Promise((resolve, reject) => {
  fixtureServer.once('error', reject);
  fixtureServer.listen(0, '127.0.0.1', resolve);
});
test.after(
  () =>
    new Promise((resolve, reject) => {
      fixtureServer.close((error) => (error ? reject(error) : resolve()));
    })
);

const fixtureUrl = (path) => `http://127.0.0.1:${fixtureServer.address().port}${path}`;

test('runPolishAudit finds missing SEO metadata and image alt text', async () => {
  const result = await runPolishAudit(fixtureUrl('/missing-meta'));
  const titles = result.findings.map((finding) => finding.title);

  assert.ok(titles.includes('Missing or empty page title'));
  assert.ok(titles.includes('Missing or empty meta description'));
  assert.ok(titles.includes('Missing or empty viewport meta tag'));
  assert.ok(titles.includes('Missing or empty Open Graph title'));
  assert.ok(titles.includes('Missing or empty Open Graph description'));
  assert.ok(titles.includes('Images are missing alternative text'));
  assert.ok(result.findings.every((finding) => finding.module === 'uiPolish'));
  assert.ok(Number.isFinite(result.ttfbMs));
  assert.equal(result.htmlBytes, Buffer.byteLength(fixtures['/missing-meta'], 'utf8'));
});

test('runPolishAudit detects same-origin 404 links and skips external links', async () => {
  const result = await runPolishAudit(fixtureUrl('/links'));
  const brokenLinks = result.findings.filter((finding) =>
    finding.title.includes('Broken internal link')
  );

  assert.equal(brokenLinks.length, 3);
  assert.ok(brokenLinks.some((finding) => /\/missing-page$/.test(finding.target_location)));
  assert.ok(brokenLinks.some((finding) => /HTTP 404/.test(finding.description)));
  assert.ok(brokenLinks.some((finding) => /HTTP 500/.test(finding.description)));
  assert.ok(brokenLinks.some((finding) => /\/head-fallback$/.test(finding.target_location)));
});

test('auditPageCopy detects visible placeholders and falls back when Gemini fails', async () => {
  const result = await auditPageCopy({
    url: 'https://shipcheck.test/',
    html: `
      <script>TODO should not be read</script>
      <h1>Welcome</h1>
        <p hidden>TODO should not be read either</p>
      <p>Lorem ipsum dolor sit amet</p>
      <button>Coming soon</button>
    `,
  });

  assert.deepEqual(result.rewrites, []);
  assert.equal(result.copyScore, 60);
  assert.equal(result.findings.length, 2);
  assert.ok(result.findings.every((finding) => finding.module === 'uiPolish'));
  assert.ok(result.findings.some((finding) => /lorem ipsum/i.test(finding.description)));
  assert.ok(result.findings.some((finding) => /coming soon/i.test(finding.description)));
  assert.ok(result.findings.every((finding) => !/TODO/.test(finding.description)));
});
