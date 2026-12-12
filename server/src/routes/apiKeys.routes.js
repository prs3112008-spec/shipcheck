import { Router } from 'express';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { generateApiKey } from '../modules/auth/apiKeyService.js';

const router = Router();
const MAX_ACTIVE_KEYS_PER_USER = 5;

router.use(authenticate, (req, res, next) => {
  if (req.user?.authType === 'api_key') {
    return res.status(403).json({
      error: 'Scoped CI/CD API keys cannot manage API keys. Sign in to the dashboard.',
    });
  }
  return next();
});

router.get('/', async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, name, key_prefix, last_used_at, revoked_at, created_at
       FROM user_api_keys
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    return res.json({ keys: result.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const name = rawName ? rawName.slice(0, 80) : 'GitHub Actions CI';

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS active_count
       FROM user_api_keys
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [req.user.id]
    );

    if ((countResult.rows[0]?.active_count || 0) >= MAX_ACTIVE_KEYS_PER_USER) {
      return res.status(400).json({
        error: `Maximum of ${MAX_ACTIVE_KEYS_PER_USER} active API keys allowed. Revoke an unused key first.`,
      });
    }

    const { rawKey, keyHash, keyPrefix } = generateApiKey();
    const insertResult = await pool.query(
      `INSERT INTO user_api_keys (user_id, name, key_prefix, key_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, key_prefix, last_used_at, revoked_at, created_at`,
      [req.user.id, name, keyPrefix, keyHash]
    );

    return res.status(201).json({
      key: insertResult.rows[0],
      plaintext_key: rawKey,
    });
  } catch (err) {
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const keyId = String(req.params.id || '').trim();
    const revokeResult = await pool.query(
      `UPDATE user_api_keys
       SET revoked_at = NOW()
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
       RETURNING id, name, key_prefix, revoked_at`,
      [keyId, req.user.id]
    );

    if (revokeResult.rowCount === 0) {
      return res.status(404).json({
        error: 'Active API key not found or already revoked.',
      });
    }

    return res.json({
      revoked: true,
      key: revokeResult.rows[0],
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
