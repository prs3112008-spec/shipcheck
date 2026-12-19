import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { createSlidingWindowLimiter } from '../middleware/rateLimiter.js';
import { formatFeatureLabel, requirePlan } from '../middleware/planGuard.js';
import {
  ensureBillingAndAdminTables,
  getEffectivePlan,
  isPermanentPro,
} from '../modules/billing/planService.js';
import { sendWeeklyDigestForUser } from '../modules/drift/weeklyDigest.js';
import { sendAdminNewProRequestEmail } from '../modules/notifications/emailNotifier.js';
import {
  ensureUserReferralCode,
  getAppSettings,
  maskEmail,
  redeemBetaInviteCode,
} from '../modules/growth/growthService.js';

const router = Router();

const preferencesSchema = z
  .object({
    weeklyDigestEnabled: z.boolean().optional(),
    hidePromoAttribution: z.boolean().optional(),
  })
  .refine(
    (data) =>
      typeof data.weeklyDigestEnabled === 'boolean' ||
      typeof data.hidePromoAttribution === 'boolean',
    {
      message: 'Provide weeklyDigestEnabled or hidePromoAttribution boolean.',
    }
  );

const testDigestLimiter = createSlidingWindowLimiter({
  maxRequests: 1,
  windowMs: 5 * 60 * 1000,
  message: 'Please wait 5 minutes before sending another test weekly digest.',
});

const redeemCodeLimiter = createSlidingWindowLimiter({
  maxRequests: 10,
  windowMs: 15 * 60 * 1000,
  message: 'Too many invite code attempts. Please wait a few minutes.',
});

const requestProLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many Pro access requests. Please wait before trying again.',
});

const proRequestSchema = z
  .object({
    reason_category: z.enum([
      'beta_tester',
      'recruiter_review',
      'open_source',
      'commercial_inquiry',
    ]),
    message: z.string().trim().max(1000).optional(),
  })
  .strict();

const redeemCodeSchema = z
  .object({
    code: z.string().trim().min(2, 'Invite code is required').max(64),
  })
  .strict();

// PATCH /api/account/preferences
router.patch('/preferences', authenticate, async (req, res, next) => {
  const parsed = preferencesSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Provide weeklyDigestEnabled or hidePromoAttribution boolean.',
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `SELECT id, email, role, plan, plan_status, plan_expires_at,
              weekly_digest_enabled, hide_promo_attribution
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [req.user.id]
    );

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const effectivePlan = getEffectivePlan(user);
    const nextDigest =
      typeof parsed.data.weeklyDigestEnabled === 'boolean'
        ? parsed.data.weeklyDigestEnabled
        : Boolean(user.weekly_digest_enabled);
    const nextHidePromo =
      typeof parsed.data.hidePromoAttribution === 'boolean'
        ? parsed.data.hidePromoAttribution
        : Boolean(user.hide_promo_attribution);

    if (parsed.data.weeklyDigestEnabled === true && effectivePlan !== 'pro') {
      return res.status(402).json({
        error: `Upgrade to ShipCheck Pro to use ${formatFeatureLabel('weekly_digest')}.`,
        code: 'UPGRADE_REQUIRED',
        requiredPlan: 'pro',
        feature: 'weekly_digest',
      });
    }

    if (parsed.data.hidePromoAttribution === true && effectivePlan !== 'pro') {
      return res.status(402).json({
        error: `Upgrade to ShipCheck Pro to use ${formatFeatureLabel('custom_branding')}.`,
        code: 'UPGRADE_REQUIRED',
        requiredPlan: 'pro',
        feature: 'custom_branding',
      });
    }

    const updateRes = await pool.query(
      `UPDATE users
       SET weekly_digest_enabled = $1,
           hide_promo_attribution = $2
       WHERE id = $3
       RETURNING weekly_digest_enabled, last_weekly_digest_at, hide_promo_attribution`,
      [nextDigest, nextHidePromo, req.user.id]
    );

    return res.status(200).json({
      ok: true,
      weeklyDigestEnabled: Boolean(updateRes.rows[0]?.weekly_digest_enabled),
      lastWeeklyDigestAt: updateRes.rows[0]?.last_weekly_digest_at || null,
      hidePromoAttribution: Boolean(updateRes.rows[0]?.hide_promo_attribution),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/account/weekly-digest/test
router.post(
  '/weekly-digest/test',
  authenticate,
  requirePlan('pro', 'weekly_digest'),
  testDigestLimiter,
  async (req, res, next) => {
    try {
      await ensureBillingAndAdminTables(pool);
      const { rows } = await pool.query(
        `SELECT id, email, full_name, role, plan, plan_status, plan_expires_at,
                weekly_digest_enabled, last_weekly_digest_at
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [req.user.id]
      );

      const user = rows[0];
      if (!user) {
        return res.status(404).json({ error: 'User account not found.' });
      }

      const result = await sendWeeklyDigestForUser(pool, user, { isTest: true });
      return res.status(200).json({
        ok: true,
        delivered: Boolean(result.sent),
        message: `Test weekly digest delivered to ${user.email}.`,
      });
    } catch (err) {
      if (err?.statusCode) {
        return res.status(err.statusCode).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
        });
      }
      if (err?.code === '42703' || err?.code === '42P01') {
        return res.status(503).json({
          error: 'Digest summary database schema is out of sync; please retry after migration.',
          code: 'SCHEMA_MISMATCH',
        });
      }
      return next(err);
    }
  }
);

// GET /api/account/growth
router.get('/growth', authenticate, async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);

    const referralCode = await ensureUserReferralCode(pool, req.user.id);
    const [userRes, settings, referralsRes, pendingReqRes, rewardsRes] = await Promise.all([
      pool.query(
        `SELECT id, email, role, plan, plan_status, plan_expires_at, pro_expires_at, referral_code
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [req.user.id]
      ),
      getAppSettings(pool),
      pool.query(
        `SELECT r.id, r.status, r.flag_reason, r.qualified_at, r.rewarded_at, r.created_at,
                u.email AS referee_email
         FROM referrals r
         JOIN users u ON u.id = r.referee_id
         WHERE r.referrer_id = $1
         ORDER BY r.created_at DESC
         LIMIT 50`,
        [req.user.id]
      ),
      pool.query(
        `SELECT id, reason_category, status, admin_note, resolved_at, created_at
         FROM pro_access_requests
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user.id]
      ),
      pool.query(
        `SELECT COALESCE(SUM(c.duration_days), 0)::int AS code_days
         FROM beta_code_redemptions bcr
         JOIN beta_invite_codes c ON c.id = bcr.code_id
         WHERE bcr.user_id = $1`,
        [req.user.id]
      ),
    ]);

    const userRow = userRes.rows[0];
    if (!userRow) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const referralRows = referralsRes.rows || [];
    const counts = {
      pending: 0,
      qualified: 0,
      flagged: 0,
      revoked: 0,
      unrewarded_qualified: 0,
      rewarded_batches: 0,
    };
    let rewardedRows = 0;

    const list = referralRows.map((row) => {
      if (row.status in counts) counts[row.status] += 1;
      if (row.status === 'qualified' && !row.rewarded_at) counts.unrewarded_qualified += 1;
      if (row.rewarded_at) rewardedRows += 1;
      return {
        id: row.id,
        referee_email: maskEmail(row.referee_email),
        status: row.status,
        flag_reason: row.flag_reason || null,
        qualified_at: row.qualified_at,
        rewarded_at: row.rewarded_at,
        created_at: row.created_at,
      };
    });

    const requiredCount = Math.max(1, Number(settings.referral_required_count || 3));
    const earnedReferralDays =
      Math.floor(rewardedRows / requiredCount) * Number(settings.referral_reward_days || 30);
    const earnedCodeDays = Number(rewardsRes.rows[0]?.code_days || 0);

    const clientBase = String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');

    return res.status(200).json({
      referral_code: referralCode,
      referral_url: `${clientBase}/?ref=${encodeURIComponent(referralCode)}`,
      settings,
      summary: {
        ...counts,
        total_earned_referral_days: earnedReferralDays,
        total_earned_code_days: earnedCodeDays,
        total_earned_days: earnedReferralDays + earnedCodeDays,
      },
      referrals: list,
      effective_plan: getEffectivePlan(userRow),
      pro_expires_at: userRow.pro_expires_at ?? userRow.plan_expires_at ?? null,
      is_permanent_pro: isPermanentPro(userRow),
      latest_pro_request: pendingReqRes.rows[0] || null,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/account/redeem-code
router.post('/redeem-code', authenticate, redeemCodeLimiter, async (req, res, next) => {
  const parsed = redeemCodeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Valid invite code is required.',
    });
  }

  try {
    const result = await redeemBetaInviteCode({
      pool,
      userId: req.user.id,
      code: parsed.data.code,
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

// POST /api/account/request-pro
router.post('/request-pro', authenticate, requestProLimiter, async (req, res, next) => {
  const parsed = proRequestSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Please select a valid request category.',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);

    const existingPending = await pool.query(
      `SELECT id
       FROM pro_access_requests
       WHERE user_id = $1 AND status = 'pending'
       LIMIT 1`,
      [req.user.id]
    );
    if (existingPending.rows[0]) {
      return res.status(409).json({
        error: 'You already have a pending Pro access request under review.',
      });
    }

    const userRes = await pool.query('SELECT email FROM users WHERE id = $1 LIMIT 1', [
      req.user.id,
    ]);
    const email = userRes.rows[0]?.email || req.user.email || '';

    const { rows } = await pool.query(
      `INSERT INTO pro_access_requests (user_id, email, reason_category, message)
       VALUES ($1, $2, $3, $4)
       RETURNING id, reason_category, message, status, created_at`,
      [
        req.user.id,
        email,
        parsed.data.reason_category,
        parsed.data.message ? parsed.data.message.trim() : null,
      ]
    );

    void sendAdminNewProRequestEmail({
      requesterEmail: email,
      category: parsed.data.reason_category,
      message: parsed.data.message ? parsed.data.message.trim() : '',
      requestId: rows[0]?.id || '',
    });

    return res.status(201).json({
      ok: true,
      request: rows[0],
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
