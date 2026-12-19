import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  ensureBillingAndAdminTables,
  getEffectivePlan,
} from '../billing/planService.js';

const TOKEN_PREFIX = 'v1';
const STATE_PURPOSE = 'github_oauth';

let githubColumnsEnsured = false;

/**
 * Ensures GitHub OAuth columns exist on the users table.
 */
export async function ensureGithubUserColumns(pool) {
  if (githubColumnsEnsured || !pool) return;

  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS github_id TEXT,
      ADD COLUMN IF NOT EXISTS github_username TEXT,
      ADD COLUMN IF NOT EXISTS github_avatar_url TEXT,
      ADD COLUMN IF NOT EXISTS github_token_enc TEXT,
      ADD COLUMN IF NOT EXISTS github_connected_at TIMESTAMPTZ;
  `);

  githubColumnsEnsured = true;
}

/**
 * Derives a 32-byte AES-256 key using SHA-256 from GITHUB_TOKEN_SECRET or JWT_SECRET.
 */
export function deriveEncryptionKey(secretOverride) {
  const secret = String(
    secretOverride ?? process.env.GITHUB_TOKEN_SECRET ?? process.env.JWT_SECRET ?? ''
  ).trim();
  if (!secret) {
    throw new Error('Token encryption secret is not configured');
  }
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * Encrypts a GitHub OAuth access token using AES-256-GCM.
 */
export function encryptGithubToken(plaintextToken, secretOverride) {
  const clean = String(plaintextToken || '').trim();
  if (!clean) {
    throw new Error('Cannot encrypt an empty GitHub token');
  }

  const key = deriveEncryptionKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${TOKEN_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

/**
 * Decrypts a stored AES-256-GCM GitHub OAuth token payload.
 */
export function decryptGithubToken(encryptedValue, secretOverride) {
  const raw = String(encryptedValue || '').trim();
  if (!raw) return null;

  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) {
    throw new Error('Malformed encrypted GitHub token');
  }

  const [, ivHex, tagHex, cipherHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(cipherHex, 'hex');

  if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
    throw new Error('Invalid encrypted GitHub token structure');
  }

  const key = deriveEncryptionKey(secretOverride);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return plaintext || null;
}

/**
 * Reads GitHub OAuth client configuration from environment variables.
 */
export function getGithubOAuthConfig() {
  const clientId = String(process.env.GITHUB_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.GITHUB_CLIENT_SECRET || '').trim();
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
  };
}

/**
 * Signs a short-lived 10-minute OAuth CSRF state JWT bound to a user ID.
 */
export function signGithubOAuthState(userId, secretOverride) {
  const secret = String(secretOverride ?? process.env.JWT_SECRET ?? '').trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  if (!userId) {
    throw new Error('userId is required to sign OAuth state');
  }

  return jwt.sign({ userId: String(userId), purpose: STATE_PURPOSE }, secret, {
    algorithm: 'HS256',
    expiresIn: '10m',
  });
}

/**
 * Verifies a GitHub OAuth state JWT and extracts { userId }.
 */
export function verifyGithubOAuthState(stateToken, secretOverride) {
  const secret = String(secretOverride ?? process.env.JWT_SECRET ?? '').trim();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }

  const payload = jwt.verify(String(stateToken || ''), secret, {
    algorithms: ['HS256'],
  });

  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.purpose !== STATE_PURPOSE ||
    typeof payload.userId !== 'string' ||
    !payload.userId
  ) {
    throw new Error('Invalid OAuth state payload');
  }

  return { userId: payload.userId };
}

/**
 * Computes the public callback URL for GitHub OAuth.
 */
export function buildGithubRedirectUri(req) {
  const configuredPublicUrl = String(process.env.BACKEND_PUBLIC_URL || '').trim();
  if (configuredPublicUrl) {
    return `${configuredPublicUrl.replace(/\/+$/, '')}/api/github/callback`;
  }

  const rawProto = req?.get?.('x-forwarded-proto') || req?.protocol || 'https';
  const proto = String(rawProto).split(',')[0].trim() || 'https';
  const rawHost = req?.get?.('x-forwarded-host') || req?.get?.('host') || 'localhost:5000';
  const host = String(rawHost).split(',')[0].trim();

  return `${proto}://${host}/api/github/callback`;
}

/**
 * Constructs the GitHub OAuth authorization redirect URL.
 */
export function buildGithubAuthorizeUrl({ clientId, redirectUri, state }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'repo read:user',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

/**
 * Maps raw GitHub API repository payloads into clean client metadata objects.
 */
export function mapGithubReposResponse(rawRepos) {
  if (!Array.isArray(rawRepos)) return [];
  return rawRepos
    .filter((repo) => repo && typeof repo === 'object' && repo.html_url)
    .map((repo) => ({
      id: repo.id,
      name: String(repo.name || ''),
      fullName: String(repo.full_name || repo.name || ''),
      private: Boolean(repo.private),
      defaultBranch: String(repo.default_branch || 'main'),
      updatedAt: repo.updated_at || null,
      htmlUrl: String(repo.html_url),
    }));
}

/**
 * Returns the primary frontend base URL for post-OAuth redirects.
 */
export function getFrontendRedirectBase() {
  const raw = String(process.env.CLIENT_URL || 'http://localhost:5173')
    .split(',')[0]
    .trim()
    .replace(/\/+$/, '');
  return raw || 'http://localhost:5173';
}

/**
 * Retrieves and decrypts the connected GitHub token for a user, or returns null.
 */
export async function getUserGithubAccessToken(pool, userId) {
  if (!pool || !userId) return null;
  await ensureGithubUserColumns(pool);

  const { rows } = await pool.query(
    `SELECT github_token_enc
     FROM users
     WHERE id = $1`,
    [userId]
  );

  const encrypted = rows[0]?.github_token_enc;
  if (!encrypted) return null;

  try {
    return decryptGithubToken(encrypted);
  } catch {
    return null;
  }
}

/**
 * Middleware enforcing an active Pro (or Admin) plan before initiating GitHub OAuth connect.
 */
export function createGithubConnectProGuard({
  dbPool,
  ensureBillingFn = ensureBillingAndAdminTables,
  getEffectivePlanFn = getEffectivePlan,
} = {}) {
  return async function requireProForGithubConnect(req, res, next) {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const resolvedPool = dbPool || (await import('../../config/db.js')).default;
      await ensureBillingFn(resolvedPool);

      const { rows } = await resolvedPool.query(
        `SELECT id, role, plan, plan_status, plan_expires_at, pro_expires_at, deleted_at
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [req.user.id]
      );
      const user = rows[0] || null;
      if (!user || user.deleted_at) {
        return res.status(401).json({ error: 'User account not found' });
      }

      if (getEffectivePlanFn(user) !== 'pro') {
        return res.status(403).json({
          error: 'Upgrade to ShipCheck Pro to connect GitHub for Private GitHub Repository Audits.',
          code: 'PRO_REQUIRED',
          requiredPlan: 'pro',
          feature: 'private_repos',
        });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}
