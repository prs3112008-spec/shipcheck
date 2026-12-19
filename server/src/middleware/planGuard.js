import {
  PLAN_LIMITS,
  ensureBillingAndAdminTables,
  getCurrentPeriodKey,
  getEffectivePlan,
  getUserUsage,
} from '../modules/billing/planService.js';

export const FEATURE_DISPLAY_LABELS = {
  drift_monitoring: 'Scheduled Post-Launch Drift Monitoring',
  load_testing: 'Bounded Load Testing',
  private_repos: 'Private GitHub Repository Audits',
  sarif_export: 'SARIF 2.1.0 Export',
  scans: 'Monthly Security Scans',
  apk_audits: 'Android .apk Audits',
  blueprints: '6-Doc Engineering Blueprints',
  consolidated_fix_pr: 'Consolidated GitHub Fix PRs',
  fix_prs: 'Monthly GitHub Fix PRs',
  active_surface_probe: 'Active Attack-Surface Prober',
  reachability_verify: 'AI Reachability Verifier',
  ask_shipcheck: 'Ask ShipCheck AI Assistant',
  sbom_export: 'CycloneDX 1.5 SBOM Export',
  weekly_digest: 'Weekly Brevo Readiness Digest',
  custom_branding: 'White-Label Reports & PRs',
};

export function formatFeatureLabel(featureKey) {
  const key = String(featureKey || '').trim();
  return FEATURE_DISPLAY_LABELS[key] || 'Pro Feature';
}

let cachedDefaultPool = null;
async function resolvePool(poolOverride) {
  if (poolOverride) return poolOverride;
  if (!cachedDefaultPool) {
    const dbMod = await import('../config/db.js');
    cachedDefaultPool = dbMod.default;
  }
  return cachedDefaultPool;
}

async function loadFreshUserPlanRow(pool, userId) {
  await ensureBillingAndAdminTables(pool);

  const { rows } = await pool.query(
    `SELECT id, email, role, plan, plan_status, plan_expires_at, pro_expires_at, deleted_at, suspended_at, suspended_until
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );

  const row = rows[0] || null;
  if (!row || row.deleted_at) return null;
  return row;
}

/**
 * Middleware requiring a minimum plan tier (e.g., 'pro') before accessing gated features.
 */
export function requirePlan(requiredPlan = 'pro', featureName = 'pro_feature', options = {}) {
  return async (req, res, next) => {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const pool = await resolvePool(options.pool);
      const user = await loadFreshUserPlanRow(pool, req.user.id);
      if (!user) {
        return res.status(401).json({ error: 'User account not found' });
      }

      const effectivePlan = getEffectivePlan(user);
      if (requiredPlan === 'pro' && effectivePlan !== 'pro') {
        const displayLabel = formatFeatureLabel(featureName);
        return res.status(402).json({
          error: `Upgrade to ShipCheck Pro to use ${displayLabel}.`,
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: featureName,
        });
      }

      req.userPlan = {
        user,
        effectivePlan,
        limits: PLAN_LIMITS[effectivePlan],
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Helper to check a single monthly quota ceiling for a user without Express middleware overhead.
 */
export async function verifyUserQuota({
  pool: poolOverride = null,
  userId,
  counterField,
  limitKey,
  featureName,
}) {
  const pool = await resolvePool(poolOverride);
  const user = await loadFreshUserPlanRow(pool, userId);
  if (!user) {
    return {
      allowed: false,
      statusCode: 401,
      body: { error: 'User account not found' },
    };
  }

  const effectivePlan = getEffectivePlan(user);
  const limits = PLAN_LIMITS[effectivePlan];
  const limit = Number(limits?.[limitKey] ?? 0);
  const periodKey = getCurrentPeriodKey();
  const usage = await getUserUsage(pool, userId, periodKey);
  const used = Number(usage?.[counterField] ?? 0);

  if (used >= limit) {
    const displayLabel = formatFeatureLabel(featureName);
    return {
      allowed: false,
      statusCode: 402,
      body: {
        error: `${displayLabel} quota reached (${used}/${limit} on ${effectivePlan} plan). Upgrade to Pro for higher limits.`,
        code: 'UPGRADE_REQUIRED',
        requiredPlan: 'pro',
        feature: featureName,
        used,
        limit,
        periodKey,
      },
    };
  }

  return {
    allowed: true,
    user,
    effectivePlan,
    limits,
    usage,
    used,
    limit,
    periodKey,
  };
}

/**
 * Middleware enforcing a monthly UTC usage quota against PLAN_LIMITS.
 */
export function checkQuota(counterField, limitKey, featureName, options = {}) {
  return async (req, res, next) => {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const check = await verifyUserQuota({
        pool: options.pool || null,
        userId: req.user.id,
        counterField,
        limitKey,
        featureName,
      });

      if (!check.allowed) {
        return res.status(check.statusCode).json(check.body);
      }

      req.userPlan = {
        user: check.user,
        effectivePlan: check.effectivePlan,
        limits: check.limits,
        usage: check.usage,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Middleware requiring fresh role === 'admin' verification from PostgreSQL.
 */
export function requireAdmin(options = {}) {
  return async (req, res, next) => {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const pool = await resolvePool(options.pool);
      const user = await loadFreshUserPlanRow(pool, req.user.id);
      if (!user || user.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: administrator privileges required.' });
      }

      req.adminUser = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
