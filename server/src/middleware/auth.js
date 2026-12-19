import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import {
  hashApiKey,
  isValidApiKeyFormat,
  verifyApiKeyHash,
} from '../modules/auth/apiKeyService.js';
import { ensureBillingAndAdminTables } from '../modules/billing/planService.js';
import { isUserSuspended, verifySessionAccess } from '../modules/auth/sessionGuard.js';

export { isUserSuspended, verifySessionAccess };

export function createAuthenticateMiddleware({ dbPool = pool } = {}) {
  return async function authenticateMiddleware(req, res, next) {
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerApiKey = String(req.headers['x-api-key'] || '').trim();
    const candidateApiKey = headerApiKey || (bearerToken.startsWith('sc_live_') ? bearerToken : '');

    if (candidateApiKey) {
      if (!isValidApiKeyFormat(candidateApiKey)) {
        return res.status(401).json({ error: 'Invalid API key format.' });
      }

      try {
        await ensureBillingAndAdminTables(dbPool);
        const lookupHash = hashApiKey(candidateApiKey);
        const keyResult = await dbPool.query(
          `SELECT k.id AS key_id, k.key_hash, u.id, u.email,
                  u.deleted_at, u.suspended_at, u.suspended_until, u.suspended_reason, u.token_version
           FROM user_api_keys k
           JOIN users u ON u.id = k.user_id
           WHERE k.key_hash = $1 AND k.revoked_at IS NULL
           LIMIT 1`,
          [lookupHash]
        );

        const row = keyResult.rows[0];
        if (!row || !verifyApiKeyHash(candidateApiKey, row.key_hash)) {
          return res.status(401).json({ error: 'Invalid or revoked API key.' });
        }

        const access = verifySessionAccess(row, null, { checkTokenVersion: false });
        if (!access.ok) {
          return res.status(access.statusCode).json(access.body);
        }

        const updateResult = await dbPool.query(
          'UPDATE user_api_keys SET last_used_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
          [row.key_id]
        );
        if (updateResult.rowCount === 0) {
          return res.status(401).json({ error: 'Invalid or revoked API key.' });
        }

        req.user = {
          id: row.id,
          email: row.email,
          authType: 'api_key',
          apiKeyId: row.key_id,
        };
        return next();
      } catch (err) {
        return next(err);
      }
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      console.error('FATAL: JWT_SECRET is not configured.');
      return res.status(500).json({ error: 'Server authentication misconfiguration' });
    }

    if (!bearerToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    let decoded;
    try {
      decoded = jwt.verify(bearerToken, secret, { algorithms: ['HS256'] });
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }

    try {
      await ensureBillingAndAdminTables(dbPool);
      const userRes = await dbPool.query(
        `SELECT id, email, deleted_at, suspended_at, suspended_until, suspended_reason, token_version
         FROM users
         WHERE id = $1
         LIMIT 1`,
        [decoded.sub]
      );

      const userRow = userRes.rows[0] || null;
      const access = verifySessionAccess(userRow, decoded, { checkTokenVersion: true });
      if (!access.ok) {
        return res.status(access.statusCode).json(access.body);
      }

      req.user = {
        ...decoded,
        id: userRow.id,
        email: userRow.email,
        authType: 'jwt',
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export const authenticate = createAuthenticateMiddleware({ dbPool: pool });
