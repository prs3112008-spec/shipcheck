import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const WORKSPACE_PREFIX = 'shipcheck-';

/**
 * Creates an isolated temporary directory inside the OS temp folder.
 */
export async function createTempWorkspace() {
  const dirName = `${WORKSPACE_PREFIX}${crypto.randomUUID()}`;
  const workspacePath = path.join(os.tmpdir(), dirName);
  await fs.mkdir(workspacePath, { recursive: true });
  return workspacePath;
}

/**
 * Safely deletes a temporary workspace directory (designed for `finally` blocks).
 */
export async function cleanupTempWorkspace(workspacePath) {
  if (!workspacePath || typeof workspacePath !== 'string') return;

  const resolvedTarget = path.resolve(workspacePath);
  const resolvedTmpRoot = path.resolve(os.tmpdir());

  // Safety guard: only delete folders inside OS tmpdir that start with "shipcheck-"
  const relative = path.relative(resolvedTmpRoot, resolvedTarget);
  if (
    !relative ||
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !path.basename(resolvedTarget).startsWith(WORKSPACE_PREFIX)
  ) {
    console.warn('Refused unsafe cleanup target:', workspacePath);
    return;
  }

  try {
    await fs.rm(resolvedTarget, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  } catch (err) {
    console.error('Temp workspace cleanup warning:', err.message);
  }
}
