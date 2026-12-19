import crypto from 'node:crypto';

export const PLAN_LIMITS = {
  free: {
    scansPerMonth: 15,
    apkScansPerMonth: 2,
    blueprintsPerMonth: 3,
    fixPrsPerMonth: 3,
    askQuestionsPerMonth: 5,
    consolidatedFixPr: false,
    activeSurfaceProbe: false,
    reachabilityVerify: false,
    sbomExport: false,
    weeklyDigest: false,
    loadTests: false,
    loadTestsPerMonth: 0,
    privateRepos: false,
    scheduledMonitoring: false,
    sarifExport: false,
  },
  pro: {
    scansPerMonth: 200,
    apkScansPerMonth: 25,
    blueprintsPerMonth: 50,
    fixPrsPerMonth: 50,
    askQuestionsPerMonth: 50,
    consolidatedFixPr: true,
    activeSurfaceProbe: true,
    reachabilityVerify: true,
    sbomExport: true,
    weeklyDigest: true,
    loadTests: true,
    loadTestsPerMonth: 30,
    privateRepos: true,
    scheduledMonitoring: true,
    sarifExport: true,
  },
};

export const ALLOWED_USAGE_FIELDS = new Set([
  'scans_used',
  'apk_scans_used',
  'blueprints_used',
  'load_tests_used',
  'fix_prs_used',
  'ask_questions_used',
]);

const GRACE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

let billingTablesEnsured = false;
let ensureBillingPromise = null;
let registeredAbusePool = null;

/**
 * Registers the PostgreSQL pool for best-effort asynchronous abuse logging from middleware.
 */
export function setAbuseLoggerPool(pool) {
  registeredAbusePool = pool || null;
}

/**
 * Returns the UTC YYYY-MM period key used for monthly usage counters.
 */
export function getCurrentPeriodKey(date = new Date()) {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = safeDate.getUTCFullYear();
  const month = String(safeDate.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Returns true if the user holds a permanent (non-expiring) Pro plan.
 */
export function isPermanentPro(user) {
  if (!user || typeof user !== 'object') return false;
  if (String(user.plan || 'free').toLowerCase() !== 'pro') return false;
  return (
    (user.pro_expires_at === null || user.pro_expires_at === undefined) &&
    (user.plan_expires_at === null || user.plan_expires_at === undefined)
  );
}

/**
 * Determines whether a user's Pro plan is currently active (including admin override and 3-day past_due grace).
 */
export function isPlanActive(user, now = new Date()) {
  if (!user || typeof user !== 'object') return false;
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  if (String(user.plan || 'free').toLowerCase() !== 'pro') return false;

  const status = String(user.plan_status || 'active').toLowerCase();
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const rawExpiry =
    user.pro_expires_at !== undefined && user.pro_expires_at !== null
      ? user.pro_expires_at
      : user.plan_expires_at;
  const expiresAt = rawExpiry ? new Date(rawExpiry) : null;
  const hasValidExpiry = Boolean(expiresAt && !Number.isNaN(expiresAt.getTime()));

  if (status === 'active' || status === 'trialing') {
    return !hasValidExpiry || expiresAt.getTime() > nowMs;
  }

  if (status === 'past_due') {
    if (hasValidExpiry) {
      return nowMs <= expiresAt.getTime() + GRACE_WINDOW_MS;
    }
    const updatedAt = user.plan_updated_at || user.updated_at || user.grace_started_at;
    if (updatedAt) {
      const updatedMs = new Date(updatedAt).getTime();
      if (!Number.isNaN(updatedMs)) {
        return nowMs <= updatedMs + GRACE_WINDOW_MS;
      }
    }
    return true;
  }

  return false;
}

/**
 * Resolves the effective plan tier ('pro' | 'free') after status and expiry checks.
 */
export function getEffectivePlan(user, now = new Date()) {
  return isPlanActive(user, now) ? 'pro' : 'free';
}

/**
 * Idempotent startup migration creating SaaS plan columns, usage_counters, billing_events,
 * admin_audit_logs, abuse_events, and bootstrapping the configured admin account once.
 */
export async function ensureBillingAndAdminTables(pool) {
  if (billingTablesEnsured || !pool) return;
  if (ensureBillingPromise) return ensureBillingPromise;

  ensureBillingPromise = (async () => {
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user',
        ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free',
        ADD COLUMN IF NOT EXISTS plan_status TEXT NOT NULL DEFAULT 'active',
        ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS pro_expires_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS provider_customer_id TEXT,
        ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT,
        ADD COLUMN IF NOT EXISTS weekly_digest_enabled BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS last_weekly_digest_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS hide_promo_attribution BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS referral_code TEXT UNIQUE,
        ADD COLUMN IF NOT EXISTS referred_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS suspended_reason TEXT,
        ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
    `);

    const adminEmail = String(process.env.ADMIN_EMAIL || 'prs3112008@gmail.com')
      .trim()
      .toLowerCase();
    if (adminEmail) {
      await pool.query(
        `UPDATE users
         SET role = 'admin',
             plan = 'pro',
             plan_status = 'active',
             pro_expires_at = NULL,
             plan_expires_at = NULL
         WHERE LOWER(email) = $1
           AND role <> 'admin'`,
        [adminEmail]
      );
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS usage_counters (
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        period_key TEXT NOT NULL,
        scans_used INTEGER NOT NULL DEFAULT 0,
        apk_scans_used INTEGER NOT NULL DEFAULT 0,
        blueprints_used INTEGER NOT NULL DEFAULT 0,
        load_tests_used INTEGER NOT NULL DEFAULT 0,
        fix_prs_used INTEGER NOT NULL DEFAULT 0,
        ask_questions_used INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, period_key)
      );
    `);

    await pool.query(`
      ALTER TABLE usage_counters
        ADD COLUMN IF NOT EXISTS fix_prs_used INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS ask_questions_used INTEGER NOT NULL DEFAULT 0;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        admin_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
        target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        reason TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      ALTER TABLE admin_audit_logs
        ADD COLUMN IF NOT EXISTS admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS reason TEXT;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS beta_invite_codes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT UNIQUE NOT NULL,
        duration_days INTEGER NOT NULL DEFAULT 30,
        max_uses INTEGER,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMPTZ,
        is_active BOOLEAN NOT NULL DEFAULT true,
        note TEXT,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS beta_code_redemptions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        code_id UUID NOT NULL REFERENCES beta_invite_codes(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (code_id, user_id)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS pro_access_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        reason_category TEXT NOT NULL,
        message TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        admin_note TEXT,
        resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
        resolved_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS referrals (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        referrer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        referee_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        referral_code_used TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        flag_reason TEXT,
        signup_ip_hash TEXT,
        qualified_at TIMESTAMPTZ,
        rewarded_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      INSERT INTO app_settings (key, value)
      VALUES
        ('referral_required_count', '3'::jsonb),
        ('referral_reward_days', '30'::jsonb),
        ('referral_referee_trial_days', '7'::jsonb),
        ('referral_max_stacked_days', '180'::jsonb)
      ON CONFLICT (key) DO NOTHING;
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS billing_events (
        event_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS abuse_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        ip TEXT,
        category TEXT NOT NULL,
        target TEXT,
        detail TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    billingTablesEnsured = true;
  })().finally(() => {
    ensureBillingPromise = null;
  });

  return ensureBillingPromise;
}

/**
 * Fetches a user's usage counters for the requested period (or returns zeroed defaults).
 */
export async function getUserUsage(pool, userId, periodKey = getCurrentPeriodKey()) {
  if (!pool || !userId) {
    return {
      period_key: periodKey,
      scans_used: 0,
      apk_scans_used: 0,
      blueprints_used: 0,
      load_tests_used: 0,
      fix_prs_used: 0,
      ask_questions_used: 0,
    };
  }

  await ensureBillingAndAdminTables(pool);

  const { rows } = await pool.query(
    `SELECT period_key, scans_used, apk_scans_used, blueprints_used, load_tests_used, fix_prs_used, ask_questions_used, updated_at
     FROM usage_counters
     WHERE user_id = $1 AND period_key = $2
     LIMIT 1`,
    [userId, periodKey]
  );

  if (!rows[0]) {
    return {
      period_key: periodKey,
      scans_used: 0,
      apk_scans_used: 0,
      blueprints_used: 0,
      load_tests_used: 0,
      fix_prs_used: 0,
      ask_questions_used: 0,
      updated_at: null,
    };
  }

  return rows[0];
}

/**
 * Atomically increments a single allowlisted monthly usage counter for a user.
 */
export async function incrementUsage(pool, userId, field, amount = 1) {
  if (!ALLOWED_USAGE_FIELDS.has(field)) {
    throw new Error(`Invalid usage counter field: ${field}`);
  }
  const safeAmount = Math.max(1, Math.round(Number(amount) || 1));
  const periodKey = getCurrentPeriodKey();

  await ensureBillingAndAdminTables(pool);

  const { rows } = await pool.query(
    `INSERT INTO usage_counters (user_id, period_key, ${field}, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (user_id, period_key)
     DO UPDATE SET
       ${field} = usage_counters.${field} + EXCLUDED.${field},
       updated_at = NOW()
     RETURNING period_key, scans_used, apk_scans_used, blueprints_used, load_tests_used, fix_prs_used, ask_questions_used, updated_at`,
    [userId, periodKey, safeAmount]
  );

  return rows[0];
}

/**
 * Resets a user's monthly usage counters to zero for the specified period.
 */
export async function resetUserUsage(pool, userId, periodKey = getCurrentPeriodKey()) {
  await ensureBillingAndAdminTables(pool);

  const { rows } = await pool.query(
    `INSERT INTO usage_counters (
       user_id, period_key, scans_used, apk_scans_used, blueprints_used, load_tests_used, fix_prs_used, ask_questions_used, updated_at
     )
     VALUES ($1, $2, 0, 0, 0, 0, 0, 0, NOW())
     ON CONFLICT (user_id, period_key)
     DO UPDATE SET
       scans_used = 0,
       apk_scans_used = 0,
       blueprints_used = 0,
       load_tests_used = 0,
       fix_prs_used = 0,
       ask_questions_used = 0,
       updated_at = NOW()
     RETURNING period_key, scans_used, apk_scans_used, blueprints_used, load_tests_used, fix_prs_used, ask_questions_used, updated_at`,
    [userId, periodKey]
  );

  return rows[0];
}

/**
 * Best-effort telemetry helper recording SSRF blocks and 429 rate-limit triggers into abuse_events.
 */
export async function logAbuseEvent(
  pool,
  { userId = null, ip = null, category = 'unknown', target = null, detail = null } = {}
) {
  const dbPool = pool || registeredAbusePool;
  if (!dbPool) return false;

  const truncate = (value, maxLen) => {
    if (value === null || value === undefined) return null;
    const str = String(value).trim();
    return str ? str.slice(0, maxLen) : null;
  };

  try {
    await ensureBillingAndAdminTables(dbPool);
    await dbPool.query(
      `INSERT INTO abuse_events (user_id, ip, category, target, detail)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        userId || null,
        truncate(ip, 64),
        truncate(category, 80) || 'unknown',
        truncate(target, 300),
        truncate(detail, 500),
      ]
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Grants timed Pro access for `days` while preserving permanent Pro / admin accounts
 * and honoring `maxStackedDays` cap from now.
 */
export async function grantTimedPro(
  client,
  userId,
  days,
  { maxStackedDays = null, now = new Date() } = {}
) {
  const safeDays = Math.max(1, Math.round(Number(days) || 0));
  const nowDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const nowMs = nowDate.getTime();

  const userRes = await client.query(
    `SELECT id, email, role, plan, plan_status, plan_expires_at, pro_expires_at
     FROM users
     WHERE id = $1
     FOR UPDATE`,
    [userId]
  );

  const user = userRes.rows[0];
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    throw err;
  }

  if (String(user.role || '').toLowerCase() === 'admin' || isPermanentPro(user)) {
    return {
      updated: false,
      preservedPermanent: true,
      pro_expires_at: null,
      user,
    };
  }

  const rawExisting = user.pro_expires_at ?? user.plan_expires_at ?? null;
  const existingMs = rawExisting ? new Date(rawExisting).getTime() : 0;
  const baseMs = Number.isFinite(existingMs) && existingMs > nowMs ? existingMs : nowMs;
  let nextExpiryMs = baseMs + safeDays * 86_400_000;

  if (maxStackedDays !== null && maxStackedDays !== undefined) {
    const maxDays = Number(maxStackedDays);
    if (Number.isFinite(maxDays) && maxDays > 0) {
      const capMs = nowMs + maxDays * 86_400_000;
      if (nextExpiryMs > capMs) {
        nextExpiryMs = capMs;
      }
    }
  }

  const nextExpiryIso = new Date(nextExpiryMs).toISOString();
  const updateRes = await client.query(
    `UPDATE users
     SET plan = 'pro',
         plan_status = 'active',
         pro_expires_at = $1::timestamptz,
         plan_expires_at = $1::timestamptz
     WHERE id = $2
     RETURNING id, email, role, plan, plan_status, plan_expires_at, pro_expires_at`,
    [nextExpiryIso, userId]
  );

  return {
    updated: true,
    preservedPermanent: false,
    pro_expires_at: nextExpiryIso,
    user: updateRes.rows[0] || user,
  };
}

function formatShortUtcDate(iso) {
  if (!iso) return 'Permanent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Resolves explicit or legacy admin plan payload mode cleanly.
 */
export function resolveAdminPlanMode(payload = {}) {
  const rawMode = typeof payload.mode === 'string' ? payload.mode.trim() : '';
  if (rawMode === 'timed') return 'extend_timed';
  if (['set_timed', 'extend_timed', 'exact_date', 'permanent', 'free'].includes(rawMode)) {
    return rawMode;
  }
  if (payload.plan === 'free') return 'free';
  if (
    payload.permanent === true ||
    (payload.plan === 'pro' &&
      payload.days === undefined &&
      payload.expiresAt === undefined &&
      payload.expires_at === undefined)
  ) {
    return 'permanent';
  }
  if (payload.days !== undefined && payload.days !== null && payload.days !== '') {
    return 'extend_timed';
  }
  if (payload.expiresAt || payload.expires_at) {
    return 'exact_date';
  }
  return 'free';
}

const ADMIN_USER_RETURNING_FIELDS = `
  id, email, full_name, role, auth_provider, (password_hash IS NOT NULL) AS has_password,
  plan, plan_status, plan_expires_at, pro_expires_at, referral_code,
  suspended_at, suspended_until, suspended_reason, deleted_at, token_version, created_at
`;

/**
 * Executes an admin plan update across the 5 explicit modes (set_timed, extend_timed,
 * exact_date, permanent, free), captures previous -> new snapshots in admin_audit_logs,
 * and returns a clear user-facing summary message.
 */
export async function applyAdminPlanChange(
  db,
  { targetUserId, adminId, payload = {}, now = new Date() }
) {
  const nowDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const nowMs = nowDate.getTime();
  const cleanReason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (!cleanReason) {
    const err = new Error('A non-empty reason is required for plan changes.');
    err.statusCode = 400;
    throw err;
  }

  const mode = resolveAdminPlanMode(payload);

  if (mode === 'free' && adminId && String(targetUserId) === String(adminId)) {
    const err = new Error('You cannot revert your own active admin account to Free.');
    err.statusCode = 400;
    throw err;
  }

  let resolvedDays = null;
  let exactExpiryIso = null;

  if (mode === 'set_timed' || mode === 'extend_timed') {
    const numericDays = Number(payload.days);
    if (!Number.isInteger(numericDays) || numericDays < 1 || numericDays > 3650) {
      const err = new Error('Days must be a whole number between 1 and 3650.');
      err.statusCode = 400;
      throw err;
    }
    resolvedDays = numericDays;
  } else if (mode === 'exact_date') {
    const rawDate = payload.expiresAt ?? payload.expires_at ?? '';
    const parsedDate = rawDate ? new Date(rawDate) : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime())) {
      const err = new Error('A valid future expiration date is required.');
      err.statusCode = 400;
      throw err;
    }
    if (parsedDate.getTime() <= nowMs) {
      const err = new Error('Exact expiration date must be in the future.');
      err.statusCode = 400;
      throw err;
    }
    exactExpiryIso = parsedDate.toISOString();
  }

  await ensureBillingAndAdminTables(db);

  const hasConnect = typeof db.connect === 'function';
  const client = hasConnect ? await db.connect() : db;

  try {
    if (hasConnect) await client.query('BEGIN');

    const targetRes = await client.query(
      `SELECT id, email, role, plan, plan_status, pro_expires_at, plan_expires_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [targetUserId]
    );
    const existing = targetRes.rows[0];
    if (!existing) {
      const err = new Error('User not found');
      err.statusCode = 404;
      throw err;
    }

    const previousPlan = getEffectivePlan(existing, nowDate);
    const previousRawExpires = existing.pro_expires_at ?? existing.plan_expires_at ?? null;
    const previousExpiresAt = previousPlan === 'pro' ? previousRawExpires : null;

    let updated;
    if (mode === 'set_timed') {
      const nextIso = new Date(nowMs + resolvedDays * 86_400_000).toISOString();
      const { rows } = await client.query(
        `UPDATE users
         SET plan = 'pro',
             plan_status = 'active',
             pro_expires_at = $1::timestamptz,
             plan_expires_at = $1::timestamptz
         WHERE id = $2
         RETURNING ${ADMIN_USER_RETURNING_FIELDS}`,
        [nextIso, targetUserId]
      );
      updated = rows[0];
    } else if (mode === 'extend_timed') {
      const granted = await grantTimedPro(client, targetUserId, resolvedDays, {
        maxStackedDays: null,
        now: nowDate,
      });
      const { rows } = await client.query(
        `SELECT ${ADMIN_USER_RETURNING_FIELDS} FROM users WHERE id = $1`,
        [targetUserId]
      );
      updated = rows[0] || granted.user;
    } else if (mode === 'exact_date') {
      const resolvedStatus = payload.planStatus || 'active';
      const { rows } = await client.query(
        `UPDATE users
         SET plan = 'pro',
             plan_status = $1,
             pro_expires_at = $2::timestamptz,
             plan_expires_at = $2::timestamptz
         WHERE id = $3
         RETURNING ${ADMIN_USER_RETURNING_FIELDS}`,
        [resolvedStatus, exactExpiryIso, targetUserId]
      );
      updated = rows[0];
    } else if (mode === 'permanent') {
      const { rows } = await client.query(
        `UPDATE users
         SET plan = 'pro',
             plan_status = 'active',
             pro_expires_at = NULL,
             plan_expires_at = NULL
         WHERE id = $1
         RETURNING ${ADMIN_USER_RETURNING_FIELDS}`,
        [targetUserId]
      );
      updated = rows[0];
    } else {
      const { rows } = await client.query(
        `UPDATE users
         SET plan = 'free',
             plan_status = $1,
             pro_expires_at = NULL,
             plan_expires_at = NULL
         WHERE id = $2
         RETURNING ${ADMIN_USER_RETURNING_FIELDS}`,
        [payload.planStatus || 'active', targetUserId]
      );
      updated = rows[0];
    }

    const newPlan = getEffectivePlan(updated, nowDate);
    const newExpiresAt =
      newPlan === 'pro' ? (updated.pro_expires_at ?? updated.plan_expires_at ?? null) : null;

    await recordAdminAuditLog(client, {
      adminId,
      targetUserId,
      action: 'update_user_plan',
      reason: cleanReason,
      metadata: {
        mode,
        ...(resolvedDays !== null ? { days: resolvedDays } : {}),
        previousPlan,
        previousExpiresAt,
        newPlan,
        newExpiresAt,
      },
    });

    if (hasConnect) await client.query('COMMIT');

    let message;
    if (newPlan === 'free') {
      message = `Reverted ${updated.email} to FREE.`;
    } else if (!newExpiresAt) {
      message = `Updated plan for ${updated.email} to Permanent PRO.`;
    } else {
      message = `Updated plan for ${updated.email} to PRO until ${formatShortUtcDate(newExpiresAt)}.`;
    }

    return {
      updatedUser: updated,
      previousPlan,
      previousExpiresAt,
      newPlan,
      newExpiresAt,
      mode,
      days: resolvedDays,
      message,
    };
  } catch (err) {
    if (hasConnect) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (hasConnect && typeof client.release === 'function') {
      client.release();
    }
  }
}

/**
 * Appends an immutable entry to admin_audit_logs.
 */
export async function recordAdminAuditLog(
  db,
  { adminId = null, targetUserId = null, action, reason = null, metadata = {} }
) {
  if (!db || !action) return null;
  const cleanReason =
    typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : null;
  const { rows } = await db.query(
    `INSERT INTO admin_audit_logs (admin_user_id, admin_id, target_user_id, action, reason, metadata)
     VALUES ($1, $1, $2, $3, $4, $5::jsonb)
     RETURNING id, admin_id, target_user_id, action, reason, metadata, created_at`,
    [adminId || null, targetUserId || null, String(action).slice(0, 120), cleanReason, JSON.stringify(metadata || {})]
  );
  return rows[0] || null;
}

/**
 * Verifies a Razorpay webhook X-Razorpay-Signature header via constant-time HMAC-SHA256 comparison.
 */
export function verifyRazorpayWebhookSignature(rawBodyBuffer, signatureHeader, secret) {
  const cleanSecret = String(secret || '').trim();
  const cleanSig = String(signatureHeader || '').trim().toLowerCase();
  if (!cleanSecret || !cleanSig || !/^[0-9a-f]{64}$/.test(cleanSig)) {
    return false;
  }

  const bodyBuf = Buffer.isBuffer(rawBodyBuffer)
    ? rawBodyBuffer
    : Buffer.from(String(rawBodyBuffer ?? ''), 'utf8');
  if (bodyBuf.length === 0) {
    return false;
  }

  const expectedHex = crypto.createHmac('sha256', cleanSecret).update(bodyBuf).digest('hex');
  const sigBuf = Buffer.from(cleanSig, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(sigBuf, expectedBuf);
}
