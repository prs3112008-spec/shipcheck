import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import {
  hashApiKey,
  isValidApiKeyFormat,
  verifyApiKeyHash,
} from '../modules/auth/apiKeyService.js';

export async function authenticate(req, res, next) {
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
      const lookupHash = hashApiKey(candidateApiKey);
      const keyResult = await pool.query(
        `SELECT k.id AS key_id, k.key_hash, u.id, u.email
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

      const updateResult = await pool.query(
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

  try {
    const decoded = jwt.verify(bearerToken, secret, { algorithms: ['HS256'] });
    req.user = {
      ...decoded,
      id: decoded.sub,
      authType: 'jwt',
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
