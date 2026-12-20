import crypto from 'node:crypto';
import net from 'node:net';
import {
  ensureBillingAndAdminTables,
  grantTimedPro,
  recordAdminAuditLog,
} from '../billing/planService.js';
import { sendReferralRewardUnlockedEmail } from '../notifications/emailNotifier.js';

export const DEFAULT_APP_SETTINGS = {
  referral_required_count: 3,
  referral_reward_days: 30,
  referral_referee_trial_days: 7,
  referral_max_stacked_days: 180,
};

const REFERRAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Normalizes an email address for self-referral detection (strips Gmail dots and +tags).
 */
export function normalizeEmailForReferral(email) {
  const clean = String(email || '').trim().toLowerCase();
  const atIndex = clean.lastIndexOf('@');
  if (atIndex <= 0) return clean;

  let local = clean.slice(0, atIndex);
  let domain = clean.slice(atIndex + 1);

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    domain = 'gmail.com';
    const plusIndex = local.indexOf('+');
    if (plusIndex >= 0) {
      local = local.slice(0, plusIndex);
    }
    local = local.replace(/\./g, '');
  }

  return `${local}@${domain}`;
}

function expandIpv6ToHextets(ipv6) {
  const clean = String(ipv6 || '').toLowerCase();
  const [leftRaw, rightRaw] = clean.split('::');
  if (clean.split('::').length > 2) return null;

  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (let idx = 0; idx < tokens.length; idx += 1) {
      const tok = tokens[idx];
      if (tok.includes('.') && idx === tokens.length - 1 && net.isIPv4(tok)) {
        const octets = tok.split('.').map((o) => Number.parseInt(o, 10));
        out.push(((octets[0] << 8) | octets[1]).toString(16).padStart(4, '0'));
        out.push(((octets[2] << 8) | octets[3]).toString(16).padStart(4, '0'));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(tok.padStart(4, '0'));
      }
    }
    return out;
  };

  const left = parsePart(leftRaw);
  const right = rightRaw !== undefined ? parsePart(rightRaw) : null;
  if (!left) return null;

  if (right === null) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill('0000'), ...right];
}

/**
 * Normalizes IPv4-mapped IPv6 (`::ffff:a.b.c.d` -> `a.b.c.d`) and collapses IPv6
 * privacy/ephemeral interface identifiers to their canonical `/64` network prefix
 * before one-way HMAC hashing.
 */
export function normalizeIpForHashing(rawIp) {
  let clean = String(rawIp || '').split(',')[0].trim();
  if (!clean) return '';

  // Strip bracketed IPv6 with optional port: [2001:db8::1]:443
  const bracketed = clean.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) {
    clean = bracketed[1];
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(clean)) {
    // Strip IPv4 :port
    clean = clean.replace(/:\d+$/, '');
  }

  // Strip IPv6 zone ID (e.g. %eth0)
  const zoneIndex = clean.indexOf('%');
  if (zoneIndex >= 0) {
    clean = clean.slice(0, zoneIndex);
  }
  clean = clean.toLowerCase().trim();

  if (net.isIPv4(clean)) {
    return clean;
  }

  if (net.isIPv6(clean)) {
    const hextets = expandIpv6ToHextets(clean);
    if (!hextets) return clean;

    // Normalize IPv4-mapped IPv6 (0000:0000:0000:0000:0000:ffff:xxxx:yyyy -> a.b.c.d)
    if (
      hextets[0] === '0000' &&
      hextets[1] === '0000' &&
      hextets[2] === '0000' &&
      hextets[3] === '0000' &&
      hextets[4] === '0000' &&
      hextets[5] === 'ffff'
    ) {
      const hi = Number.parseInt(hextets[6], 16);
      const lo = Number.parseInt(hextets[7], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }

    // Normalize loopback ::1 cleanly to 127.0.0.1
    if (hextets.slice(0, 7).every((h) => h === '0000') && hextets[7] === '0001') {
      return '127.0.0.1';
    }

    // Collapse ephemeral IPv6 host/privacy suffix to stable /64 subnet prefix
    return `${hextets.slice(0, 4).join(':')}::/64`;
  }

  return clean;
}

/**
 * Computes a one-way HMAC-SHA256 hash of a normalized client IP so raw IPs are never stored for referrals.
 */
export function hashSignupIp(rawIp) {
  const normalized = normalizeIpForHashing(rawIp);
  if (!normalized) return null;
  const secret =
    String(process.env.IP_HASH_SECRET || process.env.JWT_SECRET || '').trim() ||
    'shipcheck-referral-ip-secret';
  return crypto.createHmac('sha256', secret).update(normalized, 'utf8').digest('hex');
}

/**
 * Extracts the best client IP string from an Express request and returns its HMAC hash.
 */
export function getRequestIpHash(req) {
  if (!req) return null;
  const raw = req.ip || req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '';
  return hashSignupIp(raw);
}

/**
 * Masks an email address for privacy in referral summaries (e.g. a***@gmail.com).
 */
export function maskEmail(email) {
  const clean = String(email || '').trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  return `${local[0]}***@${domain}`;
}

/**
 * Generates an unambiguous uppercase referral code like SC-XXXXXX.
 */
export function generateReferralCode() {
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
  }
  return `SC-${suffix}`;
}

/**
 * Lazily assigns a unique SC-XXXXXX referral code to a user if missing.
 */
export async function ensureUserReferralCode(db, userId) {
  await ensureBillingAndAdminTables(db);
  const existing = await db.query('SELECT referral_code FROM users WHERE id = $1 LIMIT 1', [
    userId,
  ]);
  if (existing.rows[0]?.referral_code) {
    return existing.rows[0].referral_code;
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateReferralCode();
    try {
      const updated = await db.query(
        `UPDATE users
         SET referral_code = $1
         WHERE id = $2 AND referral_code IS NULL
         RETURNING referral_code`,
        [candidate, userId]
      );
      if (updated.rows[0]?.referral_code) {
        return updated.rows[0].referral_code;
      }
      const recheck = await db.query('SELECT referral_code FROM users WHERE id = $1 LIMIT 1', [
        userId,
      ]);
      if (recheck.rows[0]?.referral_code) {
        return recheck.rows[0].referral_code;
      }
    } catch (err) {
      if (err?.code === '23505') continue;
      throw err;
    }
  }

  throw new Error('Could not generate a unique referral code.');
}

/**
 * Reads live referral/growth configuration from app_settings with safe defaults.
 */
export async function getAppSettings(db) {
  const result = { ...DEFAULT_APP_SETTINGS };
  try {
    const { rows } = await db.query('SELECT key, value FROM app_settings');
    for (const row of rows) {
      if (row.key in result) {
        const numeric = Number(row.value);
        if (Number.isFinite(numeric) && numeric > 0) {
          result[row.key] = Math.round(numeric);
        }
      }
    }
  } catch {
    // Fall back to safe defaults if table unavailable
  }
  return result;
}

/**
 * Attaches a referral on brand-new user signup (local or Google) with self-referral and IP-cluster checks.
 */
export async function attachReferralOnSignup(
  client,
  { newUser, referralCode, ipHash = null, grantTimedProFn = grantTimedPro }
) {
  const cleanCode = String(referralCode || '').trim().toUpperCase();
  if (!cleanCode || !newUser?.id) {
    return { attached: false };
  }

  const referrerRes = await client.query(
    `SELECT id, email, referral_code, deleted_at
     FROM users
     WHERE UPPER(referral_code) = $1
       AND deleted_at IS NULL
     LIMIT 1`,
    [cleanCode]
  );

  const referrer = referrerRes.rows[0];
  if (!referrer || referrer.id === newUser.id) {
    return { attached: false };
  }

  // Self-referral check via normalized email (including Gmail dot/+tag aliases)
  if (normalizeEmailForReferral(referrer.email) === normalizeEmailForReferral(newUser.email)) {
    await client.query(
      `INSERT INTO referrals (referrer_id, referee_id, referral_code_used, status, flag_reason, signup_ip_hash)
       VALUES ($1, $2, $3, 'flagged', 'matching_normalized_email', $4)
       ON CONFLICT (referee_id) DO NOTHING`,
      [referrer.id, newUser.id, cleanCode, ipHash || null]
    );
    return {
      attached: true,
      status: 'flagged',
      flag_reason: 'matching_normalized_email',
      trialGranted: false,
    };
  }

  // Campus Wi-Fi safe IP cluster guard: >= 2 other referrals by same referrer in last 7 days
  if (ipHash) {
    const clusterRes = await client.query(
      `SELECT COUNT(*)::int AS cnt
       FROM referrals
       WHERE referrer_id = $1
         AND signup_ip_hash = $2
         AND created_at >= NOW() - INTERVAL '7 days'`,
      [referrer.id, ipHash]
    );
    if (Number(clusterRes.rows[0]?.cnt ?? 0) >= 2) {
      await client.query(
        `INSERT INTO referrals (referrer_id, referee_id, referral_code_used, status, flag_reason, signup_ip_hash)
         VALUES ($1, $2, $3, 'flagged', 'shared_ip_cluster', $4)
         ON CONFLICT (referee_id) DO NOTHING`,
        [referrer.id, newUser.id, cleanCode, ipHash]
      );
      await client.query(
        'UPDATE users SET referred_by_user_id = $1 WHERE id = $2 AND referred_by_user_id IS NULL',
        [referrer.id, newUser.id]
      );
      return {
        attached: true,
        status: 'flagged',
        flag_reason: 'shared_ip_cluster',
        trialGranted: false,
      };
    }
  }

  const settings = await getAppSettings(client);
  await client.query(
    `INSERT INTO referrals (referrer_id, referee_id, referral_code_used, status, signup_ip_hash)
     VALUES ($1, $2, $3, 'pending', $4)
     ON CONFLICT (referee_id) DO NOTHING`,
    [referrer.id, newUser.id, cleanCode, ipHash || null]
  );

  await client.query(
    'UPDATE users SET referred_by_user_id = $1 WHERE id = $2 AND referred_by_user_id IS NULL',
    [referrer.id, newUser.id]
  );

  const trialGrant = await grantTimedProFn(
    client,
    newUser.id,
    settings.referral_referee_trial_days,
    { maxStackedDays: settings.referral_max_stacked_days }
  );

  return {
    attached: true,
    status: 'pending',
    trialGranted: Boolean(trialGrant.updated),
    trialDays: settings.referral_referee_trial_days,
    pro_expires_at: trialGrant.pro_expires_at,
  };
}

/**
 * Checks if a referrer has reached `referral_required_count` unrewarded qualified referrals
 * and grants `referral_reward_days` atomically.
 */
export async function maybeRewardReferrer(
  client,
  referrerId,
  { settings, grantTimedProFn = grantTimedPro }
) {
  const effectiveSettings = settings || (await getAppSettings(client));
  const required = Math.max(1, Number(effectiveSettings.referral_required_count || 3));
  const rewardDays = Math.max(1, Number(effectiveSettings.referral_reward_days || 30));

  const qualifiedRes = await client.query(
    `SELECT id
     FROM referrals
     WHERE referrer_id = $1
       AND status = 'qualified'
       AND rewarded_at IS NULL
     ORDER BY qualified_at ASC NULLS LAST, created_at ASC
     FOR UPDATE`,
    [referrerId]
  );

  if (qualifiedRes.rows.length < required) {
    return { rewardedReferrer: false, unrewardedQualifiedCount: qualifiedRes.rows.length };
  }

  const batchIds = qualifiedRes.rows.slice(0, required).map((r) => r.id);
  await client.query(
    `UPDATE referrals
     SET rewarded_at = NOW()
     WHERE id = ANY($1::uuid[])`,
    [batchIds]
  );

  const grantRes = await grantTimedProFn(client, referrerId, rewardDays, {
    maxStackedDays: effectiveSettings.referral_max_stacked_days,
  });

  await recordAdminAuditLog(client, {
    adminId: null,
    targetUserId: referrerId,
    action: 'referral_reward_granted',
    reason: `Unlocked ${rewardDays}d Pro from ${required} qualified referrals`,
    metadata: {
      rewardedReferralIds: batchIds,
      daysGranted: rewardDays,
      pro_expires_at: grantRes.pro_expires_at,
      preservedPermanent: grantRes.preservedPermanent,
    },
  });

  return {
    rewardedReferrer: true,
    rewardDays,
    requiredCount: required,
    rewardedReferralIds: batchIds,
    pro_expires_at: grantRes.pro_expires_at,
    preservedPermanent: Boolean(grantRes.preservedPermanent),
    referrerEmail: grantRes.user?.email || null,
  };
}

/**
 * Qualifies a pending referral on the referee's first successful audit and triggers referrer reward at threshold N.
 */
export async function qualifyReferralOnFirstAudit(
  userId,
  { pool, grantTimedProFn = grantTimedPro, sendRewardEmailFn = sendReferralRewardUnlockedEmail } = {}
) {
  if (!userId || !pool) return { qualified: false };

  await ensureBillingAndAdminTables(pool);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const refRes = await client.query(
      `SELECT r.id, r.referrer_id, r.referee_id, r.status, u.email_verified, u.auth_provider
       FROM referrals r
       JOIN users u ON u.id = r.referee_id
       WHERE r.referee_id = $1
         AND r.status = 'pending'
       FOR UPDATE`,
      [userId]
    );

    const referral = refRes.rows[0];
    if (!referral) {
      await client.query('COMMIT');
      return { qualified: false, reason: 'no_pending_referral' };
    }

    await client.query(
      `UPDATE referrals
       SET status = 'qualified',
           qualified_at = NOW()
       WHERE id = $1`,
      [referral.id]
    );

    const settings = await getAppSettings(client);
    const rewardRes = await maybeRewardReferrer(client, referral.referrer_id, {
      settings,
      grantTimedProFn,
    });

    await client.query('COMMIT');

    if (rewardRes.rewardedReferrer && rewardRes.referrerEmail) {
      void sendRewardEmailFn({
        toEmail: rewardRes.referrerEmail,
        daysEarned: rewardRes.rewardDays,
        proExpiresAt: rewardRes.pro_expires_at,
        isPermanentPro: rewardRes.preservedPermanent,
        qualifiedCount: rewardRes.requiredCount,
      });
    }

    return {
      qualified: true,
      referralId: referral.id,
      ...rewardRes,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Atomically redeems an active beta invite code for a user.
 */
export async function redeemBetaInviteCode({
  pool,
  userId,
  code,
  grantTimedProFn = grantTimedPro,
}) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanCode) {
    const err = new Error('Please enter an invite code.');
    err.statusCode = 400;
    throw err;
  }

  await ensureBillingAndAdminTables(pool);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const codeRes = await client.query(
      `SELECT id, code, duration_days, max_uses, used_count, expires_at, is_active
       FROM beta_invite_codes
       WHERE UPPER(code) = $1
       FOR UPDATE`,
      [cleanCode]
    );

    const codeRow = codeRes.rows[0];
    if (!codeRow) {
      const err = new Error('Invalid invite code.');
      err.statusCode = 404;
      throw err;
    }

    if (!codeRow.is_active) {
      const err = new Error('This invite code is no longer active.');
      err.statusCode = 400;
      throw err;
    }

    if (codeRow.expires_at && new Date(codeRow.expires_at).getTime() <= Date.now()) {
      const err = new Error('This invite code has expired.');
      err.statusCode = 400;
      throw err;
    }

    if (codeRow.max_uses !== null && Number(codeRow.used_count) >= Number(codeRow.max_uses)) {
      const err = new Error('This invite code has reached its maximum redemptions.');
      err.statusCode = 400;
      throw err;
    }

    const existingRedemption = await client.query(
      `SELECT id
       FROM beta_code_redemptions
       WHERE code_id = $1 AND user_id = $2
       LIMIT 1`,
      [codeRow.id, userId]
    );

    if (existingRedemption.rows[0]) {
      const err = new Error('You have already redeemed this invite code.');
      err.statusCode = 409;
      throw err;
    }

    await client.query(
      `INSERT INTO beta_code_redemptions (code_id, user_id)
       VALUES ($1, $2)`,
      [codeRow.id, userId]
    );

    await client.query(
      `UPDATE beta_invite_codes
       SET used_count = used_count + 1
       WHERE id = $1`,
      [codeRow.id]
    );

    const grantResult = await grantTimedProFn(client, userId, codeRow.duration_days, {
      maxStackedDays: null,
    });

    await client.query('COMMIT');
    return {
      ok: true,
      code: codeRow.code,
      durationDays: Number(codeRow.duration_days),
      pro_expires_at: grantResult.pro_expires_at,
      preservedPermanent: Boolean(grantResult.preservedPermanent),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Admin action: approves a flagged/pending referral, grants referee trial if not yet given,
 * qualifies if referee already completed an audit, and rewards referrer if threshold met.
 */
export async function approveReferralById({
  pool,
  referralId,
  adminId,
  reason = 'Approved by admin',
  grantTimedProFn = grantTimedPro,
  sendRewardEmailFn = sendReferralRewardUnlockedEmail,
}) {
  await ensureBillingAndAdminTables(pool);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const refRes = await client.query(
      `SELECT id, referrer_id, referee_id, status, flag_reason
       FROM referrals
       WHERE id = $1
       FOR UPDATE`,
      [referralId]
    );

    const referral = refRes.rows[0];
    if (!referral) {
      const err = new Error('Referral record not found.');
      err.statusCode = 404;
      throw err;
    }

    if (referral.status === 'revoked') {
      const err = new Error('Revoked referrals cannot be approved.');
      err.statusCode = 400;
      throw err;
    }

    const settings = await getAppSettings(client);
    const wasFlagged = referral.status === 'flagged';

    // Check if referee has already completed at least one real scan
    const scanRes = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM scan_runs WHERE user_id = $1',
      [referral.referee_id]
    );
    const hasCompletedScan = Number(scanRes.rows[0]?.cnt ?? 0) > 0;

    let nextStatus = referral.status;
    let rewardRes = { rewardedReferrer: false };

    if (wasFlagged) {
      await client.query(
        'UPDATE users SET referred_by_user_id = $1 WHERE id = $2 AND referred_by_user_id IS NULL',
        [referral.referrer_id, referral.referee_id]
      );
      await grantTimedProFn(client, referral.referee_id, settings.referral_referee_trial_days, {
        maxStackedDays: settings.referral_max_stacked_days,
      });
    }

    if (hasCompletedScan || referral.status === 'qualified') {
      nextStatus = 'qualified';
      await client.query(
        `UPDATE referrals
         SET status = 'qualified',
             flag_reason = NULL,
             qualified_at = COALESCE(qualified_at, NOW())
         WHERE id = $1`,
        [referral.id]
      );
      rewardRes = await maybeRewardReferrer(client, referral.referrer_id, {
        settings,
        grantTimedProFn,
      });
    } else {
      nextStatus = 'pending';
      await client.query(
        `UPDATE referrals
         SET status = 'pending',
             flag_reason = NULL
         WHERE id = $1`,
        [referral.id]
      );
    }

    await recordAdminAuditLog(client, {
      adminId,
      targetUserId: referral.referrer_id,
      action: 'approve_referral',
      reason,
      metadata: {
        referralId: referral.id,
        refereeId: referral.referee_id,
        previousStatus: referral.status,
        nextStatus,
        rewardedReferrer: Boolean(rewardRes.rewardedReferrer),
      },
    });

    await client.query('COMMIT');

    if (rewardRes.rewardedReferrer && rewardRes.referrerEmail) {
      void sendRewardEmailFn({
        toEmail: rewardRes.referrerEmail,
        daysEarned: rewardRes.rewardDays,
        proExpiresAt: rewardRes.pro_expires_at,
        isPermanentPro: rewardRes.preservedPermanent,
        qualifiedCount: rewardRes.requiredCount,
      });
    }

    return { ok: true, status: nextStatus, ...rewardRes };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
