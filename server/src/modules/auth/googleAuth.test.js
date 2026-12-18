import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticateWithGoogle, verifyGoogleIdToken } from './googleAuthService.js';

function createMockPool({ byGoogleRow = null, byEmailRow = null, createdRow = null } = {}) {
  const queries = [];
  let linkedParams = null;
  let insertedParams = null;

  const client = {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }

      if (normalized.includes('WHERE google_id = $1')) {
        return { rows: byGoogleRow ? [byGoogleRow] : [], rowCount: byGoogleRow ? 1 : 0 };
      }

      if (normalized.includes('WHERE LOWER(email) = LOWER($1)')) {
        return { rows: byEmailRow ? [byEmailRow] : [], rowCount: byEmailRow ? 1 : 0 };
      }

      if (normalized.startsWith('UPDATE users SET google_id = $1')) {
        linkedParams = params;
        const [googleId, authProvider, , id] = params;
        return {
          rows: [
            {
              ...byEmailRow,
              id,
              google_id: googleId,
              auth_provider: authProvider,
              email_verified: true,
            },
          ],
          rowCount: 1,
        };
      }

      if (normalized.startsWith('INSERT INTO users')) {
        insertedParams = params;
        const [fullName, email, googleId] = params;
        return {
          rows: [
            createdRow || {
              id: 'user-new-google-1',
              full_name: fullName,
              email,
              password_hash: null,
              google_id: googleId,
              auth_provider: 'google',
              email_verified: true,
              role: 'user',
              plan: 'free',
              created_at: '2026-12-18T15:00:00.000Z',
            },
          ],
          rowCount: 1,
        };
      }

      return { rows: [], rowCount: 0 };
    },
    release() {},
  };

  return {
    queries,
    getLinkedParams: () => linkedParams,
    getInsertedParams: () => insertedParams,
    async connect() {
      return client;
    },
  };
}

test('verifyGoogleIdToken rejects unverified Google email with 403', async () => {
  await assert.rejects(
    () =>
      verifyGoogleIdToken({
        credential: 'mock-jwt-token',
        clientId: 'client-123.apps.googleusercontent.com',
        oauthClient: {
          async verifyIdToken() {
            return {
              getPayload: () => ({
                sub: 'google-sub-unverified',
                email: 'founder@example.com',
                email_verified: false,
                name: 'Unverified User',
              }),
            };
          },
        },
      }),
    (err) => err.statusCode === 403 && err.code === 'GOOGLE_EMAIL_UNVERIFIED'
  );
});

test('verifyGoogleIdToken returns 503 when GOOGLE_CLIENT_ID is missing', async () => {
  await assert.rejects(
    () =>
      verifyGoogleIdToken({
        credential: 'mock-jwt-token',
        clientId: '',
      }),
    (err) => err.statusCode === 503 && err.code === 'GOOGLE_AUTH_NOT_CONFIGURED'
  );
});

test('authenticateWithGoogle links existing Admin/Pro email while preserving role, plan, and password_hash', async () => {
  const existingAdmin = {
    id: 'admin-uuid-1',
    full_name: 'Rudra Patel',
    email: 'prs3112008@gmail.com',
    password_hash: '$2a$12$existinghashedpasswordvalue',
    google_id: null,
    auth_provider: 'local',
    email_verified: false,
    role: 'admin',
    plan: 'pro',
    created_at: '2026-12-10T10:00:00.000Z',
  };

  const mockPool = createMockPool({ byEmailRow: existingAdmin });

  const result = await authenticateWithGoogle({
    pool: mockPool,
    credential: 'valid-google-id-token',
    clientId: 'client-123.apps.googleusercontent.com',
    ensureColumnsFn: async () => {},
    ensureBillingFn: async () => {},
    oauthClient: {
      async verifyIdToken() {
        return {
          getPayload: () => ({
            sub: 'google-sub-admin-1',
            email: 'PRS3112008@GMAIL.COM',
            email_verified: true,
            name: 'Rudra Google',
          }),
        };
      },
    },
  });

  assert.equal(result.created, false);
  assert.equal(result.linked, true);
  assert.equal(result.user.id, 'admin-uuid-1');
  assert.equal(result.user.has_password, true);
  assert.equal(result.user.auth_provider, 'hybrid');
  assert.equal(result.rawUser.role, 'admin');
  assert.equal(result.rawUser.plan, 'pro');
  assert.equal(result.rawUser.password_hash, existingAdmin.password_hash);
  assert.equal(mockPool.getLinkedParams()[0], 'google-sub-admin-1');
  assert.equal(mockPool.getLinkedParams()[1], 'hybrid');
});

test('authenticateWithGoogle creates a brand-new passwordless free-tier Google user', async () => {
  const mockPool = createMockPool();

  const result = await authenticateWithGoogle({
    pool: mockPool,
    credential: 'valid-new-user-token',
    clientId: 'client-123.apps.googleusercontent.com',
    ensureColumnsFn: async () => {},
    ensureBillingFn: async () => {},
    oauthClient: {
      async verifyIdToken() {
        return {
          getPayload: () => ({
            sub: 'google-sub-new-99',
            email: 'NewBuilder@Example.com',
            email_verified: true,
            name: 'New Builder',
          }),
        };
      },
    },
  });

  assert.equal(result.created, true);
  assert.equal(result.linked, false);
  assert.equal(result.user.email, 'newbuilder@example.com');
  assert.equal(result.user.full_name, 'New Builder');
  assert.equal(result.user.has_password, false);
  assert.equal(result.user.auth_provider, 'google');
  assert.equal(result.rawUser.password_hash, null);
  assert.equal(result.rawUser.role, 'user');
  assert.equal(result.rawUser.plan, 'free');
});
