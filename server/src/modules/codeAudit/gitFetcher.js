import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

const execFileAsync = promisify(execFile);

const GITHUB_URL_REGEX = /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(\.git)?\/?$/;
export const MAX_ZIP_ENTRIES = 500;
export const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB zip-bomb ceiling

function createZipValidationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/**
 * Shallow-clones a GitHub repository (public or authenticated private) into targetDir
 * with symlinks and submodules disabled. Never includes credentials in thrown errors.
 */
export async function clonePublicRepo(repoUrl, targetDir, options = {}) {
  const trimmed = String(repoUrl || '').trim();
  const match = trimmed.match(GITHUB_URL_REGEX);

  if (!match) {
    throw createZipValidationError(
      'Invalid GitHub repository URL. Expected https://github.com/owner/repo'
    );
  }

  const canonicalUrl = `https://github.com/${match[1]}/${match[2]}.git`;
  const githubToken =
    typeof options?.githubToken === 'string' ? options.githubToken.trim() : '';

  const gitArgs = [
    'clone',
    '--depth',
    '1',
    '--single-branch',
    '--no-tags',
    '-c',
    'core.symlinks=false',
    '-c',
    'submodule.recurse=false',
  ];

  if (githubToken) {
    const basicCredentials = Buffer.from(`x-access-token:${githubToken}`, 'utf8').toString(
      'base64'
    );
    gitArgs.push('-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basicCredentials}`);
  }

  gitArgs.push('--', canonicalUrl, targetDir);

  try {
    await execFileAsync('git', gitArgs, {
      timeout: 25000,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
  } catch (err) {
    if (err.killed) {
      throw createZipValidationError('GitHub clone timed out (repository may be too large)');
    }
    throw createZipValidationError(
      githubToken
        ? 'Failed to clone GitHub repository. Verify it exists and your connected GitHub account has access.'
        : 'Failed to clone GitHub repository. Ensure it exists and is public, or connect GitHub for private repos.'
    );
  }

  return { projectRoot: targetDir };
}

/**
 * Extracts a ZIP buffer into targetDir with strict Zip-Slip and zip-bomb protection.
 */
export async function extractZipSafely(zipBuffer, targetDir) {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  if (entries.length === 0) {
    throw createZipValidationError('Uploaded ZIP archive is empty');
  }

  if (entries.length > MAX_ZIP_ENTRIES) {
    throw createZipValidationError(
      `ZIP archive exceeds maximum allowed entry count (${MAX_ZIP_ENTRIES})`
    );
  }

  // Pre-validate total declared uncompressed bytes before extracting any entry to disk
  let preflightUncompressed = 0;
  for (const entry of entries) {
    const declaredSize = entry?.header?.size ?? 0;
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
      throw createZipValidationError('Invalid ZIP entry size detected');
    }
    preflightUncompressed += declaredSize;
    if (preflightUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw createZipValidationError('ZIP archive exceeds 50 MB uncompressed safety limit');
    }
  }

  const resolvedRoot = path.resolve(targetDir);
  let totalUncompressed = 0;
  let extractedFiles = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    // Normalize Windows/POSIX slashes inside archive entry names
    const normalizedName = entry.entryName.replace(/\\/g, '/');

    // Skip heavy vendor/git folders during extraction
    if (
      normalizedName.startsWith('node_modules/') ||
      normalizedName.includes('/node_modules/') ||
      normalizedName.startsWith('.git/') ||
      normalizedName.includes('/.git/')
    ) {
      continue;
    }

    const destinationPath = path.resolve(resolvedRoot, normalizedName);
    const relative = path.relative(resolvedRoot, destinationPath);

    // Block Zip-Slip path traversal (e.g., ../../evil.js)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw createZipValidationError(`Blocked unsafe ZIP entry path: ${entry.entryName}`);
    }

    const declaredSize = entry.header.size;
    if (
      !Number.isSafeInteger(declaredSize) ||
      declaredSize < 0 ||
      totalUncompressed + declaredSize > MAX_UNCOMPRESSED_BYTES
    ) {
      throw createZipValidationError('ZIP archive exceeds 50 MB uncompressed safety limit');
    }

    const data = entry.getData();
    totalUncompressed += data.length;

    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw createZipValidationError('ZIP archive exceeds 50 MB uncompressed safety limit');
    }

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.writeFile(destinationPath, data);
    extractedFiles += 1;
  }

  if (extractedFiles === 0) {
    throw createZipValidationError('No scannable source files found inside ZIP archive');
  }

  // If ZIP wraps everything in one top-level folder (like GitHub "Download ZIP"), unwrap it
  const topItems = await fs.readdir(resolvedRoot, { withFileTypes: true });
  const visibleTopItems = topItems.filter((item) => !item.name.startsWith('__MACOSX'));

  let projectRoot = resolvedRoot;
  if (visibleTopItems.length === 1 && visibleTopItems[0].isDirectory()) {
    projectRoot = path.join(resolvedRoot, visibleTopItems[0].name);
  }

  return { projectRoot, extractedFiles };
}
