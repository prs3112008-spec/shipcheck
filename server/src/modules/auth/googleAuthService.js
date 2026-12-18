import { OAuth2Client } from 'google-auth-library';
import { ensureBillingAndAdminTables } from '../billing/planService.js';

let googleColumnsEnsured = false;
let ensureGoogleColumnsPromise = null;

/**
 * Idempotently adds Google OAuth columns and makes password_hash nullable on users.
 */
export async function ensureGoogleAuthColumns(pool) {
  if (googleColumnsEnsured || !pool) return;
  if (ensureGoogleColumnsPromise) return ensureGoogleColumnsPromise;

  ensureGoogleColumnsPromise = (async () => {
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE,
        ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local',
        ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT false;
    `);
    await pool.query(`
      ALTER TABLE users
        ALTER COLUMN password_hash DROP NOT NULL;
    `);
    googleColumnsEnsured = true;
  })().finally(() => {
    ensureGoogleColumnsPromise = null;
  });

  return ensureGoogleColumnsPromise;
}

/**
 * Formats a database user row into the safe public/auth user payload.
 */
export function sanitizeAuthUser(row) {
  if (!row) return null;
  const hasPassword = Boolean(row.password_hash);
  const authProvider =
    row.auth_provider ||
    (row.google_id ? (hasPassword ? 'hybrid' : 'google') : 'local');

  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    has_password: hasPassword,
    auth_provider: authProvider,
    created_at: row.created_at,
  };
}

/**
 * Verifies a Google Identity Services ID token strictly server-side.
 */
export async function verifyGoogleIdToken({
  credential,
  clientId = process.env.GOOGLE_CLIENT_ID,
  oauthClient = null,
}) {
  const cleanClientId = String(clientId || '').trim();
  if (!cleanClientId) {
    const err = new Error('Google Sign-In is not configured on this server.');
    err.statusCode = 503;
    err.code = 'GOOGLE_AUTH_NOT_CONFIGURED';
    throw err;
  }

  const cleanCredential = typeof credential === 'string' ? credential.trim() : '';
  if (!cleanCredential) {
    const err = new Error('Google credential token is required.');
    err.statusCode = 400;
    err.code = 'MISSING_GOOGLE_CREDENTIAL';
    throw err;
  }

  const verifier = oauthClient || new OAuth2Client(cleanClientId);
  let payload;
  try {
    const ticket = await verifier.verifyIdToken({
      idToken: cleanCredential,
      audience: cleanClientId,
    });
    payload = ticket?.getPayload?.() || null;
  } catch {
    const err = new Error('Invalid or expired Google Sign-In token.');
    err.statusCode = 401;
    err.code = 'INVALID_GOOGLE_TOKEN';
    throw err;
  }

  if (!payload?.sub || !payload?.email) {
    const err = new Error('Google account token is missing required identity fields.');
    err.statusCode = 401;
    err.code = 'INCOMPLETE_GOOGLE_PROFILE';
    throw err;
  }

  if (payload.email_verified !== true) {
    const err = new Error('Your Google account email must be verified to sign in.');
    err.statusCode = 403;
    err.code = 'GOOGLE_EMAIL_UNVERIFIED';
    throw err;
  }

  const normalizedEmail = String(payload.email).trim().toLowerCase();
  const displayName =
    String(payload.name || '').trim().slice(0, 100) ||
    normalizedEmail.split('@')[0].slice(0, 100) ||
    'ShipCheck User';

  return {
    sub: String(payload.sub).trim(),
    email: normalizedEmail,
    name: displayName,
  };
}

/**
 * Signs in, links an existing email account (preserving role/plan/password_hash), or creates a new Google user.
 */
export async function authenticateWithGoogle({
  pool,
  credential,
  clientId = process.env.GOOGLE_CLIENT_ID,
  oauthClient = null,
  ensureColumnsFn = ensureGoogleAuthColumns,
  ensureBillingFn = ensureBillingAndAdminTables,
}) {
  const googleProfile = await verifyGoogleIdToken({
    credential,
    clientId,
    oauthClient,
  });

  await ensureColumnsFn(pool);
  await ensureBillingFn(pool);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Lookup by google_id first
    const byGoogleRes = await client.query(
      `SELECT id, full_name, email, password_hash, google_id, auth_provider, email_verified, role, plan, created_at
       FROM users
       WHERE google_id = $1
       LIMIT 1`,
      [googleProfile.sub]
    );

    if (byGoogleRes.rows[0]) {
      let userRow = byGoogleRes.rows[0];
      if (!userRow.email_verified) {
        const updated = await client.query(
          `UPDATE users
           SET email_verified = TRUE
           WHERE id = $1
           RETURNING id, full_name, email, password_hash, google_id, auth_provider, email_verified, role, plan, created_at`,
          [userRow.id]
        );
        userRow = updated.rows[0] || userRow;
      }
      await client.query('COMMIT');
      return { user: sanitizeAuthUser(userRow), rawUser: userRow, created: false, linked: false };
    }

    // 2. Lookup case-insensitively by email and link without overwriting role, plan, or password_hash
    const byEmailRes = await client.query(
      `SELECT id, full_name, email, password_hash, google_id, auth_provider, email_verified, role, plan, created_at
       FROM users
       WHERE LOWER(email) = LOWER($1)
       LIMIT 1`,
      [googleProfile.email]
    );

    if (byEmailRes.rows[0]) {
      const existing = byEmailRes.rows[0];
      if (existing.google_id && existing.google_id !== googleProfile.sub) {
        const err = new Error('This email is already linked to a different Google account.');
        err.statusCode = 409;
        err.code = 'GOOGLE_ACCOUNT_CONFLICT';
        throw err;
      }

      const nextProvider = existing.password_hash ? 'hybrid' : 'google';
      const linkedRes = await client.query(
        `UPDATE users
         SET google_id = $1,
             email_verified = TRUE,
             auth_provider = $2,
             full_name = COALESCE(NULLIF(TRIM(full_name), ''), $3)
         WHERE id = $4
         RETURNING id, full_name, email, password_hash, google_id, auth_provider, email_verified, role, plan, created_at`,
        [googleProfile.sub, nextProvider, googleProfile.name, existing.id]
      );
      const linkedRow = linkedRes.rows[0];
      await client.query('COMMIT');
      return { user: sanitizeAuthUser(linkedRow), rawUser: linkedRow, created: false, linked: true };
    }

    // 3. Create new passwordless free-tier user
    const insertedRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, google_id, auth_provider, email_verified)
       VALUES ($1, $2, NULL, $3, 'google', TRUE)
       RETURNING id, full_name, email, password_hash, google_id, auth_provider, email_verified, role, plan, created_at`,
      [googleProfile.name, googleProfile.email, googleProfile.sub]
    );
    const createdRow = insertedRes.rows[0];
    await client.query('COMMIT');
    return { user: sanitizeAuthUser(createdRow), rawUser: createdRow, created: true, linked: false };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
