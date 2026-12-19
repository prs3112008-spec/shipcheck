import crypto from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import {
  PLAN_LIMITS,
  ensureBillingAndAdminTables,
  getCurrentPeriodKey,
  getEffectivePlan,
  getUserUsage,
  isPermanentPro,
  verifyRazorpayWebhookSignature,
} from '../modules/billing/planService.js';
import { verifyDigestUnsubscribeToken } from '../modules/drift/weeklyDigest.js';

const router = Router();

/**
 * Resolves and updates a user's Razorpay subscription lifecycle state from webhook payloads.
 */
async function applyRazorpaySubscriptionEvent(eventType, payload) {
  const subEntity = payload?.payload?.subscription?.entity || {};
  const customerId = subEntity.customer_id ? String(subEntity.customer_id) : null;
  const subscriptionId = subEntity.id ? String(subEntity.id) : null;
  const noteUserId =
    typeof subEntity?.notes?.user_id === 'string' ? subEntity.notes.user_id.trim() : null;
  const noteEmail =
    typeof subEntity?.notes?.email === 'string'
      ? subEntity.notes.email.trim().toLowerCase()
      : null;

  let nextPlan = null;
  let nextStatus = null;
  let nextExpiresAt = null;

  const periodEndUnix = Number(subEntity.current_end || subEntity.charge_at || 0);
  if (Number.isFinite(periodEndUnix) && periodEndUnix > 0) {
    nextExpiresAt = new Date(periodEndUnix * 1000).toISOString();
  }

  if (eventType === 'subscription.activated' || eventType === 'subscription.charged') {
    nextPlan = 'pro';
    nextStatus = 'active';
    if (!nextExpiresAt) {
      nextExpiresAt = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString();
    }
  } else if (eventType === 'subscription.halted') {
    nextPlan = 'pro';
    nextStatus = 'past_due';
  } else if (eventType === 'subscription.cancelled') {
    nextPlan = 'free';
    nextStatus = 'canceled';
  } else {
    return;
  }

  let whereClause = '';
  const params = [nextPlan, nextStatus, nextExpiresAt, customerId, subscriptionId];
  if (subscriptionId) {
    whereClause = 'provider_subscription_id = $6';
    params.push(subscriptionId);
  } else if (noteUserId) {
    whereClause = 'id = $6';
    params.push(noteUserId);
  } else if (customerId) {
    whereClause = 'provider_customer_id = $6';
    params.push(customerId);
  } else if (noteEmail) {
    whereClause = 'LOWER(email) = $6';
    params.push(noteEmail);
  }

  if (!whereClause) return;

  await pool.query(
    `UPDATE users
     SET plan = $1,
         plan_status = $2,
         plan_expires_at = COALESCE($3::timestamptz, plan_expires_at),
         provider_customer_id = COALESCE($4, provider_customer_id),
         provider_subscription_id = COALESCE($5, provider_subscription_id)
     WHERE ${whereClause}`,
    params
  );
}

/**
 * Public Razorpay webhook handler mounted with express.raw({ type: 'application/json' }) before JSON parsing.
 */
export async function handleRazorpayWebhook(req, res, next) {
  const secret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return res.status(503).json({
      error: 'Billing webhook is not configured yet (missing RAZORPAY_WEBHOOK_SECRET).',
    });
  }

  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body || ''), 'utf8');
  const signature = req.headers['x-razorpay-signature'];

  if (!verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    return res.status(401).json({ error: 'Invalid webhook signature.' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON webhook body.' });
  }

  const headerEventId = String(req.headers['x-razorpay-event-id'] || '').trim();
  const eventId =
    headerEventId || crypto.createHash('sha256').update(rawBody).digest('hex');
  const eventType = String(payload?.event || 'unknown').trim();

  try {
    await ensureBillingAndAdminTables(pool);

    const insertRes = await pool.query(
      `INSERT INTO billing_events (event_id, provider, event_type, payload)
       VALUES ($1, 'razorpay', $2, $3::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId, eventType, JSON.stringify(payload)]
    );

    if (insertRes.rowCount === 0) {
      return res.status(200).json({ ok: true, duplicate: true });
    }

    await applyRazorpaySubscriptionEvent(eventType, payload);

    return res.status(200).json({ ok: true, eventId, eventType });
  } catch (err) {
    return next(err);
  }
}

// GET /api/billing/me
router.get('/me', authenticate, async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);

    const { rows } = await pool.query(
      `SELECT id, email, role, plan, plan_status, plan_expires_at, pro_expires_at,
              weekly_digest_enabled, last_weekly_digest_at, hide_promo_attribution
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [req.user.id]
    );

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const effectivePlan = getEffectivePlan(user);
    const periodKey = getCurrentPeriodKey();
    const usage = await getUserUsage(pool, user.id, periodKey);
    const effectiveExpiresAt = user.pro_expires_at ?? user.plan_expires_at ?? null;

    return res.status(200).json({
      userId: user.id,
      email: user.email,
      role: user.role,
      plan: effectivePlan,
      rawPlan: user.plan,
      planStatus: user.plan_status,
      planExpiresAt: effectiveExpiresAt,
      proExpiresAt: effectiveExpiresAt,
      isPermanentPro: isPermanentPro(user),
      weeklyDigestEnabled: Boolean(user.weekly_digest_enabled),
      lastWeeklyDigestAt: user.last_weekly_digest_at || null,
      hidePromoAttribution: Boolean(user.hide_promo_attribution),
      limits: PLAN_LIMITS[effectivePlan],
      usage: {
        scans_used: Number(usage.scans_used ?? 0),
        apk_scans_used: Number(usage.apk_scans_used ?? 0),
        blueprints_used: Number(usage.blueprints_used ?? 0),
        load_tests_used: Number(usage.load_tests_used ?? 0),
        fix_prs_used: Number(usage.fix_prs_used ?? 0),
        ask_questions_used: Number(usage.ask_questions_used ?? 0),
      },
      periodKey,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/billing/digest/unsubscribe
router.get('/digest/unsubscribe', async (req, res, next) => {
  const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  const verified = verifyDigestUnsubscribeToken(token);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!verified) {
    return res.status(400).send(`<!doctype html>
<html>
  <head><title>ShipCheck Unsubscribe</title></head>
  <body style="font-family:system-ui,sans-serif;background:#09090b;color:#f4f4f5;padding:40px;max-width:520px;margin:auto;">
    <h1 style="font-size:20px;">Invalid or Expired Unsubscribe Link</h1>
    <p style="color:#a1a1aa;font-size:14px;">We could not verify this weekly digest unsubscribe token. You can toggle digest preferences anytime inside Account Settings.</p>
  </body>
</html>`);
  }

  try {
    await ensureBillingAndAdminTables(pool);
    await pool.query(`UPDATE users SET weekly_digest_enabled = FALSE WHERE id = $1`, [
      verified.userId,
    ]);

    return res.status(200).send(`<!doctype html>
<html>
  <head><title>Unsubscribed · ShipCheck</title></head>
  <body style="font-family:system-ui,sans-serif;background:#09090b;color:#f4f4f5;padding:40px;max-width:520px;margin:auto;">
    <h1 style="font-size:20px;color:#34d399;">Unsubscribed from Weekly Digests</h1>
    <p style="color:#d4d4d8;font-size:14px;">Weekly ShipCheck Brevo readiness digests have been disabled for your account. You can re-enable them anytime in Account Settings.</p>
  </body>
</html>`);
  } catch (err) {
    return next(err);
  }
});

export default router;
