import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';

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

const LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'];

async function findPackageJsons(dir, rootDir, list = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) {
        await findPackageJsons(fullPath, rootDir, list);
      }
      continue;
    }

    if (entry.isFile() && entry.name === 'package.json') {
      list.push({
        fullPath,
        dirPath: dir,
        relPath: path.relative(rootDir, fullPath).replace(/\\/g, '/'),
      });
    }
  }

  return list;
}

function normalizeSemver(range) {
  if (typeof range !== 'string') return null;
  const cleaned = range.trim().replace(/^[\^~>=<\s]+/, '');
  const match = cleaned.match(/^(\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

export function getLowestPatchedVersion(installedVersion, advisory) {
  const installed = semver.valid(installedVersion);
  if (!installed || !advisory || typeof advisory !== 'object') return null;

  const candidates = [];
  const addCandidate = (candidate) => {
    if (
      candidate &&
      semver.gt(candidate, installed) &&
      (!advisory.vulnerable_versions ||
        !semver.satisfies(candidate, advisory.vulnerable_versions))
    ) {
      candidates.push(candidate.version);
    }
  };

  if (typeof advisory.patched_versions === 'string' && advisory.patched_versions.trim()) {
    const patchedRange = new semver.Range(advisory.patched_versions);
    for (const comparatorSet of patchedRange.set) {
      const range = [...comparatorSet.map((comparator) => comparator.value), `>${installed}`].join(' ');
      addCandidate(semver.minVersion(range));
    }
  }

  if (typeof advisory.vulnerable_versions === 'string' && advisory.vulnerable_versions.trim()) {
    const vulnerableRange = new semver.Range(advisory.vulnerable_versions);
    for (const comparatorSet of vulnerableRange.set) {
      for (const comparator of comparatorSet) {
        if (!['<', '<=', ''].includes(comparator.operator)) continue;

        const operator = comparator.operator === '<' ? '>=' : '>';
        addCandidate(semver.minVersion(`${operator}${comparator.semver.version}`));
      }
    }
  }

  return candidates.sort(semver.compare)[0] || null;
}

function mapSeverity(npmSeverity) {
  const s = String(npmSeverity || '').toLowerCase();
  if (s === 'critical') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'moderate' || s === 'medium') return 'medium';
  return 'low';
}

/**
 * Queries the free public npm bulk security advisory API without needing npm install.
 */
async function checkNpmAdvisories(depMap) {
  const payload = {};
  for (const [pkg, version] of Object.entries(depMap)) {
    if (version) {
      payload[pkg] = [version];
    }
  }

  if (Object.keys(payload).length === 0) return {};

  const response = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(6000),
  });

  if (!response.ok) {
    throw new Error(`npm advisory service returned HTTP ${response.status}`);
  }

  return response.json();
}

/**
 * Audits all package.json manifests in a repo/ZIP for lockfile hygiene, unpinned versions, and known CVEs.
 */
export async function scanDependencies(projectRoot) {
  const manifests = await findPackageJsons(projectRoot, projectRoot);
  const findings = [];
  const inventoryMap = new Map();
  let packagesChecked = 0;

  if (manifests.length === 0) {
    return {
      score: 100,
      packagesChecked: 0,
      dependenciesInventory: [],
      findings: [],
    };
  }

  for (const manifest of manifests) {
    let pkgJson;
    try {
      const raw = await fs.readFile(manifest.fullPath, 'utf8');
      pkgJson = JSON.parse(raw);
    } catch {
      findings.push({
        module: 'codeAudit',
        severity: 'high',
        title: `Malformed JSON in ${manifest.relPath}`,
        description: `Unable to parse "${manifest.relPath}". Deployment builds will fail until valid JSON syntax is restored.`,
        target_location: manifest.relPath,
        remediation_hint: 'Validate package.json syntax and remove trailing commas or invalid characters.',
      });
      continue;
    }

    // 1. Check for lockfile presence alongside package.json
    const dirFiles = await fs.readdir(manifest.dirPath);
    const hasLockfile = LOCKFILES.some((lf) => dirFiles.includes(lf));
    if (!hasLockfile) {
      findings.push({
        module: 'codeAudit',
        severity: 'medium',
        title: `Missing dependency lockfile next to ${manifest.relPath}`,
        description: `No package-lock.json, yarn.lock, or pnpm-lock.yaml found alongside "${manifest.relPath}". Fresh builds on Render/Vercel may pull unverified breaking sub-dependencies.`,
        target_location: manifest.relPath,
        remediation_hint: 'Run "npm install" locally and commit package-lock.json to version control.',
      });
    }

    const prodDeps = pkgJson.dependencies || {};
    const devDeps = pkgJson.devDependencies || {};
    const allDeps = {
      ...prodDeps,
      ...devDeps,
    };

    const resolvedVersions = {};

    for (const [depName, rawRange] of Object.entries(allDeps)) {
      packagesChecked += 1;
      const rangeStr = String(rawRange || '').trim();
      const semver = normalizeSemver(rangeStr);

      if (inventoryMap.size < 500) {
        const cleanName = String(depName || '').trim();
        const isDev = !Object.prototype.hasOwnProperty.call(prodDeps, depName);
        const versionVal = semver || rangeStr.replace(/^[\^~>=<\s]+/, '') || 'unknown';
        const key = `npm:${cleanName}@${versionVal}`;
        if (cleanName && !inventoryMap.has(key)) {
          inventoryMap.set(key, {
            ecosystem: 'npm',
            name: cleanName,
            version: versionVal,
            dev: isDev,
          });
        }
      }

      // 2. Flag dangerous wildcard or "latest" version ranges
      if (rangeStr === '*' || rangeStr.toLowerCase() === 'latest' || rangeStr === '') {
        findings.push({
          module: 'codeAudit',
          severity: 'medium',
          title: `Unpinned dependency version for "${depName}" (${rangeStr || 'empty'})`,
          description: `"${depName}" in ${manifest.relPath} uses "${rangeStr}", which allows arbitrary major upgrades on every deploy.`,
          target_location: manifest.relPath,
          remediation_hint: `Pin "${depName}" to a specific caret semver version (e.g., "^1.0.0") in package.json.`,
        });
        continue;
      }

      if (semver) {
        resolvedVersions[depName] = semver;
      }
    }

    // 3. Query public npm security advisories for known CVEs
    const advisoriesByPkg = await checkNpmAdvisories(resolvedVersions);
    for (const [pkgName, advisories] of Object.entries(advisoriesByPkg)) {
      if (!Array.isArray(advisories)) continue;

      for (const adv of advisories) {
        const sev = mapSeverity(adv.severity);
        const patchedVersion = getLowestPatchedVersion(resolvedVersions[pkgName], adv);
        findings.push({
          module: 'codeAudit',
          severity: sev,
          title: `Vulnerable dependency: ${pkgName} (${adv.title || 'Security Advisory'})`,
          description: `"${pkgName}@${resolvedVersions[pkgName]}" in ${manifest.relPath} has a known ${sev} vulnerability (${adv.vulnerable_versions || 'affected range'}).`,
          target_location: manifest.relPath,
          remediation_hint: patchedVersion
            ? `Upgrade "${pkgName}" to >=${patchedVersion}, the lowest patched version greater than installed ${resolvedVersions[pkgName]}.`
            : `Run "npm update ${pkgName}" or upgrade ${pkgName} outside vulnerable range (${adv.vulnerable_versions || 'latest patched version'}).`,
        });
      }
    }
  }

  let penalty = 0;
  for (const f of findings) {
    if (f.severity === 'critical') penalty += 30;
    else if (f.severity === 'high') penalty += 20;
    else if (f.severity === 'medium') penalty += 10;
    else penalty += 5;
  }

  return {
    score: Math.max(0, 100 - penalty),
    packagesChecked,
    dependenciesInventory: Array.from(inventoryMap.values()),
    findings,
  };
}
