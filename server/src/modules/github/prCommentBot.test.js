import test from 'node:test';
import assert from 'node:assert/strict';
import { generateFindingPatchDiff } from '../fixGenerator/patchDiffGenerator.js';
import {
  PR_BOT_MARKER,
  buildPrAuditCommentMarkdown,
  parseGithubOwnerRepo,
  postOrUpdatePrComment,
} from './prCommentBot.js';

test('parseGithubOwnerRepo extracts owner and repo from HTTPS URLs and slugs', () => {
  assert.deepEqual(parseGithubOwnerRepo('https://github.com/acme/web-app'), {
    owner: 'acme',
    repo: 'web-app',
  });
  assert.deepEqual(parseGithubOwnerRepo('https://github.com/acme/web-app.git/'), {
    owner: 'acme',
    repo: 'web-app',
  });
  assert.deepEqual(parseGithubOwnerRepo('acme/api-server'), {
    owner: 'acme',
    repo: 'api-server',
  });
  assert.equal(parseGithubOwnerRepo('https://gitlab.com/acme/web-app'), null);
  assert.equal(parseGithubOwnerRepo(''), null);
});

test('generateFindingPatchDiff returns valid unified diff strings for key security findings', () => {
  const secretDiff = generateFindingPatchDiff({
    module: 'secretScanner',
    title: 'Hardcoded Stripe API Key Detected',
    target_location: 'src/lib/billing.js:14',
  });
  assert.match(secretDiff, /^--- a\/src\/lib\/billing\.js/m);
  assert.match(secretDiff, /^\+\+\+ b\/src\/lib\/billing\.js/m);
  assert.match(secretDiff, /^@@ /m);
  assert.match(secretDiff, /^\+.*process\.env\.API_KEY/m);

  const headerDiff = generateFindingPatchDiff({
    module: 'edgeAndHeaders',
    title: 'Missing Strict-Transport-Security & Content-Security-Policy headers',
    target_location: 'https://app.example.com',
  });
  assert.match(headerDiff, /^--- a\/vercel\.json/m);
  assert.match(headerDiff, /^\+.*Strict-Transport-Security/m);
  assert.match(headerDiff, /^\+.*X-Frame-Options/m);

  const blankDiff = generateFindingPatchDiff({
    module: 'uxResilience',
    title: 'External link uses target="_blank" without rel="noopener noreferrer"',
    target_location: 'src/components/Footer.jsx',
  });
  assert.match(blankDiff, /rel="noopener noreferrer"/);

  const manifestDiff = generateFindingPatchDiff({
    module: 'androidScanner',
    title: 'APK allows android:debuggable="true"',
    target_location: 'AndroidManifest.xml',
  });
  assert.match(manifestDiff, /-.*android:debuggable="true"/);
  assert.match(manifestDiff, /\+.*android:debuggable="false"/);
});

test('buildPrAuditCommentMarkdown includes <!-- shipcheck-pr-bot --> marker, table, comparison, and diff blocks', () => {
  const markdown = buildPrAuditCommentMarkdown({
    projectName: 'Acme Web App',
    score: 74,
    delta: -6,
    threshold: 80,
    passed: false,
    codeScore: 80,
    liveScore: 68,
    counts: { critical: 0, high: 2, medium: 1, low: 0, info: 0 },
    diffSummary: {
      summary: { fixed_count: 1, new_count: 2, unchanged_count: 1 },
    },
    reportUrl: 'https://shipcheck-sigma.vercel.app/report/abc1234567',
    findings: [
      {
        module: 'edgeAndHeaders',
        severity: 'high',
        title: 'Missing Content-Security-Policy header',
        target_location: 'https://app.example.com',
        remediation_hint: 'Add CSP header.',
      },
      {
        module: 'secretScanner',
        severity: 'critical',
        title: 'Hardcoded API key',
        target_location: 'src/config.js',
        remediation_hint: 'Use env vars.',
      },
    ],
  });

  assert.ok(markdown.startsWith(PR_BOT_MARKER));
  assert.match(markdown, /## ShipCheck Pre-Launch Audit — BLOCKED/);
  assert.match(markdown, /\| Score \| 74\/100 \(-6\) \|/);
  assert.match(markdown, /\| Threshold \| 80\/100 \|/);
  assert.match(markdown, /\*\*Fixed:\*\* 1 \| \*\*New:\*\* 2 \| \*\*Unchanged:\*\* 1/);
  assert.match(markdown, /<details>\s*<summary>Inline Patch Diff<\/summary>/);
  assert.match(markdown, /```diff\n--- a\//);
  assert.match(markdown, /\[CRITICAL\] Hardcoded API key/);
  assert.match(markdown, /CWE-798 · OWASP A07:2021/);
  assert.match(markdown, /View Full ShipCheck Report/);
});

test('postOrUpdatePrComment creates a POST comment when none exists and PATCHes when marker matches', async () => {
  const calls = [];
  const createFetch = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body });
    if (options.method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: 101, body: 'Unrelated reviewer comment' }],
      };
    }
    return {
      ok: true,
      status: 201,
      json: async () => ({ id: 202, html_url: 'https://github.com/acme/web/pull/7#issuecomment-202' }),
    };
  };

  const createdResult = await postOrUpdatePrComment({
    owner: 'acme',
    repo: 'web',
    prNumber: 7,
    token: 'ghs_test',
    body: `${PR_BOT_MARKER}\nhello`,
    fetchImpl: createFetch,
  });

  assert.equal(createdResult.posted, true);
  assert.equal(createdResult.updated, false);
  assert.equal(createdResult.commentId, 202);
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].url, /\/issues\/7\/comments$/);

  const patchCalls = [];
  const updateFetch = async (url, options) => {
    patchCalls.push({ url, method: options.method, body: options.body });
    if (options.method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => [
          { id: 303, body: `${PR_BOT_MARKER}\nPrevious audit comment`, html_url: 'https://github.com/acme/web/pull/7#issuecomment-303' },
        ],
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 303, html_url: 'https://github.com/acme/web/pull/7#issuecomment-303' }),
    };
  };

  const updatedResult = await postOrUpdatePrComment({
    owner: 'acme',
    repo: 'web',
    prNumber: 7,
    token: 'ghs_test',
    body: `${PR_BOT_MARKER}\nupdated`,
    fetchImpl: updateFetch,
  });

  assert.equal(updatedResult.posted, true);
  assert.equal(updatedResult.updated, true);
  assert.equal(updatedResult.commentId, 303);
  assert.equal(patchCalls[1].method, 'PATCH');
  assert.match(patchCalls[1].url, /\/issues\/comments\/303$/);
});
