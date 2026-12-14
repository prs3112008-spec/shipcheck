import assert from 'node:assert/strict';
import http from 'node:http';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  acquireLoadLock,
  releaseLoadLock,
  validateLoadTarget,
} from './loadGuard.js';

const localValidationModule = `data:text/javascript,${encodeURIComponent(`
  export async function validatePublicUrl(rawUrl) {
    const parsed = new URL(String(rawUrl).trim());
    if (parsed.hostname !== '127.0.0.1') {
      throw new Error('The load-runner test only permits its local test server');
    }
    return { url: parsed.toString(), parsed, resolvedIps: ['127.0.0.1'] };
  }
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isLoadRunnerDependency =
      context.parentURL?.endsWith('/modules/load/loadRunner.js') ||
      context.parentURL?.endsWith('/utils/publicHttp.js');
    const resolved = new URL(specifier, context.parentURL);
    if (isLoadRunnerDependency && resolved.pathname.endsWith('/middleware/ssrfGuard.js')) {
      return { url: localValidationModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { buildFindings, runLoadTest } = await import('./loadRunner.js');

const verifiedProject = (liveUrl) => ({
  is_verified: true,
  live_url: liveUrl,
});

test('validateLoadTarget rejects projects without verified ownership', async () => {
  await assert.rejects(
    validateLoadTarget({
      project: { is_verified: false, live_url: 'https://8.8.8.8' },
      targetUrl: 'https://8.8.8.8',
    }),
    (error) => error.statusCode === 403
  );
});

test('validateLoadTarget rejects a target with a different origin', async () => {
  await assert.rejects(
    validateLoadTarget({
      project: verifiedProject('https://8.8.8.8'),
      targetUrl: 'http://8.8.8.8',
    }),
    /must match the verified project live_url origin/
  );
});

test('validateLoadTarget rejects loopback and metadata IP targets', async (t) => {
  for (const targetUrl of [
    'http://127.0.0.1',
    'http://[::1]',
    'http://169.254.169.254',
  ]) {
    await t.test(targetUrl, async () => {
      await assert.rejects(
        validateLoadTarget({
          project: verifiedProject(targetUrl),
          targetUrl,
        }),
        /blocked|Private or reserved/
      );
    });
  }
});

test('validateLoadTarget clamps connection and duration settings', async () => {
  const targetUrl = 'https://8.8.8.8';
  const minimums = await validateLoadTarget({
    project: verifiedProject(targetUrl),
    targetUrl,
    connections: 1,
    duration: 1,
  });
  assert.equal(minimums.connections, 5);
  assert.equal(minimums.duration, 5);

  const maximums = await validateLoadTarget({
    project: verifiedProject(targetUrl),
    targetUrl,
    connections: 100,
    duration: 100,
  });
  assert.equal(maximums.connections, 50);
  assert.equal(maximums.duration, 15);
});

test('load lock blocks concurrent runs until released', () => {
  releaseLoadLock();
  try {
    assert.equal(acquireLoadLock(), true);
    assert.equal(acquireLoadLock(), false);
    releaseLoadLock();
    assert.equal(acquireLoadLock(), true);
  } finally {
    releaseLoadLock();
  }
});

test('runLoadTest sends a five-second burst to a local server and reports metrics and findings', async (t) => {
  let requestCount = 0;
  const server = http.createServer((_request, response) => {
    requestCount += 1;
    const statusCode =
      requestCount === 1 ? 200 : [200, 429, 500][(requestCount - 2) % 3];
    setTimeout(() => {
      response.writeHead(statusCode);
      response.end('test response');
    }, 1050);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      })
  );

  const { port } = server.address();
  const result = await runLoadTest({
    targetUrl: `http://127.0.0.1:${port}/`,
    connections: 5,
    duration: 5,
  });

  assert.ok(result.coldStartMs >= 0);
  assert.ok(result.throughputRps > 0);
  assert.ok(result.status2xx > 0);
  for (const metric of ['avg', 'p50', 'p95', 'p99']) {
    assert.ok(Number.isFinite(result.latency[metric]), `latency.${metric} should be finite`);
  }
  assert.ok(result.findings.some((finding) => finding.module === 'loadTester'));
  assert.ok(result.findings.some((finding) => finding.title === 'Server errors observed under load'));
  assert.ok(result.findings.some((finding) => finding.title === 'Requests were rate limited'));
  assert.ok(result.findings.some((finding) => finding.title === 'High tail latency under load'));
});

test('buildFindings flags low 2xx response rate only when totalRequests > 0 and ratio < 0.5', () => {
  const baseMetrics = {
    latency: { avg: 10, p50: 10, p95: 20, p99: 30 },
    status429: 0,
    status5xx: 0,
    timeouts: 0,
  };

  const zeroTotal = buildFindings('https://example.com', 100, {
    ...baseMetrics,
    totalRequests: 0,
    status2xx: 0,
  });
  assert.equal(
    zeroTotal.some((f) => f.title === 'Low 2xx response rate during load test'),
    false
  );

  const exactHalf = buildFindings('https://example.com', 100, {
    ...baseMetrics,
    totalRequests: 100,
    status2xx: 50,
  });
  assert.equal(
    exactHalf.some((f) => f.title === 'Low 2xx response rate during load test'),
    false
  );

  const belowHalf = buildFindings('https://example.com', 100, {
    ...baseMetrics,
    totalRequests: 100,
    status2xx: 49,
  });
  const low2xx = belowHalf.find((f) => f.title === 'Low 2xx response rate during load test');
  assert.ok(low2xx);
  assert.equal(low2xx.module, 'loadTester');
  assert.equal(low2xx.severity, 'low');
  assert.match(low2xx.description, /403|WAF|non-2xx/i);
  assert.ok(low2xx.ai_fix_prompt);
});

test('runLoadTest reports low 2xx response rate when WAF/403 blocks requests', async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(403, { 'Content-Type': 'text/plain' });
    response.end('Forbidden by WAF');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      })
  );

  const { port } = server.address();
  const result = await runLoadTest({
    targetUrl: `http://127.0.0.1:${port}/`,
    connections: 5,
    duration: 5,
  });

  assert.ok(result.totalRequests > 0);
  assert.equal(result.status2xx, 0);
  const low2xx = result.findings.find(
    (finding) => finding.title === 'Low 2xx response rate during load test'
  );
  assert.ok(low2xx);
  assert.equal(low2xx.module, 'loadTester');
  assert.equal(low2xx.severity, 'low');
});
