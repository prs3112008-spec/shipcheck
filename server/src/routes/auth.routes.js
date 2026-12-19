import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate, isUserSuspended } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimiter.js';
import {
  validateProfileUpdate,
  validateChangePassword,
  validateAccountDeletion,
} from '../modules/auth/accountValidation.js';
import {
  authenticateWithGoogle,
  ensureGoogleAuthColumns,
  sanitizeAuthUser,
} from '../modules/auth/googleAuthService.js';
import { ensureBillingAndAdminTables, getEffectivePlan } from '../modules/billing/planService.js';
import {
  attachReferralOnSignup,
  ensureUserReferralCode,
  getRequestIpHash,
} from '../modules/growth/growthService.js';
import { sendPasswordResetEmail } from '../modules/notifications/emailNotifier.js';

const router = Router();

// Precomputed dummy hash to equalize response timing when an email does not exist
const DUMMY_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uJ8h/7A4P4hN8uM2vE1yO4K3P9sL2x6W';

const registerSchema = z
  .object({
    full_name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(100),
    email: z.string().trim().email('Valid email is required').max(255).toLowerCase(),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(72, 'Password cannot exceed 72 characters'),
    referral_code: z.string().trim().max(32).optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email('Valid email is required').max(255).toLowerCase(),
    password: z.string().min(1, 'Password is required').max(72),
  })
  .strict();

const googleAuthSchema = z
  .object({
    credential: z.string().trim().min(10, 'Google credential token is required').max(8192),
    referral_code: z.string().trim().max(32).optional(),
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    email: z.string().trim().email('Valid email is required').max(255).toLowerCase(),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(16, 'Valid reset token is required').max(256),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(72, 'Password cannot exceed 72 characters'),
  })
  .strict();

let resetColumnsEnsured = false;
async function ensurePasswordResetColumns() {
  if (resetColumnsEnsured) return;

  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS reset_token_hash TEXT,
      ADD COLUMN IF NOT EXISTS reset_token_expires_at TIMESTAMPTZ;
  `);

  resetColumnsEnsured = true;
}

function signToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  const tokenVersion = Number(user?.token_version ?? 1);
  return jwt.sign({ sub: user.id, email: user.email, tv: tokenVersion }, secret, {
    algorithm: 'HS256',
    expiresIn: '7d',
  });
}

// POST /api/auth/register
router.post('/register', authLimiter, async (req, res, next) => {
  const rawBody =
    req.body && typeof req.body === 'object' && req.body.referralCode && !req.body.referral_code
      ? { ...req.body, referral_code: req.body.referralCode }
      : req.body;
  const parsed = registerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { full_name, email, password, referral_code: referralCode } = parsed.data;

  let client;
  try {
    await ensureGoogleAuthColumns(pool);
    await ensureBillingAndAdminTables(pool);
    const passwordHash = await bcrypt.hash(password, 12);
    const ipHash = getRequestIpHash(req);

    client = await pool.connect();
    await client.query('BEGIN');

    const { rows } = await client.query(
      `INSERT INTO users (full_name, email, password_hash, auth_provider)
       VALUES ($1, $2, $3, 'local')
       RETURNING id, full_name, email, password_hash, google_id, auth_provider,
                 role, plan, plan_expires_at, pro_expires_at, referral_code, token_version, created_at`,
      [full_name, email, passwordHash]
    );

    let user = rows[0];
    if (referralCode) {
      const refRes = await attachReferralOnSignup(client, {
        newUser: user,
        referralCode,
        ipHash,
      });
      if (refRes?.trialGranted && refRes.pro_expires_at) {
        user = {
          ...user,
          plan: 'pro',
          pro_expires_at: refRes.pro_expires_at,
          plan_expires_at: refRes.pro_expires_at,
        };
      }
    }

    await client.query('COMMIT');
    const token = signToken(user);

    return res.status(201).json({
      token,
      user: sanitizeAuthUser(user),
    });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return next(err);
  } finally {
    if (client) client.release();
  }
});

// POST /api/auth/login
router.post('/login', authLimiter, async (req, res, next) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { email, password } = parsed.data;

  try {
    await ensureGoogleAuthColumns(pool);
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `SELECT id, full_name, email, password_hash, google_id, auth_provider,
              role, plan, plan_expires_at, pro_expires_at, referral_code,
              deleted_at, suspended_at, suspended_until, suspended_reason, token_version, created_at
       FROM users
       WHERE LOWER(email) = LOWER($1)
       LIMIT 1`,
      [email]
    );

    const user = rows[0];
    if (user?.deleted_at) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user && !user.password_hash) {
      return res.status(401).json({
        error: 'This account uses Google Sign-In. Click Continue with Google.',
        code: 'GOOGLE_AUTH_ONLY',
      });
    }

    const hashToCompare = user ? user.password_hash : DUMMY_HASH;
    const isMatch = await bcrypt.compare(password, hashToCompare);

    if (!user || !isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (isUserSuspended(user)) {
      return res.status(403).json({
        error: user.suspended_reason
          ? `Account suspended: ${user.suspended_reason}`
          : 'Your account has been suspended.',
        code: 'ACCOUNT_SUSPENDED',
        reason: user.suspended_reason || null,
        suspended_until: user.suspended_until || null,
      });
    }

    const token = signToken(user);

    return res.status(200).json({
      token,
      user: sanitizeAuthUser(user),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/google
router.post('/google', authLimiter, async (req, res, next) => {
  if (!String(process.env.GOOGLE_CLIENT_ID || '').trim()) {
    return res.status(503).json({
      error: 'Google Sign-In is not configured on this server.',
      code: 'GOOGLE_AUTH_NOT_CONFIGURED',
    });
  }

  const rawBody =
    req.body && typeof req.body === 'object' && req.body.referralCode && !req.body.referral_code
      ? { ...req.body, referral_code: req.body.referralCode }
      : req.body;
  const parsed = googleAuthSchema.safeParse(rawBody || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    const { user, rawUser, created } = await authenticateWithGoogle({
      pool,
      credential: parsed.data.credential,
      referralCode: parsed.data.referral_code || null,
      ipHash: getRequestIpHash(req),
    });
    const token = signToken(rawUser || user);

    return res.status(created ? 201 : 200).json({
      token,
      user,
    });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.reason ? { reason: err.reason } : {}),
        ...(err.suspended_until ? { suspended_until: err.suspended_until } : {}),
      });
    }
    return next(err);
  }
});

// POST /api/auth/forgot-password
router.post('/forgot-password', authLimiter, async (req, res, next) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { email } = parsed.data;
  const emailConfigured = Boolean(
    process.env.BREVO_API_KEY || process.env.RESEND_API_KEY || process.env.SMTP_HOST
  );

  try {
    await ensurePasswordResetColumns();

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    const { rows } = await pool.query(
      `UPDATE users
       SET reset_token_hash = $1,
           reset_token_expires_at = NOW() + INTERVAL '15 minutes'
       WHERE email = $2
       RETURNING email`,
      [tokenHash, email]
    );

    if (rows[0] && process.env.BREVO_API_KEY) {
      const clientOrigin = String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
        .split(',')[0]
        .trim()
        .replace(/\/+$/, '');
      const resetUrl = `${clientOrigin}/?reset_token=${rawToken}`;
      try {
        await sendPasswordResetEmail({ toEmail: rows[0].email, resetUrl });
      } catch (mailErr) {
        console.error('Password reset email delivery failed:', mailErr.message);
      }
    }

    return res.status(200).json({
      message:
        'If an account exists for that email, a password reset link has been generated (valid for 15 minutes).',
      emailConfigured,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', authLimiter, async (req, res, next) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { token, password } = parsed.data;

  try {
    await ensureGoogleAuthColumns(pool);
    await ensurePasswordResetColumns();

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);

    const { rowCount } = await pool.query(
      `UPDATE users
       SET password_hash = $1,
           auth_provider = CASE WHEN google_id IS NOT NULL THEN 'hybrid' ELSE 'local' END,
           reset_token_hash = NULL,
           reset_token_expires_at = NULL
       WHERE reset_token_hash = $2
         AND reset_token_expires_at > NOW()`,
      [passwordHash, tokenHash]
    );

    if (rowCount === 0) {
      return res.status(400).json({ error: 'Invalid or expired password reset token.' });
    }

    return res.status(200).json({
      message: 'Password updated successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res, next) => {
  try {
    await ensureGoogleAuthColumns(pool);
    await ensureBillingAndAdminTables(pool);
    const { rows } = await pool.query(
      `SELECT id, full_name, email, password_hash, google_id, auth_provider,
              role, plan, plan_status, plan_expires_at, pro_expires_at, referral_code, created_at
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    const row = rows[0];
    if (!row.referral_code) {
      row.referral_code = await ensureUserReferralCode(pool, row.id).catch(() => null);
    }

    return res.status(200).json({
      user: {
        ...sanitizeAuthUser(row),
        effective_plan: getEffectivePlan(row),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/auth/profile
router.patch('/profile', authenticate, async (req, res, next) => {
  if (req.user?.authType === 'api_key') {
    return res.status(403).json({ error: 'API keys cannot modify account profile settings.' });
  }

  const parsed = validateProfileUpdate(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, details: parsed.details });
  }

  try {
    await ensureGoogleAuthColumns(pool);
    const { rows } = await pool.query(
      `UPDATE users
       SET full_name = $1
       WHERE id = $2
       RETURNING id, full_name, email, password_hash, google_id, auth_provider, created_at`,
      [parsed.data.fullName, req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    const row = rows[0];
    return res.status(200).json({
      user: {
        ...sanitizeAuthUser(row),
        fullName: row.full_name,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/change-password
router.post('/change-password', authenticate, async (req, res, next) => {
  if (req.user?.authType === 'api_key') {
    return res.status(403).json({ error: 'API keys cannot change account passwords.' });
  }

  const parsed = validateChangePassword(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, details: parsed.details });
  }

  const { currentPassword, newPassword } = parsed.data;

  try {
    await ensureGoogleAuthColumns(pool);
    const { rows } = await pool.query(
      `SELECT id, password_hash
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!user.password_hash) {
      return res.status(400).json({
        error: 'This account uses Google Sign-In. Click Continue with Google.',
        code: 'GOOGLE_AUTH_ONLY',
      });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      `UPDATE users
       SET password_hash = $1
       WHERE id = $2`,
      [newHash, req.user.id]
    );

    return res.status(200).json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/export
router.get('/export', authenticate, async (req, res, next) => {
  if (req.user?.authType === 'api_key') {
    return res.status(403).json({ error: 'API keys cannot export full account data.' });
  }

  try {
    const [userRes, projectsRes, scansRes, blueprintsRes, apiKeysRes] = await Promise.all([
      pool.query(
        `SELECT id, full_name, email, created_at
         FROM users
         WHERE id = $1`,
        [req.user.id]
      ),
      pool.query(
        `SELECT id, name, repo_url, live_url, alert_webhook_url, is_verified, verified_at, created_at
         FROM projects
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user.id]
      ),
      pool.query(
        `SELECT id, project_id, project_name, target_repo, target_url,
                overall_score, code_score, live_score, verdict,
                public_slug, is_public, report_json, created_at
         FROM scan_runs
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user.id]
      ),
      pool.query(
        `SELECT id, app_name, prompt_summary, docs_json, created_at
         FROM project_blueprints
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user.id]
      ),
      pool.query(
        `SELECT id, name, key_prefix, last_used_at, revoked_at, created_at
         FROM user_api_keys
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user.id]
      ),
    ]);

    const profileRow = userRes.rows[0];
    if (!profileRow) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.status(200).json({
      exportedAt: new Date().toISOString(),
      profile: {
        id: profileRow.id,
        email: profileRow.email,
        fullName: profileRow.full_name,
        createdAt: profileRow.created_at,
      },
      projects: projectsRes.rows,
      scanReports: scansRes.rows,
      blueprints: blueprintsRes.rows,
      apiKeys: apiKeysRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/auth/account
router.delete('/account', authenticate, async (req, res, next) => {
  if (req.user?.authType === 'api_key') {
    return res.status(403).json({ error: 'API keys cannot delete accounts.' });
  }

  const parsed = validateAccountDeletion(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, details: parsed.details });
  }

  let client;
  try {
    await ensureGoogleAuthColumns(pool);
    const { rows } = await pool.query(
      `SELECT id, password_hash
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (user.password_hash) {
      if (!parsed.data.password) {
        return res.status(400).json({ error: 'Password confirmation is required' });
      }
      const isMatch = await bcrypt.compare(parsed.data.password, user.password_hash);
      if (!isMatch) {
        return res.status(401).json({ error: 'Incorrect password' });
      }
    } else if (String(parsed.data.confirmation || '').trim() !== 'DELETE') {
      return res.status(400).json({
        error: 'Type DELETE to confirm deletion of your Google-linked account.',
      });
    }

    client = await pool.connect();
    await client.query('BEGIN');

    await client.query('DELETE FROM scan_runs WHERE user_id = $1', [req.user.id]);

    // Handle optional legacy `scans` table if present in DB schema
    await client.query('SAVEPOINT sp_legacy_scans');
    try {
      await client.query(
        'DELETE FROM scans WHERE project_id IN (SELECT id FROM projects WHERE user_id = $1)',
        [req.user.id]
      );
      await client.query('RELEASE SAVEPOINT sp_legacy_scans');
    } catch (legacyErr) {
      if (legacyErr.code === '42P01' || legacyErr.code === '42703') {
        await client.query('ROLLBACK TO SAVEPOINT sp_legacy_scans');
      } else {
        throw legacyErr;
      }
    }

    await client.query('DELETE FROM project_blueprints WHERE user_id = $1', [req.user.id]);
    await client.query('DELETE FROM user_api_keys WHERE user_id = $1', [req.user.id]);
    await client.query('DELETE FROM projects WHERE user_id = $1', [req.user.id]);
    await client.query('DELETE FROM users WHERE id = $1', [req.user.id]);

    await client.query('COMMIT');
    return res.status(200).json({ ok: true });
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

export default router;
