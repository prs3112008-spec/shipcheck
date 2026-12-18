import assert from 'node:assert/strict';
import test from 'node:test';
import { computeScanDiff } from './diffEngine.js';

const finding = (title, targetLocation) => ({
  module: 'codeAudit',
  title,
  target_location: targetLocation,
});

test('marks baseline findings as new without a score delta', () => {
  const diff = computeScanDiff(
    { overall_score: 72, findings: [finding('Exposed secret', 'src/config.js')] },
    null
  );

  assert.equal(diff.has_previous, false);
  assert.equal(diff.score_delta, null);
  assert.equal(diff.trend, 'baseline');
  assert.deepEqual(diff.summary, { fixed_count: 0, new_count: 1, unchanged_count: 0 });
  assert.equal(diff.tagged_findings[0].status, 'NEW');
});

test('classifies consecutive findings and computes the score trend', () => {
  const diff = computeScanDiff(
    {
      overall_score: 88,
      verdict: 'ready_to_ship',
      findings: [finding('Missing header', 'https://example.com'), finding('New issue', 'src/app.js')],
    },
    {
      overall_score: 72,
      verdict: 'needs_fixes',
      findings: [finding('Missing header', 'https://example.com'), finding('Resolved issue', 'src/old.js')],
    }
  );

  assert.equal(diff.has_previous, true);
  assert.equal(diff.score_delta, 16);
  assert.equal(diff.trend, 'improved');
  assert.deepEqual(diff.summary, { fixed_count: 1, new_count: 1, unchanged_count: 1 });
  assert.deepEqual(diff.tagged_findings.map((item) => item.status), ['UNCHANGED', 'NEW']);
  assert.equal(diff.fixed_findings[0].status, 'FIXED');
});

test('matches duplicate findings by occurrence instead of collapsing them', () => {
  const duplicate = finding('Repeated issue', 'src/app.js');
  const diff = computeScanDiff(
    { overall_score: 80, findings: [duplicate] },
    { overall_score: 80, findings: [duplicate, duplicate] }
  );

  assert.deepEqual(diff.summary, { fixed_count: 1, new_count: 0, unchanged_count: 1 });
  assert.equal(diff.fixed_findings.length, 1);
});

test('does not mark repo findings fixed on Repo -> APK switch while still diffing overlapping liveProbe findings', () => {
  const diff = computeScanDiff(
    {
      target_repo: 'apk:app-debug.apk',
      target_url: 'https://api.example.com',
      overall_score: 76,
      code_score: 72,
      live_score: 80,
      verdict: 'needs_fixes',
      findings: [
        { module: 'androidAudit', title: 'Exported Activity', target_location: 'AndroidManifest.xml' },
        { module: 'liveProbe', title: 'Missing HSTS header', target_location: 'https://api.example.com' },
      ],
    },
    {
      target_repo: 'https://github.com/acme/web-app',
      target_url: 'https://api.example.com',
      overall_score: 68,
      code_score: 64,
      live_score: 72,
      verdict: 'needs_fixes',
      findings: [
        { module: 'codeAudit', title: 'Exposed secret in test', target_location: 'tests/vote-race.test.js' },
        { module: 'liveProbe', title: 'Missing HSTS header', target_location: 'https://api.example.com' },
        { module: 'liveProbe', title: 'Missing CSP header', target_location: 'https://api.example.com' },
      ],
    }
  );

  assert.equal(diff.scope_changed, true);
  assert.equal(diff.previous_scope_label, 'Repo + Live');
  assert.equal(diff.current_scope_label, 'APK + Live');
  assert.match(diff.scope_notice, /Repo \+ Live → APK \+ Live/);
  assert.deepEqual(diff.fixed_findings.map((item) => item.title), ['Missing CSP header']);
  assert.deepEqual(diff.new_findings.map((item) => item.title), ['Exported Activity']);
  assert.deepEqual(diff.unchanged_findings.map((item) => item.title), ['Missing HSTS header']);
  assert.deepEqual(diff.summary, { fixed_count: 1, new_count: 1, unchanged_count: 1 });
});

test('does not mark code findings fixed when switching from Code + Live to Live Only', () => {
  const diff = computeScanDiff(
    {
      target_repo: null,
      target_url: 'https://app.example.com',
      overall_score: 90,
      code_score: null,
      live_score: 90,
      verdict: 'ready_to_ship',
      findings: [
        { module: 'liveProbe', title: 'Missing CSP header', target_location: 'https://app.example.com' },
      ],
    },
    {
      target_repo: 'https://github.com/acme/app',
      target_url: 'https://app.example.com',
      overall_score: 65,
      code_score: 50,
      live_score: 80,
      verdict: 'needs_fixes',
      findings: [
        { module: 'codeAudit', title: 'Hardcoded Secret Assignment', target_location: 'src/auth.js' },
        { module: 'liveProbe', title: 'Missing CSP header', target_location: 'https://app.example.com' },
        { module: 'liveProbe', title: 'Missing Referrer-Policy header', target_location: 'https://app.example.com' },
      ],
    }
  );

  assert.equal(diff.scope_changed, true);
  assert.equal(diff.previous_scope_label, 'Repo + Live');
  assert.equal(diff.current_scope_label, 'Live Only');
  assert.deepEqual(diff.fixed_findings.map((item) => item.title), ['Missing Referrer-Policy header']);
  assert.deepEqual(diff.unchanged_findings.map((item) => item.title), ['Missing CSP header']);
  assert.deepEqual(diff.summary, { fixed_count: 1, new_count: 0, unchanged_count: 1 });
});

test('treats legacy 502/503 and normalized 5xx unknown-route findings as unchanged without FIXED + NEW churn', () => {
  const diff = computeScanDiff(
    {
      target_url: 'https://api.example.com',
      live_score: 94,
      overall_score: 94,
      findings: [
        {
          module: 'liveProbe',
          title: 'Unknown routes return HTTP 5xx (Service Unavailable) instead of 404',
          target_location: 'https://api.example.com/shipcheck-nonexistent-route-404-probe',
        },
      ],
    },
    {
      target_url: 'https://api.example.com',
      live_score: 94,
      overall_score: 94,
      findings: [
        {
          module: 'liveProbe',
          title: 'Unknown routes return HTTP 502 instead of 404',
          target_location: 'https://api.example.com/shipcheck-nonexistent-route-404-probe',
        },
      ],
    }
  );

  assert.deepEqual(diff.summary, { fixed_count: 0, new_count: 0, unchanged_count: 1 });
});
