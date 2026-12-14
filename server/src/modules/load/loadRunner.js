import autocannon from 'autocannon';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { validatePublicUrl } from '../../middleware/ssrfGuard.js';
import { fetchPublicHttp } from '../../utils/publicHttp.js';

function countStatus(result, statusCode) {
  return result.statusCodeStats?.[String(statusCode)]?.count || 0;
}

function createFinding(severity, title, description, targetUrl, remediation, aiFixPrompt) {
  return {
    module: 'loadTester',
    severity,
    title,
    description,
    target_location: targetUrl,
    remediation_hint: remediation,
    ai_fix_prompt: aiFixPrompt,
  };
}

export function buildFindings(targetUrl, coldStartMs, metrics) {
  const findings = [];

  if (metrics.totalRequests > 0 && metrics.status2xx / metrics.totalRequests < 0.5) {
    const successRatePct = Math.round((metrics.status2xx / metrics.totalRequests) * 100);
    findings.push(
      createFinding(
        'low',
        'Low 2xx response rate during load test',
        `Only ${metrics.status2xx} of ${metrics.totalRequests} requests (${successRatePct}%) returned HTTP 2xx; edge WAF/bot protection (such as HTTP 403) or non-2xx responses intercepted most synthetic load requests.`,
        targetUrl,
        'Check CDN/WAF bot protection rules, custom User-Agent allowlists, or route availability if synthetic load traffic should reach the origin.',
        `Investigate why only ${successRatePct}% (${metrics.status2xx}/${metrics.totalRequests}) of load-test requests to ${targetUrl} returned HTTP 2xx. Verify whether edge WAF/bot protection (e.g., HTTP 403) or route/auth handling rejected synthetic traffic, and adjust rules or target a public health endpoint if needed.`
      )
    );
  }

  if (metrics.status5xx > 0) {
    findings.push(
      createFinding(
        'high',
        'Server errors observed under load',
        `The target returned ${metrics.status5xx} HTTP 5xx responses during the load test.`,
        targetUrl,
        'Inspect application and infrastructure logs, then address capacity limits or failing dependencies.',
        `Fix the server errors observed during ShipCheck's load test of ${targetUrl}. Identify the cause of the ${metrics.status5xx} HTTP 5xx responses under concurrency and add regression coverage.`
      )
    );
  }

  if (metrics.status429 > 0) {
    findings.push(
      createFinding(
        'medium',
        'Requests were rate limited',
        `The target returned ${metrics.status429} HTTP 429 responses during the load test.`,
        targetUrl,
        'Review rate-limit thresholds and ensure legitimate production traffic has an appropriate capacity and retry policy.',
        `Review rate limiting for ${targetUrl}: the load test received ${metrics.status429} HTTP 429 responses. Preserve abuse protections while tuning limits and retry behavior for expected legitimate traffic.`
      )
    );
  }

  if (metrics.timeouts > 0) {
    findings.push(
      createFinding(
        'high',
        'Requests timed out under load',
        `${metrics.timeouts} requests exceeded the load runner's 5-second timeout.`,
        targetUrl,
        'Profile slow handlers and dependencies, and add capacity or caching where needed.',
        `Investigate the ${metrics.timeouts} request timeouts observed while testing ${targetUrl}. Find slow handlers or dependencies, improve their response time, and add regression tests.`
      )
    );
  }

  if (metrics.latency.p95 >= 1000) {
    findings.push(
      createFinding(
        'medium',
        'High tail latency under load',
        `95% of measured responses completed in ${metrics.latency.p95} ms or less.`,
        targetUrl,
        'Profile p95 response paths and optimize slow database queries, downstream calls, or CPU-heavy work.',
        `Reduce p95 response latency for ${targetUrl}, currently ${metrics.latency.p95} ms under load. Profile the slowest request paths and dependencies, then add a regression check for the improved latency.`
      )
    );
  }

  if (coldStartMs >= 2000) {
    findings.push(
      createFinding(
        'low',
        'Slow initial response',
        `The initial cold-start probe took ${coldStartMs} ms.`,
        targetUrl,
        'Reduce startup or first-request work and defer nonessential initialization.',
        `Reduce the initial cold-start response time for ${targetUrl}, measured at ${coldStartMs} ms. Identify expensive startup or first-request work and defer nonessential tasks.`
      )
    );
  }

  return findings;
}

function runAutocannon(options, onResponse) {
  return new Promise((resolve, reject) => {
    const tracker = autocannon(options, (error, result) => {
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    });
    tracker.on('response', (_client, _statusCode, _bytes, responseTime) => {
      onResponse(responseTime);
    });
  });
}

export async function runLoadTest({ targetUrl, connections = 15, duration = 8 } = {}) {
  const validatedTarget = await validatePublicUrl(targetUrl);
  const resolvedIp = validatedTarget.resolvedIps.find((ip) => net.isIPv4(ip));
  if (!resolvedIp) {
    throw new Error('Load testing requires a public IPv4 address');
  }

  const coldStartStartedAt = performance.now();
  await fetchPublicHttp(targetUrl, {
    method: 'GET',
    timeoutMs: 5000,
    maxBytes: 64 * 1024,
  });
  const coldStartMs = Math.round(performance.now() - coldStartStartedAt);

  const responseLatencies = [];
  const result = await runAutocannon({
    url: targetUrl,
    method: 'GET',
    connections,
    duration,
    pipelining: 1,
    timeout: 5,
    setupClient(client) {
      client.opts.hostname = resolvedIp;
      client.opts.servername = net.isIP(validatedTarget.parsed.hostname)
        ? undefined
        : validatedTarget.parsed.hostname;
    },
    renderProgressBar: false,
    renderResultsTable: false,
    renderStatusCodes: false,
  }, (responseTime) => responseLatencies.push(responseTime));

  const status5xx = Number(result['5xx']) || 0;
  const p95Index = Math.ceil(responseLatencies.length * 0.95) - 1;
  const metrics = {
    coldStartMs,
    latency: {
      avg: result.latency.average,
      p50: result.latency.p50,
      p95: responseLatencies.length ? responseLatencies[p95Index] : 0,
      p99: result.latency.p99,
    },
    throughputRps: result.requests.average,
    totalRequests: result.requests.sent ?? result.requests.total,
    status2xx: Number(result['2xx']) || 0,
    status429: countStatus(result, 429),
    status5xx,
    timeouts: result.timeouts,
  };

  return {
    ...metrics,
    findings: buildFindings(targetUrl, coldStartMs, metrics),
  };
}
