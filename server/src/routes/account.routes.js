import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { createSlidingWindowLimiter } from '../middleware/rateLimiter.js';
import { formatFeatureLabel, requirePlan } from '../middleware/planGuard.js';
import { ensureBillingAndAdminTables, getEffectivePlan } from '../modules/billing/planService.js';
import { sendWeeklyDigestForUser } from '../modules/drift/weeklyDigest.js';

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

export default router;
