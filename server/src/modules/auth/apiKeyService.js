import crypto from 'node:crypto';

const API_KEY_PREFIX = 'sc_live_';
const API_KEY_REGEX = /^sc_live_[a-f0-9]{48}$/;

/**
 * Generates a new personal CI/CD API key.
 * Plaintext `rawKey` is returned once to the caller; only `keyHash` and `keyPrefix`
 * should ever be persisted in Neon PostgreSQL.
 */
export function generateApiKey() {
  const randomHex = crypto.randomBytes(24).toString('hex'); // 48 hex chars (192-bit entropy)
  const rawKey = `${API_KEY_PREFIX}${randomHex}`;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = `${rawKey.slice(0, 15)}...`;

  return {
    rawKey,
    keyHash,
    keyPrefix,
  };
}

export function isValidApiKeyFormat(token) {
  return typeof token === 'string' && API_KEY_REGEX.test(token.trim());
}

export function hashApiKey(rawKey) {
  return crypto
    .createHash('sha256')
    .update(String(rawKey || '').trim(), 'utf8')
    .digest('hex');
}

export function verifyApiKeyHash(rawKey, storedHash) {
  if (!isValidApiKeyFormat(rawKey) || typeof storedHash !== 'string' || storedHash.length !== 64) {
    return false;
  }

  const computedBuf = Buffer.from(hashApiKey(rawKey), 'hex');
  const storedBuf = Buffer.from(storedHash, 'hex');

  if (computedBuf.length !== storedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(computedBuf, storedBuf);
}
