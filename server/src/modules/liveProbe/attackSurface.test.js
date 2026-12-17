import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  auditExposedPathsAndSourceMaps,
  classifyLeakResponse,
  extractSameOriginScripts,
  extractSourceMappingUrl,
  isSoft404Match,
  redactEnvKeys,
} from './leakFuzzer.js';
import {
  analyzeCorsHeaders,
  analyzeSetCookies,
  auditCorsAndCookies,
  extractSetCookieHeaders,
  parseSetCookieHeader,
} from './corsCookieAnalyzer.js';
import { inspectJwtInMemory } from './jwtInspector.js';
import {
  inspectJwtInMemory as inspectClientJwtInMemory,
  JWT_FORMAT_ERROR_MESSAGE,
} from '../../../../client/src/lib/jwtInspector.js';
import {
  buildImprovementSuggestions,
  formatSuggestionsPrompt,
} from '../../../../client/src/lib/improvementSuggestions.js';

let cspTestMode = 'report-only';

const mockPublicHttpModule = `data:text/javascript,${encodeURIComponent(`
  export async function fetchPublicHttp(rawUrl, options = {}) {
    const parsed = new URL(String(rawUrl).trim());
    const target = new URL(\`\${parsed.pathname}\${parsed.search}\`, 'http://127.0.0.1:' + globalThis.__shipcheckAttackSurfacePort);
    const response = await fetch(target, {
      method: options.method || 'GET',
      headers: options.headers || {},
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
      context.parentURL?.endsWith('/modules/liveProbe/edgeAndHeaders.js') &&
      resolved.pathname.endsWith('/utils/publicHttp.js')
    ) {
      return { url: mockPublicHttpModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { auditEdgeAndHeaders } = await import('./edgeAndHeaders.js');

const cspServer = http.createServer((_req, res) => {
  const baseHeaders = {
    'Content-Type': 'text/html; charset=utf-8',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
  };

  if (cspTestMode === 'report-only') {
    baseHeaders['Content-Security-Policy-Report-Only'] = "default-src 'self'";
  } else if (cspTestMode === 'enforcing') {
    baseHeaders['Content-Security-Policy'] = "default-src 'self'";
  }

  res.writeHead(200, baseHeaders);
  res.end('<!doctype html><html><body>ok</body></html>');
});

await new Promise((resolve, reject) => {
  cspServer.once('error', reject);
  cspServer.listen(0, '127.0.0.1', () => {
    globalThis.__shipcheckAttackSurfacePort = cspServer.address().port;
    resolve();
  });
});

test.after(
  () =>
    new Promise((resolve, reject) => {
      cspServer.close((err) => (err ? reject(err) : resolve()));
    })
);

function makeJwt(headerObj, payloadObj, sig = 'sig_placeholder') {
  const h = Buffer.from(JSON.stringify(headerObj)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${h}.${p}.${sig}`;
}

test('auditEdgeAndHeaders distinguishes CSP Report-Only (LOW) from Missing CSP (MEDIUM)', async () => {
  cspTestMode = 'report-only';
  const reportOnlyRes = await auditEdgeAndHeaders('https://cloudpulse-api.vercel.app/');
  assert.equal(reportOnlyRes.headersSummary.csp, false);
  assert.equal(reportOnlyRes.headersSummary.cspReportOnly, true);
  assert.equal(
    reportOnlyRes.findings.some((f) => f.title === 'Missing Content-Security-Policy (CSP) header'),
    false
  );
  const roFinding = reportOnlyRes.findings.find(
    (f) => f.title === 'Content-Security-Policy is in Report-Only mode (not enforcing)'
  );
  assert.ok(roFinding);
  assert.equal(roFinding.severity, 'low');

  cspTestMode = 'missing';
  const missingRes = await auditEdgeAndHeaders('https://cloudpulse-api.vercel.app/');
  assert.equal(missingRes.headersSummary.csp, false);
  assert.equal(missingRes.headersSummary.cspReportOnly, false);
  const missingFinding = missingRes.findings.find(
    (f) => f.title === 'Missing Content-Security-Policy (CSP) header'
  );
  assert.ok(missingFinding);
  assert.equal(missingFinding.severity, 'medium');
});

test('leakFuzzer suppresses soft-404 HTML catch-all responses and redacts .env secret values', async () => {
  const spaShell = '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>';
  const baseline = {
    statusCode: 200,
    contentType: 'text/html; charset=utf-8',
    bodyPrefix: '<!doctype html><html><head><title>app</title></head><body><div id="root"></div></body></html>',
    bodyLength: spaShell.length,
    isHtml: true,
  };

  assert.equal(
    isSoft404Match(
      {
        statusCode: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: spaShell,
      },
      baseline
    ),
    true
  );

  // Keys redacted cleanly without exposing secret values
  const keys = redactEnvKeys(
    'DATABASE_URL=postgres://user:supersecret@db.internal/app\nJWT_SECRET=real-top-secret-value-123\n'
  );
  assert.deepEqual(keys, ['DATABASE_URL', 'JWT_SECRET']);

  const envFinding = classifyLeakResponse(
    '/.env',
    {
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'DATABASE_URL=postgres://user:supersecret@db.internal/app\nJWT_SECRET=real-top-secret-value-123\n',
    },
    baseline
  );
  assert.ok(envFinding);
  assert.equal(envFinding.severity, 'critical');
  assert.match(envFinding.description, /DATABASE_URL/);
  assert.match(envFinding.description, /JWT_SECRET/);
  assert.equal(envFinding.description.includes('supersecret'), false);
  assert.equal(envFinding.description.includes('real-top-secret-value-123'), false);

  const gitCfg = classifyLeakResponse(
    '/.git/config',
    {
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/acme/web\n',
    },
    baseline
  );
  assert.equal(gitCfg?.severity, 'critical');

  const gitHead = classifyLeakResponse(
    '/.git/HEAD',
    {
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: 'ref: refs/heads/main\n',
    },
    baseline
  );
  assert.equal(gitHead?.severity, 'high');

  const sqlDump = classifyLeakResponse(
    '/backup.sql',
    {
      statusCode: 200,
      headers: { 'content-type': 'application/sql' },
      body: '-- PostgreSQL database dump\nCREATE TABLE users (id uuid);\n',
    },
    baseline
  );
  assert.equal(sqlDump?.severity, 'critical');

  const actuator = classifyLeakResponse(
    '/actuator/env',
    {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"activeProfiles":["prod"],"propertySources":[]}',
    },
    baseline
  );
  assert.equal(actuator?.severity, 'high');

  const openapi = classifyLeakResponse(
    '/openapi.json',
    {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"openapi":"3.1.0","paths":{}}',
    },
    baseline
  );
  assert.equal(openapi?.severity, 'info');
});

test('leakFuzzer extracts same-origin scripts and verifies .js.map only when verified + Pro', async () => {
  const html = `
    <html>
      <script src="https://cdn.example.net/external.js"></script>
      <script src="/assets/index-abc.js"></script>
    </html>
  `;
  const scripts = extractSameOriginScripts(html, 'https://app.example.com');
  assert.deepEqual(scripts, ['https://app.example.com/assets/index-abc.js']);
  assert.equal(
    extractSourceMappingUrl(
      'console.log(1);\n//# sourceMappingURL=index-abc.js.map\n',
      {},
      'https://app.example.com/assets/index-abc.js'
    ),
    'https://app.example.com/assets/index-abc.js.map'
  );

  const mockFetch = async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname.startsWith('/.shipcheck-baseline-')) {
      return { statusCode: 404, headers: { 'content-type': 'text/html' }, body: 'Not Found' };
    }
    if (pathname === '/') {
      return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: html };
    }
    if (pathname === '/assets/index-abc.js') {
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/javascript' },
        body: 'console.log("ok");\n//# sourceMappingURL=index-abc.js.map\n',
      };
    }
    if (pathname === '/assets/index-abc.js.map') {
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body: '{"version":3,"sources":["src/App.jsx"],"mappings":"AAAA"}',
      };
    }
    return { statusCode: 404, headers: {}, body: '' };
  };

  // Free user on verified domain stays passive
  const passiveRes = await auditExposedPathsAndSourceMaps('https://app.example.com', {
    isVerified: true,
    isPro: false,
    fetchHttp: mockFetch,
  });
  assert.equal(passiveRes.summary.mode, 'passive');
  assert.equal(passiveRes.summary.checkedPaths, 3);
  assert.equal(passiveRes.summary.sourceMapsChecked, 0);
  assert.equal(passiveRes.summary.deepModeAvailableForUpgrade, true);

  // Verified + Pro runs deep fuzzer and confirms exposed .js.map
  const deepRes = await auditExposedPathsAndSourceMaps('https://app.example.com', {
    isVerified: true,
    isPro: true,
    fetchHttp: mockFetch,
  });
  assert.equal(deepRes.summary.mode, 'deep');
  assert.equal(deepRes.summary.checkedPaths, 15);
  assert.equal(deepRes.summary.sourceMapsChecked, 1);
  assert.ok(deepRes.findings.some((f) => f.severity === 'high' && f.target_location.endsWith('.js.map')));
});

test('corsCookieAnalyzer detects dangerous CORS reflection and Set-Cookie flag omissions without storing values', async () => {
  assert.equal(
    analyzeCorsHeaders({
      probeOrigin: 'https://shipcheck-cors-probe.invalid',
      acao: 'https://shipcheck-cors-probe.invalid',
      acac: 'true',
      targetUrl: 'https://api.example.com',
    })[0]?.severity,
    'critical'
  );
  assert.equal(
    analyzeCorsHeaders({
      probeOrigin: 'null',
      acao: 'null',
      acac: 'true',
      targetUrl: 'https://api.example.com',
    })[0]?.severity,
    'high'
  );
  assert.equal(
    analyzeCorsHeaders({
      probeOrigin: 'https://shipcheck-cors-probe.invalid',
      acao: '*',
      acac: 'true',
      targetUrl: 'https://api.example.com',
    })[0]?.severity,
    'high'
  );
  assert.equal(
    analyzeCorsHeaders({
      probeOrigin: 'https://shipcheck-cors-probe.invalid',
      acao: 'https://shipcheck-cors-probe.invalid',
      acac: '',
      targetUrl: 'https://api.example.com',
    })[0]?.severity,
    'medium'
  );

  const rawCookie = 'session_id=SUPER_SECRET_COOKIE_VAL_999; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT';
  const split = extractSetCookieHeaders({ 'set-cookie': rawCookie });
  assert.equal(split.length, 1);

  const parsedCookie = parseSetCookieHeader(rawCookie);
  assert.equal(parsedCookie.name, 'session_id');
  assert.equal(parsedCookie.isAuthLike, true);
  assert.equal(JSON.stringify(parsedCookie).includes('SUPER_SECRET_COOKIE_VAL_999'), false);

  const cookieReport = analyzeSetCookies([rawCookie], {
    isHttps: true,
    targetUrl: 'https://api.example.com',
  });
  assert.equal(cookieReport.findings.length, 3);
  assert.equal(JSON.stringify(cookieReport).includes('SUPER_SECRET_COOKIE_VAL_999'), false);
  assert.ok(cookieReport.findings.some((f) => f.title.includes('missing HttpOnly') && f.severity === 'medium'));
  assert.ok(cookieReport.findings.some((f) => f.title.includes('missing Secure') && f.severity === 'medium'));
  assert.ok(cookieReport.findings.some((f) => f.title.includes('missing SameSite') && f.severity === 'low'));

  const liveCorsCookie = await auditCorsAndCookies('https://api.example.com', {
    fetchHttp: async (_url, opts) => ({
      statusCode: 200,
      url: 'https://api.example.com',
      headers: {
        'access-control-allow-origin': opts.headers.Origin,
        'access-control-allow-credentials': 'true',
        'set-cookie': ['auth_token=TOP_SECRET_999; SameSite=None'],
      },
      body: '',
    }),
  });
  assert.equal(liveCorsCookie.corsSummary.tested, true);
  assert.equal(liveCorsCookie.cookieSummary.inspectedCount, 1);
  assert.equal(JSON.stringify(liveCorsCookie).includes('TOP_SECRET_999'), false);
});

test('jwtInspector inspects JWT structure in memory and never exposes claim values', () => {
  const now = 1_800_000_000;
  const badJwt = makeJwt(
    { alg: 'none', jku: 'https://evil.example/jwks.json', jwk: { kty: 'RSA' } },
    {
      sub: 'user_123',
      password: 'plaintext-password-val',
      api_key: 'live-secret-api-key',
      iat: now - 40 * 86400,
      exp: now + 5 * 86400,
    }
  );

  const res = inspectJwtInMemory(badJwt, { nowSeconds: now });
  assert.equal(res.validFormat, true);
  assert.equal(res.header.alg, 'none');
  assert.deepEqual(res.header.dangerousHeaders, ['jwk', 'jku']);
  assert.deepEqual(res.claims.sensitiveKeys, ['password', 'api_key']);
  assert.ok(res.findings.some((f) => f.severity === 'critical' && f.title.includes('alg: none')));
  assert.ok(res.findings.some((f) => f.severity === 'high' && f.title.includes('jwk, jku')));
  assert.ok(res.findings.some((f) => f.severity === 'medium' && f.title.includes('exceeds 30 days')));
  assert.ok(res.findings.some((f) => f.severity === 'high' && f.title.includes('sensitive claim keys')));
  assert.equal(JSON.stringify(res).includes('plaintext-password-val'), false);
  assert.equal(JSON.stringify(res).includes('live-secret-api-key'), false);

  const noExpExpiredJwt = makeJwt(
    { alg: 'HS256', kid: 'k1' },
    { sub: 'u1', iss: 'shipcheck', aud: 'web', iat: now - 100 }
  );
  const resNoExp = inspectJwtInMemory(noExpExpiredJwt, { nowSeconds: now });
  assert.ok(resNoExp.findings.some((f) => f.severity === 'high' && f.title.includes('missing expiration')));

  const expiredJwt = makeJwt(
    { alg: 'RS256', kid: 'k2' },
    { sub: 'u1', iss: 'shipcheck', aud: 'web', iat: now - 7200, exp: now - 10 }
  );
  const resExpired = inspectJwtInMemory(expiredJwt, { nowSeconds: now });
  assert.equal(resExpired.claims.isExpired, true);
  assert.ok(resExpired.findings.some((f) => f.severity === 'info' && f.title.includes('already expired')));
});

test('buildImprovementSuggestions tailors suggestions cleanly to SPA vs APK vs API stacks', () => {
  const spaPlan = buildImprovementSuggestions({
    project: { name: 'Storefront UI', live_url: 'https://storefront.vercel.app' },
    activeScan: { target_url: 'https://storefront.vercel.app', project_name: 'Storefront UI' },
    report: { meta: { headers_summary: { edgeProvider: 'Vercel Edge', cspReportOnly: true, csp: false } } },
    findings: [],
  });
  assert.equal(spaPlan.stackProfile, 'spa');
  assert.ok(spaPlan.suggestions.some((s) => s.id === 'promote-csp-enforcing'));
  assert.equal(spaPlan.suggestions.some((s) => s.id === 'endpoint-rate-limits'), false);

  const apkPlan = buildImprovementSuggestions({
    project: { name: 'FieldScanner APK' },
    activeScan: { target_repo: 'apk:field-scanner-release.apk', project_name: 'FieldScanner APK' },
    report: {},
    findings: [{ title: 'android:allowBackup="true" in AndroidManifest.xml' }],
  });
  assert.equal(apkPlan.stackProfile, 'apk');
  assert.ok(apkPlan.suggestions.some((s) => s.id === 'apk-r8-signing'));
  assert.equal(apkPlan.suggestions.some((s) => s.id === 'seo-web-basics'), false);

  const allPrompt = formatSuggestionsPrompt({
    projectName: 'Storefront UI',
    stackLabel: spaPlan.stackLabel,
    suggestions: spaPlan.suggestions,
    filterPriority: 'all',
  });
  assert.match(allPrompt, /# Launch Improvement Plan for Storefront UI \(Web SPA\)/);
  assert.match(allPrompt, /## HIGH Priority/);
  assert.match(allPrompt, /## MEDIUM Priority/);
  assert.match(allPrompt, /## LOW Priority/);
  assert.ok(
    allPrompt.indexOf('## HIGH Priority') < allPrompt.indexOf('## MEDIUM Priority') &&
      allPrompt.indexOf('## MEDIUM Priority') < allPrompt.indexOf('## LOW Priority')
  );

  const highOnlyPrompt = formatSuggestionsPrompt({
    projectName: 'Storefront UI',
    stackLabel: spaPlan.stackLabel,
    suggestions: spaPlan.suggestions,
    filterPriority: 'high',
  });
  assert.match(highOnlyPrompt, /Priority Scope: HIGH/);
  assert.match(highOnlyPrompt, /## HIGH Priority/);
  assert.equal(highOnlyPrompt.includes('## MEDIUM Priority'), false);
  assert.equal(highOnlyPrompt.includes('## LOW Priority'), false);
});

test('client JWT inspector enforces strict 3-segment validation and exposes trailing-dot guidance', () => {
  const hdr = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const pay = Buffer.from(JSON.stringify({ sub: 'u1', exp: 1893456000 })).toString('base64url');

  const missingTrailingDot = inspectClientJwtInMemory(`${hdr}.${pay}`);
  assert.equal(missingTrailingDot.validFormat, false);

  const validUnsigned = inspectClientJwtInMemory(`${hdr}.${pay}.`);
  assert.equal(validUnsigned.validFormat, true);
  assert.ok(validUnsigned.findings.some((f) => f.severity === 'critical' && /alg: none/i.test(f.title)));

  assert.match(JWT_FORMAT_ERROR_MESSAGE, /3-segment JWT/);
  assert.match(JWT_FORMAT_ERROR_MESSAGE, /header\.payload\./);
});
