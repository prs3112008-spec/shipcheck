import {
  getCurrentPeriodKey,
  getEffectivePlan,
  isPermanentPro,
  recordAdminAuditLog,
} from '../billing/planService.js';
import { isUserSuspended } from '../auth/sessionGuard.js';

export function formatAdminUserRow(row) {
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

/**
 * Queries users for the Admin Console, matching email, full_name, or referral_code (case-insensitive).
 */
export async function queryAdminUsers(
  db,
  { search = '', plan = 'all', status = 'all', periodKey = getCurrentPeriodKey() } = {}
) {
  const rawSearch = typeof search === 'string' ? search.trim() : '';
  const likeSearch = `%${rawSearch}%`;
  const planFilter = typeof plan === 'string' ? plan.trim().toLowerCase() || 'all' : 'all';
  const statusFilter = typeof status === 'string' ? status.trim().toLowerCase() || 'all' : 'all';

  const { rows } = await db.query(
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
     WHERE (
       $2 = ''
       OR u.email ILIKE $3
       OR u.full_name ILIKE $3
       OR COALESCE(u.referral_code, '') ILIKE $3
     )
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

  return {
    periodKey,
    users: rows.map(formatAdminUserRow),
  };
}

/**
 * Fetches admin KPI summary separating active Pro accounts from suspended Pro accounts.
 */
export async function queryAdminOverview(db, { periodKey = getCurrentPeriodKey() } = {}) {
  const [usersRes, usageRes, abuseRes, growthRes] = await Promise.all([
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS total_users,
        COUNT(*) FILTER (WHERE role = 'admin' AND deleted_at IS NULL)::int AS admin_count,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND (suspended_at IS NULL OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))
            AND plan = 'pro'
            AND plan_status IN ('active', 'trialing')
            AND (COALESCE(pro_expires_at, plan_expires_at) IS NULL OR COALESCE(pro_expires_at, plan_expires_at) > NOW())
        )::int AS pro_active_users,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND suspended_at IS NOT NULL
            AND (suspended_until IS NULL OR suspended_until > NOW())
            AND plan = 'pro'
            AND plan_status IN ('active', 'trialing')
            AND (COALESCE(pro_expires_at, plan_expires_at) IS NULL OR COALESCE(pro_expires_at, plan_expires_at) > NOW())
        )::int AS pro_suspended_users,
        COUNT(*) FILTER (
          WHERE deleted_at IS NULL
            AND suspended_at IS NOT NULL
            AND (suspended_until IS NULL OR suspended_until > NOW())
        )::int AS suspended_users
      FROM users
    `),
    db.query(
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
    db.query(`
      SELECT
        COUNT(*)::int AS total_abuse_events,
        COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS abuse_events_24h
      FROM abuse_events
    `),
    db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM pro_access_requests WHERE status = 'pending') AS pending_pro_requests,
        (SELECT COUNT(*)::int FROM beta_invite_codes WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW())) AS active_beta_codes,
        (SELECT COUNT(*)::int FROM referrals WHERE status = 'flagged') AS flagged_referrals
    `),
  ]);

  const uStats = usersRes.rows[0] || {};
  const gStats = growthRes.rows[0] || {};
  const totalUsers = Number(uStats.total_users ?? 0);
  const activeProUsers = Number(uStats.pro_active_users ?? 0);
  const suspendedProUsers = Number(uStats.pro_suspended_users ?? 0);
  const mem = process.memoryUsage();

  return {
    periodKey,
    users: {
      total: totalUsers,
      pro: activeProUsers,
      proSuspended: suspendedProUsers,
      free: Math.max(0, totalUsers - activeProUsers - suspendedProUsers),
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
  };
}

/**
 * Permanently deletes a user and all associated data inside a transaction while
 * writing a PII-free audit entry (no raw email or deleted user UUID in metadata).
 */
export async function permanentlyDeleteUserAccount(
  pool,
  { target, adminId, reason = '' }
) {
  let client;
  try {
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
      adminId,
      targetUserId: null,
      action: 'user_permanently_deleted',
      reason: String(reason || '').trim() || 'Account permanently deleted by admin',
      metadata: {
        scrubbed: true,
        previousRole: target.role || 'user',
      },
    });

    await client.query('COMMIT');
    return { ok: true, scrubbed: true };
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    if (client) {
      client.release();
    }
  }
}
