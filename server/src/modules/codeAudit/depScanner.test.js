import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getLowestPatchedVersion, scanDependencies } from './depScanner.js';

test('finds the first safe version after an inclusive vulnerable upper bound', () => {
  assert.equal(
    getLowestPatchedVersion('8.5.15', { vulnerable_versions: '<=8.5.17' }),
    '8.5.18',
  );
});

test('ignores patched versions below the installed version', () => {
  assert.equal(
    getLowestPatchedVersion('8.5.15', {
      vulnerable_versions: '<=8.5.17',
      patched_versions: '8.4.31 || >=8.5.18',
    }),
    '8.5.18',
  );
});

test('uses an explicit patched range when vulnerable versions are absent', () => {
  assert.equal(
    getLowestPatchedVersion('2.4.5', { patched_versions: '2.3.8 || >=2.4.7' }),
    '2.4.7',
  );
});

test('finds the lowest safe boundary across disjoint vulnerable ranges', () => {
  assert.equal(
    getLowestPatchedVersion('8.5.15', {
      vulnerable_versions: '<8.4.31 || >=8.5.0 <=8.5.17',
    }),
    '8.5.18',
  );
});

test('returns no recommendation when no safe upper boundary is known', () => {
  assert.equal(
    getLowestPatchedVersion('8.5.15', { vulnerable_versions: '>=8.5.0' }),
    null,
  );
  assert.equal(getLowestPatchedVersion('not-a-version', { patched_versions: '>=1.0.0' }), null);
});

test('uses the patched version in the dependency scan remediation', async (t) => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dep-scanner-'));
  const originalFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await fs.rm(projectRoot, { recursive: true, force: true });
  });

  await fs.writeFile(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ dependencies: { postcss: '8.5.15' } }),
  );
  await fs.writeFile(path.join(projectRoot, 'package-lock.json'), '{}');
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        postcss: [{ severity: 'high', title: 'Test advisory', vulnerable_versions: '<=8.5.17' }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

  const result = await scanDependencies(projectRoot);
  assert.match(result.findings[0].remediation_hint, /to >=8\.5\.18/);
});
