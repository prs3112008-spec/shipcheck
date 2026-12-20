import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  permanentlyDeleteUserAccount,
  queryAdminOverview,
  queryAdminUsers,
} from './adminService.js';
import {
  getClientIpKey,
  resolveAuthenticatedRateLimitKey,
} from '../../middleware/rateLimiter.js';

test('queryAdminUsers passes referral_code ILIKE filter cleanly and formats referralCode', async () => {
  let capturedSql = '';
  let capturedParams = null;

  const mockDb = {
    async query(sql, params) {
      capturedSql = String(sql).replace(/\s+/g, ' ').trim();
      capturedParams = params;
      return {
        rows: [
          {
            id: 'user-ref-1',
            email: 'founder@example.com',
            full_name: 'Founder Dev',
            role: 'user',
            auth_provider: 'google',
            has_password: false,
            plan: 'pro',
            plan_status: 'active',
            plan_expires_at: '2027-01-15T00:00:00.000Z',
            pro_expires_at: '2027-01-15T00:00:00.000Z',
            referral_code: 'SC-AB12CD',
            suspended_at: null,
            suspended_until: null,
            suspended_reason: null,
            deleted_at: null,
            token_version: 1,
            created_at: '2026-12-01T00:00:00.000Z',
            last_activity_at: '2026-12-18T10:00:00.000Z',
            scans_used: 4,
            apk_scans_used: 1,
            blueprints_used: 1,
            load_tests_used: 0,
            fix_prs_used: 0,
            project_count: 2,
            scan_count: 4,
          },
        ],
      };
    },
  };

  const res = await queryAdminUsers(mockDb, {
    search: 'sc-ab12',
    plan: 'pro',
    status: 'active',
    periodKey: '2026-12',
  });

  assert.match(capturedSql, /COALESCE\(u\.referral_code, ''\) ILIKE \$3/i);
  assert.deepEqual(capturedParams, ['2026-12', 'sc-ab12', '%sc-ab12%', 'pro', 'active']);
  assert.equal(res.users.length, 1);
  assert.equal(res.users[0].referralCode, 'SC-AB12CD');
  assert.equal(res.users[0].effectivePlan, 'pro');
});

test('queryAdminOverview separates active Pro accounts from suspended Pro accounts', async () => {
  const mockDb = {
    async query(sql) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      if (normalized.includes('pro_active_users')) {
        return {
          rows: [
            {
              total_users: 10,
              admin_count: 1,
              pro_active_users: 3,
              pro_suspended_users: 1,
              suspended_users: 2,
            },
          ],
        };
      }
      if (normalized.includes('FROM usage_counters')) {
        return {
          rows: [{ scans_used: 15, apk_scans_used: 2, blueprints_used: 4, load_tests_used: 3, fix_prs_used: 1 }],
        };
      }
      if (normalized.includes('FROM abuse_events')) {
        return { rows: [{ total_abuse_events: 5, abuse_events_24h: 1 }] };
      }
      return {
        rows: [{ pending_pro_requests: 2, active_beta_codes: 3, flagged_referrals: 1 }],
      };
    },
  };

  const overview = await queryAdminOverview(mockDb, { periodKey: '2026-12' });
  assert.equal(overview.users.total, 10);
  assert.equal(overview.users.pro, 3);
  assert.equal(overview.users.proSuspended, 1);
  assert.equal(overview.users.free, 6);
  assert.equal(overview.users.suspended, 2);
});

test('rateLimiter keys authenticated requests by user ID or JWT sub and unauthenticated by ipKeyGenerator', () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'rate-limiter-test-secret';

  try {
    // 1. Populated req.user.id takes priority
    assert.equal(
      resolveAuthenticatedRateLimitKey({ user: { id: 'user-123' }, ip: '203.0.113.10' }),
      'user:user-123'
    );

    // 2. Pre-auth JWT Bearer token sub isolates different users behind the same shared NAT IP
    const tokenA = jwt.sign({ sub: 'user-alpha' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokenB = jwt.sign({ sub: 'user-beta' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    assert.equal(
      resolveAuthenticatedRateLimitKey({
        ip: '198.51.100.77',
        headers: { authorization: `Bearer ${tokenA}` },
      }),
      'user:user-alpha'
    );
    assert.equal(
      resolveAuthenticatedRateLimitKey({
        ip: '198.51.100.77',
        headers: { authorization: `Bearer ${tokenB}` },
      }),
      'user:user-beta'
    );

    // 3. Invalid JWT falls back to IP key using ipKeyGenerator (IPv6 /56 subnetting)
    assert.equal(
      resolveAuthenticatedRateLimitKey({
        ip: '2001:db8::42',
        headers: { authorization: 'Bearer invalid.jwt.value' },
      }),
      'ip:2001:db8::/56'
    );
    assert.equal(getClientIpKey({ ip: '203.0.113.9' }), 'ip:203.0.113.9');
  } finally {
    if (prevSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevSecret;
    }
  }
});

test('permanentlyDeleteUserAccount scrubs raw email and user UUID from admin_audit_logs metadata', async () => {
  const auditInserts = [];
  const mockClient = {
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, ' ').trim();
      if (normalized.startsWith('INSERT INTO admin_audit_logs')) {
        auditInserts.push({ sql: normalized, params });
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const mockPool = {
    async connect() {
      return mockClient;
    },
  };

  const result = await permanentlyDeleteUserAccount(mockPool, {
    target: { id: 'user-uuid-999', email: 'shipref3@example.com', role: 'user' },
    adminId: 'admin-uuid-1',
    reason: 'Cleanup beta test user',
  });

  assert.equal(result.ok, true);
  assert.equal(result.scrubbed, true);
  assert.equal(auditInserts.length, 1);

  // target_user_id must be null and metadata must not leak raw email or deleted user UUID
  assert.equal(auditInserts[0].params[1], null);
  assert.equal(auditInserts[0].params[2], 'user_permanently_deleted');
  const metadataJson = String(auditInserts[0].params[4] || '');
  assert.equal(metadataJson.includes('shipref3@example.com'), false);
  assert.equal(metadataJson.includes('user-uuid-999'), false);
  const parsedMeta = JSON.parse(metadataJson);
  assert.deepEqual(parsedMeta, { scrubbed: true, previousRole: 'user' });
});
