import { validatePublicUrl } from '../../middleware/ssrfGuard.js';

let loadLockHeld = false;

function createError(message, statusCode = 400, code = undefined) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (code) {
    error.code = code;
  }
  return error;
}

function clampNumber(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;

  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export async function validateLoadTarget({ project, targetUrl, connections, duration } = {}) {
  if (!project || !(project.is_verified === true || project.domain_verified === true)) {
    throw createError(
      'Domain ownership verification required before running load tests.',
      403,
      'DOMAIN_NOT_VERIFIED'
    );
  }

  if (typeof targetUrl !== 'string' || !targetUrl.trim()) {
    throw createError('A valid target URL is required');
  }

  let target;
  let projectLiveUrl;
  try {
    target = new URL(targetUrl.trim());
    projectLiveUrl = new URL(String(project.live_url || '').trim());
  } catch {
    throw createError('Invalid target URL or project live_url');
  }

  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw createError('Only HTTP and HTTPS target URLs are permitted');
  }
  if (target.username || target.password) {
    throw createError('URLs containing embedded credentials are not allowed');
  }
  if (projectLiveUrl.username || projectLiveUrl.password) {
    throw createError('Project live_url cannot contain embedded credentials');
  }
  if (target.origin !== projectLiveUrl.origin) {
    throw createError('Load-test target must match the verified project live_url origin');
  }

  let validatedTarget;
  try {
    validatedTarget = await validatePublicUrl(target.toString());
  } catch (error) {
    throw createError(error.message);
  }

  return {
    targetUrl: validatedTarget.url,
    parsed: validatedTarget.parsed,
    resolvedIps: validatedTarget.resolvedIps,
    connections: clampNumber(connections, 15, 5, 50),
    duration: clampNumber(duration, 8, 5, 15),
  };
}

export function acquireLoadLock() {
  if (loadLockHeld) return false;
  loadLockHeld = true;
  return true;
}

export function releaseLoadLock() {
  loadLockHeld = false;
}
