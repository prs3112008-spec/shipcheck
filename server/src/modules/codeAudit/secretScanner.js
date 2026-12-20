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
  '.svelte-kit',
  'coverage',
  '__pycache__',
  'vendor',
]);

const IGNORED_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg',
  '.mp4', '.mp3', '.wav', '.pdf', '.zip', '.tar', '.gz',
  '.woff', '.woff2', '.ttf', '.eot', '.lock', '.exe', '.dll',
  '.sqlite', '.db', '.tflite', '.bin',
]);

const MAX_FILE_BYTES = 512 * 1024; // 512 KB per source file

const SECRET_PATTERNS = [
  {
    name: 'Google / Gemini / Firebase API Key',
    severity: 'critical',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    remediation: 'Move the API key into a server-side .env variable and restrict key referrers/APIs in Google Cloud Console.',
  },
  {
    name: 'AWS Access Key ID',
    severity: 'critical',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    remediation: 'Revoke this AWS key immediately in IAM and load credentials via environment variables.',
  },
  {
    name: 'GitHub Personal Access Token',
    severity: 'critical',
    regex: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    remediation: 'Revoke the token in GitHub Developer Settings and use GitHub Actions secrets or .env instead.',
  },
  {
    name: 'Stripe Live Secret Key',
    severity: 'critical',
    regex: /\b(?:sk|rk)_live_[0-9a-zA-Z]{24,}\b/g,
    remediation: 'Roll your Stripe live key immediately and keep it strictly on the backend server.',
  },
  {
    name: 'OpenAI / Anthropic / Groq API Key',
    severity: 'critical',
    regex: /\b(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,})\b/g,
    remediation: 'Revoke the exposed LLM key and load it from process.env on the backend.',
  },
  {
    name: 'Database Connection String with Embedded Password',
    severity: 'critical',
    regex: /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/[^:\s'"]+:[^@\s'"]+@[^\s'"]+/gi,
    remediation: 'Remove hardcoded database credentials from source code and inject DATABASE_URL via environment variables.',
  },
  {
    name: 'Hardcoded JWT or Service Secret Token',
    severity: 'high',
    regex: /\beyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g,
    remediation: 'Remove hardcoded JWT/service_role keys from source files and load them from server environment variables.',
  },
  {
    name: 'Private Cryptographic Key Block',
    severity: 'critical',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
    remediation: 'Delete the private key from the repository, rotate the key pair, and add *.pem / *.key to .gitignore.',
  },
  {
    name: 'Hardcoded Secret Assignment',
    severity: 'high',
    regex: /\b(?:JWT_SECRET|APP_SECRET|SESSION_SECRET|WEBHOOK_SECRET|SUPABASE_SERVICE_ROLE_KEY)\s*[:=]\s*['"`]([^'"`\s]{12,})['"`]/g,
    remediation: 'Replace the hardcoded string with process.env.<SECRET_NAME> and keep the value only in .env.',
  },
];

const PLACEHOLDER_HINTS = [
  'your_',
  'paste_',
  'replace_',
  'example',
  'changeme',
  'dummy',
  'placeholder',
  'test_secret',
  'localhost',
  '127.0.0.1',
  'xxxxx',
  '<user>',
  '<password>',
  '<host>',
  '<db>',
];

const TEST_FILE_PATH_REGEX =
  /(?:^|\/)(?:__tests__|fixtures)\/|(?:\.|_)(?:test|spec)\.[cm]?[jt]sx?$/i;

export function isTestFilePath(relPath) {
  return TEST_FILE_PATH_REGEX.test(String(relPath || '').replace(/\\/g, '/'));
}

function isPlaceholder(value) {
  const lower = value.toLowerCase();
  return PLACEHOLDER_HINTS.some((hint) => lower.includes(hint));
}

function maskSecret(raw) {
  if (raw.length <= 10) return '***REDACTED***';
  return `${raw.slice(0, 6)}...${raw.slice(-4)}`;
}

async function collectFiles(dir, rootDir, list = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        await collectFiles(fullPath, rootDir, list);
      }
      continue;
    }

    if (entry.isFile()) {
      list.push({ fullPath, relPath, name: entry.name });
    }
  }

  return list;
}

/**
 * Scans an extracted repository or ZIP directory for committed .env files and hardcoded secrets.
 */
export async function scanSecrets(projectRoot) {
  const files = await collectFiles(projectRoot, projectRoot);
  const findings = [];
  let filesScanned = 0;

  for (const file of files) {
    const lowerName = file.name.toLowerCase();

    // 1. Flag real .env files committed to source (allow .env.example / .env.sample / .env.template)
    const isEnvFile =
      lowerName === '.env' ||
      (lowerName.startsWith('.env.') &&
        !lowerName.endsWith('.example') &&
        !lowerName.endsWith('.sample') &&
        !lowerName.endsWith('.template'));

    if (isEnvFile) {
      findings.push({
        module: 'codeAudit',
        severity: 'critical',
        title: `Committed environment file (${file.name})`,
        description: `Sensitive environment file "${file.relPath}" is present in the repository/archive. Anyone with access can read your secrets.`,
        target_location: file.relPath,
        remediation_hint: 'Add .env and .env.* to .gitignore, remove it from git history (git rm --cached .env), and rotate all exposed keys.',
      });
      continue;
    }

    const ext = path.extname(lowerName);
    if (
      IGNORED_EXTENSIONS.has(ext) ||
      lowerName === 'package-lock.json' ||
      lowerName === 'yarn.lock' ||
      isTestFilePath(file.relPath)
    ) {
      continue;
    }

    let stat;
    try {
      stat = await fs.stat(file.fullPath);
    } catch {
      continue;
    }
    if (stat.size === 0 || stat.size > MAX_FILE_BYTES) continue;

    let content;
    try {
      content = await fs.readFile(file.fullPath, 'utf8');
    } catch {
      continue;
    }

    // Skip binary files containing null bytes
    if (content.includes('\u0000')) continue;

    filesScanned += 1;
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.length > 1000) continue; // Skip minified single-line bundles

      for (const pattern of SECRET_PATTERNS) {
        pattern.regex.lastIndex = 0;
        const match = pattern.regex.exec(line);
        if (!match) continue;

        const matchedText = match[1] || match[0];
        if (isPlaceholder(matchedText)) continue;

        findings.push({
          module: 'codeAudit',
          severity: pattern.severity,
          title: `${pattern.name} exposed in source code`,
          description: `Detected potential ${pattern.name} (${maskSecret(matchedText)}) at ${file.relPath}:${i + 1}.`,
          target_location: `${file.relPath}:${i + 1}`,
          remediation_hint: pattern.remediation,
        });

        break; // One finding per line max
      }
    }
  }

  // Score calculation: starts at 100, deducts 35 per critical, 20 per high
  let penalty = 0;
  for (const f of findings) {
    penalty += f.severity === 'critical' ? 35 : 20;
  }
  const score = Math.max(0, 100 - penalty);

  return {
    score,
    filesScanned,
    findings,
  };
}
