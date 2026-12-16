import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGithubAuthorizeUrl,
  decryptGithubToken,
  encryptGithubToken,
  mapGithubReposResponse,
  signGithubOAuthState,
  verifyGithubOAuthState,
} from './githubOAuth.js';

test('encryptGithubToken and decryptGithubToken round-trip tokens using AES-256-GCM', () => {
  const secret = 'test-github-encryption-secret-32-chars';
  const plaintext = 'gho_exampleSuperSecretToken123456';

  const encryptedA = encryptGithubToken(plaintext, secret);
  const encryptedB = encryptGithubToken(plaintext, secret);

  assert.notEqual(encryptedA, encryptedB); // distinct random 12-byte IVs
  assert.ok(encryptedA.startsWith('v1:'));
  assert.equal(encryptedA.includes(plaintext), false);
  assert.equal(decryptGithubToken(encryptedA, secret), plaintext);
  assert.equal(decryptGithubToken(encryptedB, secret), plaintext);

  assert.throws(() => decryptGithubToken(encryptedA, 'wrong-secret'));
  assert.equal(decryptGithubToken('', secret), null);
});

test('signGithubOAuthState and verifyGithubOAuthState validate JWT state and reject tampering', () => {
  const secret = 'test-jwt-state-secret';
  const stateToken = signGithubOAuthState('user-uuid-123', secret);

  const verified = verifyGithubOAuthState(stateToken, secret);
  assert.equal(verified.userId, 'user-uuid-123');

  assert.throws(() => verifyGithubOAuthState(stateToken, 'wrong-jwt-secret'));
  assert.throws(() => verifyGithubOAuthState('not-a-jwt', secret));
});

test('buildGithubAuthorizeUrl and mapGithubReposResponse construct clean OAuth URLs and repo metadata', () => {
  const authorizeUrl = buildGithubAuthorizeUrl({
    clientId: 'Iv1.testclientid',
    redirectUri: 'https://api.example.com/api/github/callback',
    state: 'signed-state-token',
  });

  const parsed = new URL(authorizeUrl);
  assert.equal(parsed.origin, 'https://github.com');
  assert.equal(parsed.pathname, '/login/oauth/authorize');
  assert.equal(parsed.searchParams.get('client_id'), 'Iv1.testclientid');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://api.example.com/api/github/callback');
  assert.equal(parsed.searchParams.get('scope'), 'repo read:user');
  assert.equal(parsed.searchParams.get('state'), 'signed-state-token');

  const mapped = mapGithubReposResponse([
    {
      id: 42,
      name: 'private-api',
      full_name: 'acme/private-api',
      private: true,
      default_branch: 'main',
      updated_at: '2026-12-10T10:00:00Z',
      html_url: 'https://github.com/acme/private-api',
      permissions: { admin: true },
    },
    null,
  ]);

  assert.deepEqual(mapped, [
    {
      id: 42,
      name: 'private-api',
      fullName: 'acme/private-api',
      private: true,
      defaultBranch: 'main',
      updatedAt: '2026-12-10T10:00:00Z',
      htmlUrl: 'https://github.com/acme/private-api',
    },
  ]);
});
