import fs from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.vercel',
  'coverage',
  'vendor',
]);

const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);

const BUILTIN_ENV_VARS = new Set([
  'NODE_ENV',
  'PORT',
  'HOST',
  'PWD',
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'CI',
  'TZ',
  'GIT_TERMINAL_PROMPT',
]);

async function walkProject(dir, rootDir, list = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        await walkProject(fullPath, rootDir, list);
      }
      continue;
    }

    if (entry.isFile()) {
      list.push({ fullPath, relPath, name: entry.name });
    }
  }

  return list;
}

function parseEnvTemplateKeys(content) {
  const keys = new Set();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Z][A-Z0-9_]*)\s*=/);
    if (match) {
      keys.add(match[1]);
    }
  }
  return keys;
}

/**
 * Checks .env.example parity, unindexed SQL foreign keys, and unbounded list queries missing pagination.
 */
export async function scanSchemaAndHygiene(projectRoot) {
  const files = await walkProject(projectRoot, projectRoot);
  const findings = [];

  const documentedEnvKeys = new Set();
  const usedEnvLocations = new Map(); // envKey -> first relPath:line
  let hasEnvExample = false;

  for (const file of files) {
    const lower = file.name.toLowerCase();

    // 1. Collect keys from .env.example / .env.sample / .env.template
    if (lower === '.env.example' || lower === '.env.sample' || lower === '.env.template') {
      hasEnvExample = true;
      const content = await fs.readFile(file.fullPath, 'utf8');
      for (const k of parseEnvTemplateKeys(content)) {
        documentedEnvKeys.add(k);
      }
      continue;
    }

    const ext = path.extname(lower);

    // 2. Inspect SQL schema files for unindexed foreign keys
    if (ext === '.sql') {
      const sql = await fs.readFile(file.fullPath, 'utf8');
      const indexedCols = new Set();

      const indexRegex = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+[^\(]+\(\s*([a-zA-Z0-9_]+)/gi;
      let idxMatch;
      while ((idxMatch = indexRegex.exec(sql)) !== null) {
        indexedCols.add(idxMatch[1].toLowerCase());
      }

      const fkRegex = /^\s*([a-zA-Z0-9_]+)\s+[A-Z0-9_()]+[^,\n]*\bREFERENCES\s+[a-zA-Z0-9_]+/gim;
      let fkMatch;
      while ((fkMatch = fkRegex.exec(sql)) !== null) {
        const colName = fkMatch[1].toLowerCase();
        if (!indexedCols.has(colName)) {
          findings.push({
            module: 'codeAudit',
            severity: 'low',
            title: `Unindexed foreign key column "${fkMatch[1]}" in ${file.relPath}`,
            description: `Foreign key "${fkMatch[1]}" in ${file.relPath} has no explicit CREATE INDEX. PostgreSQL does not auto-index foreign keys, slowing JOINs and ON DELETE CASCADE operations.`,
            target_location: file.relPath,
            remediation_hint: `Add "CREATE INDEX idx_<table>_${colName} ON <table>(${colName});" to your schema migration.`,
          });
        }
      }
      continue;
    }

    // 3. Inspect JS/TS files for process.env / import.meta.env usage & unbounded queries
    if (!CODE_EXTENSIONS.has(ext)) continue;

    const stat = await fs.stat(file.fullPath);
    if (stat.size === 0 || stat.size > 512 * 1024) continue;
    const content = await fs.readFile(file.fullPath, 'utf8');

    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];

      // Match process.env.VAR_NAME
      const nodeEnvRegex = /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g;
      let m;
      while ((m = nodeEnvRegex.exec(line)) !== null) {
        const key = m[1];
        if (!BUILTIN_ENV_VARS.has(key) && !usedEnvLocations.has(key)) {
          usedEnvLocations.set(key, `${file.relPath}:${i + 1}`);
        }
      }

      // Match import.meta.env.VITE_VAR_NAME
      const viteEnvRegex = /\bimport\.meta\.env\.(VITE_[A-Z0-9_]+)\b/g;
      while ((m = viteEnvRegex.exec(line)) !== null) {
        const key = m[1];
        if (!usedEnvLocations.has(key)) {
          usedEnvLocations.set(key, `${file.relPath}:${i + 1}`);
        }
      }

      // Flag Prisma .findMany() with empty args (no pagination take/cursor)
      if (/\.findMany\(\s*\)/.test(line)) {
        findings.push({
          module: 'codeAudit',
          severity: 'medium',
          title: 'Unbounded database query (.findMany() without pagination)',
          description: `Calling .findMany() with no "take" limit at ${file.relPath}:${i + 1} loads the entire table into memory as data grows.`,
          target_location: `${file.relPath}:${i + 1}`,
          remediation_hint: 'Pass pagination bounds such as { take: 50, skip: offset } to .findMany().',
        });
      }
    }
  }

  // 4. Compare used env vars against .env.example
  if (usedEnvLocations.size > 0 && !hasEnvExample) {
    findings.push({
      module: 'codeAudit',
      severity: 'medium',
      title: 'Missing .env.example template file',
      description: `Code references ${usedEnvLocations.size} environment variable(s), but no .env.example file was found to document required deployment configuration.`,
      target_location: '.env.example',
      remediation_hint: `Create a .env.example file listing empty placeholders for: ${[...usedEnvLocations.keys()].join(', ')}.`,
    });
  } else if (hasEnvExample) {
    for (const [envKey, location] of usedEnvLocations.entries()) {
      if (!documentedEnvKeys.has(envKey)) {
        findings.push({
          module: 'codeAudit',
          severity: 'low',
          title: `Undocumented environment variable "${envKey}"`,
          description: `"${envKey}" is used in ${location} but missing from .env.example, which can cause deployment crashes on Render or Vercel.`,
          target_location: location,
          remediation_hint: `Add "${envKey}=" to your .env.example file.`,
        });
      }
    }
  }

  let penalty = 0;
  for (const f of findings) {
    penalty += f.severity === 'medium' ? 10 : 5;
  }

  return {
    score: Math.max(0, 100 - penalty),
    envVarsUsed: usedEnvLocations.size,
    findings,
  };
}
