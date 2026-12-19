import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate, isUserSuspended } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/planGuard.js';
import {
  ensureBillingAndAdminTables,
  getCurrentPeriodKey,
  getEffectivePlan,
  grantTimedPro,
  isPermanentPro,
  recordAdminAuditLog,
  resetUserUsage,
} from '../modules/billing/planService.js';
import { getAppSettings, approveReferralById } from '../modules/growth/growthService.js';
import { sendPasswordResetEmail } from '../modules/notifications/emailNotifier.js';

const router = Router();
const uuidParamSchema = z.string().uuid('Invalid ID format');

const legacyOrExtendedPlanSchema = z.object({
  plan: z.enum(['free', 'pro']).optional(),
  mode: z.enum(['timed', 'permanent', 'free']).optional(),
  planStatus: z.enum(['active', 'trialing', 'past_due', 'canceled']).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  days: z.coerce.number().int().min(1).max(730).optional(),
  permanent: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
});

const postPlanSchema = z
  .object({
    mode: z.enum(['timed', 'permanent', 'free']),
    days: z.coerce.number().int().min(1).max(730).optional(),
    reason: z.string().trim().min(3, 'Reason must be at least 3 characters').max(500),
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'timed' && !data.days) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['days'],
        message: 'Number of days is required for timed Pro grants.',
      });
    }
  });

const suspendSchema = z.object({
  reason: z.string().trim().min(3, 'Suspension reason is required (min 3 chars)').max(500),
  suspended_until: z.string().datetime().nullable().optional(),
});

const optionalReasonSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const hardDeleteSchema = z.object({
  confirm: z.literal('DELETE', {
    errorMap: () => ({ message: 'Type DELETE to confirm permanent account deletion.' }),
  }),
  reason: z.string().trim().max(500).optional(),
});

const createBetaCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, 'Code must be at least 3 characters')
    .max(40, 'Code must be 40 characters or fewer')
    .transform((v) => v.toUpperCase())
    .refine((v) => /^[A-Z0-9_-]+$/.test(v), 'Code may only contain letters, numbers, - and _'),
  duration_days: z.coerce.number().int().min(1).max(365).default(30),
  max_uses: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(1).max(100000).nullable()
  ),
  expires_at: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.string().datetime().nullable()
  ),
  note: z.string().trim().max(300).optional(),
});

const patchBetaCodeSchema = z.object({
  is_active: z.boolean().optional(),
  max_uses: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce.number().int().min(1).max(100000).nullable().optional()
  ),
  expires_at: z.preprocess(
    (v) => (v === '' ? null : v),
    z.string().datetime().nullable().optional()
  ),
  note: z.string().trim().max(300).nullable().optional(),
});

const resolveProRequestSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  days: z.coerce.number().int().min(1).max(365).optional().default(30),
  admin_note: z.string().trim().max(500).optional(),
});

const updateSettingsSchema = z.object({
  referral_required_count: z.coerce.number().int().min(1).max(50).optional(),
  referral_reward_days: z.coerce.number().int().min(1).max(365).optional(),
  referral_referee_trial_days: z.coerce.number().int().min(0).max(90).optional(),
  referral_max_stacked_days: z.coerce.number().int().min(7).max(730).optional(),
});

function formatAdminUserRow(row) {
  const effectivePlan = getEffectivePlan(row);
  const permanentPro = isPermanentPro(row);
  const suspended = isUserSuspended(row);
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    authProvider: row.auth_provider || 'local',
    hasPassword: Boolean(row.has_password),
    plan: row.plan,
    effectivePlan,
    isPermanentPro: permanentPro,
    planStatus: row.plan_status,
    planExpiresAt: row.pro_expires_at ?? row.plan_expires_at ?? null,
    proExpiresAt: row.pro_expires_at ?? row.plan_expires_at ?? null,
    referralCode: row.referral_code || null,
    suspendedAt: row.suspended_at || null,
    suspendedUntil: row.suspended_until || null,
    suspendedReason: row.suspended_reason || null,
    isSuspended: suspended,
    deletedAt: row.deleted_at || null,
    tokenVersion: Number(row.token_version ?? 1),
    createdAt: row.created_at,
    lastActivityAt: row.last_activity_at || row.created_at,
    projectCount: Number(row.project_count ?? 0),
    scanCount: Number(row.scan_count ?? 0),
    usage: {
      scans_used: Number(row.scans_used ?? 0),
      apk_scans_used: Number(row.apk_scans_used ?? 0),
      blueprints_used: Number(row.blueprints_used ?? 0),
      load_tests_used: Number(row.load_tests_used ?? 0),
      fix_prs_used: Number(row.fix_prs_used ?? 0),
    },
  };
}

async function assertNotSelfOrLastAdmin(db, targetUserId, adminUserId, actionVerb) {
  if (String(targetUserId) === String(adminUserId)) {
    const err = new Error(`You cannot ${actionVerb} your own admin account.`);
    err.statusCode = 400;
    throw err;
  }

  const targetRes = await db.query(
    `SELECT id, email, full_name, role, deleted_at, password_hash
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [targetUserId]
  );
  const target = targetRes.rows[0];
  if (!target) {
    const err = new Error('User not found.');
    err.statusCode = 404;
    throw err;
  }

  if (target.role === 'admin') {
    const countRes = await db.query(
      `SELECT COUNT(*)::int AS active_admins
       FROM users
       WHERE role = 'admin'
         AND deleted_at IS NULL
         AND (suspended_at IS NULL OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))`
    );
    if (Number(countRes.rows[0]?.active_admins ?? 0) <= 1) {
      const err = new Error(`Cannot ${actionVerb} the last active admin account.`);
      err.statusCode = 400;
      throw err;
    }
  }

  return target;
}

router.use(authenticate, requireAdmin());

// GET /api/admin/overview
router.get('/overview', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const periodKey = getCurrentPeriodKey();

    const [usersRes, usageRes, abuseRes, growthRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS total_users,
          COUNT(*) FILTER (WHERE role = 'admin' AND deleted_at IS NULL)::int AS admin_count,
          COUNT(*) FILTER (
            WHERE deleted_at IS NULL
              AND plan = 'pro'
              AND plan_status IN ('active', 'trialing')
              AND (COALESCE(pro_expires_at, plan_expires_at) IS NULL OR COALESCE(pro_expires_at, plan_expires_at) > NOW())
          )::int AS pro_users,
          COUNT(*) FILTER (
            WHERE deleted_at IS NULL
              AND suspended_at IS NOT NULL
              AND (suspended_until IS NULL OR suspended_until > NOW())
          )::int AS suspended_users
        FROM users
      `),
      pool.query(
        `SELECT
           COALESCE(SUM(scans_used), 0)::int AS scans_used,
           COALESCE(SUM(apk_scans_used), 0)::int AS apk_scans_used,
           COALESCE(SUM(blueprints_used), 0)::int AS blueprints_used,
           COALESCE(SUM(load_tests_used), 0)::int AS load_tests_used,
           COALESCE(SUM(fix_prs_used), 0)::int AS fix_prs_used
         FROM usage_counters
         WHERE period_key = $1`,
        [periodKey]
      ),
      pool.query(`
        SELECT
          COUNT(*)::int AS total_abuse_events,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS abuse_events_24h
        FROM abuse_events
      `),
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM pro_access_requests WHERE status = 'pending') AS pending_pro_requests,
          (SELECT COUNT(*)::int FROM beta_invite_codes WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW())) AS active_beta_codes,
          (SELECT COUNT(*)::int FROM referrals WHERE status = 'flagged') AS flagged_referrals
      `),
    ]);

    const uStats = usersRes.rows[0] || {};
    const gStats = growthRes.rows[0] || {};
    const totalUsers = Number(uStats.total_users ?? 0);
    const proUsers = Number(uStats.pro_users ?? 0);
    const mem = process.memoryUsage();

    return res.status(200).json({
      periodKey,
      users: {
        total: totalUsers,
        pro: proUsers,
        free: Math.max(0, totalUsers - proUsers),
        admins: Number(uStats.admin_count ?? 0),
        suspended: Number(uStats.suspended_users ?? 0),
      },
      growth: {
        pendingProRequests: Number(gStats.pending_pro_requests ?? 0),
        activeBetaCodes: Number(gStats.active_beta_codes ?? 0),
        flaggedReferrals: Number(gStats.flagged_referrals ?? 0),
      },
      monthlyUsage: {
        scans: Number(usageRes.rows[0]?.scans_used ?? 0),
        apkScans: Number(usageRes.rows[0]?.apk_scans_used ?? 0),
        blueprints: Number(usageRes.rows[0]?.blueprints_used ?? 0),
        loadTests: Number(usageRes.rows[0]?.load_tests_used ?? 0),
        fixPrs: Number(usageRes.rows[0]?.fix_prs_used ?? 0),
      },
      abuse: {
        total: Number(abuseRes.rows[0]?.total_abuse_events ?? 0),
        last24h: Number(abuseRes.rows[0]?.abuse_events_24h ?? 0),
      },
      system: {
        uptimeSeconds: Math.round(process.uptime()),
        rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
        nodeVersion: process.version,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/users?search=&plan=&status=
router.get('/users', async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const periodKey = getCurrentPeriodKey();
    const rawSearch = typeof req.query?.search === 'string' ? req.query.search.trim() : '';
    const likeSearch = `%${rawSearch}%`;
    const planFilter = typeof req.query?.plan === 'string' ? req.query.plan.trim().toLowerCase() : 'all';
    const statusFilter =
      typeof req.query?.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';

    const { rows } = await pool.query(
      `SELECT
         u.id,
         u.email,
         u.full_name,
         u.role,
         u.auth_provider,
         (u.password_hash IS NOT NULL) AS has_password,
         u.plan,
         u.plan_status,
         u.plan_expires_at,
         u.pro_expires_at,
         u.referral_code,
         u.suspended_at,
         u.suspended_until,
         u.suspended_reason,
         u.deleted_at,
         u.token_version,
         u.created_at,
         COALESCE(
           (SELECT MAX(sr.created_at) FROM scan_runs sr WHERE sr.user_id = u.id),
           u.created_at
         ) AS last_activity_at,
         COALESCE(uc.scans_used, 0)::int AS scans_used,
         COALESCE(uc.apk_scans_used, 0)::int AS apk_scans_used,
         COALESCE(uc.blueprints_used, 0)::int AS blueprints_used,
         COALESCE(uc.load_tests_used, 0)::int AS load_tests_used,
         COALESCE(uc.fix_prs_used, 0)::int AS fix_prs_used,
         (SELECT COUNT(*)::int FROM projects p WHERE p.user_id = u.id) AS project_count,
         (SELECT COUNT(*)::int FROM scan_runs sr WHERE sr.user_id = u.id) AS scan_count
       FROM users u
       LEFT JOIN usage_counters uc
         ON uc.user_id = u.id AND uc.period_key = $1
       WHERE ($2 = '' OR LOWER(u.email) LIKE LOWER($3) OR LOWER(u.full_name) LIKE LOWER($3))
         AND (
           $4 = 'all'
           OR ($4 = 'admin' AND u.role = 'admin')
           OR ($4 = 'pro' AND u.plan = 'pro' AND (COALESCE(u.pro_expires_at, u.plan_expires_at) IS NULL OR COALESCE(u.pro_expires_at, u.plan_expires_at) > NOW()))
           OR ($4 = 'free' AND u.role <> 'admin' AND NOT (u.plan = 'pro' AND (COALESCE(u.pro_expires_at, u.plan_expires_at) IS NULL OR COALESCE(u.pro_expires_at, u.plan_expires_at) > NOW())))
         )
         AND (
           $5 = 'all'
           OR ($5 = 'deleted' AND u.deleted_at IS NOT NULL)
           OR ($5 = 'suspended' AND u.deleted_at IS NULL AND u.suspended_at IS NOT NULL AND (u.suspended_until IS NULL OR u.suspended_until > NOW()))
           OR ($5 = 'active' AND u.deleted_at IS NULL AND (u.suspended_at IS NULL OR (u.suspended_until IS NOT NULL AND u.suspended_until <= NOW())))
         )
       ORDER BY u.created_at DESC
       LIMIT 150`,
      [periodKey, rawSearch, likeSearch, planFilter, statusFilter]
    );

    return res.status(200).json({
      periodKey,
      users: rows.map(formatAdminUserRow),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/users/:id/suspend
router.post('/users/:id/suspend', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = suspendSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
      details: parsed.error.issues,
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const target = await assertNotSelfOrLastAdmin(pool, idCheck.data, req.adminUser.id, 'suspend');
    if (target.deleted_at) {
      return res.status(400).json({ error: 'Cannot suspend a deleted account.' });
    }

    const { rows } = await pool.query(
      `UPDATE users
       SET suspended_at = NOW(),
           suspended_until = $1,
           suspended_reason = $2,
           token_version = token_version + 1
       WHERE id = $3
       RETURNING id, email, suspended_at, suspended_until, suspended_reason, token_version`,
      [parsed.data.suspended_until || null, parsed.data.reason, idCheck.data]
    );

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: idCheck.data,
      action: 'user_suspended',
      reason: parsed.data.reason,
      metadata: {
        suspendedUntil: rows[0]?.suspended_until || null,
      },
    });

    return res.status(200).json({ ok: true, user: rows[0] });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

// POST /api/admin/users/:id/reactivate
router.post('/users/:id/reactivate', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `UPDATE users
       SET suspended_at = NULL,
           suspended_until = NULL,
           suspended_reason = NULL
       WHERE id = $1
       RETURNING id, email, suspended_at`,
      [idCheck.data]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: idCheck.data,
      action: 'user_reactivated',
      reason: parsed.data.reason || 'Suspension lifted by admin',
      metadata: {},
    });

    return res.status(200).json({ ok: true, user: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/users/:id/revoke-sessions
router.post('/users/:id/revoke-sessions', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `UPDATE users
       SET token_version = token_version + 1
       WHERE id = $1
       RETURNING id, email, token_version`,
      [idCheck.data]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: idCheck.data,
      action: 'user_sessions_revoked',
      reason: parsed.data.reason || 'All active JWT sessions invalidated by admin',
      metadata: { tokenVersion: rows[0].token_version },
    });

    return res.status(200).json({ ok: true, tokenVersion: rows[0].token_version });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/users/:id/revoke-api-keys
router.post('/users/:id/revoke-api-keys', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const targetRes = await pool.query('SELECT id FROM users WHERE id = $1 LIMIT 1', [idCheck.data]);
    if (!targetRes.rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    const revokeRes = await pool.query(
      `UPDATE user_api_keys
       SET revoked_at = NOW()
       WHERE user_id = $1 AND revoked_at IS NULL
       RETURNING id`,
      [idCheck.data]
    );

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: idCheck.data,
      action: 'user_api_keys_revoked',
      reason: parsed.data.reason || 'Active CI/CD API keys revoked by admin',
      metadata: { revokedCount: revokeRes.rowCount },
    });

    return res.status(200).json({ ok: true, revokedCount: revokeRes.rowCount });
  } catch (err) {
    return next(err);
  }
});

async function handlePlanChange(req, res, next, { requireReason = false } = {}) {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }

  const schema = requireReason ? postPlanSchema : legacyOrExtendedPlanSchema;
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const targetRes = await pool.query(
      'SELECT id, email, role, plan, pro_expires_at, plan_expires_at FROM users WHERE id = $1 LIMIT 1',
      [idCheck.data]
    );
    const existing = targetRes.rows[0];
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const data = parsed.data;
    const mode =
      data.mode ||
      (data.plan === 'free'
        ? 'free'
        : data.permanent || (data.plan === 'pro' && !data.days && data.expiresAt === undefined)
          ? 'permanent'
          : data.days
            ? 'timed'
            : data.expiresAt
              ? 'explicit_date'
              : 'free');

    let updated;
    if (mode === 'timed') {
      const days = Number(data.days || 30);
      const granted = await grantTimedPro(pool, idCheck.data, days, { maxStackedDays: null });
      const { rows } = await pool.query(
        `SELECT id, email, full_name, role, auth_provider, (password_hash IS NOT NULL) AS has_password,
                plan, plan_status, plan_expires_at, pro_expires_at, referral_code,
                suspended_at, suspended_until, suspended_reason, deleted_at, token_version, created_at
         FROM users WHERE id = $1`,
        [idCheck.data]
      );
      updated = rows[0];

      await recordAdminAuditLog(pool, {
        adminId: req.adminUser.id,
        targetUserId: idCheck.data,
        action: 'update_user_plan',
        reason: data.reason || `Granted ${days}d timed Pro`,
        metadata: {
          mode: 'timed',
          days,
          preservedPermanent: granted.preservedPermanent,
          proExpiresAt: updated?.pro_expires_at ?? null,
        },
      });
    } else if (mode === 'permanent') {
      const { rows } = await pool.query(
        `UPDATE users
         SET plan = 'pro',
             plan_status = 'active',
             pro_expires_at = NULL,
             plan_expires_at = NULL
         WHERE id = $1
         RETURNING id, email, full_name, role, auth_provider, (password_hash IS NOT NULL) AS has_password,
                   plan, plan_status, plan_expires_at, pro_expires_at, referral_code,
                   suspended_at, suspended_until, suspended_reason, deleted_at, token_version, created_at`,
        [idCheck.data]
      );
      updated = rows[0];

      await recordAdminAuditLog(pool, {
        adminId: req.adminUser.id,
        targetUserId: idCheck.data,
        action: 'update_user_plan',
        reason: data.reason || 'Granted permanent Pro',
        metadata: { mode: 'permanent', proExpiresAt: null },
      });
    } else if (mode === 'explicit_date') {
      const resolvedStatus = data.planStatus || 'active';
      const resolvedExpiry = data.expiresAt || null;
      const { rows } = await pool.query(
        `UPDATE users
         SET plan = $1,
             plan_status = $2,
             pro_expires_at = $3,
             plan_expires_at = $3
         WHERE id = $4
         RETURNING id, email, full_name, role, auth_provider, (password_hash IS NOT NULL) AS has_password,
                   plan, plan_status, plan_expires_at, pro_expires_at, referral_code,
                   suspended_at, suspended_until, suspended_reason, deleted_at, token_version, created_at`,
        [data.plan || 'pro', resolvedStatus, resolvedExpiry, idCheck.data]
      );
      updated = rows[0];

      await recordAdminAuditLog(pool, {
        adminId: req.adminUser.id,
        targetUserId: idCheck.data,
        action: 'update_user_plan',
        reason: data.reason || 'Updated plan expiry',
        metadata: { plan: updated.plan, planStatus: resolvedStatus, expiresAt: resolvedExpiry },
      });
    } else {
      const { rows } = await pool.query(
        `UPDATE users
         SET plan = 'free',
             plan_status = $1,
             pro_expires_at = NULL,
             plan_expires_at = NULL
         WHERE id = $2
         RETURNING id, email, full_name, role, auth_provider, (password_hash IS NOT NULL) AS has_password,
                   plan, plan_status, plan_expires_at, pro_expires_at, referral_code,
                   suspended_at, suspended_until, suspended_reason, deleted_at, token_version, created_at`,
        [data.planStatus || 'active', idCheck.data]
      );
      updated = rows[0];

      await recordAdminAuditLog(pool, {
        adminId: req.adminUser.id,
        targetUserId: idCheck.data,
        action: 'update_user_plan',
        reason: data.reason || 'Revoked Pro to Free',
        metadata: { mode: 'free', previousPlan: existing.plan },
      });
    }

    return res.status(200).json({ user: formatAdminUserRow(updated) });
  } catch (err) {
    return next(err);
  }
}

// POST /api/admin/users/:id/plan & PATCH /api/admin/users/:id/plan
router.post('/users/:id/plan', (req, res, next) =>
  handlePlanChange(req, res, next, { requireReason: true })
);
router.patch('/users/:id/plan', (req, res, next) =>
  handlePlanChange(req, res, next, { requireReason: false })
);

// POST /api/admin/users/:id/send-password-reset
router.post('/users/:id/send-password-reset', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS reset_token_hash TEXT,
        ADD COLUMN IF NOT EXISTS reset_token_expires_at TIMESTAMPTZ
    `);

    const targetRes = await pool.query(
      'SELECT id, email, password_hash, deleted_at FROM users WHERE id = $1 LIMIT 1',
      [idCheck.data]
    );
    const target = targetRes.rows[0];
    if (!target) {
      return res.status(404).json({ error: 'User not found' });
    }
    if (target.deleted_at) {
      return res.status(400).json({ error: 'Cannot send password reset to a deleted user.' });
    }
    if (!target.password_hash) {
      return res.status(400).json({
        error: 'This user signs in with Google only and has no local password to reset.',
        code: 'GOOGLE_AUTH_ONLY',
      });
    }

    if (!String(process.env.BREVO_API_KEY || '').trim()) {
      return res.status(503).json({
        error: 'Email delivery (BREVO_API_KEY) is not configured on this server.',
      });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    await pool.query(
      `UPDATE users
       SET reset_token_hash = $1,
           reset_token_expires_at = NOW() + INTERVAL '15 minutes'
       WHERE id = $2`,
      [tokenHash, target.id]
    );

    const clientOrigin = String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
    const resetUrl = `${clientOrigin}/?reset_token=${rawToken}`;

    await sendPasswordResetEmail({ toEmail: target.email, resetUrl });

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: target.id,
      action: 'admin_sent_password_reset',
      reason: 'Triggered password reset email via Brevo',
      metadata: {},
    });

    return res.status(200).json({
      ok: true,
      message: `Password reset email sent to ${target.email}.`,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/users/:id/soft-delete
router.post('/users/:id/soft-delete', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const target = await assertNotSelfOrLastAdmin(pool, idCheck.data, req.adminUser.id, 'soft-delete');

    await pool.query(
      `UPDATE users
       SET deleted_at = COALESCE(deleted_at, NOW()),
           token_version = token_version + 1
       WHERE id = $1`,
      [target.id]
    );
    await pool.query(
      'UPDATE user_api_keys SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
      [target.id]
    );

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: target.id,
      action: 'user_soft_deleted',
      reason: parsed.data.reason || 'Account soft-deleted by admin',
      metadata: { targetEmail: target.email },
    });

    return res.status(200).json({ ok: true });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

// DELETE /api/admin/users/:id (permanent deletion)
router.delete('/users/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }
  const parsed = hardDeleteSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Type DELETE to confirm permanent deletion.',
    });
  }

  let client;
  try {
    await ensureBillingAndAdminTables(pool);
    const target = await assertNotSelfOrLastAdmin(pool, idCheck.data, req.adminUser.id, 'delete');

    client = await pool.connect();
    await client.query('BEGIN');

    await client.query('DELETE FROM scan_runs WHERE user_id = $1', [target.id]);

    await client.query('SAVEPOINT sp_legacy_scans');
    try {
      await client.query(
        'DELETE FROM scans WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1)',
        [target.id]
      );
      await client.query('RELEASE SAVEPOINT sp_legacy_scans');
    } catch (legacyErr) {
      if (legacyErr.code === '42P01' || legacyErr.code === '42703') {
        await client.query('ROLLBACK TO SAVEPOINT sp_legacy_scans');
      } else {
        throw legacyErr;
      }
    }

    await client.query('DELETE FROM project_blueprints WHERE user_id = $1', [target.id]);
    await client.query('DELETE FROM user_api_keys WHERE user_id = $1', [target.id]);
    await client.query('DELETE FROM beta_code_redemptions WHERE user_id = $1', [target.id]);
    await client.query('DELETE FROM pro_access_requests WHERE user_id = $1', [target.id]);
    await client.query('DELETE FROM referrals WHERE referrer_id = $1 OR referee_id = $1', [
      target.id,
    ]);
    await client.query('DELETE FROM projects WHERE user_id = $1', [target.id]);
    await client.query('DELETE FROM users WHERE id = $1', [target.id]);

    await recordAdminAuditLog(client, {
      adminId: req.adminUser.id,
      targetUserId: null,
      action: 'user_permanently_deleted',
      reason: parsed.data.reason || 'Account permanently deleted by admin',
      metadata: {
        deletedUserId: target.id,
        deletedEmail: target.email,
      },
    });

    await client.query('COMMIT');
    return res.status(200).json({ ok: true });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  } finally {
    if (client) {
      client.release();
    }
  }
});

// POST /api/admin/users/:id/reset-quota
router.post('/users/:id/reset-quota', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const targetRes = await pool.query('SELECT id, email FROM users WHERE id = $1 LIMIT 1', [
      idCheck.data,
    ]);
    if (!targetRes.rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    const periodKey = getCurrentPeriodKey();
    const usage = await resetUserUsage(pool, idCheck.data, periodKey);

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: idCheck.data,
      action: 'reset_user_quota',
      reason: 'Monthly quota counter reset by admin',
      metadata: { periodKey },
    });

    return res.status(200).json({ ok: true, periodKey, usage });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/beta-codes
router.get('/beta-codes', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(`
      SELECT
        c.id,
        c.code,
        c.duration_days,
        c.max_uses,
        c.used_count,
        c.expires_at,
        c.is_active,
        c.note,
        c.created_at,
        u.email AS created_by_email
      FROM beta_invite_codes c
      LEFT JOIN users u ON u.id = c.created_by
      ORDER BY c.created_at DESC
      LIMIT 200
    `);
    return res.status(200).json({ codes: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/beta-codes
router.post('/beta-codes', async (req, res, next) => {
  const parsed = createBetaCodeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
      details: parsed.error.issues,
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const { code, duration_days, max_uses, expires_at, note } = parsed.data;

    const existingRes = await pool.query(
      'SELECT id FROM beta_invite_codes WHERE UPPER(code) = $1 LIMIT 1',
      [code]
    );
    if (existingRes.rows[0]) {
      return res.status(409).json({ error: `Invite code "${code}" already exists.` });
    }

    const { rows } = await pool.query(
      `INSERT INTO beta_invite_codes (code, duration_days, max_uses, expires_at, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [code, duration_days, max_uses, expires_at, note || null, req.adminUser.id]
    );

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: null,
      action: 'beta_code_created',
      reason: note || `Created beta code ${code}`,
      metadata: {
        code,
        duration_days,
        max_uses,
        expires_at,
      },
    });

    return res.status(201).json({ code: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/beta-codes/:id
router.patch('/beta-codes/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid beta code ID format' });
  }
  const parsed = patchBetaCodeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const existingRes = await pool.query('SELECT * FROM beta_invite_codes WHERE id = $1 LIMIT 1', [
      idCheck.data,
    ]);
    const existing = existingRes.rows[0];
    if (!existing) {
      return res.status(404).json({ error: 'Beta invite code not found' });
    }

    const nextActive =
      parsed.data.is_active !== undefined ? parsed.data.is_active : existing.is_active;
    const nextMaxUses =
      parsed.data.max_uses !== undefined ? parsed.data.max_uses : existing.max_uses;
    const nextExpiresAt =
      parsed.data.expires_at !== undefined ? parsed.data.expires_at : existing.expires_at;
    const nextNote = parsed.data.note !== undefined ? parsed.data.note : existing.note;

    const { rows } = await pool.query(
      `UPDATE beta_invite_codes
       SET is_active = $1,
           max_uses = $2,
           expires_at = $3,
           note = $4
       WHERE id = $5
       RETURNING *`,
      [nextActive, nextMaxUses, nextExpiresAt, nextNote, idCheck.data]
    );

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: null,
      action: 'beta_code_updated',
      reason: `Updated beta code ${existing.code} (active=${nextActive})`,
      metadata: {
        codeId: idCheck.data,
        code: existing.code,
        is_active: nextActive,
        max_uses: nextMaxUses,
        expires_at: nextExpiresAt,
      },
    });

    return res.status(200).json({ code: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/pro-requests?status=
router.get('/pro-requests', async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const status = typeof req.query?.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';

    const { rows } = await pool.query(
      `SELECT
         r.id,
         r.user_id,
         r.email,
         r.reason_category,
         r.message,
         r.status,
         r.admin_note,
         r.resolved_by,
         r.resolved_at,
         r.created_at,
         u.full_name AS user_name,
         u.plan AS user_plan,
         u.pro_expires_at AS user_pro_expires_at,
         resolver.email AS resolved_by_email
       FROM pro_access_requests r
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN users resolver ON resolver.id = r.resolved_by
       WHERE ($1 = 'all' OR r.status = $1)
       ORDER BY (CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END), r.created_at DESC
       LIMIT 200`,
      [status]
    );

    return res.status(200).json({ requests: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/pro-requests/:id/resolve
router.post('/pro-requests/:id/resolve', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid request ID format' });
  }
  const parsed = resolveProRequestSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
    });
  }

  let client;
  try {
    await ensureBillingAndAdminTables(pool);
    client = await pool.connect();
    await client.query('BEGIN');

    const reqRes = await client.query(
      'SELECT * FROM pro_access_requests WHERE id = $1 FOR UPDATE',
      [idCheck.data]
    );
    const requestRow = reqRes.rows[0];
    if (!requestRow) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pro access request not found' });
    }
    if (requestRow.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Request is already ${requestRow.status}.` });
    }

    const { decision, days, admin_note } = parsed.data;
    const { rows: updatedRows } = await client.query(
      `UPDATE pro_access_requests
       SET status = $1,
           admin_note = $2,
           resolved_by = $3,
           resolved_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [decision, admin_note || null, req.adminUser.id, idCheck.data]
    );

    let grantResult = null;
    if (decision === 'approved') {
      grantResult = await grantTimedPro(client, requestRow.user_id, days, {
        maxStackedDays: null,
      });
    }

    await recordAdminAuditLog(client, {
      adminId: req.adminUser.id,
      targetUserId: requestRow.user_id,
      action: 'pro_request_resolved',
      reason: admin_note || `Pro request ${decision}`,
      metadata: {
        requestId: idCheck.data,
        decision,
        daysGranted: decision === 'approved' ? days : 0,
        category: requestRow.reason_category,
        proExpiresAt: grantResult?.pro_expires_at ?? null,
      },
    });

    await client.query('COMMIT');
    return res.status(200).json({ request: updatedRows[0], grantResult });
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    return next(err);
  } finally {
    if (client) {
      client.release();
    }
  }
});

// GET /api/admin/referrals?status=
router.get('/referrals', async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const status = typeof req.query?.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';

    const { rows } = await pool.query(
      `SELECT
         r.id,
         r.referrer_id,
         r.referee_id,
         r.referral_code_used,
         r.status,
         r.flag_reason,
         LEFT(r.signup_ip_hash, 12) AS ip_cluster_tag,
         r.qualified_at,
         r.rewarded_at,
         r.created_at,
         referrer.email AS referrer_email,
         referrer.full_name AS referrer_name,
         referee.email AS referee_email,
         referee.full_name AS referee_name
       FROM referrals r
       LEFT JOIN users referrer ON referrer.id = r.referrer_id
       LEFT JOIN users referee ON referee.id = r.referee_id
       WHERE ($1 = 'all' OR r.status = $1)
       ORDER BY (CASE WHEN r.status = 'flagged' THEN 0 ELSE 1 END), r.created_at DESC
       LIMIT 250`,
      [status]
    );

    return res.status(200).json({ referrals: rows });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/referrals/:id/approve
router.post('/referrals/:id/approve', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid referral ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    const result = await approveReferralById({
      pool,
      referralId: idCheck.data,
      adminId: req.adminUser.id,
      reason: parsed.data.reason || 'Approved by admin',
    });
    return res.status(200).json(result);
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

// POST /api/admin/referrals/:id/revoke
router.post('/referrals/:id/revoke', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid referral ID format' });
  }
  const parsed = optionalReasonSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const reason = parsed.data.reason || 'revoked_by_admin';
    const { rows } = await pool.query(
      `UPDATE referrals
       SET status = 'revoked',
           flag_reason = $1
       WHERE id = $2
       RETURNING *`,
      [reason, idCheck.data]
    );
    const referral = rows[0];
    if (!referral) {
      return res.status(404).json({ error: 'Referral record not found' });
    }

    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: referral.referrer_id,
      action: 'referral_revoked',
      reason,
      metadata: {
        referralId: referral.id,
        refereeId: referral.referee_id,
      },
    });

    return res.status(200).json({ ok: true, referral });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/settings
router.get('/settings', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const settings = await getAppSettings(pool);
    return res.status(200).json({ settings });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/settings
router.patch('/settings', async (req, res, next) => {
  const parsed = updateSettingsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Validation failed',
      details: parsed.error.issues,
    });
  }

  try {
    await ensureBillingAndAdminTables(pool);
    const entries = Object.entries(parsed.data).filter(([, value]) => value !== undefined);
    if (entries.length === 0) {
      const settings = await getAppSettings(pool);
      return res.status(200).json({ settings });
    }

    for (const [key, value] of entries) {
      await pool.query(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value,
             updated_at = NOW()`,
        [key, JSON.stringify(value)]
      );
    }

    const settings = await getAppSettings(pool);
    await recordAdminAuditLog(pool, {
      adminId: req.adminUser.id,
      targetUserId: null,
      action: 'app_settings_updated',
      reason: 'Updated referral program thresholds',
      metadata: parsed.data,
    });

    return res.status(200).json({ settings });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/abuse
router.get('/abuse', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);

    const { rows } = await pool.query(`
      SELECT a.id, a.user_id, u.email AS user_email, a.ip, a.category, a.target, a.detail, a.created_at
      FROM abuse_events a
      LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.created_at DESC
      LIMIT 100
    `);

    return res.status(200).json({ events: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/admin/audit-logs?page=1&limit=50 (append-only, read-only)
router.get('/audit-logs', async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const page = Math.max(1, Number.parseInt(String(req.query?.page || '1'), 10) || 1);
    const limit = Math.min(100, Math.max(10, Number.parseInt(String(req.query?.limit || '50'), 10) || 50));
    const offset = (page - 1) * limit;

    const [logsRes, countRes] = await Promise.all([
      pool.query(
        `SELECT
           l.id,
           COALESCE(l.admin_id, l.admin_user_id) AS admin_id,
           l.admin_user_id,
           admin_u.email AS admin_email,
           l.action,
           l.target_user_id,
           target_u.email AS target_email,
           l.reason,
           l.metadata,
           l.created_at
         FROM admin_audit_logs l
         LEFT JOIN users admin_u ON admin_u.id = COALESCE(l.admin_id, l.admin_user_id)
         LEFT JOIN users target_u ON target_u.id = l.target_user_id
         ORDER BY l.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      ),
      pool.query('SELECT COUNT(*)::int AS total FROM admin_audit_logs'),
    ]);

    return res.status(200).json({
      page,
      limit,
      total: Number(countRes.rows[0]?.total ?? 0),
      logs: logsRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
