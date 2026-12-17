import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWeeklyDigestSummary,
  createDigestUnsubscribeToken,
  isEligibleForWeeklyDigest,
  renderWeeklyDigestEmail,
  sendWeeklyDigestForUser,
  verifyDigestUnsubscribeToken,
} from './weeklyDigest.js';
import { sendBrevoEmail } from '../notifications/emailNotifier.js';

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

test('buildWeeklyDigestSummary queries only valid projects.created_at column and degrades cleanly when Brevo key is missing', async () => {
  const seenSql = [];
  const mockPool = {
    async query(sql) {
      const sqlStr = String(sql);
      seenSql.push(sqlStr);
      if (/from projects/i.test(sqlStr)) {
        if (/updated_at/i.test(sqlStr)) {
          const err = new Error('column "updated_at" does not exist');
          err.code = '42703';
          throw err;
        }
        return {
          rows: [
            {
              id: 'proj-1',
              name: 'CloudPulse API',
              live_url: 'https://cloudpulse-api.vercel.app',
              repo_url: 'https://github.com/acme/cloudpulse-api',
              created_at: '2026-12-10T00:00:00.000Z',
            },
          ],
        };
      }
      if (/from scan_runs/i.test(sqlStr)) {
        return {
          rows: [
            {
              id: 'scan-1',
              project_id: 'proj-1',
              project_name: 'CloudPulse API',
              overall_score: 91,
              verdict: 'ready_to_ship',
              report_json: { counts: { critical: 0, high: 0 }, findings: [] },
              created_at: '2026-12-16T00:00:00.000Z',
            },
          ],
        };
      }
      return { rows: [{ prs_this_week: 2 }] };
    },
  };

  const summary = await buildWeeklyDigestSummary(mockPool, 'user-1');
  assert.equal(summary.projectCount, 1);
  assert.equal(summary.prsOpenedThisWeek, 2);
  assert.equal(
    seenSql.some((q) => /updated_at/i.test(q)),
    false
  );

  const prevBrevo = process.env.BREVO_API_KEY;
  delete process.env.BREVO_API_KEY;
  try {
    await assert.rejects(
      () =>
        sendWeeklyDigestForUser(
          mockPool,
          { id: 'user-1', email: 'builder@example.com' },
          { sendEmailFn: sendBrevoEmail, isTest: true }
        ),
      (err) => err?.statusCode === 503 && err?.code === 'EMAIL_NOT_CONFIGURED'
    );
  } finally {
    if (prevBrevo !== undefined) process.env.BREVO_API_KEY = prevBrevo;
  }
});
