import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDigestUnsubscribeToken,
  isEligibleForWeeklyDigest,
  renderWeeklyDigestEmail,
  verifyDigestUnsubscribeToken,
} from './weeklyDigest.js';

test('isEligibleForWeeklyDigest enforces Pro tier, opt-in, and 7-day deduplication window', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');

  assert.equal(
    isEligibleForWeeklyDigest({ plan: 'free', weekly_digest_enabled: true }, now),
    false
  );
  assert.equal(
    isEligibleForWeeklyDigest({ plan: 'pro', plan_status: 'active', weekly_digest_enabled: false }, now),
    false
  );
  assert.equal(
    isEligibleForWeeklyDigest(
      {
        plan: 'pro',
        plan_status: 'active',
        weekly_digest_enabled: true,
        last_weekly_digest_at: '2026-12-12T12:00:00.000Z', // 5 days ago
      },
      now
    ),
    false
  );
  assert.equal(
    isEligibleForWeeklyDigest(
      {
        plan: 'pro',
        plan_status: 'active',
        weekly_digest_enabled: true,
        last_weekly_digest_at: '2026-12-09T12:00:00.000Z', // 8 days ago
      },
      now
    ),
    true
  );
});

test('digest unsubscribe tokens validate round-trip and reject tampering', () => {
  const token = createDigestUnsubscribeToken({
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'builder@example.com',
  });
  const verified = verifyDigestUnsubscribeToken(token);
  assert.equal(verified?.userId, '11111111-1111-4111-8111-111111111111');
  assert.equal(verifyDigestUnsubscribeToken(`${token}x`), null);
  assert.equal(verifyDigestUnsubscribeToken('bad-token'), null);
});

test('renderWeeklyDigestEmail escapes HTML in project names and includes unsubscribe link cleanly', () => {
  const rendered = renderWeeklyDigestEmail({
    user: { full_name: 'Alice <script>alert(1)</script>', email: 'alice@example.com' },
    summary: {
      projectCount: 1,
      totalCriticalHigh: 2,
      prsOpenedThisWeek: 1,
      projects: [{ name: '<img src=x onerror=alert(1)>', score: 84, delta: 6, criticalHigh: 2 }],
      topActions: [{ severity: 'HIGH', projectName: 'WebApp', title: 'Fix CSP' }],
    },
    unsubscribeUrl: 'https://api.example.com/api/billing/digest/unsubscribe?token=abc',
  });

  assert.equal(rendered.htmlContent.includes('<img src=x'), false);
  assert.match(rendered.htmlContent, /&lt;img src=x/);
  assert.match(rendered.htmlContent, /Unsubscribe with one click/);
  assert.match(rendered.textContent, /https:\/\/api\.example\.com\/api\/billing\/digest\/unsubscribe\?token=abc/);
});
