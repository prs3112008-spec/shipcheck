import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  PLAN_LIMITS,
  getCurrentPeriodKey,
  getEffectivePlan,
  isPlanActive,
  verifyRazorpayWebhookSignature,
} from './planService.js';
import { formatFeatureLabel, requireAdmin, requirePlan } from '../../middleware/planGuard.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createMockPoolForUser(userRow) {
  return {
    async query(sql) {
      const normalized = String(sql).toLowerCase();
      if (normalized.includes('from users')) {
        return { rows: userRow ? [userRow] : [] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

test('getCurrentPeriodKey formats UTC YYYY-MM regardless of local timezone offset', () => {
  assert.equal(getCurrentPeriodKey(new Date('2026-12-01T00:05:00.000Z')), '2026-12');
  assert.equal(getCurrentPeriodKey(new Date('2026-01-31T23:59:59.000Z')), '2026-01');
});

test('isPlanActive and getEffectivePlan handle active, expired, canceled, and 3-day past_due grace', () => {
  const now = new Date('2026-12-17T10:00:00.000Z');

  assert.equal(isPlanActive({ plan: 'free', plan_status: 'active' }, now), false);
  assert.equal(getEffectivePlan({ plan: 'free', plan_status: 'active' }, now), 'free');

  assert.equal(
    isPlanActive({ plan: 'pro', plan_status: 'active', plan_expires_at: null }, now),
    true
  );
  assert.equal(
    isPlanActive(
      { plan: 'pro', plan_status: 'trialing', plan_expires_at: '2026-12-20T00:00:00.000Z' },
      now
    ),
    true
  );
  assert.equal(
    getEffectivePlan(
      { plan: 'pro', plan_status: 'active', plan_expires_at: '2026-12-10T00:00:00.000Z' },
      now
    ),
    'free'
  );
  assert.equal(
    getEffectivePlan(
      { plan: 'pro', plan_status: 'canceled', plan_expires_at: '2026-12-30T00:00:00.000Z' },
      now
    ),
    'free'
  );

  // Within 3-day grace window after expiry (2 days elapsed -> still active)
  assert.equal(
    getEffectivePlan(
      { plan: 'pro', plan_status: 'past_due', plan_expires_at: '2026-12-15T12:00:00.000Z' },
      now
    ),
    'pro'
  );

  // Beyond 3-day grace window (4 days elapsed -> downgraded to free)
  assert.equal(
    getEffectivePlan(
      { plan: 'pro', plan_status: 'past_due', plan_expires_at: '2026-12-13T09:00:00.000Z' },
      now
    ),
    'free'
  );

  assert.equal(PLAN_LIMITS.free.scansPerMonth, 15);
  assert.equal(PLAN_LIMITS.pro.scansPerMonth, 200);
  assert.equal(PLAN_LIMITS.free.fixPrsPerMonth, 3);
  assert.equal(PLAN_LIMITS.pro.fixPrsPerMonth, 50);
  assert.equal(PLAN_LIMITS.free.consolidatedFixPr, false);
  assert.equal(PLAN_LIMITS.pro.consolidatedFixPr, true);
  assert.equal(PLAN_LIMITS.free.activeSurfaceProbe, false);
  assert.equal(PLAN_LIMITS.pro.activeSurfaceProbe, true);
  assert.equal(PLAN_LIMITS.free.reachabilityVerify, false);
  assert.equal(PLAN_LIMITS.pro.reachabilityVerify, true);
  assert.equal(PLAN_LIMITS.free.sbomExport, false);
  assert.equal(PLAN_LIMITS.pro.sbomExport, true);
  assert.equal(PLAN_LIMITS.free.weeklyDigest, false);
  assert.equal(PLAN_LIMITS.pro.weeklyDigest, true);
  assert.equal(PLAN_LIMITS.free.askQuestionsPerMonth, 5);
  assert.equal(PLAN_LIMITS.pro.askQuestionsPerMonth, 50);
});

test('verifyRazorpayWebhookSignature validates HMAC-SHA256 safely and rejects tampered payloads', () => {
  const secret = 'rzp_webhook_secret_test';
  const rawBody = Buffer.from(JSON.stringify({ event: 'subscription.activated' }), 'utf8');
  const validSignature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  assert.equal(verifyRazorpayWebhookSignature(rawBody, validSignature, secret), true);
  assert.equal(
    verifyRazorpayWebhookSignature(Buffer.from('{"event":"tampered"}'), validSignature, secret),
    false
  );
  assert.equal(verifyRazorpayWebhookSignature(rawBody, validSignature, 'wrong-secret'), false);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, '', secret), false);
  assert.equal(verifyRazorpayWebhookSignature(rawBody, 'not-hex', secret), false);
});

test('requirePlan enforces 402 UPGRADE_REQUIRED for Free users and permits Pro users', async () => {
  const freePool = createMockPoolForUser({
    id: 'user-1',
    email: 'free@example.com',
    role: 'user',
    plan: 'free',
    plan_status: 'active',
    plan_expires_at: null,
  });

  const guard = requirePlan('pro', 'load_testing', { pool: freePool });
  const reqFree = { user: { id: 'user-1' } };
  const resFree = createMockRes();
  let nextCalledFree = false;
  await guard(reqFree, resFree, () => {
    nextCalledFree = true;
  });

  assert.equal(nextCalledFree, false);
  assert.equal(resFree.statusCode, 402);
  assert.equal(resFree.body.code, 'UPGRADE_REQUIRED');
  assert.equal(resFree.body.requiredPlan, 'pro');
  assert.equal(resFree.body.feature, 'load_testing');
  assert.match(resFree.body.error, /Bounded Load Testing/);
  assert.equal(/load_testing/.test(resFree.body.error), false);
  assert.equal(formatFeatureLabel('drift_monitoring'), 'Scheduled Post-Launch Drift Monitoring');
  assert.equal(formatFeatureLabel('private_repos'), 'Private GitHub Repository Audits');
  assert.equal(formatFeatureLabel('sarif_export'), 'SARIF 2.1.0 Export');
  assert.equal(formatFeatureLabel('consolidated_fix_pr'), 'Consolidated GitHub Fix PRs');
  assert.equal(formatFeatureLabel('fix_prs'), 'Monthly GitHub Fix PRs');
  assert.equal(formatFeatureLabel('active_surface_probe'), 'Active Attack-Surface Prober');
  assert.equal(formatFeatureLabel('reachability_verify'), 'AI Reachability Verifier');
  assert.equal(formatFeatureLabel('ask_shipcheck'), 'Ask ShipCheck AI Assistant');
  assert.equal(formatFeatureLabel('sbom_export'), 'CycloneDX 1.5 SBOM Export');
  assert.equal(formatFeatureLabel('weekly_digest'), 'Weekly Brevo Readiness Digest');

  const proPool = createMockPoolForUser({
    id: 'user-2',
    email: 'pro@example.com',
    role: 'user',
    plan: 'pro',
    plan_status: 'active',
    plan_expires_at: null,
  });
  const proGuard = requirePlan('pro', 'load_testing', { pool: proPool });
  const reqPro = { user: { id: 'user-2' } };
  const resPro = createMockRes();
  let nextCalledPro = false;
  await proGuard(reqPro, resPro, () => {
    nextCalledPro = true;
  });

  assert.equal(nextCalledPro, true);
  assert.equal(reqPro.userPlan.effectivePlan, 'pro');
});

test('requireAdmin returns 403 for standard users and permits role === admin', async () => {
  const userPool = createMockPoolForUser({
    id: 'user-1',
    email: 'builder@example.com',
    role: 'user',
    plan: 'pro',
    plan_status: 'active',
  });
  const adminMiddlewareUser = requireAdmin({ pool: userPool });
  const resForbidden = createMockRes();
  let calledUser = false;
  await adminMiddlewareUser({ user: { id: 'user-1' } }, resForbidden, () => {
    calledUser = true;
  });

  assert.equal(calledUser, false);
  assert.equal(resForbidden.statusCode, 403);

  const adminPool = createMockPoolForUser({
    id: 'admin-1',
    email: 'admin@example.com',
    role: 'admin',
    plan: 'free',
    plan_status: 'active',
  });
  const adminMiddlewareOk = requireAdmin({ pool: adminPool });
  const reqAdmin = { user: { id: 'admin-1' } };
  const resOk = createMockRes();
  let calledAdmin = false;
  await adminMiddlewareOk(reqAdmin, resOk, () => {
    calledAdmin = true;
  });

  assert.equal(calledAdmin, true);
  assert.equal(reqAdmin.adminUser.role, 'admin');
});

test('requirePlan enforces consolidated_fix_pr 402 UPGRADE_REQUIRED for Free users and allows Pro users', async () => {
  const freePool = createMockPoolForUser({
    id: 'user-free',
    email: 'free@example.com',
    role: 'user',
    plan: 'free',
    plan_status: 'active',
  });
  const consolidatedGuard = requirePlan('pro', 'consolidated_fix_pr', { pool: freePool });
  const resBlocked = createMockRes();
  let blockedNext = false;
  await consolidatedGuard({ user: { id: 'user-free' } }, resBlocked, () => {
    blockedNext = true;
  });

  assert.equal(blockedNext, false);
  assert.equal(resBlocked.statusCode, 402);
  assert.equal(resBlocked.body.code, 'UPGRADE_REQUIRED');
  assert.equal(resBlocked.body.feature, 'consolidated_fix_pr');
  assert.match(resBlocked.body.error, /Consolidated GitHub Fix PRs/);

  const proPool = createMockPoolForUser({
    id: 'user-pro',
    email: 'pro@example.com',
    role: 'user',
    plan: 'pro',
    plan_status: 'active',
  });
  const proGuard = requirePlan('pro', 'consolidated_fix_pr', { pool: proPool });
  const resAllowed = createMockRes();
  let allowedNext = false;
  await proGuard({ user: { id: 'user-pro' } }, resAllowed, () => {
    allowedNext = true;
  });

  assert.equal(allowedNext, true);
});
