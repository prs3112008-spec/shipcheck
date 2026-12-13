import fs from 'node:fs/promises';
import path from 'node:path';

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build']);
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp']);
const FRONTEND_DIRS = new Set([
  'client',
  'frontend',
  'front-end',
  'web',
  'ui',
  'components',
  'pages',
  'hooks',
  'screens',
  'views',
]);
const BACKEND_DIRS = new Set(['server', 'backend']);
const IMAGE_SIZE_LIMIT = 512_000;

async function walkProject(dir, rootDir, files = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name.toLowerCase())) {
        await walkProject(fullPath, rootDir, files);
      }
    } else if (entry.isFile()) {
      files.push({
        fullPath,
        relPath: path.relative(rootDir, fullPath).replace(/\\/g, '/'),
      });
    }
  }

  return files;
}

function skipQuotedString(source, start) {
  const quote = source[start];
  for (let index = start + 1; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1;
    } else if (source[index] === quote) {
      return index + 1;
    }
  }
  return source.length;
}

function skipComment(source, start) {
  if (source[start + 1] === '/') {
    const newline = source.indexOf('\n', start + 2);
    return newline < 0 ? source.length : newline + 1;
  }
  if (source[start + 1] === '*') {
    const close = source.indexOf('*/', start + 2);
    return close < 0 ? source.length : close + 2;
  }
  return start;
}

function findClosingParenthesis(source, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"' || character === "'" || character === '`') {
      index = skipQuotedString(source, index) - 1;
      continue;
    }
    if (character === '/' && (source[index + 1] === '/' || source[index + 1] === '*')) {
      index = skipComment(source, index) - 1;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return source.length - 1;
}

function findApiCalls(source) {
  const calls = [];

  for (let index = 0; index < source.length; ) {
    const character = source[index];
    if (character === '"' || character === "'" || character === '`') {
      index = skipQuotedString(source, index);
      continue;
    }
    if (character === '/' && (source[index + 1] === '/' || source[index + 1] === '*')) {
      index = skipComment(source, index);
      continue;
    }
    if (!/[A-Za-z_$]/.test(character)) {
      index += 1;
      continue;
    }

    const identifierStart = index;
    index += 1;
    while (/[A-Za-z0-9_$]/.test(source[index] || '')) index += 1;
    const identifier = source.slice(identifierStart, index);
    if (identifier !== 'fetch' && identifier !== 'axios') continue;

    while (/\s/.test(source[index] || '')) index += 1;
    if (identifier === 'axios' && source[index] === '.') {
      index += 1;
      while (/\s/.test(source[index] || '')) index += 1;
      if (!/[A-Za-z_$]/.test(source[index] || '')) continue;
      index += 1;
      while (/[A-Za-z0-9_$]/.test(source[index] || '')) index += 1;
      while (/\s/.test(source[index] || '')) index += 1;
    }

    if (source[index] !== '(') continue;
    const closingIndex = findClosingParenthesis(source, index);
    calls.push({
      index: identifierStart,
      block: source.slice(index, closingIndex + 1),
    });
  }

  return calls;
}

async function findFrontendPackageRoots(files, projectRoot) {
  const roots = [];
  const frontendDependencyPattern =
    /^(?:react|react-dom|next|vite|vue|svelte|@angular\/core|solid-js|preact)$/;

  for (const file of files) {
    if (path.basename(file.fullPath) !== 'package.json') continue;
    try {
      const pkg = JSON.parse(await fs.readFile(file.fullPath, 'utf8'));
      const dependencies = {
        ...(pkg.dependencies || {}),
        ...(pkg.devDependencies || {}),
      };
      if (Object.keys(dependencies).some((name) => frontendDependencyPattern.test(name))) {
        roots.push(path.relative(projectRoot, path.dirname(file.fullPath)).replace(/\\/g, '/'));
      }
    } catch {
      // Other code audit checks report malformed package manifests.
    }
  }

  return roots;
}

function isFrontendSource(relPath, content, frontendRoots) {
  const extension = path.extname(relPath).toLowerCase();
  if (!SOURCE_EXTENSIONS.has(extension)) return false;

  const segments = relPath.toLowerCase().split('/');
  if (segments.some((segment) => FRONTEND_DIRS.has(segment))) return true;
  if (extension === '.jsx' || extension === '.tsx' || /\buseEffect\s*\(/.test(content)) {
    return true;
  }
  if (segments.some((segment) => BACKEND_DIRS.has(segment))) return false;

  return frontendRoots.some((root) => {
    const prefix = root ? `${root}/` : '';
    return relPath.startsWith(prefix) && segments.some((segment) => ['src', 'app'].includes(segment));
  });
}

function addFinding(findings, { severity, title, description, target, remediation }) {
  findings.push({
    module: 'codeAudit',
    severity,
    title,
    description,
    target_location: target,
    remediation_hint: remediation,
    ai_fix_prompt: `Fix this ${severity} frontend resilience issue at ${target}: ${title}. ${remediation}`,
  });
}

function lineNumberAt(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

/**
 * Audits extracted project files for large raster images and resilient frontend request states.
 */
export async function scanUxResilience(projectRoot) {
  const files = await walkProject(projectRoot, projectRoot);
  const frontendRoots = await findFrontendPackageRoots(files, projectRoot);
  const findings = [];
  let filesScanned = 0;
  let apiRequestsChecked = 0;
  let componentsChecked = 0;

  for (const file of files) {
    const extension = path.extname(file.relPath).toLowerCase();
    if (IMAGE_EXTENSIONS.has(extension)) {
      const stat = await fs.stat(file.fullPath);
      if (stat.size > IMAGE_SIZE_LIMIT) {
        addFinding(findings, {
          severity: 'medium',
          title: 'Heavy image asset exceeds 500 KB',
          description: `${file.relPath} is ${stat.size.toLocaleString()} bytes, exceeding the 512,000-byte (500 KB) optimization threshold.`,
          target: file.relPath,
          remediation: 'Convert the image to WebP or AVIF, or compress and resize it to reduce transfer size.',
        });
      }
      continue;
    }
    if (!SOURCE_EXTENSIONS.has(extension)) continue;

    const sourceStat = await fs.stat(file.fullPath);
    if (sourceStat.size === 0 || sourceStat.size > 1024 * 1024) continue;

    const content = await fs.readFile(file.fullPath, 'utf8');
    if (!isFrontendSource(file.relPath, content, frontendRoots)) continue;
    filesScanned += 1;

    const apiCalls = findApiCalls(content);
    apiRequestsChecked += apiCalls.length;
    for (const call of apiCalls) {
      if (/\b(?:AbortController|signal|timeout)\b/i.test(call.block)) continue;
      const line = lineNumberAt(content, call.index);
      addFinding(findings, {
        severity: 'low',
        title: 'Frontend API request has no timeout or abort handling',
        description: `A fetch or axios request in ${file.relPath}:${line} has no AbortController, signal, or timeout in its call options.`,
        target: `${file.relPath}:${line}`,
        remediation: 'Add an AbortController signal or a request timeout, and handle abort/timeout errors in the UI.',
      });
    }

    if (/\buseEffect\s*\(/.test(content) && apiCalls.length > 0) {
      componentsChecked += 1;
      if (!/\b(?:loading|isLoading|isFetching|isPending|spinner|skeleton|empty|no\s+results|not\s+found)\b/i.test(content)) {
        addFinding(findings, {
          severity: 'low',
          title: 'Frontend request has no loading or empty-state indicator',
          description: `${file.relPath} combines useEffect with fetch/axios but contains no recognizable loading, empty, or not-found state.`,
          target: file.relPath,
          remediation: 'Render a loading indicator while the request is pending and a useful empty/error state when no results are available.',
        });
      }
    }
  }

  const penalty = findings.reduce(
    (total, finding) => total + (finding.severity === 'medium' ? 10 : 5),
    0
  );
  return {
    score: Math.max(0, 100 - penalty),
    filesScanned,
    apiRequestsChecked,
    componentsChecked,
    findings,
  };
}
