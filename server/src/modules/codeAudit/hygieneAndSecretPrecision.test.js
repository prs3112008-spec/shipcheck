import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanSecrets } from './secretScanner.js';
import { scanSchemaAndHygiene } from './schemaHygiene.js';

async function withTempProject(files, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-precision-'));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relPath);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, content, 'utf8');
    }
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('secretScanner catches real production secrets while skipping test fixtures and safe placeholders', async () => {
  await withTempProject(
    {
      '.env.example': 'DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<db>\n',
      'src/configGenerator.js':
        "export const dbTpl = 'postgresql://<user>:<password>@<host>:5432/<db>';\n",
      'src/service.test.js':
        "const fakeToken = 'ghp_1234567890abcdef1234567890abcdef1234';\nconst fakeKey = 'AIzaSyA123456789012345678901234567890';\n",
      '__tests__/auth.spec.js':
        "process.env.DATABASE_URL = 'postgresql://admin:supersecret@db.neon.tech/app';\n",
      'src/prodLeak.js':
        "export const token = 'ghp_1234567890abcdef1234567890abcdef9999';\nexport const db = 'postgresql://admin:realPass123@db.internal:5432/prod';\n",
    },
    async (dir) => {
      const result = await scanSecrets(dir);
      const locations = result.findings.map((f) => f.target_location);
      assert.equal(
        locations.some((loc) => loc.startsWith('src/service.test.js') || loc.startsWith('__tests__/')),
        false
      );
      assert.equal(
        locations.some((loc) => loc.startsWith('src/configGenerator.js')),
        false
      );
      assert.ok(locations.includes('src/prodLeak.js:1'));
      assert.ok(locations.includes('src/prodLeak.js:2'));
      assert.equal(result.findings.length, 2);
    }
  );
});

test('schemaHygiene catches real findMany() and undocumented env vars while ignoring comments, regexes, strings, and test files', async () => {
  await withTempProject(
    {
      '.env.example': 'DOCUMENTED_KEY=\n',
      'src/scannerSelfCheck.js': [
        '// Example comment mentioning process.env.VAR_NAME and import.meta.env.VITE_VAR_NAME',
        '// Flag .findMany() in Prisma',
        'const pattern = /\\.findMany\\(\\s*\\)/;',
        "const sampleDiff = '+const API_KEY = process.env.API_KEY;';",
        'const ok = await prisma.user.findMany({ take: 25 });',
        'const safeUrl = `${process.env.DOCUMENTED_KEY}/status`;',
      ].join('\n'),
      'src/realRoutes.js': [
        'export async function listAll(prisma) {',
        '  const key = process.env.UNDOCUMENTED_PROD_KEY;',
        '  return prisma.auditLog.findMany();',
        '}',
      ].join('\n'),
      'src/realRoutes.test.js': [
        'const testOnly = process.env.STRIPE_SECRET_KEY;',
        'const testFind = prisma.fake.findMany();',
      ].join('\n'),
    },
    async (dir) => {
      const result = await scanSchemaAndHygiene(dir);
      const titlesAndLocs = result.findings.map((f) => `${f.title} @ ${f.target_location}`);
      assert.equal(result.findings.length, 2, `Unexpected findings: ${titlesAndLocs.join('; ')}`);
      assert.ok(
        result.findings.some(
          (f) =>
            f.title.includes('Unbounded database query') &&
            f.target_location === 'src/realRoutes.js:3'
        )
      );
      assert.ok(
        result.findings.some(
          (f) =>
            f.title.includes('UNDOCUMENTED_PROD_KEY') &&
            f.target_location === 'src/realRoutes.js:2'
        )
      );
    }
  );
});

test('ShipCheck repository self-scan reports zero secretScanner or schemaHygiene false positives', async () => {
  const repoRoot = path.resolve(process.cwd());
  // Handle tests running from either repo root or /server directory
  const resolvedRoot = repoRoot.endsWith(`${path.sep}server`) ? path.dirname(repoRoot) : repoRoot;
  const serverSrc = path.join(resolvedRoot, 'server', 'src');
  const clientSrc = path.join(resolvedRoot, 'client', 'src');

  const [serverSecrets, clientSecrets] = await Promise.all([
    scanSecrets(serverSrc),
    scanSecrets(clientSrc),
  ]);
  assert.deepEqual(serverSecrets.findings, []);
  assert.deepEqual(clientSecrets.findings, []);

  // Verify schemaHygiene produces zero self-triggering .findMany() or placeholder env findings on server/src + client/src
  await withTempProject(
    {
      'server/.env.example': await fs.readFile(path.join(resolvedRoot, 'server', '.env.example'), 'utf8'),
      'client/.env.example': await fs.readFile(path.join(resolvedRoot, 'client', '.env.example'), 'utf8'),
      'server/src/modules/codeAudit/schemaHygiene.js': await fs.readFile(
        path.join(serverSrc, 'modules', 'codeAudit', 'schemaHygiene.js'),
        'utf8'
      ),
      'server/src/modules/fixGenerator/patchDiffGenerator.js': await fs.readFile(
        path.join(serverSrc, 'modules', 'fixGenerator', 'patchDiffGenerator.js'),
        'utf8'
      ),
    },
    async (dir) => {
      const hygiene = await scanSchemaAndHygiene(dir);
      assert.deepEqual(hygiene.findings, []);
    }
  );
});
