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
const { parseHtmlMetadata } = await import('../liveProbe/htmlMetaParser.js');

const fixtures = {
  '/missing-meta': `
    <!doctype html>
    <html><head><title> </title>
      <meta name="description" content=" ">
    </head><body><img src="/hero.png"><img src="/decoration.png" alt="">
    </body></html>
  `,
  '/reversed-meta': `
    <!doctype html>
    <html><head>
      <title>  Reversed &amp; Valid  </title>
      <meta content="Short" name="description" />
      <meta content='width=device-width, initial-scale=1' name=viewport>
      <meta content="OG Title First" property="og:title">
      <meta content="OG Description First" property="og:description">
      <meta content="https://example.com/og.png" property="og:image">
    </head><body><p>Ready</p></body></html>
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
  '/tracking-no-consent': `
    <!doctype html>
    <html><head><title>Tracking</title>
      <meta name="description" content="Tracking page">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Tracking">
      <meta property="og:description" content="Tracking page">
      <script src="https://www.googletagmanager.com/gtag/js?id=G-TEST123"></script>
    </head><body><p>Analytics enabled</p></body></html>
  `,
  '/set-cookie-no-consent': `
    <!doctype html>
    <html><head><title>Cookie Page</title>
      <meta name="description" content="Cookie page">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Cookie Page">
      <meta property="og:description" content="Cookie page">
    </head><body><p>Welcome</p></body></html>
  `,
  '/tracking-with-consent': `
    <!doctype html>
    <html><head><title>Consent</title>
      <meta name="description" content="Consent page">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Consent">
      <meta property="og:description" content="Consent page">
      <script>gtag('config', 'G-TEST123');</script>
    </head><body><button>Accept cookies</button></body></html>
  `,
  '/brand-no-disclaimer': `
    <!doctype html>
    <html><head><title>Brands</title>
      <meta name="description" content="Brand page">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Brands">
      <meta property="og:description" content="Brand page">
    </head><body>
      <img src="/assets/razorpay_logo.png" alt="Razorpay payments">
      <svg aria-label="Stripe badge"><title>Stripe</title></svg>
    </body></html>
  `,
  '/brand-with-disclaimer': `
    <!doctype html>
    <html><head><title>Brands Attributed</title>
      <meta name="description" content="Brand page">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Brands">
      <meta property="og:description" content="Brand page">
    </head><body>
      <img src="/assets/whatsapp_icon.png" alt="WhatsApp chat">
      <p>All trademarks are property of their respective owners.</p>
    </body></html>
  `,
  '/heavy-images': `
    <!doctype html>
    <html><head><title>Images</title>
      <meta name="description" content="Heavy image test">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta property="og:title" content="Images">
      <meta property="og:description" content="Heavy image test">
    </head><body>
      <img src="https://cdn.example.com/external-huge.png" alt="External">
      <img src="/images/heavy.png" alt="Heavy hero">
      <img src="/images/heavy.png" alt="Heavy hero duplicate">
      <img src="/images/small.png" alt="Small icon">
      <img src="/images/img-3.png" alt="Image 3">
      <img src="/images/img-4.png" alt="Image 4">
      <img src="/images/img-5.png" alt="Image 5">
      <img src="/images/img-6.png" alt="Image 6">
      <img src="/images/img-7.png" alt="Image 7">
      <img src="/images/img-8.png" alt="Image 8">
      <img src="/images/img-9.png" alt="Image 9">
      <img src="/images/img-10.png" alt="Image 10">
      <img src="/images/img-11.png" alt="Image 11">
      <img src="/images/img-12.png" alt="Image 12">
    </body></html>
  `,
};

const imageHeadRequests = [];

const fixtureServer = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (pathname.startsWith('/images/') && request.method === 'HEAD') {
    imageHeadRequests.push(pathname);
    const contentLength = pathname === '/images/heavy.png' ? 600_000 : 4096;
    response.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(contentLength),
    });
    response.end();
    return;
  }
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

  const headers = { 'Content-Type': 'text/html; charset=utf-8' };
  if (pathname === '/set-cookie-no-consent') {
    headers['Set-Cookie'] = 'session=test123; Path=/; HttpOnly';
  }
  response.writeHead(200, headers);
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

test('runPolishAudit flags tracking scripts and Set-Cookie headers lacking cookie consent', async () => {
  const scriptRes = await runPolishAudit(fixtureUrl('/tracking-no-consent'));
  assert.equal(scriptRes.checks.cookieConsent, false);
  const scriptFinding = scriptRes.findings.find(
    (finding) => finding.title === 'Cookie tracking detected without consent banner'
  );
  assert.ok(scriptFinding);
  assert.equal(scriptFinding.severity, 'medium');

  const cookieRes = await runPolishAudit(fixtureUrl('/set-cookie-no-consent'));
  assert.equal(cookieRes.checks.cookieConsent, false);
  const cookieFinding = cookieRes.findings.find(
    (finding) => finding.title === 'Cookie tracking detected without consent banner'
  );
  assert.ok(cookieFinding);
  assert.equal(cookieFinding.severity, 'low');

  const okRes = await runPolishAudit(fixtureUrl('/tracking-with-consent'));
  assert.equal(okRes.checks.cookieConsent, true);
  assert.ok(
    !okRes.findings.some((finding) => finding.title === 'Cookie tracking detected without consent banner')
  );
});

test('runPolishAudit flags third-party brand assets lacking trademark attribution', async () => {
  const missingDisclaimer = await runPolishAudit(fixtureUrl('/brand-no-disclaimer'));
  assert.equal(missingDisclaimer.checks.brandAttribution, false);
  const brandFinding = missingDisclaimer.findings.find(
    (finding) => finding.title === 'Third-party brand assets used without trademark attribution'
  );
  assert.ok(brandFinding);
  assert.equal(brandFinding.severity, 'low');

  const withDisclaimer = await runPolishAudit(fixtureUrl('/brand-with-disclaimer'));
  assert.equal(withDisclaimer.checks.brandAttribution, true);
  assert.ok(
    !withDisclaimer.findings.some(
      (finding) => finding.title === 'Third-party brand assets used without trademark attribution'
    )
  );
});

test('runPolishAudit checks up to 10 unique same-origin images and flags >500 KB assets', async () => {
  imageHeadRequests.length = 0;
  const result = await runPolishAudit(fixtureUrl('/heavy-images'));
  const heavyFindings = result.findings.filter(
    (finding) => finding.title === 'Heavy image asset exceeds 500 KB'
  );

  assert.equal(imageHeadRequests.length, 10);
  assert.ok(!imageHeadRequests.includes('/images/img-11.png'));
  assert.equal(heavyFindings.length, 1);
  assert.equal(heavyFindings[0].module, 'uiPolish');
  assert.equal(heavyFindings[0].severity, 'medium');
  assert.match(heavyFindings[0].target_location, /\/images\/heavy\.png$/);
  assert.equal(result.heavyImages.length, 1);
  assert.equal(result.heavyImages[0].contentLength, 600_000);
});

test('runPolishAudit and shared htmlMetaParser accept reversed meta attribute order', async () => {
  const html = fixtures['/reversed-meta'];
  const parsed = parseHtmlMetadata(html);
  assert.equal(parsed.title, 'Reversed & Valid');
  assert.equal(parsed.description, 'Short');
  assert.equal(parsed.ogTitle, 'OG Title First');
  assert.equal(parsed.ogDescription, 'OG Description First');
  assert.equal(parsed.ogImage, 'https://example.com/og.png');

  const result = await runPolishAudit(fixtureUrl('/reversed-meta'));
  assert.equal(result.checks.title, true);
  assert.equal(result.checks.description, true);
  assert.equal(result.checks.viewport, true);
  assert.equal(result.checks.ogTitle, true);
  assert.equal(result.checks.ogDescription, true);
});
