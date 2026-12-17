import {
  generateFixFiles,
  matchFindingToConfigKey,
} from '../fixGenerator/configGenerator.js';
import { mapFindingStandards } from '../reportGen/standardsMapper.js';

export const ALLOWED_FIX_FILES = new Set([
  'vercel.json',
  'public/.well-known/security.txt',
  '.well-known/security.txt',
  'public/robots.txt',
  'robots.txt',
  'public/sitemap.xml',
  'sitemap.xml',
  '.env.example',
]);

export const MAX_BUNDLE_FILES = 10;
export const MAX_FILE_BYTES = 64 * 1024;

const SECURITY_HEADERS_REQUIRED = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  {
    key: 'Content-Security-Policy',
    value:
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  },
];

const SECRET_GUARD_PATTERNS = [
  { label: 'GitHub PAT', regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'Secret API Key', regex: /\b(?:sk|sk_live|rk_live)-[A-Za-z0-9_-]{18,}\b/ },
  { label: 'Private Key Block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    label: 'Credentialed Database URL',
    regex: /\bpostgres(?:ql)?:\/\/(?!user:pass@host)[^:\s/@]+:[^@\s]+@[^\s]+/i,
  },
];

/**
 * Normalizes and validates a target file path strictly against the Fix PR allowlist.
 */
export function normalizeAndValidateFixPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  if (rawPath.includes('\0')) return null;

  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    return null;
  }

  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg === '.git')) {
    return null;
  }

  if (normalized === 'package-lock.json') return null;
  if (normalized.startsWith('.env') && normalized !== '.env.example') {
    return null;
  }

  return ALLOWED_FIX_FILES.has(normalized) ? normalized : null;
}

/**
 * Scans generated file contents for accidental secret tokens or credentialed URIs.
 */
export function scanContentForSecrets(content) {
  const text = String(content || '');
  const matches = [];
  for (const rule of SECRET_GUARD_PATTERNS) {
    if (rule.regex.test(text)) {
      matches.push(rule.label);
    }
  }
  return {
    safe: matches.length === 0,
    matches,
  };
}

/**
 * Inspects repository file paths to determine static public directory and frontend/Vercel cues.
 */
export function detectRepoLayout(repoPaths = []) {
  const normalizedPaths = (Array.isArray(repoPaths) ? repoPaths : [])
    .map((item) => String(item || '').replace(/\\/g, '/').replace(/^\/+/, ''))
    .filter(Boolean);

  const hasPublicDir = normalizedPaths.some((p) => p.startsWith('public/'));
  const hasVercelConfig = normalizedPaths.some((p) => p === 'vercel.json');
  const hasFrontendSignals =
    hasVercelConfig ||
    normalizedPaths.some(
      (p) =>
        /(?:^|\/)(?:vite\.config|next\.config)\.(?:js|ts|mjs|cjs)$/i.test(p) ||
        /(?:^|\/)index\.html$/i.test(p) ||
        /(?:^|\/)src\/App\.(?:jsx|tsx|js|ts)$/i.test(p)
    );

  return {
    hasPublicDir,
    hasVercelConfig,
    hasFrontendSignals,
    isApiOnlyNonVercel: !hasVercelConfig && !hasFrontendSignals,
  };
}

const ROUTING_404_REWRITE_NOTE =
  'Changing HTTP 404 status behavior requires verifying SPA routing vs. server/edge routes and cannot be resolved safely by merging security headers into vercel.json.';

/**
 * Returns true when a finding reports soft-404 / SPA catch-all rewrite HTTP status behavior
 * rather than missing response headers.
 */
export function isRouting404StatusFinding(finding) {
  if (!finding || typeof finding !== 'object') return false;
  const text = [
    finding.title,
    finding.description,
    finding.target_location,
    finding.remediation_hint,
    finding.ai_fix_prompt,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (
    /unknown routes return http \d+ instead of 404/i.test(text) ||
    text.includes('unknown routes return http 200') ||
    text.includes('shipcheck-nonexistent-route-404-probe')
  ) {
    return true;
  }

  const mentionsCatchAllRouting =
    /\b(?:catch-?all\b.*\brewrite|spa\b.*\b404|404\b.*\bstatus)\b/i.test(text);
  const mentionsSecurityHeader =
    /\b(?:strict-transport-security|hsts|content-security-policy|\bcsp\b|x-frame-options|clickjacking|x-content-type-options|nosniff|referrer-policy|permissions-policy)\b/i.test(
      text
    );

  return mentionsCatchAllRouting && !mentionsSecurityHeader;
}

/**
 * Maps a finding to one of ShipCheck's deterministic auto-fixable configuration keys, or null.
 */
export function mapFindingToFixTarget(finding) {
  if (isRouting404StatusFinding(finding)) {
    return null;
  }
  return matchFindingToConfigKey(finding);
}

/**
 * Checks whether a finding supports safe deterministic auto-fixing for the target repo layout.
 */
export function isFindingAutoFixable(finding, layout = null) {
  const key = mapFindingToFixTarget(finding);
  if (!key) return false;
  if (key === 'vercel.json' && layout?.isApiOnlyNonVercel) {
    return false;
  }
  return true;
}

/**
 * Creates a concise line-based unified diff preview for UI inspection.
 */
export function createUnifiedDiffPreview(filePath, oldContent, newContent) {
  const newLines = String(newContent || '').replace(/\r\n/g, '\n').split('\n');
  if (newLines.length > 0 && newLines[newLines.length - 1] === '') {
    newLines.pop();
  }

  if (oldContent === null || oldContent === undefined) {
    return [
      '--- /dev/null',
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${newLines.length} @@`,
      ...newLines.slice(0, 80).map((line) => `+${line}`),
    ].join('\n');
  }

  const oldLines = String(oldContent).replace(/\r\n/g, '\n').split('\n');
  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') {
    oldLines.pop();
  }

  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  const removed = oldLines.filter((line) => !newSet.has(line));
  const added = newLines.filter((line) => !oldSet.has(line));

  if (removed.length === 0 && added.length === 0) {
    return '';
  }

  const contextSample = newLines.filter((line) => oldSet.has(line)).slice(0, 2);
  const hunkBody = [
    ...contextSample.slice(0, 1).map((line) => ` ${line}`),
    ...removed.slice(0, 35).map((line) => `-${line}`),
    ...added.slice(0, 50).map((line) => `+${line}`),
    ...contextSample.slice(1, 2).map((line) => ` ${line}`),
  ];

  return [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${Math.max(1, oldLines.length)} +1,${Math.max(1, newLines.length)} @@`,
    ...hunkBody,
  ].join('\n');
}

function mergeVercelJson(existingContent, fallbackTemplateContent) {
  if (existingContent === null || existingContent === undefined) {
    return { changed: true, content: fallbackTemplateContent };
  }

  let parsed;
  try {
    parsed = JSON.parse(existingContent);
  } catch {
    return {
      changed: false,
      skippedReason:
        'Existing vercel.json contains invalid JSON and was skipped to avoid overwriting custom configuration.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      changed: false,
      skippedReason: 'Existing vercel.json must be a JSON object to safely merge headers.',
    };
  }

  const nextConfig = { ...parsed };
  const existingHeaders = Array.isArray(parsed.headers)
    ? parsed.headers.map((rule) =>
        rule && typeof rule === 'object'
          ? {
              ...rule,
              headers: Array.isArray(rule.headers) ? [...rule.headers] : [],
            }
          : rule
      )
    : [];

  let catchAllIndex = existingHeaders.findIndex(
    (rule) =>
      rule &&
      typeof rule === 'object' &&
      (rule.source === '/(.*)' || rule.source === '/:path*' || rule.source === '/*')
  );

  if (catchAllIndex === -1) {
    existingHeaders.push({ source: '/(.*)', headers: [] });
    catchAllIndex = existingHeaders.length - 1;
  }

  const catchAllRule = existingHeaders[catchAllIndex];
  const presentHeaderKeys = new Set(
    (Array.isArray(catchAllRule.headers) ? catchAllRule.headers : [])
      .map((item) => String(item?.key || '').trim().toLowerCase())
      .filter(Boolean)
  );

  let addedHeadersCount = 0;
  for (const requiredHeader of SECURITY_HEADERS_REQUIRED) {
    if (!presentHeaderKeys.has(requiredHeader.key.toLowerCase())) {
      catchAllRule.headers.push({ ...requiredHeader });
      addedHeadersCount += 1;
    }
  }

  if (addedHeadersCount === 0) {
    return { changed: false, content: existingContent };
  }

  nextConfig.headers = existingHeaders;
  return {
    changed: true,
    content: `${JSON.stringify(nextConfig, null, 2)}\n`,
  };
}

function mergeEnvExample(existingContent, generatedTemplateContent) {
  if (existingContent === null || existingContent === undefined) {
    return { changed: true, content: generatedTemplateContent };
  }

  const existingLines = String(existingContent).replace(/\r\n/g, '\n').split('\n');
  const existingKeys = new Set();
  for (const line of existingLines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) {
      existingKeys.add(match[1].toUpperCase());
    }
  }

  const generatedVarLines = String(generatedTemplateContent)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line));

  const linesToAppend = generatedVarLines.filter((line) => {
    const key = line.split('=')[0].trim().toUpperCase();
    return key && !existingKeys.has(key);
  });

  if (linesToAppend.length === 0) {
    return { changed: false, content: existingContent };
  }

  const trimmedExisting = String(existingContent).replace(/\s+$/, '');
  const merged = [
    trimmedExisting,
    '',
    '# Added by ShipCheck (placeholder values only)',
    ...linesToAppend,
    '',
  ]
    .filter((val, idx) => !(idx === 0 && val === ''))
    .join('\n');

  return { changed: true, content: merged };
}

function isSecurityTxtSatisfied(existingContent) {
  if (typeof existingContent !== 'string' || !existingContent.trim()) return false;
  return /^Contact:\s*\S+/im.test(existingContent) && /^Expires:\s*\S+/im.test(existingContent);
}

function isRobotsTxtSatisfied(existingContent) {
  if (typeof existingContent !== 'string' || !existingContent.trim()) return false;
  return /^User-agent:/im.test(existingContent);
}

function isSitemapXmlSatisfied(existingContent) {
  if (typeof existingContent !== 'string' || !existingContent.trim()) return false;
  return /<urlset\b/i.test(existingContent) && /<loc>https?:\/\//i.test(existingContent);
}

function isValidHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeSecurityTxtContact(rawContent, contactEmail) {
  const cleanEmail =
    typeof contactEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail.trim())
      ? contactEmail.trim()
      : '';
  if (!cleanEmail) return rawContent;
  return String(rawContent).replace(/^Contact:\s*mailto:.*$/m, `Contact: mailto:${cleanEmail}`);
}

function resolveFindingIdentifier(finding, index) {
  if (finding?.id) return String(finding.id);
  return `${finding?.module || 'audit'}|${finding?.severity || 'info'}|${
    finding?.title || 'untitled'
  }|${finding?.target_location || index}`;
}

function selectTargetFindings({ findings, mode, selectedFindingId, selectedFindingIds }) {
  const indexed = (Array.isArray(findings) ? findings : []).map((finding, index) => ({
    finding,
    index,
    id: resolveFindingIdentifier(finding, index),
  }));

  if (mode === 'single') {
    if (!selectedFindingId && selectedFindingId !== 0) {
      return indexed.slice(0, 1);
    }
    const target = String(selectedFindingId);
    return indexed.filter(
      (entry) =>
        entry.id === target ||
        String(entry.index) === target ||
        `finding-${entry.index}` === target
    );
  }

  if (Array.isArray(selectedFindingIds) && selectedFindingIds.length > 0) {
    const selectedSet = new Set(selectedFindingIds.map((id) => String(id)));
    return indexed.filter(
      (entry) =>
        selectedSet.has(entry.id) ||
        selectedSet.has(String(entry.index)) ||
        selectedSet.has(`finding-${entry.index}`)
    );
  }

  return indexed;
}

/**
 * Pure fix bundle builder producing allowlisted, secret-checked, minimal repo file changes.
 */
export function buildFixBundle({
  findings = [],
  mode = 'single',
  selectedFindingId = null,
  selectedFindingIds = [],
  configKeys = [],
  existingFiles = {},
  repoPaths = [],
  liveUrl = '',
  projectName = 'ShipCheck Project',
  contactEmail = '',
} = {}) {
  const normalizedMode = mode === 'consolidated' ? 'consolidated' : 'single';
  const layout = detectRepoLayout(repoPaths);
  const templates = generateFixFiles({ projectName, liveUrl, findings });

  const normalizedExisting = {};
  if (existingFiles && typeof existingFiles === 'object') {
    for (const [rawPath, content] of Object.entries(existingFiles)) {
      const safePath = normalizeAndValidateFixPath(rawPath);
      if (safePath && typeof content === 'string') {
        normalizedExisting[safePath] = content;
      }
    }
  }

  const targetEntries = selectTargetFindings({
    findings,
    mode: normalizedMode,
    selectedFindingId,
    selectedFindingIds,
  });

  const skipped = [];
  const findingsByConfigKey = new Map();

  for (const entry of targetEntries) {
    if (isRouting404StatusFinding(entry.finding)) {
      skipped.push({
        target: entry.finding?.title || entry.id,
        reason: ROUTING_404_REWRITE_NOTE,
      });
      continue;
    }

    const key = mapFindingToFixTarget(entry.finding);
    if (!key) {
      if (normalizedMode === 'single') {
        skipped.push({
          target: entry.finding?.title || entry.id,
          reason: 'Finding requires code-level logic changes rather than a static config file.',
        });
      }
      continue;
    }

    if (!findingsByConfigKey.has(key)) {
      findingsByConfigKey.set(key, []);
    }
    findingsByConfigKey.get(key).push(entry);
  }

  for (const explicitKey of Array.isArray(configKeys) ? configKeys : []) {
    if (templates[explicitKey] && !findingsByConfigKey.has(explicitKey)) {
      findingsByConfigKey.set(explicitKey, []);
    }
  }

  const changes = [];
  const coveredFindingIds = new Set();

  for (const [configKey, mappedEntries] of findingsByConfigKey.entries()) {
    if (changes.length >= MAX_BUNDLE_FILES) {
      skipped.push({
        target: configKey,
        reason: `Skipped because PR bundle already reached the ${MAX_BUNDLE_FILES}-file cap.`,
      });
      continue;
    }

    let candidatePath = null;
    if (configKey === 'vercel.json') {
      if (layout.isApiOnlyNonVercel) {
        skipped.push({
          target: 'vercel.json',
          reason:
            'Skipped vercel.json because this repository does not appear to be a Vercel/frontend project.',
        });
        continue;
      }
      candidatePath = 'vercel.json';
    } else if (configKey === '.env.example') {
      candidatePath = '.env.example';
    } else if (configKey === 'security.txt') {
      candidatePath = layout.hasPublicDir
        ? 'public/.well-known/security.txt'
        : '.well-known/security.txt';
    } else if (configKey === 'robots.txt') {
      candidatePath = layout.hasPublicDir ? 'public/robots.txt' : 'robots.txt';
    } else if (configKey === 'sitemap.xml') {
      if (!isValidHttpsUrl(liveUrl)) {
        skipped.push({
          target: 'sitemap.xml',
          reason: 'A valid https:// Live Deployment URL is required to generate sitemap.xml.',
        });
        continue;
      }
      candidatePath = layout.hasPublicDir ? 'public/sitemap.xml' : 'sitemap.xml';
    }

    const validatedPath = normalizeAndValidateFixPath(candidatePath);
    if (!validatedPath) {
      skipped.push({
        target: configKey,
        reason: 'Target path failed allowlist security validation.',
      });
      continue;
    }

    const currentContent =
      Object.prototype.hasOwnProperty.call(normalizedExisting, validatedPath)
        ? normalizedExisting[validatedPath]
        : null;

    let nextContent = null;
    let changed = false;
    let summary = '';

    if (configKey === 'vercel.json') {
      const merged = mergeVercelJson(currentContent, templates['vercel.json'].content);
      if (merged.skippedReason) {
        skipped.push({ target: validatedPath, reason: merged.skippedReason });
        continue;
      }
      changed = merged.changed;
      nextContent = merged.content;
      summary = currentContent
        ? 'Merged baseline security headers into existing vercel.json'
        : 'Created vercel.json with security headers and SPA fallback';
    } else if (configKey === '.env.example') {
      const merged = mergeEnvExample(currentContent, templates['.env.example'].content);
      changed = merged.changed;
      nextContent = merged.content;
      summary = currentContent
        ? 'Appended missing placeholder environment variable keys to .env.example'
        : 'Created .env.example with placeholder environment variable keys';
    } else if (configKey === 'security.txt') {
      if (isSecurityTxtSatisfied(currentContent)) {
        changed = false;
      } else {
        changed = true;
        nextContent = sanitizeSecurityTxtContact(
          templates['security.txt'].content,
          contactEmail
        );
        summary = currentContent
          ? 'Updated RFC 9116 Contact and Expires fields in security.txt'
          : 'Added RFC 9116 /.well-known/security.txt disclosure policy';
      }
    } else if (configKey === 'robots.txt') {
      if (isRobotsTxtSatisfied(currentContent)) {
        changed = false;
      } else {
        changed = true;
        nextContent = templates['robots.txt'].content;
        summary = currentContent
          ? 'Updated crawler directives in robots.txt'
          : 'Created robots.txt with default crawler rules and sitemap link';
      }
    } else if (configKey === 'sitemap.xml') {
      if (isSitemapXmlSatisfied(currentContent)) {
        changed = false;
      } else {
        changed = true;
        nextContent = templates['sitemap.xml'].content;
        summary = currentContent
          ? 'Updated XML entries in sitemap.xml'
          : 'Created sitemap.xml for verified HTTPS origin';
      }
    }

    if (!changed || !nextContent) {
      skipped.push({
        target: validatedPath,
        reason: 'Requested configuration rules are already present on the default branch.',
      });
      continue;
    }

    if (Buffer.byteLength(nextContent, 'utf8') > MAX_FILE_BYTES) {
      skipped.push({
        target: validatedPath,
        reason: 'Generated content exceeds the 64 KB per-file Fix PR limit.',
      });
      continue;
    }

    const secretCheck = scanContentForSecrets(nextContent);
    if (!secretCheck.safe) {
      skipped.push({
        target: validatedPath,
        reason: `Blocked by outgoing secret guard (${secretCheck.matches.join(', ')}).`,
      });
      continue;
    }

    const entryIds = mappedEntries.map((item) => item.id);
    for (const id of entryIds) {
      coveredFindingIds.add(id);
    }

    changes.push({
      path: validatedPath,
      content: nextContent,
      action: currentContent === null ? 'create' : 'update',
      summary,
      findingIds: entryIds,
      diffPreview: createUnifiedDiffPreview(validatedPath, currentContent, nextContent),
    });
  }

  const coveredEntries = targetEntries.filter((entry) => coveredFindingIds.has(entry.id));
  const prTitle =
    normalizedMode === 'consolidated'
      ? `fix(security): apply ${changes.length} ShipCheck pre-launch remediation${
          changes.length === 1 ? '' : 's'
        }`
      : changes.length > 0
        ? `fix(security): ${changes[0].summary.toLowerCase()}`
        : `fix(security): ShipCheck remediation`;

  const checklistLines =
    coveredEntries.length > 0
      ? coveredEntries.map((entry) => {
          const std = mapFindingStandards(entry.finding);
          const tag = std?.cweId ? ` (${std.cweId} · ${std.owaspCategory})` : '';
          return `- [x] **[${String(entry.finding?.severity || 'info').toUpperCase()}]** ${
            entry.finding?.title || 'Audit finding'
          }${tag}`;
        })
      : changes.map((c) => `- [x] \`${c.path}\` — ${c.summary}`);

  const includesCsp = changes.some(
    (c) => c.path === 'vercel.json' && c.content.includes('Content-Security-Policy')
  );

  const prBodyLines = [
    '## ShipCheck Automated Security & Readiness Fix PR',
    '',
    `**Project:** ${String(projectName || 'Project')}`,
    `**Mode:** ${normalizedMode === 'consolidated' ? 'Consolidated Fix PR' : 'Single Fix PR'}`,
    '',
    '### Changed Files',
    ...changes.map((c) => `- \`${c.path}\` (${c.action}) — ${c.summary}`),
    '',
    '### Addressed Findings',
    ...checklistLines,
  ];

  if (includesCsp) {
    prBodyLines.push(
      '',
      '> **Preview Testing Reminder:** This PR adds a baseline `Content-Security-Policy` header in `vercel.json`. Verify third-party scripts, fonts, and API endpoints on your Vercel Preview deployment before merging.'
    );
  }

  if (skipped.length > 0) {
    prBodyLines.push(
      '',
      '### Skipped Items',
      ...skipped.map((item) => `- \`${item.target}\`: ${item.reason}`)
    );
  }

  return {
    changes,
    skipped,
    coveredFindingIds: Array.from(coveredFindingIds),
    prTitle: prTitle.slice(0, 120),
    prBodyMarkdown: prBodyLines.join('\n'),
    layout,
  };
}
