import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimiter.js';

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
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email('Valid email is required').max(255).toLowerCase(),
    password: z.string().min(1, 'Password is required').max(72),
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

async function sendPasswordResetEmail({ toEmail, resetUrl }) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) return false;

  const senderEmail = String(process.env.MAIL_FROM_EMAIL || 'noreply@shipcheck.dev').trim();
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify({
      sender: { name: 'ShipCheck', email: senderEmail },
      to: [{ email: toEmail }],
      subject: 'Reset your ShipCheck password',
      htmlContent: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #18181b;">
          <h2 style="margin-bottom: 12px;">Reset your ShipCheck password</h2>
          <p>We received a request to reset your ShipCheck password. Click the button below to choose a new password (this link expires in 15 minutes):</p>
          <p style="margin: 20px 0;">
            <a href="${resetUrl}" style="display: inline-block; background: #10b981; color: #09090b; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">
              Reset Password
            </a>
          </p>
          <p style="font-size: 13px; color: #52525b;">Or copy and paste this URL into your browser:<br />${resetUrl}</p>
          <p style="font-size: 12px; color: #71717a;">If you did not request a password reset, you can safely ignore this email.</p>
        </div>
      `,
      textContent: `Reset your ShipCheck password\n\nOpen this link within 15 minutes to set a new password:\n${resetUrl}\n\nIf you did not request a password reset, you can safely ignore this email.`,
    }),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(`Brevo email API failed (${response.status}): ${bodyText.slice(0, 200)}`);
  }

  return true;
}

function signToken(user) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign({ sub: user.id, email: user.email }, secret, {
    algorithm: 'HS256',
    expiresIn: '7d',
  });
}

// POST /api/auth/register
router.post('/register', authLimiter, async (req, res, next) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { full_name, email, password } = parsed.data;

  try {
    const passwordHash = await bcrypt.hash(password, 12);

    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, full_name, email, created_at`,
      [full_name, email, passwordHash]
    );

    const user = rows[0];
    const token = signToken(user);

    return res.status(201).json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return next(err);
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
    const { rows } = await pool.query(
      `SELECT id, full_name, email, password_hash, created_at
       FROM users
       WHERE email = $1`,
      [email]
    );

    const user = rows[0];
    const hashToCompare = user ? user.password_hash : DUMMY_HASH;
    const isMatch = await bcrypt.compare(password, hashToCompare);

    if (!user || !isMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = signToken(user);

    return res.status(200).json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        created_at: user.created_at,
      },
    });
  } catch (err) {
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
    await ensurePasswordResetColumns();

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await bcrypt.hash(password, 12);

    const { rowCount } = await pool.query(
      `UPDATE users
       SET password_hash = $1,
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
    const { rows } = await pool.query(
      `SELECT id, full_name, email, created_at
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.status(200).json({ user: rows[0] });
  } catch (err) {
    return next(err);
  }
});

export default router;
