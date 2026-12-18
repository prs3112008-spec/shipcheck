import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeGeminiServiceError,
  sanitizeStringForAi,
  selectReachabilityCandidates,
  verifyReachabilityWithGemini,
} from './reachabilityVerifier.js';

test('sanitizeStringForAi removes tokens, API keys, private keys, and .env secrets', () => {
  const dirty =
    'Bearer superSecretToken999 GEMINI_API_KEY=AIzaSyA123456789012345678901234567890 postgresql://admin:toppass@db.neon.tech/app ghp_1234567890abcdef1234567890abcdef';
  const scrubbed = sanitizeStringForAi(dirty, 500);
  assert.equal(scrubbed.includes('superSecretToken999'), false);
  assert.equal(scrubbed.includes('AIzaSyA123'), false);
  assert.equal(scrubbed.includes('toppass'), false);
  assert.equal(scrubbed.includes('ghp_12345'), false);
  assert.match(scrubbed, /\[REDACTED_TOKEN\]/);
  assert.match(scrubbed, /\[REDACTED_GH_TOKEN\]/);
});

test('selectReachabilityCandidates caps at 10 and skips pure header/legal/SEO findings', () => {
  const findings = [
    { module: 'liveProbe', severity: 'medium', title: 'Missing Content-Security-Policy (CSP) header' },
    { module: 'liveProbe', severity: 'medium', title: 'Missing Privacy Policy link' },
    ...Array.from({ length: 12 }, (_, idx) => ({
      module: 'codeAudit',
      severity: idx % 2 === 0 ? 'high' : 'medium',
      title: `Static issue #${idx}`,
      target_location: `src/file${idx}.js`,
      description: 'Real static security issue.',
    })),
  ];

  const selected = selectReachabilityCandidates(findings);
  assert.equal(selected.length, 10);
  assert.equal(selected.some((c) => c.title.includes('CSP')), false);
  assert.equal(selected.some((c) => c.title.includes('Privacy Policy')), false);
});

test('verifyReachabilityWithGemini scrubs secrets, handles malformed verdicts, and never mutates scores', async () => {
  let capturedPrompt = '';
  const scan = {
    project_name: 'Acme Web',
    overall_score: 64,
    report_json: {
      findings: [
        {
          id: 'f-vuln-dep',
          module: 'codeAudit',
          severity: 'high',
          title: 'Vulnerable dependency: lodash',
          target_location: 'package.json',
          description: 'Prototype pollution found; leaked value: sk_live-secret1234567890abcdef',
        },
        {
          id: 'f-malformed-ai',
          module: 'codeAudit',
          severity: 'medium',
          title: 'Missing AbortController timeout',
          target_location: 'src/api.js',
          description: 'fetch missing signal',
        },
      ],
    },
  };

  const result = await verifyReachabilityWithGemini({
    scan,
    generateJsonFn: async ({ prompt }) => {
      capturedPrompt = prompt;
      return {
        triages: [
          {
            findingId: 'f-vuln-dep',
            verdict: 'LIKELY_UNREACHABLE',
            confidence: 'high',
            reasoning: 'Only used in build scripts.',
            evidenceNote: 'Check devDependencies usage.',
          },
          {
            findingId: 'f-malformed-ai',
            verdict: 'BOGUS_VERDICT',
            confidence: 'ultra',
            reasoning: '',
          },
        ],
      };
    },
  });

  assert.equal(capturedPrompt.includes('sk_live-secret1234567890abcdef'), false);
  assert.equal(result.advisoryOnly, true);
  assert.equal(result.totalAnalyzed, 2);
  assert.equal(result.results['f-vuln-dep'].verdict, 'LIKELY_UNREACHABLE');
  assert.equal(result.results['f-vuln-dep'].confidence, 'high');
  // Malformed verdict safely falls back to NEEDS_MANUAL_REVIEW / low
  assert.equal(result.results['f-malformed-ai'].verdict, 'NEEDS_MANUAL_REVIEW');
  assert.equal(result.results['f-malformed-ai'].confidence, 'low');
  // Scan overall_score stays untouched
  assert.equal(scan.overall_score, 64);
});

test('normalizeGeminiServiceError sanitizes raw GoogleGenerativeAI 503 errors without leaking endpoints or model names', () => {
  const rawSdkError = new Error(
    '[GoogleGenerativeAI Error]: Error fetching from https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent: [503 Service Unavailable] This model is currently experiencing high demand.'
  );
  rawSdkError.status = 503;

  const normalized = normalizeGeminiServiceError(rawSdkError);
  assert.equal(normalized.statusCode, 503);
  assert.equal(normalized.code, 'AI_SERVICE_BUSY');
  assert.match(normalized.message, /AI triage is temporarily busy/i);
  assert.doesNotMatch(normalized.message, /GoogleGenerativeAI|generativelanguage\.googleapis\.com|gemini-2\.5/i);
});
