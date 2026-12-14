import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapFindingStandards, enrichFindingsWithStandards } from './standardsMapper.js';

describe('standardsMapper', () => {
  it('maps secret findings to CWE-798 and OWASP A07:2021', () => {
    const mapped = mapFindingStandards({
      module: 'secretScanner',
      title: 'Hardcoded Stripe Secret Key detected',
      description: 'Found sk_live token in src/config.js',
    });
    assert.equal(mapped.cweId, 'CWE-798');
    assert.equal(mapped.owaspCategory, 'OWASP A07:2021');
  });

  it('maps missing CSP and clickjacking headers to CWE-693 and CWE-1021', () => {
    const csp = mapFindingStandards({
      module: 'liveProbe',
      title: 'Missing Content-Security-Policy (CSP) header',
      description: 'No CSP header detected',
    });
    assert.equal(csp.cweId, 'CWE-693');
    assert.equal(csp.owaspCategory, 'OWASP A05:2021');

    const frame = mapFindingStandards({
      module: 'liveProbe',
      title: 'Missing X-Frame-Options clickjacking defense',
      description: 'Page can be embedded in an iframe',
    });
    assert.equal(frame.cweId, 'CWE-1021');
    assert.equal(frame.owaspCategory, 'OWASP A05:2021');
  });

  it('maps vulnerable dependencies, rate limiting, timeouts, and SEO fallback correctly', () => {
    assert.equal(
      mapFindingStandards({ module: 'depScanner', title: 'Vulnerable package lodash' }).cweId,
      'CWE-1395'
    );
    assert.equal(
      mapFindingStandards({ module: 'liveProbe', title: 'No rate limiting detected on auth route' })
        .cweId,
      'CWE-770'
    );
    assert.equal(
      mapFindingStandards({
        module: 'codeAudit',
        title: 'Frontend API request has no timeout or abort handling',
      }).cweId,
      'CWE-400'
    );
    assert.equal(
      mapFindingStandards({
        module: 'uiPolish',
        title: 'Missing Open Graph description tag',
      }).cweId,
      'CWE-200'
    );
  });

  it('enriches finding arrays non-destructively', () => {
    const enriched = enrichFindingsWithStandards([
      { severity: 'high', title: 'Hardcoded API Key', description: '' },
    ]);
    assert.equal(enriched[0].cweId, 'CWE-798');
    assert.ok(enriched[0].cweName);
    assert.equal(enriched[0].owaspCategory, 'OWASP A07:2021');
  });
});
