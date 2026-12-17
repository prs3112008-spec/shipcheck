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
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self)' },
  {
    key: 'Content-Security-Policy-Report-Only',
    value:
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; font-src 'self' https: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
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
const REPORT_ONLY_CSP_NOTE =
  'Content-Security-Policy-Report-Only is already active live; review browser console reports and promote it to enforcing Content-Security-Policy manually rather than adding a duplicate Report-Only header.';

function buildFindingMatchText(finding) {
  return [
    finding?.title,
    finding?.description,
    finding?.target_location,
    finding?.remediation_hint,
    finding?.ai_fix_prompt,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function isAlreadyReportOnlyCspFinding(finding) {
  if (!finding || typeof finding !== 'object') return false;
  const text = buildFindingMatchText(finding);
  return (
    text.includes('in report-only mode') ||
    (text.includes('content-security-policy-report-only') && text.includes('not enforcing'))
  );
}

export function isNonConfigAttackSurfaceFinding(finding) {
  if (!finding || typeof finding !== 'object') return false;
  const text = buildFindingMatchText(finding);
  return (
    text.includes('exposed environment file at /.env') ||
    text.includes('/.env.production') ||
    text.includes('/.env.local') ||
    text.includes('/.git/') ||
    text.includes('source map') ||
    text.includes('.js.map') ||
    text.includes('/actuator/env') ||
    text.includes('/backup.sql') ||
    text.includes('/dump.sql') ||
    text.includes('/wp-config.php.bak') ||
    text.includes('/config.json') ||
    text.includes('/server-status') ||
    text.includes('/phpinfo.php') ||
    text.includes('/.ds_store') ||
    text.includes('/openapi.json') ||
    text.includes('/swagger.json') ||
    text.includes('access-control-allow-origin') ||
    text.includes('wildcard cors') ||
    text.includes('origin "null"') ||
    text.includes('arbitrary origin reflected') ||
    text.includes('missing httponly flag') ||
    text.includes('missing secure flag over https') ||
    text.includes('missing samesite attribute') ||
    text.includes('samesite=none without secure') ||
    text.startsWith('jwt ') ||
    text.includes('jwt payload contains') ||
    text.includes('jwt missing') ||
    text.includes('jwt uses') ||
    text.includes('jwt header contains') ||
    text.includes('jwt lifetime exceeds') ||
    text.includes('inspected jwt') ||
    text.includes('.shipcheck.yml') ||
    text.includes('policy ignore') ||
    text.includes('likely_reachable') ||
    text.includes('likely_unreachable') ||
    text.includes('reachability triage')
  );
}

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
  if (
    isRouting404StatusFinding(finding) ||
    isAlreadyReportOnlyCspFinding(finding) ||
    isNonConfigAttackSurfaceFinding(finding)
  ) {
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

function splitLinesForDiff(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function buildLineDiffOps(oldLines, newLines) {
  let prefixLen = 0;
  while (
    prefixLen < oldLines.length &&
    prefixLen < newLines.length &&
    oldLines[prefixLen] === newLines[prefixLen]
  ) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < oldLines.length - prefixLen &&
    suffixLen < newLines.length - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);

  const ops = [];
  for (let i = 0; i < prefixLen; i += 1) {
    ops.push({ type: 'context', line: oldLines[i] });
  }

  if (midOld.length * midNew.length <= 250000) {
    const m = midOld.length;
    const n = midNew.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'context', line: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'remove', line: midOld[i] });
        i += 1;
      } else {
        ops.push({ type: 'add', line: midNew[j] });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'remove', line: midOld[i] });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'add', line: midNew[j] });
      j += 1;
    }
  } else {
    for (const line of midOld) ops.push({ type: 'remove', line });
    for (const line of midNew) ops.push({ type: 'add', line });
  }

  for (let i = oldLines.length - suffixLen; i < oldLines.length; i += 1) {
    ops.push({ type: 'context', line: oldLines[i] });
  }

  return ops;
}

/**
 * Creates a readable unified diff preview preserving contiguous hunks and surrounding context.
 */
export function createUnifiedDiffPreview(filePath, oldContent, newContent) {
  const newLines = splitLinesForDiff(newContent);

  if (oldContent === null || oldContent === undefined) {
    const previewLines = newLines.slice(0, 80);
    const body = [
      '--- /dev/null',
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${newLines.length} @@`,
      ...previewLines.map((line) => `+${line}`),
    ];
    if (newLines.length > previewLines.length) {
      body.push(`... (${newLines.length - previewLines.length} more lines)`);
    }
    return body.join('\n');
  }

  const oldLines = splitLinesForDiff(oldContent);
  const ops = buildLineDiffOps(oldLines, newLines);
  const changedIndices = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].type !== 'context') {
      changedIndices.push(idx);
    }
  }

  if (changedIndices.length === 0) {
    return '';
  }

  const CONTEXT_LINES = 3;
  const hunks = [];
  let hunkStart = Math.max(0, changedIndices[0] - CONTEXT_LINES);
  let hunkEnd = Math.min(ops.length - 1, changedIndices[0] + CONTEXT_LINES);

  for (let c = 1; c < changedIndices.length; c += 1) {
    const nextStart = Math.max(0, changedIndices[c] - CONTEXT_LINES);
    const nextEnd = Math.min(ops.length - 1, changedIndices[c] + CONTEXT_LINES);
    if (nextStart <= hunkEnd + 1) {
      hunkEnd = Math.max(hunkEnd, nextEnd);
    } else {
      hunks.push([hunkStart, hunkEnd]);
      hunkStart = nextStart;
      hunkEnd = nextEnd;
    }
  }
  hunks.push([hunkStart, hunkEnd]);

  const output = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const MAX_DIFF_LINES = 140;

  let oldLineNum = 1;
  let newLineNum = 1;
  let opCursor = 0;

  for (const [start, end] of hunks) {
    while (opCursor < start) {
      const op = ops[opCursor];
      if (op.type === 'context' || op.type === 'remove') oldLineNum += 1;
      if (op.type === 'context' || op.type === 'add') newLineNum += 1;
      opCursor += 1;
    }

    const hunkOldStart = oldLineNum;
    const hunkNewStart = newLineNum;
    let hunkOldCount = 0;
    let hunkNewCount = 0;
    const hunkLines = [];

    for (let idx = start; idx <= end; idx += 1) {
      const op = ops[idx];
      if (op.type === 'context') {
        hunkLines.push(` ${op.line}`);
        hunkOldCount += 1;
        hunkNewCount += 1;
        oldLineNum += 1;
        newLineNum += 1;
      } else if (op.type === 'remove') {
        hunkLines.push(`-${op.line}`);
        hunkOldCount += 1;
        oldLineNum += 1;
      } else {
        hunkLines.push(`+${op.line}`);
        hunkNewCount += 1;
        newLineNum += 1;
      }
      opCursor = idx + 1;
    }

    output.push(`@@ -${hunkOldStart},${hunkOldCount} +${hunkNewStart},${hunkNewCount} @@`);
    for (const line of hunkLines) {
      if (output.length >= MAX_DIFF_LINES) {
        output.push('... (diff preview truncated)');
        return output.join('\n');
      }
      output.push(line);
    }
  }

  return output.join('\n');
}

function buildSafePrVercelContent(fallbackTemplateContent) {
  let rewrites = [{ source: '/(.*)', destination: '/index.html' }];
  try {
    const parsedFallback = JSON.parse(String(fallbackTemplateContent || '{}'));
    if (Array.isArray(parsedFallback.rewrites) && parsedFallback.rewrites.length > 0) {
      rewrites = parsedFallback.rewrites;
    }
  } catch {
    // Use standard SPA rewrite fallback
  }

  return `${JSON.stringify(
    {
      headers: [
        {
          source: '/(.*)',
          headers: SECURITY_HEADERS_REQUIRED.map((item) => ({ ...item })),
        },
      ],
      rewrites,
    },
    null,
    2
  )}\n`;
}

function mergeVercelJson(existingContent, fallbackTemplateContent) {
  if (existingContent === null || existingContent === undefined) {
    return { changed: true, content: buildSafePrVercelContent(fallbackTemplateContent) };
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
    const keyLower = requiredHeader.key.toLowerCase();
    // Treat either enforcing or report-only CSP as an existing CSP policy
    if (
      keyLower === 'content-security-policy-report-only' &&
      (presentHeaderKeys.has('content-security-policy') ||
        presentHeaderKeys.has('content-security-policy-report-only'))
    ) {
      continue;
    }

    if (!presentHeaderKeys.has(keyLower)) {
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
  includeFreeAttribution = false,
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

    if (isAlreadyReportOnlyCspFinding(entry.finding)) {
      skipped.push({
        target: entry.finding?.title || entry.id,
        reason: REPORT_ONLY_CSP_NOTE,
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

  const includesReportOnlyCsp = changes.some(
    (c) => c.path === 'vercel.json' && c.content.includes('Content-Security-Policy-Report-Only')
  );
  const includesEnforcingCsp =
    !includesReportOnlyCsp &&
    changes.some((c) => c.path === 'vercel.json' && c.content.includes('"Content-Security-Policy"'));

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

  if (includesReportOnlyCsp) {
    prBodyLines.push(
      '',
      '> **Preview Testing Reminder:** CSP is added in `Content-Security-Policy-Report-Only` mode first so violations are logged without blocking live third-party scripts, fonts, or workers. Check your browser console on your Vercel Preview deployment, then switch `Content-Security-Policy-Report-Only` to `Content-Security-Policy` once clean.'
    );
  } else if (includesEnforcingCsp) {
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

  if (includeFreeAttribution) {
    prBodyLines.push('', '---', '_Generated by ShipCheck — Free Pre-Launch Auditor_');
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
