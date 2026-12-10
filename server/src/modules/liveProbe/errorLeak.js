import { fetchPublicHttp } from '../../utils/publicHttp.js';

const LEAK_SIGNATURES = [
  {
    name: 'Node.js / V8 Stack Trace Exposed',
    severity: 'high',
    regex: /\bat\s+[A-Za-z0-9_$.<>]+\s+\([^)\r\n]+:\d+:\d+\)/,
    remediation: 'Add a global Express error handler that logs stack traces internally and returns generic JSON errors to clients.',
  },
  {
    name: 'Python / FastAPI / Django Traceback Exposed',
    severity: 'high',
    regex: /Traceback \(most recent call last\):/,
    remediation: 'Set DEBUG=False in production and configure a custom exception handler returning sanitized error responses.',
  },
  {
    name: 'Server Filesystem Path Disclosed',
    severity: 'high',
    regex: /(?:\/(?:usr|var|home|app|srv|opt|Users)\/[A-Za-z0-9_.-]+\/|[A-Z]:\\Users\\[A-Za-z0-9_.-]+\\)/,
    remediation: 'Strip absolute server file paths from all HTTP error responses in production.',
  },
  {
    name: 'Raw Database / ORM Error Leaked',
    severity: 'high',
    regex: /\b(?:PostgresError|PrismaClientKnownRequestError|SequelizeDatabaseError|MongoServerError|SQLSTATE\[|ECONNREFUSED|ER_PARSE_ERROR)\b/,
    remediation: 'Catch database exceptions in your API layer and map them to safe HTTP 400/500 messages.',
  },
  {
    name: 'Unhandled JSON Parser / Framework Error Body',
    severity: 'medium',
    regex: /SyntaxError:\s+Unexpected token[^\r\n]{0,80}(?:in JSON|at position)/,
    remediation: 'Handle body-parser SyntaxError in middleware and return { "error": "Malformed JSON payload" } with HTTP 400.',
  },
];

function inspectBodyForLeaks(bodyText, targetLabel, findings, seenTitles) {
  const snippet = String(bodyText || '').slice(0, 16 * 1024);

  for (const sig of LEAK_SIGNATURES) {
    if (seenTitles.has(sig.name)) continue;
    if (sig.regex.test(snippet)) {
      seenTitles.add(sig.name);
      findings.push({
        module: 'liveProbe',
        severity: sig.severity,
        title: sig.name,
        description: `Triggering an error response on ${targetLabel} exposed internal runtime details in the HTTP response body.`,
        target_location: targetLabel,
        remediation_hint: sig.remediation,
      });
    }
  }
}

function recordProbeError(summary, findings, target, err) {
  summary.probeErrors.push({ target, message: err.message });
  findings.push({
    module: 'liveProbe',
    severity: 'info',
    title: 'Unable to complete error-handling probe',
    description: `The request to ${target} could not be completed: ${err.message}`,
    target_location: target,
    remediation_hint: 'Confirm the target is reachable and allows the audit request.',
  });
}

/**
 * Safely probes error handling on the target deployment.
 * The bounded rate-limit burst runs only after domain ownership is verified.
 */
export async function auditErrorLeaksAndRateLimit(liveUrl, { isVerified = false } = {}) {
  const findings = [];
  const seenTitles = new Set();
  const summary = {
    malformedJsonStatus: null,
    invalidRouteStatus: null,
    rateLimitTriggered: false,
    burstChecked: isVerified === true,
    rateLimitResponses: 0,
    probeErrors: [],
    complete: false,
  };

  let origin;
  try {
    const parsedUrl = new URL(liveUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Only HTTP and HTTPS protocols are permitted');
    }
    origin = parsedUrl.origin;
  } catch (err) {
    return {
      score: 0,
      summary,
      findings: [
        {
          module: 'liveProbe',
          severity: 'high',
          title: 'Invalid live URL provided',
          description: err.message,
          target_location: String(liveUrl || ''),
          remediation_hint: 'Provide a full deployment URL starting with https://',
        },
      ],
    };
  }

  // 1. Send a single malformed JSON POST to test body-parser error sanitization
  const malformedJsonTarget = `${origin}/api/shipcheck-probe`;
  try {
    const badJsonRes = await fetchPublicHttp(malformedJsonTarget, {
      method: 'POST',
      headers: {
        'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)',
        'Content-Type': 'application/json',
      },
      body: '{"malformed_json": ',
      maxBytes: 16 * 1024,
      timeoutMs: 6000,
    });

    summary.malformedJsonStatus = badJsonRes.statusCode;
    inspectBodyForLeaks(badJsonRes.body, malformedJsonTarget, findings, seenTitles);
  } catch (err) {
    recordProbeError(summary, findings, malformedJsonTarget, err);
  }

  // 2. Send a GET request with an invalid UUID/ID parameter to test route/DB error handling
  const badParamUrl = `${origin}/api/users/not-a-valid-uuid-0000`;
  try {
    const badParamRes = await fetchPublicHttp(badParamUrl, {
      headers: { 'User-Agent': 'ShipCheck-AuditBot/1.0 (+https://shipcheck.dev)' },
      maxBytes: 16 * 1024,
      timeoutMs: 6000,
    });

    summary.invalidRouteStatus = badParamRes.statusCode;
    inspectBodyForLeaks(badParamRes.body, badParamUrl, findings, seenTitles);
  } catch (err) {
    recordProbeError(summary, findings, badParamUrl, err);
  }

  // 3. Verified-only bounded burst check for HTTP 429 rate limiting
  if (isVerified === true) {
    const burstResponses = await Promise.all(
      Array.from({ length: 12 }, async () => {
        try {
          return await fetchPublicHttp(liveUrl, {
            method: 'HEAD',
            maxBytes: 0,
            timeoutMs: 6000,
          });
        } catch (err) {
          return { error: err };
        }
      })
    );

    const successfulResponses = burstResponses.filter((response) => !response.error);
    const failedResponses = burstResponses.filter((response) => response.error);
    summary.rateLimitResponses = successfulResponses.length;
    summary.rateLimitTriggered = successfulResponses.some((response) => response.statusCode === 429);

    for (const response of failedResponses) {
      recordProbeError(summary, findings, liveUrl, response.error);
    }

    if (!summary.rateLimitTriggered && failedResponses.length === 0) {
      findings.push({
        module: 'liveProbe',
        severity: 'low',
        title: 'No HTTP 429 rate limiting observed during burst probe',
        description: '12 bounded requests completed without throttling. Public auth and AI endpoints should enforce rate limits to prevent abuse and cost spikes.',
        target_location: liveUrl,
        remediation_hint: 'Add express-rate-limit (or Cloudflare rate-limiting rules) on /api/auth and resource-intensive routes.',
      });
    }
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'high') penalty += 25;
    else if (f.severity === 'medium') penalty += 15;
    else if (f.severity === 'low') penalty += 8;
  }

  summary.complete = summary.probeErrors.length === 0;

  return {
    score: summary.complete ? Math.max(0, 100 - penalty) : 0,
    summary,
    findings,
  };
}
