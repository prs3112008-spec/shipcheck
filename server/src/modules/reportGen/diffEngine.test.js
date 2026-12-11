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
