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
 * Determines whether a user's Pro plan is currently active (including 3-day past_due grace).
 */
export function isPlanActive(user, now = new Date()) {
  if (!user || typeof user !== 'object') return false;
  if (String(user.plan || 'free').toLowerCase() !== 'pro') return false;

  const status = String(user.plan_status || 'active').toLowerCase();
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const expiresAt = user.plan_expires_at ? new Date(user.plan_expires_at) : null;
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
        ADD COLUMN IF NOT EXISTS provider_customer_id TEXT,
        ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT,
        ADD COLUMN IF NOT EXISTS weekly_digest_enabled BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS last_weekly_digest_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS hide_promo_attribution BOOLEAN NOT NULL DEFAULT false;
    `);

    const adminEmail = String(process.env.ADMIN_EMAIL || 'prs3112008@gmail.com')
      .trim()
      .toLowerCase();
    if (adminEmail) {
      await pool.query(
        `UPDATE users
         SET role = 'admin',
             plan = 'pro',
             plan_status = 'active'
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
        action TEXT NOT NULL,
        target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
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
