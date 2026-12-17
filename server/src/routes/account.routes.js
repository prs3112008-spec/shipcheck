import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { createSlidingWindowLimiter } from '../middleware/rateLimiter.js';
import { formatFeatureLabel, requirePlan } from '../middleware/planGuard.js';
import { ensureBillingAndAdminTables, getEffectivePlan } from '../modules/billing/planService.js';
import { sendWeeklyDigestForUser } from '../modules/drift/weeklyDigest.js';

const router = Router();

const preferencesSchema = z.object({
  weeklyDigestEnabled: z.boolean(),
});

const testDigestLimiter = createSlidingWindowLimiter({
  maxRequests: 1,
  windowMs: 5 * 60 * 1000,
  message: 'Please wait 5 minutes before sending another test weekly digest.',
});

// PATCH /api/account/preferences
router.patch('/preferences', authenticate, async (req, res, next) => {
  const parsed = preferencesSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'weeklyDigestEnabled boolean is required.' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `SELECT id, email, role, plan, plan_status, plan_expires_at, weekly_digest_enabled
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [req.user.id]
    );

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const nextEnabled = parsed.data.weeklyDigestEnabled;
    if (nextEnabled && getEffectivePlan(user) !== 'pro') {
      return res.status(402).json({
        error: `Upgrade to ShipCheck Pro to use ${formatFeatureLabel('weekly_digest')}.`,
        code: 'UPGRADE_REQUIRED',
        requiredPlan: 'pro',
        feature: 'weekly_digest',
      });
    }

    const updateRes = await pool.query(
      `UPDATE users
       SET weekly_digest_enabled = $1
       WHERE id = $2
       RETURNING weekly_digest_enabled, last_weekly_digest_at`,
      [nextEnabled, req.user.id]
    );

    return res.status(200).json({
      ok: true,
      weeklyDigestEnabled: Boolean(updateRes.rows[0]?.weekly_digest_enabled),
      lastWeeklyDigestAt: updateRes.rows[0]?.last_weekly_digest_at || null,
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
