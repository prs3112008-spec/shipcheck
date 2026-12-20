import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEmailForReferral,
  normalizeIpForHashing,
  hashSignupIp,
  attachReferralOnSignup,
  qualifyReferralOnFirstAudit,
  redeemBetaInviteCode,
} from './growthService.js';
import { grantTimedPro } from '../billing/planService.js';

function createMockDb(handler) {
  const queries = [];
  const client = {
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });
      if (/^(BEGIN|COMMIT|ROLLBACK|CREATE TABLE|ALTER TABLE|INSERT INTO app_settings)/i.test(normalized)) {
        return { rows: [], rowCount: 0 };
      }
      return handler(normalized, params);
    },
    release() {},
  };

  return {
    queries,
    async query(sql, params = []) {
      return client.query(sql, params);
    },
    async connect() {
      return client;
    },
  };
}

test('normalizeEmailForReferral collapses Gmail dots, +tags, and googlemail.com domain', () => {
  assert.equal(normalizeEmailForReferral('Alex.Founder+spam@gmail.com'), 'alexfounder@gmail.com');
  assert.equal(normalizeEmailForReferral('a.l.e.x+test@googlemail.com'), 'alex@gmail.com');
  assert.equal(normalizeEmailForReferral('User.Name+work@company.com'), 'user.name+work@company.com');
});

test('attachReferralOnSignup flags self-referral Gmail aliases without granting referee trial', async () => {
  const inserted = [];
  const db = createMockDb((sql, params) => {
    if (sql.includes('FROM users WHERE UPPER(referral_code) = $1')) {
      return {
        rows: [
          {
            id: 'referrer-1',
            email: 'alex.dev@gmail.com',
            referral_code: 'SC-ALEX99',
            deleted_at: null,
          },
        ],
      };
    }
    if (sql.startsWith('INSERT INTO referrals')) {
      inserted.push({ sql, params });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  let grantCalled = false;
  const result = await attachReferralOnSignup(db, {
    newUser: { id: 'referee-1', email: 'a.lexdev+alt@googlemail.com' },
    referralCode: 'SC-ALEX99',
    ipHash: 'iphash1',
    grantTimedProFn: async () => {
      grantCalled = true;
      return { updated: true };
    },
  });

  assert.equal(result.attached, true);
  assert.equal(result.status, 'flagged');
  assert.equal(result.flag_reason, 'matching_normalized_email');
  assert.equal(result.trialGranted, false);
  assert.equal(grantCalled, false);
  assert.equal(inserted.length, 1);
  assert.match(inserted[0].sql, /'flagged', 'matching_normalized_email'/);
});

test('attachReferralOnSignup flags >=2 shared IP cluster referrals in 7 days for review without auto-banning', async () => {
  const db = createMockDb((sql) => {
    if (sql.includes('FROM users WHERE UPPER(referral_code) = $1')) {
      return {
        rows: [
          {
            id: 'referrer-1',
            email: 'founder@example.com',
            referral_code: 'SC-TEAM01',
            deleted_at: null,
          },
        ],
      };
    }
    if (sql.includes('FROM referrals WHERE referrer_id = $1 AND signup_ip_hash = $2')) {
      return { rows: [{ cnt: 2 }] };
    }
    return { rows: [], rowCount: 1 };
  });

  const result = await attachReferralOnSignup(db, {
    newUser: { id: 'referee-3', email: 'teammate3@university.edu' },
    referralCode: 'SC-TEAM01',
    ipHash: 'campus-wifi-hash',
    grantTimedProFn: async () => ({ updated: true }),
  });

  assert.equal(result.attached, true);
  assert.equal(result.status, 'flagged');
  assert.equal(result.flag_reason, 'shared_ip_cluster');
  assert.equal(result.trialGranted, false);
});

test('grantTimedPro preserves permanent Pro (pro_expires_at === null) and admin accounts', async () => {
  const dbAdmin = createMockDb((sql) => {
    if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'admin-1',
            email: 'admin@shipcheck.dev',
            role: 'admin',
            plan: 'free',
            plan_status: 'active',
            pro_expires_at: null,
            plan_expires_at: null,
          },
        ],
      };
    }
    throw new Error(`Unexpected update on admin: ${sql}`);
  });

  const adminRes = await grantTimedPro(dbAdmin, 'admin-1', 30);
  assert.equal(adminRes.updated, false);
  assert.equal(adminRes.preservedPermanent, true);
  assert.equal(adminRes.pro_expires_at, null);

  const dbPermanentPro = createMockDb((sql) => {
    if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'pro-1',
            email: 'founder@shipcheck.dev',
            role: 'user',
            plan: 'pro',
            plan_status: 'active',
            pro_expires_at: null,
            plan_expires_at: null,
          },
        ],
      };
    }
    throw new Error(`Unexpected update on permanent Pro: ${sql}`);
  });

  const permRes = await grantTimedPro(dbPermanentPro, 'pro-1', 30);
  assert.equal(permRes.updated, false);
  assert.equal(permRes.preservedPermanent, true);
  assert.equal(permRes.pro_expires_at, null);
});

test('grantTimedPro extends timed Pro and caps at maxStackedDays from now', async () => {
  const fixedNow = new Date('2026-06-01T00:00:00.000Z');
  const existingExpiry = new Date('2026-11-15T00:00:00.000Z').toISOString(); // 167 days ahead
  let capturedExpiry = null;

  const db = createMockDb((sql, params) => {
    if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'user-1',
            email: 'builder@shipcheck.dev',
            role: 'user',
            plan: 'pro',
            plan_status: 'active',
            pro_expires_at: existingExpiry,
            plan_expires_at: existingExpiry,
          },
        ],
      };
    }
    if (sql.startsWith('UPDATE users SET plan = \'pro\'')) {
      capturedExpiry = params[0];
      return {
        rows: [
          {
            id: 'user-1',
            email: 'builder@shipcheck.dev',
            role: 'user',
            plan: 'pro',
            plan_status: 'active',
            pro_expires_at: params[0],
            plan_expires_at: params[0],
          },
        ],
      };
    }
    return { rows: [] };
  });

  const res = await grantTimedPro(db, 'user-1', 30, { maxStackedDays: 180, now: fixedNow });
  assert.equal(res.updated, true);
  assert.equal(res.preservedPermanent, false);

  const expectedCap = new Date(fixedNow.getTime() + 180 * 86_400_000).toISOString();
  assert.equal(capturedExpiry, expectedCap);
});

test('redeemBetaInviteCode succeeds once, rejects expired, max-uses reached, and duplicates', async () => {
  // 1. Success path
  const okDb = createMockDb((sql) => {
    if (sql.includes('FROM beta_invite_codes WHERE UPPER(code) = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'code-1',
            code: 'LAUNCH30',
            duration_days: 30,
            max_uses: 5,
            used_count: 1,
            expires_at: '2099-01-01T00:00:00.000Z',
            is_active: true,
          },
        ],
      };
    }
    if (sql.includes('FROM beta_code_redemptions WHERE code_id = $1 AND user_id = $2')) {
      return { rows: [] };
    }
    return { rows: [], rowCount: 1 };
  });

  const okRes = await redeemBetaInviteCode({
    pool: okDb,
    userId: 'user-1',
    code: 'launch30',
    grantTimedProFn: async () => ({
      updated: true,
      preservedPermanent: false,
      pro_expires_at: '2026-07-01T00:00:00.000Z',
    }),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.code, 'LAUNCH30');
  assert.equal(okRes.durationDays, 30);

  // 2. Expired code -> 400
  const expiredDb = createMockDb((sql) => {
    if (sql.includes('FROM beta_invite_codes WHERE UPPER(code) = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'code-2',
            code: 'OLD30',
            duration_days: 30,
            max_uses: 10,
            used_count: 0,
            expires_at: '2020-01-01T00:00:00.000Z',
            is_active: true,
          },
        ],
      };
    }
    return { rows: [] };
  });
  await assert.rejects(
    () => redeemBetaInviteCode({ pool: expiredDb, userId: 'user-1', code: 'OLD30' }),
    (err) => err.statusCode === 400 && /expired/i.test(err.message)
  );

  // 3. Max uses reached -> 400
  const maxedDb = createMockDb((sql) => {
    if (sql.includes('FROM beta_invite_codes WHERE UPPER(code) = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'code-3',
            code: 'FULL5',
            duration_days: 30,
            max_uses: 5,
            used_count: 5,
            expires_at: null,
            is_active: true,
          },
        ],
      };
    }
    return { rows: [] };
  });
  await assert.rejects(
    () => redeemBetaInviteCode({ pool: maxedDb, userId: 'user-1', code: 'FULL5' }),
    (err) => err.statusCode === 400 && /maximum redemptions/i.test(err.message)
  );

  // 4. Duplicate redemption -> 409
  const dupDb = createMockDb((sql) => {
    if (sql.includes('FROM beta_invite_codes WHERE UPPER(code) = $1 FOR UPDATE')) {
      return {
        rows: [
          {
            id: 'code-4',
            code: 'ONCE30',
            duration_days: 30,
            max_uses: null,
            used_count: 3,
            expires_at: null,
            is_active: true,
          },
        ],
      };
    }
    if (sql.includes('FROM beta_code_redemptions WHERE code_id = $1 AND user_id = $2')) {
      return { rows: [{ id: 'redemption-1' }] };
    }
    return { rows: [] };
  });
  await assert.rejects(
    () => redeemBetaInviteCode({ pool: dupDb, userId: 'user-1', code: 'ONCE30' }),
    (err) => err.statusCode === 409 && /already redeemed/i.test(err.message)
  );
});

test('qualifyReferralOnFirstAudit grants referrer reward strictly at threshold N = 3', async () => {
  // Below threshold (2 qualified) -> no reward
  let grantCalls = 0;
  const dbAtTwo = createMockDb((sql) => {
    if (sql.includes('FROM referrals r JOIN users u ON u.id = r.referee_id')) {
      return {
        rows: [
          {
            id: 'ref-2',
            referrer_id: 'referrer-1',
            referee_id: 'referee-2',
            status: 'pending',
            email_verified: true,
            auth_provider: 'local',
          },
        ],
      };
    }
    if (sql.includes('SELECT key, value FROM app_settings')) {
      return { rows: [] }; // uses DEFAULT_APP_SETTINGS: N = 3
    }
    if (sql.includes("WHERE referrer_id = $1 AND status = 'qualified' AND rewarded_at IS NULL")) {
      return { rows: [{ id: 'ref-1' }, { id: 'ref-2' }] };
    }
    return { rows: [], rowCount: 1 };
  });

  const resAtTwo = await qualifyReferralOnFirstAudit('referee-2', {
    pool: dbAtTwo,
    grantTimedProFn: async () => {
      grantCalls += 1;
      return { updated: true };
    },
  });
  assert.equal(resAtTwo.qualified, true);
  assert.equal(resAtTwo.rewardedReferrer, false);
  assert.equal(grantCalls, 0);

  // Reaching N = 3 -> rewards referrer and stamps rewarded_at on batch of 3
  let markedBatch = null;
  const dbAtThree = createMockDb((sql, params) => {
    if (sql.includes('FROM referrals r JOIN users u ON u.id = r.referee_id')) {
      return {
        rows: [
          {
            id: 'ref-3',
            referrer_id: 'referrer-1',
            referee_id: 'referee-3',
            status: 'pending',
            email_verified: true,
            auth_provider: 'google',
          },
        ],
      };
    }
    if (sql.includes('SELECT key, value FROM app_settings')) {
      return { rows: [] };
    }
    if (sql.includes("WHERE referrer_id = $1 AND status = 'qualified' AND rewarded_at IS NULL")) {
      return { rows: [{ id: 'ref-1' }, { id: 'ref-2' }, { id: 'ref-3' }] };
    }
    if (sql.startsWith('UPDATE referrals SET rewarded_at = NOW()')) {
      markedBatch = params[0];
      return { rows: [], rowCount: 3 };
    }
    return { rows: [], rowCount: 1 };
  });

  const resAtThree = await qualifyReferralOnFirstAudit('referee-3', {
    pool: dbAtThree,
    grantTimedProFn: async (_client, targetId, days) => {
      grantCalls += 1;
      assert.equal(targetId, 'referrer-1');
      assert.equal(days, 30);
      return {
        updated: true,
        preservedPermanent: false,
        pro_expires_at: '2026-07-01T00:00:00.000Z',
      };
    },
  });
  assert.equal(resAtThree.qualified, true);
  assert.equal(resAtThree.rewardedReferrer, true);
  assert.equal(resAtThree.rewardDays, 30);
  assert.deepEqual(markedBatch, ['ref-1', 'ref-2', 'ref-3']);
  assert.equal(grantCalls, 1);
});

test('normalizeIpForHashing and hashSignupIp unify IPv4-mapped IPv6 and rotating IPv6 /64 privacy addresses', () => {
  assert.equal(normalizeIpForHashing('203.0.113.45'), '203.0.113.45');
  assert.equal(normalizeIpForHashing('::ffff:203.0.113.45'), '203.0.113.45');
  assert.equal(normalizeIpForHashing('0:0:0:0:0:ffff:cb00:712d'), '203.0.113.45');
  assert.equal(normalizeIpForHashing('203.0.113.45:54321, 10.0.0.1'), '203.0.113.45');

  const hIpv4 = hashSignupIp('203.0.113.45');
  const hMapped = hashSignupIp('::ffff:203.0.113.45');
  assert.ok(hIpv4);
  assert.equal(hIpv4, hMapped);

  // Ephemeral RFC 4941 IPv6 privacy addresses within the same /64 prefix hash identically
  const ipv6A = '2401:4900:1c2a:abcd:1111:2222:3333:4444';
  const ipv6B = '2401:4900:1c2a:abcd:9999:aaaa:bbbb:cccc';
  const ipv6OtherSubnet = '2401:4900:1c2a:9999:1111:2222:3333:4444';
  assert.equal(normalizeIpForHashing(`[${ipv6A}%eth0]:443`), '2401:4900:1c2a:abcd::/64');
  assert.equal(hashSignupIp(ipv6A), hashSignupIp(ipv6B));
  assert.notEqual(hashSignupIp(ipv6A), hashSignupIp(ipv6OtherSubnet));
});
