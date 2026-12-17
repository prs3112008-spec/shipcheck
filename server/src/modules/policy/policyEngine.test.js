import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePolicy, parseShipCheckPolicyYaml } from './policyEngine.js';

test('parseShipCheckPolicyYaml parses valid policy and warns on unknown keys or anchors', () => {
  const validYaml = `
version: 1
min_score: 85
fail_on: [critical, high]
ignore_findings:
  - title: "Public API schema"
    reason: "Intentional OpenAPI docs"
    expires: "2027-01-15"
checks:
  require_env_example: true
unknown_extra_key: foo
`;
  const parsed = parseShipCheckPolicyYaml(validYaml);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.policy.minScore, 85);
  assert.deepEqual(parsed.policy.failOn, ['critical', 'high']);
  assert.equal(parsed.policy.ignoreFindings.length, 1);
  assert.equal(parsed.policy.checks.require_env_example, true);
  assert.ok(parsed.warnings.some((w) => w.includes('unknown_extra_key')));

  const anchorYaml = `
version: 1
base: &anchorVal 10
`;
  const rejected = parseShipCheckPolicyYaml(anchorYaml);
  assert.equal(rejected.valid, false);
  assert.match(rejected.warnings[0], /anchors|tags|disallowed/i);
});

test('evaluatePolicy enforces min_score, fail_on, reason requirement, and expires checks', () => {
  const yaml = `
version: 1
min_score: 85
fail_on:
  - critical
  - high
ignore_findings:
  - title: "Public API schema"
    reason: "Intentionally public"
    expires: "2027-12-31"
  - title: "Missing reason entry"
  - title: "Expired exception"
    reason: "Old sprint waiver"
    expires: "2025-01-01"
`;
  const parsed = parseShipCheckPolicyYaml(yaml);
  const res = evaluatePolicy({
    overallScore: 79,
    findings: [
      { severity: 'low', title: 'Public API schema exposed at /openapi.json' },
      { severity: 'high', title: 'Expired exception vulnerability' },
      { severity: 'medium', title: 'Missing reason entry check' },
    ],
    policyParseResult: parsed,
    now: new Date('2026-12-17T00:00:00.000Z'),
  });

  // Public API schema marked ignored cleanly, NOT deleted
  assert.equal(res.findings.length, 3);
  assert.equal(res.findings[0].policyIgnored, true);
  assert.equal(res.findings[0].policyReason, 'Intentionally public');
  // Expired ignore stops suppressing HIGH finding
  assert.equal(Boolean(res.findings[1].policyIgnored), false);
  // Missing-reason ignore did not suppress MEDIUM finding
  assert.equal(Boolean(res.findings[2].policyIgnored), false);

  assert.equal(res.policy.passed, false);
  assert.equal(res.policy.ignoredCount, 1);
  assert.equal(res.policy.expiredIgnoresCount, 1);
  assert.ok(res.policy.violations.some((v) => v.includes('min_score 85')));
  assert.ok(res.policy.violations.some((v) => v.includes('HIGH finding')));
  assert.ok(res.policy.warnings.some((w) => w.includes('non-empty reason is required')));
  assert.ok(res.policy.warnings.some((w) => w.includes('expired on 2025-01-01')));
});
