import crypto from 'node:crypto';
import { fetchPublicHttp } from '../../utils/publicHttp.js';

export const PASSIVE_LEAK_PATHS = ['/.env', '/.git/HEAD', '/.git/config'];

export const EXTENDED_LEAK_PATHS = [
  '/.env.production',
  '/.env.local',
  '/wp-config.php.bak',
  '/backup.sql',
  '/dump.sql',
  '/config.json',
  '/actuator/env',
  '/server-status',
  '/.DS_Store',
  '/phpinfo.php',
  '/openapi.json',
  '/swagger.json',
];

const MAX_CONCURRENCY = 3;
const PROBE_TIMEOUT_MS = 5000;
const MAX_LEAK_BYTES = 32 * 1024;
const MAX_SCRIPT_BYTES = 256 * 1024;
const MAX_SOURCEMAP_BYTES = 16 * 1024;
const MAX_SCRIPTS_INSPECTED = 5;

function normalizeBodyPrefix(body) {
  return String(body || '')
    .slice(0, 600)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function isHtmlLikeContent(contentType, body) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const prefix = String(body || '').trimStart().slice(0, 120).toLowerCase();
  return prefix.startsWith('<!doctype html') || prefix.startsWith('<html');
}

/**
 * Extracts environment variable key names only (never values) from `.env` style content.
 */
export function redactEnvKeys(body) {
  const keys = [];
  const seen = new Set();
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=/);
    if (match && !seen.has(match[1])) {
      seen.add(match[1]);
      keys.push(match[1]);
      if (keys.length >= 15) break;
    }
  }

  return keys;
}

/**
 * Determines whether a response matches the origin's SPA catch-all / soft-404 baseline.
 */
export function isSoft404Match(response, baseline) {
  if (!response || typeof response.statusCode !== 'number') return false;
  if (response.statusCode < 200 || response.statusCode >= 300) return true;
  if (!baseline || baseline.statusCode < 200 || baseline.statusCode >= 300) return false;

  const resBody = String(response.body || '');
  const resPrefix = normalizeBodyPrefix(resBody);
  if (baseline.bodyPrefix && resPrefix && resPrefix === baseline.bodyPrefix) {
    return true;
  }

  const resCt = String(response.headers?.['content-type'] || '').toLowerCase();
  const resIsHtml = isHtmlLikeContent(resCt, resBody);
  if (baseline.isHtml && resIsHtml && baseline.bodyLength > 0) {
    const lengthRatio = Math.abs(resBody.length - baseline.bodyLength) / baseline.bodyLength;
    if (lengthRatio < 0.12) {
      return true;
    }
  }

  return false;
}

/**
 * Applies strict signature matching to classify an exposed path response cleanly.
 */
export function classifyLeakResponse(probePath, response, baseline = null) {
  if (!response || typeof response.statusCode !== 'number') return null;
  if (response.statusCode < 200 || response.statusCode >= 300) return null;
  if (isSoft404Match(response, baseline)) return null;

  const body = String(response.body || '');
  const contentType = String(response.headers?.['content-type'] || '').toLowerCase();
  const isHtml = isHtmlLikeContent(contentType, body);

  if (probePath === '/.env' || probePath === '/.env.production' || probePath === '/.env.local') {
    if (isHtml) return null;
    const keys = redactEnvKeys(body);
    if (keys.length < 2) return null;

    return {
      module: 'liveProbe',
      severity: 'critical',
      title: `Exposed environment file at ${probePath}`,
      description: `An unauthenticated GET ${probePath} returned HTTP ${response.statusCode} containing ${keys.length} environment key definitions (keys only: ${keys.join(', ')}). Values were redacted in memory.`,
      target_location: probePath,
      remediation_hint: `Block public web access to ${probePath}, remove environment files from public hosting roots, and rotate any exposed credentials immediately.`,
    };
  }

  if (probePath === '/.git/config') {
    if (isHtml) return null;
    if (!/\[core\]|repositoryformatversion\s*=|\[remote\s+"/i.test(body)) return null;
    return {
      module: 'liveProbe',
      severity: 'critical',
      title: 'Exposed Git repository config at /.git/config',
      description:
        'Public access to /.git/config can reveal repository remotes, internal URLs, and enable source-code reconstruction.',
      target_location: probePath,
      remediation_hint:
        'Deny public HTTP requests to /.git/* at your web server or CDN edge and redeploy without VCS metadata in web roots.',
    };
  }

  if (probePath === '/.git/HEAD') {
    if (isHtml) return null;
    if (!/^(?:ref:\s*refs\/[^\r\n]+|[0-9a-f]{40}\s*$)/im.test(body.trim())) return null;
    return {
      module: 'liveProbe',
      severity: 'high',
      title: 'Exposed Git HEAD pointer at /.git/HEAD',
      description:
        'Public access to /.git/HEAD indicates the .git directory is served publicly, risking full source repository disclosure.',
      target_location: probePath,
      remediation_hint:
        'Block all /.git/* routes on your web server or CDN and verify build artifacts do not include the .git folder.',
    };
  }

  if (probePath === '/backup.sql' || probePath === '/dump.sql') {
    if (isHtml) return null;
    if (!/(?:CREATE\s+TABLE|INSERT\s+INTO|--\s*(?:PostgreSQL|MySQL)\s+database\s+dump)/i.test(body)) {
      return null;
    }
    return {
      module: 'liveProbe',
      severity: 'critical',
      title: `Exposed SQL database dump at ${probePath}`,
      description: `An unauthenticated GET ${probePath} returned SQL schema/data statements, risking direct customer and credential exfiltration.`,
      target_location: probePath,
      remediation_hint: `Delete ${probePath} from the public directory immediately and audit access logs for unauthorized downloads.`,
    };
  }

  if (probePath === '/wp-config.php.bak') {
    if (!/(?:DB_NAME|DB_USER|DB_PASSWORD|DB_HOST|<\?php)/i.test(body)) return null;
    return {
      module: 'liveProbe',
      severity: 'critical',
      title: 'Exposed backup config file at /wp-config.php.bak',
      description:
        'Backup configuration files are served as plain text instead of executed PHP, potentially exposing database credentials.',
      target_location: probePath,
      remediation_hint:
        'Delete backup files from web roots immediately and rotate database and salt credentials.',
    };
  }

  if (probePath === '/config.json') {
    if (isHtml) return null;
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const sensitiveConfigKeys = Object.keys(parsed).filter((k) =>
        /(?:secret|password|passwd|token|database|db|apikey|api_key|dsn|credential|private)/i.test(k)
      );
      if (sensitiveConfigKeys.length === 0) return null;
      return {
        module: 'liveProbe',
        severity: 'high',
        title: 'Sensitive runtime configuration exposed at /config.json',
        description: `GET /config.json returned JSON containing sensitive keys (${sensitiveConfigKeys.slice(0, 8).join(', ')}). Values were redacted.`,
        target_location: probePath,
        remediation_hint:
          'Remove /config.json from public static assets and load runtime secrets strictly on the server.',
      };
    } catch {
      return null;
    }
  }

  if (probePath === '/actuator/env') {
    if (isHtml) return null;
    if (!body.includes('"propertySources"') && !body.includes('"activeProfiles"')) return null;
    return {
      module: 'liveProbe',
      severity: 'high',
      title: 'Exposed Spring Boot Actuator environment at /actuator/env',
      description:
        'Public /actuator/env exposes environment property sources and active application configuration details.',
      target_location: probePath,
      remediation_hint:
        'Restrict management actuator endpoints behind internal network ACLs or strong authentication and disable /actuator/env publicly.',
    };
  }

  if (probePath === '/server-status') {
    if (!/Apache Server Status|Total accesses:|Server Version:/i.test(body)) return null;
    return {
      module: 'liveProbe',
      severity: 'medium',
      title: 'Exposed web server status page at /server-status',
      description:
        'Public /server-status reveals active worker counts, client IPs, and requested internal routes.',
      target_location: probePath,
      remediation_hint:
        'Restrict /server-status to localhost or internal monitoring networks.',
    };
  }

  if (probePath === '/phpinfo.php') {
    if (!/phpinfo\(\)|PHP Version/i.test(body)) return null;
    return {
      module: 'liveProbe',
      severity: 'medium',
      title: 'Exposed PHP environment diagnostics at /phpinfo.php',
      description:
        'Public /phpinfo.php discloses server versions, loaded modules, filesystem paths, and environment variables.',
      target_location: probePath,
      remediation_hint: 'Remove /phpinfo.php from production deployments.',
    };
  }

  if (probePath === '/.DS_Store') {
    if (isHtml || (!body.startsWith('\u0000\u0000\u0000\u0001Bud1') && !body.slice(0, 32).includes('Bud1'))) {
      return null;
    }
    return {
      module: 'liveProbe',
      severity: 'low',
      title: 'Exposed macOS directory metadata at /.DS_Store',
      description:
        '/.DS_Store discloses filenames and directory structure within your deployed web root.',
      target_location: probePath,
      remediation_hint: 'Remove .DS_Store files before deploying and block dotfile access on your host.',
    };
  }

  if (probePath === '/openapi.json' || probePath === '/swagger.json') {
    if (isHtml) return null;
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || (!parsed.openapi && !parsed.swagger)) {
        return null;
      }
      return {
        module: 'liveProbe',
        severity: 'info',
        title: `Public API schema exposed at ${probePath}`,
        description: `GET ${probePath} serves an unauthenticated ${parsed.openapi ? 'OpenAPI' : 'Swagger'} specification detailing API paths and parameters.`,
        target_location: probePath,
        remediation_hint:
          'Confirm whether your API specification is meant to be public; protect internal specs behind authentication.',
      };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Extracts up to 5 unique same-origin script URLs from HTML markup.
 */
export function extractSameOriginScripts(html, origin) {
  if (!html || !origin) return [];
  const results = [];
  const seen = new Set();
  const scriptRegex = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;

  let match;
  while ((match = scriptRegex.exec(String(html))) !== null) {
    const rawSrc = (match[1] || match[2] || match[3] || '').trim();
    if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.startsWith('blob:')) continue;
    try {
      const parsed = new URL(rawSrc, origin);
      if (parsed.origin !== origin) continue;
      if (!seen.has(parsed.href)) {
        seen.add(parsed.href);
        results.push(parsed.href);
        if (results.length >= MAX_SCRIPTS_INSPECTED) break;
      }
    } catch {
      // Ignore malformed script src attributes
    }
  }

  return results;
}

/**
 * Resolves a sourceMappingURL header or JS footer directive if present and same-origin.
 */
export function extractSourceMappingUrl(scriptBody, headers = {}, scriptUrl = '') {
  const headerVal =
    headers?.sourcemap ||
    headers?.['x-sourcemap'] ||
    headers?.['source-map'] ||
    '';
  const tail = String(scriptBody || '').slice(-2048);
  const footerMatch = tail.match(/\/\/[#@]\s*sourceMappingURL\s*=\s*([^\s'"]+)/i);
  const rawDirective = String(headerVal || (footerMatch ? footerMatch[1] : '') || '').trim();
  if (!rawDirective || rawDirective.startsWith('data:')) return null;

  try {
    const resolved = new URL(rawDirective, scriptUrl);
    if (scriptUrl) {
      const parentOrigin = new URL(scriptUrl).origin;
      if (resolved.origin !== parentOrigin) return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = [];
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const currentIndex = cursor;
      cursor += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }

  const workers = Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => next());
  await Promise.all(workers);
  return results;
}

function isValidSourceMapJson(body) {
  try {
    const parsed = JSON.parse(String(body || ''));
    return Boolean(
      parsed &&
        typeof parsed === 'object' &&
        parsed.version === 3 &&
        (Array.isArray(parsed.sources) || typeof parsed.mappings === 'string')
    );
  } catch {
    // Support truncated 16 KB source map reads starting with valid v3 signature
    const text = String(body || '').trimStart();
    return (
      text.startsWith('{') &&
      /"version"\s*:\s*3\b/.test(text) &&
      (/"sources"\s*:\s*\[/.test(text) || /"mappings"\s*:\s*"/.test(text))
    );
  }
}

/**
 * Runs read-only, bounded SSRF-safe leak and source-map probes against a live origin.
 * Extended path fuzzing and .js.map verification require domain verification + Pro entitlement.
 */
export async function auditExposedPathsAndSourceMaps(
  liveUrl,
  {
    isVerified = false,
    isPro = false,
    homepageHtml = '',
    fetchHttp = fetchPublicHttp,
  } = {}
) {
  const findings = [];
  const deepMode = Boolean(isVerified && isPro);

  let origin;
  try {
    const parsed = new URL(liveUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Unsupported protocol');
    }
    origin = parsed.origin;
  } catch {
    return {
      score: 100,
      findings,
      summary: {
        mode: 'passive',
        checkedPaths: 0,
        sourceMapsChecked: 0,
        findingsCount: 0,
        deepModeAvailableForUpgrade: false,
      },
    };
  }

  let baseline = null;
  try {
    const randSuffix = crypto.randomBytes(6).toString('hex');
    const baselineRes = await fetchHttp(`${origin}/.shipcheck-baseline-${randSuffix}`, {
      method: 'GET',
      maxBytes: MAX_LEAK_BYTES,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    const baselineCt = String(baselineRes?.headers?.['content-type'] || '').toLowerCase();
    const baselineBody = String(baselineRes?.body || '');
    baseline = {
      statusCode: baselineRes?.statusCode ?? 0,
      contentType: baselineCt,
      bodyPrefix: normalizeBodyPrefix(baselineBody),
      bodyLength: baselineBody.length,
      isHtml: isHtmlLikeContent(baselineCt, baselineBody),
    };
  } catch {
    baseline = null;
  }

  const targetPaths = deepMode
    ? [...PASSIVE_LEAK_PATHS, ...EXTENDED_LEAK_PATHS]
    : [...PASSIVE_LEAK_PATHS];

  await runWithConcurrency(targetPaths, MAX_CONCURRENCY, async (probePath) => {
    try {
      const res = await fetchHttp(`${origin}${probePath}`, {
        method: 'GET',
        maxBytes: MAX_LEAK_BYTES,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      const finding = classifyLeakResponse(probePath, res, baseline);
      if (finding) {
        findings.push(finding);
      }
    } catch {
      // Ignore individual probe timeouts or resets safely
    }
  });

  // Homepage same-origin script inspection + Pro verified .js.map verification
  let htmlSample = String(homepageHtml || '');
  if (!htmlSample) {
    try {
      const rootRes = await fetchHttp(origin, {
        method: 'GET',
        maxBytes: 128 * 1024,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      if (rootRes?.statusCode >= 200 && rootRes?.statusCode < 300) {
        htmlSample = String(rootRes.body || '');
      }
    } catch {
      htmlSample = '';
    }
  }

  const scriptUrls = extractSameOriginScripts(htmlSample, origin);
  const candidateMapUrls = new Set();

  if (scriptUrls.length > 0) {
    await runWithConcurrency(scriptUrls, MAX_CONCURRENCY, async (scriptUrl) => {
      try {
        const scriptRes = await fetchHttp(scriptUrl, {
          method: 'GET',
          maxBytes: MAX_SCRIPT_BYTES,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        if (!scriptRes || scriptRes.statusCode < 200 || scriptRes.statusCode >= 300) return;
        const explicitMapUrl = extractSourceMappingUrl(
          scriptRes.body,
          scriptRes.headers,
          scriptUrl
        );
        if (explicitMapUrl) {
          candidateMapUrls.add(explicitMapUrl);
        } else if (deepMode && /\.m?js(?:[?#].*)?$/i.test(scriptUrl)) {
          const parsedScript = new URL(scriptUrl);
          parsedScript.pathname = `${parsedScript.pathname}.map`;
          parsedScript.search = '';
          candidateMapUrls.add(parsedScript.href);
        }
      } catch {
        // Ignore transient script fetch errors
      }
    });
  }

  let sourceMapsChecked = 0;
  if (deepMode && candidateMapUrls.size > 0) {
    const mapTargets = Array.from(candidateMapUrls).slice(0, MAX_SCRIPTS_INSPECTED);
    await runWithConcurrency(mapTargets, MAX_CONCURRENCY, async (mapUrl) => {
      sourceMapsChecked += 1;
      try {
        const mapRes = await fetchHttp(mapUrl, {
          method: 'GET',
          maxBytes: MAX_SOURCEMAP_BYTES,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        if (!mapRes || mapRes.statusCode < 200 || mapRes.statusCode >= 300) return;
        if (isSoft404Match(mapRes, baseline)) return;
        if (!isValidSourceMapJson(mapRes.body)) return;

        const mapPathname = new URL(mapUrl).pathname;
        findings.push({
          module: 'liveProbe',
          severity: 'high',
          title: `Exposed JavaScript source map at ${mapPathname}`,
          description:
            'A production .js.map file is publicly downloadable, allowing anyone to reconstruct original unminified frontend source code and internal client logic.',
          target_location: mapPathname,
          remediation_hint:
            'Set hidden or disabled source maps in Vite/Webpack (build.sourcemap: false or "hidden") and exclude .map files from public deployments.',
        });
      } catch {
        // Ignore transient source map probe failures
      }
    });
  }

  let penalty = 0;
  for (const finding of findings) {
    if (finding.severity === 'critical') penalty += 35;
    else if (finding.severity === 'high') penalty += 20;
    else if (finding.severity === 'medium') penalty += 10;
    else if (finding.severity === 'low') penalty += 5;
  }

  return {
    score: Math.max(0, 100 - penalty),
    findings,
    summary: {
      mode: deepMode ? 'deep' : 'passive',
      checkedPaths: targetPaths.length,
      sourceMapsChecked,
      findingsCount: findings.length,
      deepModeAvailableForUpgrade: Boolean(isVerified && !isPro),
    },
  };
}
