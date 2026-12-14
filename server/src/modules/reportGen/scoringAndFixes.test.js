import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildFallbackPrompt } from './scoringAndFixes.js';

describe('buildFallbackPrompt', () => {
  it('strips trailing periods before appending period so prompts never end with double periods', () => {
    const prompt = buildFallbackPrompt({
      severity: 'high',
      target_location: 'dist/assets/index.js',
      title: 'Public client env var detected.',
      description: 'Found exposed key VITE_SUPABASE_ANON_KEY.',
      remediation_hint: 'Remove sensitive server keys from Vite env vars such as VITE_SUPABASE_ANON_KEY.',
    });

    assert.equal(prompt.includes('..'), false);
    assert.ok(prompt.includes('VITE_SUPABASE_ANON_KEY. Preserve existing functionality'));
  });

  it('avoids repeating verbatim description when remediation_hint already contains it', () => {
    const prompt = buildFallbackPrompt({
      severity: 'medium',
      target_location: 'https://example.com',
      title: 'Missing Content-Security-Policy header',
      description: 'Add a strict Content-Security-Policy response header to prevent XSS.',
      remediation_hint:
        'Add a strict Content-Security-Policy response header to prevent XSS and restrict script-src.',
    });

    const occurrences = prompt.split('Add a strict Content-Security-Policy response header to prevent XSS').length - 1;
    assert.equal(occurrences, 1);
    assert.equal(prompt.includes('..'), false);
  });
});
