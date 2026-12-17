import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/planGuard.js';
import {
  ensureBillingAndAdminTables,
  getCurrentPeriodKey,
  getEffectivePlan,
  resetUserUsage,
} from '../modules/billing/planService.js';

const router = Router();

const uuidParamSchema = z.string().uuid('Invalid user ID format');

const updateUserPlanSchema = z
  .object({
    plan: z.enum(['free', 'pro']),
    planStatus: z.enum(['active', 'trialing', 'past_due', 'canceled']).optional(),
    expiresAt: z.string().datetime().optional().nullable(),
  })
  .strict();

router.use(authenticate, requireAdmin());

// GET /api/admin/overview
router.get('/overview', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const periodKey = getCurrentPeriodKey();

    const [usersRes, usageRes, abuseRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::int AS total_users,
          COUNT(*) FILTER (WHERE role = 'admin')::int AS admin_count,
          COUNT(*) FILTER (
            WHERE plan = 'pro'
              AND plan_status IN ('active', 'trialing')
              AND (plan_expires_at IS NULL OR plan_expires_at > NOW())
          )::int AS pro_users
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
    ]);

    const uStats = usersRes.rows[0] || {};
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

// GET /api/admin/users?search=
router.get('/users', async (req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);
    const periodKey = getCurrentPeriodKey();
    const rawSearch = typeof req.query?.search === 'string' ? req.query.search.trim() : '';
    const likeSearch = `%${rawSearch}%`;

    const { rows } = await pool.query(
      `SELECT
         u.id,
         u.email,
         u.full_name,
         u.role,
         u.plan,
         u.plan_status,
         u.plan_expires_at,
         u.created_at,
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
       ORDER BY u.created_at DESC
       LIMIT 100`,
      [periodKey, rawSearch, likeSearch]
    );

    return res.status(200).json({
      periodKey,
      users: rows.map((row) => ({
        id: row.id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
        plan: row.plan,
        effectivePlan: getEffectivePlan(row),
        planStatus: row.plan_status,
        planExpiresAt: row.plan_expires_at,
        createdAt: row.created_at,
        projectCount: Number(row.project_count ?? 0),
        scanCount: Number(row.scan_count ?? 0),
        usage: {
          scans_used: Number(row.scans_used ?? 0),
          apk_scans_used: Number(row.apk_scans_used ?? 0),
          blueprints_used: Number(row.blueprints_used ?? 0),
          load_tests_used: Number(row.load_tests_used ?? 0),
          fix_prs_used: Number(row.fix_prs_used ?? 0),
        },
      })),
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/admin/users/:id/plan
router.patch('/users/:id/plan', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid user ID format' });
  }

  const parsed = updateUserPlanSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { plan, planStatus, expiresAt } = parsed.data;
  const resolvedStatus = planStatus || 'active';
  const resolvedExpiry =
    expiresAt !== undefined
      ? expiresAt
      : plan === 'pro'
        ? null
        : null;

  try {
    await ensureBillingAndAdminTables(pool);

    const { rows } = await pool.query(
      `UPDATE users
       SET plan = $1,
           plan_status = $2,
           plan_expires_at = $3
       WHERE id = $4
       RETURNING id, email, full_name, role, plan, plan_status, plan_expires_at, created_at`,
      [plan, resolvedStatus, resolvedExpiry, idCheck.data]
    );

    const updated = rows[0];
    if (!updated) {
      return res.status(404).json({ error: 'User not found' });
    }

    await pool.query(
      `INSERT INTO admin_audit_logs (admin_user_id, action, target_user_id, metadata)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [
        req.adminUser.id,
        'update_user_plan',
        updated.id,
        JSON.stringify({ plan, planStatus: resolvedStatus, expiresAt: resolvedExpiry }),
      ]
    );

    return res.status(200).json({
      user: {
        id: updated.id,
        email: updated.email,
        fullName: updated.full_name,
        role: updated.role,
        plan: updated.plan,
        effectivePlan: getEffectivePlan(updated),
        planStatus: updated.plan_status,
        planExpiresAt: updated.plan_expires_at,
        createdAt: updated.created_at,
      },
    });
  } catch (err) {
    return next(err);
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

    await pool.query(
      `INSERT INTO admin_audit_logs (admin_user_id, action, target_user_id, metadata)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [req.adminUser.id, 'reset_user_quota', idCheck.data, JSON.stringify({ periodKey })]
    );

    return res.status(200).json({ ok: true, periodKey, usage });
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

// GET /api/admin/audit-logs
router.get('/audit-logs', async (_req, res, next) => {
  try {
    await ensureBillingAndAdminTables(pool);

    const { rows } = await pool.query(`
      SELECT
        l.id,
        l.admin_user_id,
        admin_u.email AS admin_email,
        l.action,
        l.target_user_id,
        target_u.email AS target_email,
        l.metadata,
        l.created_at
      FROM admin_audit_logs l
      LEFT JOIN users admin_u ON admin_u.id = l.admin_user_id
      LEFT JOIN users target_u ON target_u.id = l.target_user_id
      ORDER BY l.created_at DESC
      LIMIT 50
    `);

    return res.status(200).json({ logs: rows });
  } catch (err) {
    return next(err);
  }
});

export default router;
