import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createSlidingWindowLimiter } from '../../middleware/rateLimiter.js';
import {
  createContactHandler,
  sendContactEmail,
  validateContactSubmission,
} from '../notifications/emailNotifier.js';
import {
  buildWorkspaceGroupSummary,
  deriveTargetAssetType,
  normalizeWorkspaceGroup,
} from '../projects/workspaceGroup.js';

function createContactTestApp({ maxRequests = 5, sendContactEmailFn } = {}) {
  const app = express();
  app.use(express.json());
  const limiter = createSlidingWindowLimiter({
    maxRequests,
    windowMs: 15 * 60 * 1000,
    message: 'Too many contact submissions. Please wait 15 minutes before sending another message.',
  });
  app.post('/api/public/contact', limiter, createContactHandler({ sendContactEmailFn }));
  return app;
}

test('validateContactSubmission strips HTML tags and enforces length and email bounds', () => {
  const shortMsg = validateContactSubmission({
    name: 'Alex',
    email: 'alex@example.com',
    topic: 'Bug Report',
    message: 'Too short',
  });
  assert.equal(shortMsg.valid, false);
  assert.match(shortMsg.error, /10 characters/i);

  const badEmail = validateContactSubmission({
    name: 'Alex',
    email: 'not-an-email',
    topic: 'General Support',
    message: 'Valid length message body for testing.',
  });
  assert.equal(badEmail.valid, false);

  const sanitized = validateContactSubmission({
    name: '<b>Alex</b> <script>alert(1)</script> Rivera',
    email: '  ALEX@Example.com ',
    topic: '<i>Security Disclosure</i>',
    message: '<p>Hello team, please check <strong>this endpoint</strong> carefully.</p>',
  });
  assert.equal(sanitized.valid, true);
  assert.equal(sanitized.data.name, 'Alex alert(1) Rivera');
  assert.equal(sanitized.data.email, 'alex@example.com');
  assert.equal(sanitized.data.topic, 'Security Disclosure');
  assert.equal(sanitized.data.message, 'Hello team, please check this endpoint carefully.');
});

test('POST /api/public/contact delivers formatted email with replyTo and rate-limits at 5 requests per IP', async () => {
  const prevSupport = process.env.SUPPORT_EMAIL;
  process.env.SUPPORT_EMAIL = 'support@shipcheck.test';
  const deliveredPayloads = [];
  const app = createContactTestApp({
    maxRequests: 5,
    sendContactEmailFn: async (submission) =>
      sendContactEmail(submission, {
        sendEmailFn: async (payload) => {
          deliveredPayloads.push(payload);
          return true;
        },
      }),
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${baseUrl}/api/public/contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `Builder ${i}`,
          email: `builder${i}@example.com`,
          topic: 'Bug Report',
          message: `Reproducible contact delivery test message #${i}.`,
        }),
      });
      const json = await res.json();
      assert.equal(res.status, 200);
      assert.equal(json.ok, true);
      assert.equal(json.delivered, true);
      assert.equal(json.message, 'Message sent to the ShipCheck maintainer.');
    }

    assert.equal(deliveredPayloads.length, 5);
    assert.equal(deliveredPayloads[0].replyTo, 'builder0@example.com');
    assert.equal(deliveredPayloads[0].toEmail, 'support@shipcheck.test');

    const limitedRes = await fetch(`${baseUrl}/api/public/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Builder 6',
        email: 'builder6@example.com',
        topic: 'Bug Report',
        message: 'Sixth submission within window should be rejected cleanly.',
      }),
    });
    const limitedJson = await limitedRes.json();
    assert.equal(limitedRes.status, 429);
    assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);
    assert.match(limitedJson.error, /Too many contact submissions/i);
  } finally {
    if (prevSupport === undefined) {
      delete process.env.SUPPORT_EMAIL;
    } else {
      process.env.SUPPORT_EMAIL = prevSupport;
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('workspaceGroup helpers normalize slugs, infer asset types, and aggregate combined readiness scores', () => {
  assert.equal(normalizeWorkspaceGroup('  Secure Voting System  '), 'secure-voting-system');
  assert.equal(normalizeWorkspaceGroup('<b>local-dukaan-finder</b>'), 'local-dukaan-finder');
  assert.equal(normalizeWorkspaceGroup('   '), null);
  assert.equal(normalizeWorkspaceGroup('a'.repeat(120)).length, 80);

  const projects = [
    {
      id: 'proj-web',
      name: 'Voting Portal Frontend',
      live_url: 'https://voting.vercel.app',
      repo_url: 'https://github.com/acme/voting-web',
      workspaceGroup: 'secure-voting-system',
      is_verified: true,
    },
    {
      id: 'proj-api',
      name: 'Voting API Service',
      live_url: 'https://voting-api.onrender.com',
      repo_url: null,
      workspaceGroup: 'secure-voting-system',
      is_verified: false,
    },
    {
      id: 'proj-apk',
      name: 'Voting Companion Android APK',
      live_url: null,
      repo_url: 'https://github.com/acme/voting-android',
      workspaceGroup: 'secure-voting-system',
      is_verified: false,
    },
    {
      id: 'proj-other',
      name: 'Unrelated App',
      live_url: 'https://other.vercel.app',
      workspaceGroup: 'other-group',
    },
  ];

  assert.equal(deriveTargetAssetType(projects[0]), 'Web');
  assert.equal(deriveTargetAssetType(projects[1]), 'API');
  assert.equal(deriveTargetAssetType(projects[2]), 'APK');

  const scans = [
    { id: 'scan-web-latest', project_id: 'proj-web', overall_score: 96 },
    { id: 'scan-api-latest', project_id: 'proj-api', overall_score: 88 },
  ];

  const summary = buildWorkspaceGroupSummary({
    projects,
    selectedProject: projects[0],
    scans,
  });

  assert.ok(summary);
  assert.equal(summary.groupKey, 'secure-voting-system');
  assert.equal(summary.targetCount, 3);
  assert.equal(summary.scoredTargetCount, 2);
  assert.equal(summary.combinedScore, 92);
  assert.deepEqual(
    summary.targets.map((t) => ({ id: t.id, assetType: t.assetType, score: t.score })),
    [
      { id: 'proj-web', assetType: 'Web', score: 96 },
      { id: 'proj-api', assetType: 'API', score: 88 },
      { id: 'proj-apk', assetType: 'APK', score: null },
    ]
  );

  // Single-target groups should return null so UI stays clean for standalone projects
  assert.equal(
    buildWorkspaceGroupSummary({ projects, selectedProject: projects[3], scans }),
    null
  );
});
