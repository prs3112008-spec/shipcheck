import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFixBundle,
  createUnifiedDiffPreview,
  detectRepoLayout,
  isFindingAutoFixable,
  mapFindingToFixTarget,
  normalizeAndValidateFixPath,
  scanContentForSecrets,
} from './fixBuilder.js';
import { buildFixBranchName } from './githubPrClient.js';

test('normalizeAndValidateFixPath enforces allowlist and blocks traversal, .env, .git, and lockfiles', () => {
  assert.equal(normalizeAndValidateFixPath('vercel.json'), 'vercel.json');
  assert.equal(
    normalizeAndValidateFixPath('public/.well-known/security.txt'),
    'public/.well-known/security.txt'
  );
  assert.equal(normalizeAndValidateFixPath('.env.example'), '.env.example');

  assert.equal(normalizeAndValidateFixPath('../.env'), null);
  assert.equal(normalizeAndValidateFixPath('../../etc/passwd'), null);
  assert.equal(normalizeAndValidateFixPath('.env'), null);
  assert.equal(normalizeAndValidateFixPath('.env.local'), null);
  assert.equal(normalizeAndValidateFixPath('.git/config'), null);
  assert.equal(normalizeAndValidateFixPath('package-lock.json'), null);
  assert.equal(normalizeAndValidateFixPath('/etc/hosts'), null);
  assert.equal(normalizeAndValidateFixPath('src/index.js'), null);
});

test('detectRepoLayout differentiates Vite/frontend repos with public/ from non-Vercel API repos', () => {
  const viteLayout = detectRepoLayout(['package.json', 'vite.config.js', 'public/favicon.svg']);
  assert.equal(viteLayout.hasPublicDir, true);
  assert.equal(viteLayout.hasFrontendSignals, true);
  assert.equal(viteLayout.isApiOnlyNonVercel, false);

  const apiOnlyLayout = detectRepoLayout(['package.json', 'server.js', 'src/routes/auth.js']);
  assert.equal(apiOnlyLayout.hasPublicDir, false);
  assert.equal(apiOnlyLayout.hasVercelConfig, false);
  assert.equal(apiOnlyLayout.isApiOnlyNonVercel, true);

  const headerFinding = { title: 'Missing Strict-Transport-Security header' };
  assert.equal(isFindingAutoFixable(headerFinding, viteLayout), true);
  assert.equal(isFindingAutoFixable(headerFinding, apiOnlyLayout), false);
});

test('buildFixBundle safely merges vercel.json headers while preserving existing rewrites and skips invalid JSON or API repos', () => {
  const existingVercel = JSON.stringify(
    {
      framework: 'vite',
      rewrites: [{ source: '/api/(.*)', destination: 'https://api.example.com/$1' }],
      headers: [
        {
          source: '/assets/(.*)',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000' }],
        },
      ],
    },
    null,
    2
  );

  const mergedResult = buildFixBundle({
    findings: [
      {
        module: 'edgeAndHeaders',
        severity: 'high',
        title: 'Missing Strict-Transport-Security & Content-Security-Policy headers',
      },
      {
        module: 'trustAndLegal',
        severity: 'low',
        title: 'Missing /.well-known/security.txt',
      },
    ],
    mode: 'consolidated',
    existingFiles: {
      'vercel.json': existingVercel,
    },
    repoPaths: ['package.json', 'vercel.json', 'public/icon.svg'],
    liveUrl: 'https://app.example.com',
    projectName: 'Acme App',
    contactEmail: 'security@example.com',
  });

  assert.equal(mergedResult.changes.length, 2);
  const vercelChange = mergedResult.changes.find((c) => c.path === 'vercel.json');
  assert.ok(vercelChange);
  assert.equal(vercelChange.action, 'update');

  const parsedVercel = JSON.parse(vercelChange.content);
  assert.equal(parsedVercel.framework, 'vite');
  assert.deepEqual(parsedVercel.rewrites, [
    { source: '/api/(.*)', destination: 'https://api.example.com/$1' },
  ]);
  assert.equal(parsedVercel.headers[0].source, '/assets/(.*)');
  const catchAll = parsedVercel.headers.find((h) => h.source === '/(.*)');
  assert.ok(catchAll);
  const headerMap = Object.fromEntries(catchAll.headers.map((h) => [h.key, h.value]));
  assert.equal(headerMap['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains');
  assert.equal(headerMap['Permissions-Policy'], 'camera=(self), microphone=(self), geolocation=(self)');
  assert.equal(headerMap['X-Content-Type-Options'], 'nosniff');
  assert.equal(headerMap['X-Frame-Options'], 'DENY');
  assert.equal(headerMap['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.ok(headerMap['Content-Security-Policy-Report-Only']);
  assert.match(headerMap['Content-Security-Policy-Report-Only'], /font-src 'self' https: data:/);
  assert.match(headerMap['Content-Security-Policy-Report-Only'], /worker-src 'self' blob:/);
  assert.equal(headerMap['Content-Security-Policy'], undefined);
  assert.match(mergedResult.prBodyMarkdown, /Content-Security-Policy-Report-Only/);

  const secChange = mergedResult.changes.find(
    (c) => c.path === 'public/.well-known/security.txt'
  );
  assert.ok(secChange);
  assert.match(secChange.content, /Contact:\s*mailto:security@example\.com/);

  // Invalid JSON in existing vercel.json must be skipped cleanly without overwriting
  const invalidJsonResult = buildFixBundle({
    findings: [{ title: 'Missing Strict-Transport-Security header' }],
    mode: 'single',
    existingFiles: {
      'vercel.json': '{ invalid json :::',
    },
    repoPaths: ['vercel.json'],
  });
  assert.equal(invalidJsonResult.changes.length, 0);
  assert.equal(invalidJsonResult.skipped.length, 1);
  assert.match(invalidJsonResult.skipped[0].reason, /invalid JSON/i);

  // Non-Vercel API-only repo skips creating vercel.json
  const apiSkipResult = buildFixBundle({
    findings: [{ title: 'Missing Strict-Transport-Security header' }],
    mode: 'single',
    repoPaths: ['server.js', 'package.json'],
  });
  assert.equal(apiSkipResult.changes.length, 0);
  assert.match(apiSkipResult.skipped[0].reason, /Vercel\/frontend/i);
});

test('buildFixBundle generates placeholder-only .env.example and skips unchanged files', () => {
  const envResult = buildFixBundle({
    findings: [
      {
        module: 'secretScanner',
        severity: 'critical',
        title: 'Hardcoded GEMINI_API_KEY and process.env.STRIPE_SECRET_KEY detected',
        description: 'Detected raw secret literal instead of env configuration.',
      },
    ],
    mode: 'single',
    existingFiles: {
      '.env.example': '# Existing header\nPORT=5000\n',
    },
    repoPaths: ['index.html'],
  });

  assert.equal(envResult.changes.length, 1);
  const envChange = envResult.changes[0];
  assert.equal(envChange.path, '.env.example');
  assert.match(envChange.content, /^PORT=5000$/m);
  assert.match(envChange.content, /^GEMINI_API_KEY=YOUR_API_KEY_HERE$/m);
  assert.match(envChange.content, /^STRIPE_SECRET_KEY=change-me-in-production$/m);
  assert.equal(scanContentForSecrets(envChange.content).safe, true);

  // If already present, noChanges applies (0 changes)
  const unchangedResult = buildFixBundle({
    findings: [{ title: 'Missing robots.txt' }],
    mode: 'single',
    existingFiles: {
      'public/robots.txt': 'User-agent: *\nAllow: /\n',
    },
    repoPaths: ['public/index.html'],
  });
  assert.equal(unchangedResult.changes.length, 0);
  assert.equal(unchangedResult.skipped.length, 1);
});

test('scanContentForSecrets blocks leaked tokens, Google keys, private keys, and credentialed DB URLs', () => {
  assert.equal(scanContentForSecrets('API_KEY=YOUR_API_KEY_HERE\n').safe, true);
  assert.equal(
    scanContentForSecrets('TOKEN=ghp_1234567890abcdef1234567890abcdef').safe,
    false
  );
  assert.equal(
    scanContentForSecrets('KEY=AIzaSyA123456789012345678901234567890').safe,
    false
  );
  assert.equal(
    scanContentForSecrets('-----BEGIN RSA PRIVATE KEY-----\nABC').safe,
    false
  );
  assert.equal(
    scanContentForSecrets('DATABASE_URL=postgresql://admin:supersecret@db.neon.tech/app').safe,
    false
  );
});

test('buildFixBranchName generates clean unique shipcheck branch names', () => {
  const now = new Date('2026-12-17T06:48:00.000Z');
  const singleBranchA = buildFixBranchName({
    mode: 'single',
    label: 'public/.well-known/security.txt',
    now,
  });
  const singleBranchB = buildFixBranchName({
    mode: 'single',
    label: 'public/.well-known/security.txt',
    now,
  });
  const consolidatedBranch = buildFixBranchName({
    mode: 'consolidated',
    now,
  });

  assert.match(singleBranchA, /^shipcheck\/fix-public-well-known-security-t-202612170648-[0-9a-f]{4}$/);
  assert.notEqual(singleBranchA, singleBranchB);
  assert.match(consolidatedBranch, /^shipcheck\/security-fixes-202612170648-[0-9a-f]{4}$/);
});

test('does not match or check off Unknown routes return HTTP 200 instead of 404 in vercel.json header Fix PRs', () => {
  const soft404Finding = {
    id: 'finding-404-rewrite',
    module: 'liveProbe',
    severity: 'low',
    title: 'Unknown routes return HTTP 200 instead of 404',
    description:
      'On static/SPA hosts (e.g., Vite + Vercel catch-all rewrites), unknown paths serve index.html with 200 OK.',
    target_location: 'https://example.com/shipcheck-nonexistent-route-404-probe',
    remediation_hint:
      'Configure server/edge-level 404 responses instead of catch-all rewrites in vercel.json.',
  };
  const headerFinding = {
    id: 'finding-hsts',
    module: 'liveProbe',
    severity: 'medium',
    title: 'Missing Strict-Transport-Security (HSTS) header',
    description: 'Strict-Transport-Security header was missing.',
  };

  assert.equal(mapFindingToFixTarget(soft404Finding), null);
  assert.equal(isFindingAutoFixable(soft404Finding), false);
  assert.equal(mapFindingToFixTarget(headerFinding), 'vercel.json');
  assert.equal(isFindingAutoFixable(headerFinding), true);

  const consolidated = buildFixBundle({
    findings: [soft404Finding, headerFinding],
    mode: 'consolidated',
    existingFiles: {
      'vercel.json': JSON.stringify({ rewrites: [{ source: '/(.*)', destination: '/index.html' }] }),
    },
    repoPaths: ['vercel.json', 'index.html'],
  });

  assert.equal(consolidated.changes.length, 1);
  assert.equal(consolidated.changes[0].path, 'vercel.json');
  assert.deepEqual(consolidated.coveredFindingIds, ['finding-hsts']);
  assert.equal(consolidated.coveredFindingIds.includes('finding-404-rewrite'), false);
  assert.equal(consolidated.skipped.length, 1);
  assert.match(consolidated.skipped[0].reason, /SPA routing vs\. server\/edge routes/i);
  assert.doesNotMatch(consolidated.prBodyMarkdown, /- \[x\][^\n]*Unknown routes return HTTP 200 instead of 404/);
  assert.match(consolidated.prBodyMarkdown, /### Skipped Items[\s\S]*Unknown routes return HTTP 200 instead of 404/);
});

test('createUnifiedDiffPreview preserves contiguous JSON context lines around changed hunks', () => {
  const beforeJson = JSON.stringify(
    {
      framework: 'vite',
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    },
    null,
    2
  );
  const afterJson = JSON.stringify(
    {
      framework: 'vite',
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
      headers: [
        {
          source: '/(.*)',
          headers: [
            { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
          ],
        },
      ],
    },
    null,
    2
  );

  const diff = createUnifiedDiffPreview('vercel.json', beforeJson, afterJson);
  assert.match(diff, /^--- a\/vercel\.json/m);
  assert.match(diff, /^\+\+\+ b\/vercel\.json/m);
  assert.match(diff, /^@@ -\d+,\d+ \+\d+,\d+ @@/m);
  // Preserves surrounding JSON context lines with leading space
  assert.match(diff, /^ {7}"destination": "\/index\.html",?$/m);
  assert.match(diff, /^ {5}\}$/m);
  assert.match(diff, /^\+ {2}\],$/m);
  assert.match(diff, /^\+ {2}"headers": \[$/m);
  assert.match(diff, /^ {3}\]$/m);
  assert.match(diff, /^ \}$/m);
});

test('excludes Phase 3 attack-surface and already-active CSP Report-Only findings from header/env Fix PRs', () => {
  const excludedFindings = [
    {
      id: 'f-ro-csp',
      title: 'Content-Security-Policy is in Report-Only mode (not enforcing)',
      remediation_hint: 'Rename Content-Security-Policy-Report-Only in vercel.json after review.',
    },
    {
      id: 'f-env-leak',
      title: 'Exposed environment file at /.env',
      description: 'GET /.env returned exposed environment key definitions.',
    },
    {
      id: 'f-cors',
      title: 'Arbitrary Origin reflected with Allow-Credentials: true',
    },
    {
      id: 'f-cookie',
      title: 'Cookie "session_id" missing HttpOnly flag',
    },
    {
      id: 'f-jwt',
      title: 'JWT payload contains sensitive claim keys (password)',
    },
    {
      id: 'f-map',
      title: 'Exposed JavaScript source map at /assets/main.js.map',
    },
  ];

  for (const finding of excludedFindings) {
    assert.equal(mapFindingToFixTarget(finding), null);
    assert.equal(isFindingAutoFixable(finding), false);
  }

  const roBundle = buildFixBundle({
    findings: excludedFindings,
    mode: 'consolidated',
    repoPaths: ['vercel.json', 'index.html'],
    existingFiles: {
      'vercel.json': JSON.stringify({ rewrites: [{ source: '/(.*)', destination: '/index.html' }] }),
    },
  });

  assert.equal(roBundle.changes.length, 0);
  assert.deepEqual(roBundle.coveredFindingIds, []);
  assert.ok(roBundle.skipped.some((item) => /Report-Only/i.test(item.reason)));
});

