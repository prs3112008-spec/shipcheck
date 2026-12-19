import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySessionAccess, isUserSuspended } from './sessionGuard.js';

test('verifySessionAccess rejects soft-deleted users with 401', () => {
  const res = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: '2026-06-01T00:00:00.000Z',
      token_version: 1,
      suspended_at: null,
    },
    { id: 'u1', tv: 1 }
  );
  assert.equal(res.ok, false);
  assert.equal(res.statusCode, 401);
});

test('verifySessionAccess rejects revoked token_version with 401', () => {
  const res = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 3,
      suspended_at: null,
    },
    { id: 'u1', tv: 2 }
  );
  assert.equal(res.ok, false);
  assert.equal(res.statusCode, 401);
});

test('verifySessionAccess treats legacy JWTs without tv claim as tv = 1', () => {
  const legacyAllowed = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 1,
      suspended_at: null,
    },
    { id: 'u1', email: 'legacy@shipcheck.dev' }
  );
  assert.equal(legacyAllowed.ok, true);

  const legacyRevoked = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 2,
      suspended_at: null,
    },
    { id: 'u1', email: 'legacy@shipcheck.dev' }
  );
  assert.equal(legacyRevoked.ok, false);
  assert.equal(legacyRevoked.statusCode, 401);
});

test('verifySessionAccess rejects active suspension with 403 ACCOUNT_SUSPENDED and allows expired suspension', () => {
  const now = new Date('2026-06-10T12:00:00.000Z');

  const indefinite = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 1,
      suspended_at: '2026-06-09T00:00:00.000Z',
      suspended_until: null,
      suspended_reason: 'Repeated SSRF probes',
    },
    { id: 'u1', tv: 1 },
    { now }
  );
  assert.equal(indefinite.ok, false);
  assert.equal(indefinite.statusCode, 403);
  assert.equal(indefinite.body.code, 'ACCOUNT_SUSPENDED');
  assert.equal(indefinite.body.reason, 'Repeated SSRF probes');

  const activeTemp = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 1,
      suspended_at: '2026-06-09T00:00:00.000Z',
      suspended_until: '2026-06-12T00:00:00.000Z',
      suspended_reason: 'Cooldown',
    },
    { id: 'u1', tv: 1 },
    { now }
  );
  assert.equal(activeTemp.ok, false);
  assert.equal(activeTemp.statusCode, 403);

  const expiredTemp = verifySessionAccess(
    {
      id: 'u1',
      deleted_at: null,
      token_version: 1,
      suspended_at: '2026-06-01T00:00:00.000Z',
      suspended_until: '2026-06-05T00:00:00.000Z',
      suspended_reason: 'Old cooldown',
    },
    { id: 'u1', tv: 1 },
    { now }
  );
  assert.equal(expiredTemp.ok, true);
  assert.equal(
    isUserSuspended(
      {
        suspended_at: '2026-06-01T00:00:00.000Z',
        suspended_until: '2026-06-05T00:00:00.000Z',
      },
      now
    ),
    false
  );
});
