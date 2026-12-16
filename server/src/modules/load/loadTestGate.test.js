import assert from 'node:assert/strict';
import test from 'node:test';
import { createSlidingWindowLimiter } from '../../middleware/rateLimiter.js';
import { validateLoadTarget } from './loadGuard.js';

function createMockResponse() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;

  return {
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    setHeader(name, value) {
      headers.set(String(name).toLowerCase(), value);
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
}

test('loadTestGate rejects unverified project domains with 403 DOMAIN_NOT_VERIFIED', async () => {
  await assert.rejects(
    validateLoadTarget({
      project: { is_verified: false, live_url: 'https://8.8.8.8' },
      targetUrl: 'https://8.8.8.8',
    }),
    (err) => {
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, 'DOMAIN_NOT_VERIFIED');
      assert.match(err.message, /Domain ownership verification required/i);
      return true;
    }
  );
});

test('loadTestGate permits verified domains and clamps load parameters', async () => {
  const res = await validateLoadTarget({
    project: { is_verified: true, live_url: 'https://8.8.8.8' },
    targetUrl: 'https://8.8.8.8',
    connections: 25,
    duration: 10,
  });
  assert.equal(res.targetUrl, 'https://8.8.8.8/');
  assert.equal(res.connections, 25);
  assert.equal(res.duration, 10);
});

test('sliding-window loadTestLimiter enforces 5 runs per 15 minutes and sets Retry-After on 429', () => {
  let fakeNow = 1_000_000;
  const limiter = createSlidingWindowLimiter({
    maxRequests: 5,
    windowMs: 15 * 60 * 1000,
    nowFn: () => fakeNow,
  });

  const req = { user: { id: 'user-123' }, ip: '203.0.113.10' };

  for (let i = 0; i < 5; i += 1) {
    let nextCalled = false;
    const res = createMockResponse();
    limiter(req, res, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true, `Request ${i + 1} should pass`);
    fakeNow += 1000;
  }

  // 6th call within 15 minutes must be blocked with 429 and Retry-After
  let blockedNextCalled = false;
  const blockedRes = createMockResponse();
  limiter(req, blockedRes, () => {
    blockedNextCalled = true;
  });
  assert.equal(blockedNextCalled, false);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(
    blockedRes.body.error,
    'Load test rate limit reached. Please wait before running another stress test.'
  );
  assert.ok(Number(blockedRes.headers.get('retry-after')) > 0);

  // Advance clock past the 15-minute window and verify access recovers cleanly
  fakeNow += 15 * 60 * 1000 + 1000;
  let recoveredNext = false;
  const recoveredRes = createMockResponse();
  limiter(req, recoveredRes, () => {
    recoveredNext = true;
  });
  assert.equal(recoveredNext, true);
});
