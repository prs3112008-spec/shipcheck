import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPublicCertificate,
  buildCertificateOgSvg,
  buildCertificatePreviewHtml,
} from './certificateBuilder.js';
import { buildFixBundle } from '../githubFixPr/fixBuilder.js';

const SAMPLE_PRIVATE_SCAN = {
  id: '11111111-1111-4111-8111-111111111111',
  project_name: 'CloudPulse <Admin> & API dev@private.local',
  target_repo: 'https://github.com/secret-org/private-internal-repo',
  target_url: 'https://internal-staging.private.local/api',
  overall_score: 91,
  code_score: 96,
  live_score: 86,
  is_public: false,
  public_slug: 'abc123def456',
  created_at: '2026-12-17T10:30:00.000Z',
  report_json: {
    overall_score: 91,
    findings: [
      {
        severity: 'high',
        title: 'SECRET_TOKEN_UNFIXED_TITLE',
        description: 'Sensitive AWS_SECRET_ACCESS_KEY leak in /src/secrets.js stackTraceErrorLine99',
        target_location: '/src/secrets.js',
      },
    ],
    diff: {
      score_delta: 7,
      summary: { fixed_count: 3 },
      fixed_findings: [{ title: 'Fixed header' }],
    },
    reachability: {
      verifiedAt: '2026-12-17T10:32:00.000Z',
      totalAnalyzed: 4,
    },
    attackSurface: {
      leakFuzzer: { checkedPaths: 14 },
      cors: { tested: true },
    },
    meta: {
      files_scanned: 42,
      headers_summary: { hsts: true },
      dependencies_inventory: [],
    },
  },
};

test('buildPublicCertificate returns null when scan is not public or lacks public_slug', () => {
  assert.equal(buildPublicCertificate(SAMPLE_PRIVATE_SCAN), null);
  assert.equal(buildPublicCertificate({ ...SAMPLE_PRIVATE_SCAN, is_public: true, public_slug: '' }), null);
  assert.equal(buildPublicCertificate(null), null);
});

test('buildPublicCertificate enforces strict privacy, truthful checks, and disclaimer', () => {
  const cert = buildPublicCertificate({ ...SAMPLE_PRIVATE_SCAN, is_public: true });
  assert.ok(cert);
  assert.match(cert.certificateId, /^SC-[A-F0-9]{4}-[A-F0-9]{4}$/);
  assert.equal(cert.issuer, 'ShipCheck');
  assert.equal(cert.overallScore, 91);
  assert.equal(cert.status, 'READY TO SHIP');
  assert.equal(cert.issuesFixedCount, 3);
  assert.equal(cert.scoreDelta, 7);
  assert.ok(cert.disclaimer.startsWith('Automated point-in-time pre-launch snapshot verified by ShipCheck on '));
  assert.ok(cert.disclaimer.includes('Not a manual penetration test, SOC 2, or ISO 27001 certification.'));

  const serialized = JSON.stringify(cert);
  for (const sensitive of [
    'SECRET_TOKEN_UNFIXED_TITLE',
    'AWS_SECRET_ACCESS_KEY',
    '/src/secrets.js',
    'stackTraceErrorLine99',
    'private-internal-repo',
    'internal-staging.private.local',
    'dev@private.local',
  ]) {
    assert.equal(serialized.includes(sensitive), false, `Must not leak: ${sensitive}`);
  }

  const keys = cert.executedChecks.map((c) => c.key);
  assert.deepEqual(keys.sort(), ['cors_cookies', 'leak_fuzzer', 'live_headers', 'reachability', 'static_code'].sort());
  assert.equal(keys.includes('android_apk'), false);
  assert.equal(keys.includes('load_test'), false);
  assert.equal(keys.includes('sbom'), false);
});

test('buildCertificateOgSvg and buildCertificatePreviewHtml escape dynamic strings cleanly', () => {
  const cert = buildPublicCertificate({
    ...SAMPLE_PRIVATE_SCAN,
    is_public: true,
    project_name: 'Acme <script>alert(1)</script> & Co',
  });
  const svg = buildCertificateOgSvg(cert);
  assert.ok(svg.startsWith('<?xml'));
  assert.ok(svg.includes('width="1200" height="630"'));
  assert.equal(svg.includes('<script>'), false);

  const html = buildCertificatePreviewHtml(cert);
  assert.ok(html.includes('property="og:title"'));
  assert.ok(html.includes('property="og:image"'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('/certificate/abc123def456'));
  assert.equal(html.includes('<script>alert(1)</script>'), false);
});

test('buildPublicCertificate derives dynamic timestamps and safe public site URL without leaking localhost', () => {
  const older = buildPublicCertificate(
    {
      ...SAMPLE_PRIVATE_SCAN,
      is_public: true,
      public_slug: 'oldscan00001',
      created_at: '2026-11-05T08:15:00.000Z',
    },
    { clientBaseUrl: 'http://localhost:5173' }
  );
  const newer = buildPublicCertificate(
    {
      ...SAMPLE_PRIVATE_SCAN,
      is_public: true,
      public_slug: 'newscan00002',
      created_at: '2026-12-17T05:43:00.000Z',
    },
    { clientBaseUrl: 'http://localhost:5173' }
  );

  assert.equal(older.scannedAtIso, '2026-11-05T08:15:00.000Z');
  assert.equal(older.scannedAtUtc, '05 Nov 2026, 08:15 UTC');
  assert.equal(newer.scannedAtIso, '2026-12-17T05:43:00.000Z');
  assert.equal(newer.scannedAtUtc, '17 Dec 2026, 05:43 UTC');
  assert.notEqual(older.certificateId, newer.certificateId);
  assert.notEqual(older.scannedAtIso, newer.scannedAtIso);

  assert.equal(newer.publicSiteUrl, 'https://shipcheck-sigma.vercel.app');
  assert.equal(newer.publicSiteHost, 'shipcheck-sigma.vercel.app');
  assert.equal(newer.verificationUrl, 'https://shipcheck-sigma.vercel.app/certificate/newscan00002');
  assert.equal(newer.verificationUrl.includes('localhost'), false);
});

test('buildFixBundle appends free attribution footer only to PR markdown body when enabled', () => {
  const findings = [
    {
      id: 'hsts-1',
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing Strict-Transport-Security (HSTS) header',
      target_location: 'https://example.com',
    },
  ];

  const withPromo = buildFixBundle({
    findings,
    mode: 'single',
    repoPaths: ['index.html', 'package.json'],
    projectName: 'Demo',
    includeFreeAttribution: true,
  });
  assert.ok(withPromo.prBodyMarkdown.includes('_Generated by ShipCheck — Free Pre-Launch Auditor_'));
  assert.equal(
    withPromo.changes.some((c) => c.content.includes('Generated by ShipCheck')),
    false
  );

  const withoutPromo = buildFixBundle({
    findings,
    mode: 'single',
    repoPaths: ['index.html', 'package.json'],
    projectName: 'Demo',
    includeFreeAttribution: false,
  });
  assert.equal(
    withoutPromo.prBodyMarkdown.includes('_Generated by ShipCheck — Free Pre-Launch Auditor_'),
    false
  );
});
