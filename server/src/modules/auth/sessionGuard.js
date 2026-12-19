/**
 * Checks whether a user account is currently suspended.
 */
export function isUserSuspended(user, now = new Date()) {
  if (!user?.suspended_at) return false;
  if (!user.suspended_until) return true;
  const untilMs = new Date(user.suspended_until).getTime();
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  return Number.isFinite(untilMs) ? untilMs > nowMs : true;
}

/**
 * Validates session eligibility for a loaded user row against deleted_at, token_version, and suspension.
 * Backward-compatible: legacy JWTs without `tv` claim are treated as `tv = 1`.
 */
export function verifySessionAccess(
  user,
  decoded = null,
  { checkTokenVersion = true, now = new Date() } = {}
) {
  if (!user || user.deleted_at) {
    return {
      ok: false,
      statusCode: 401,
      body: { error: 'Invalid or expired token' },
    };
  }

  if (checkTokenVersion) {
    const tokenTv =
      decoded?.tv === undefined || decoded?.tv === null ? 1 : Number(decoded.tv);
    const currentTv = Number(user.token_version ?? 1);
    if (!Number.isFinite(tokenTv) || tokenTv !== currentTv) {
      return {
        ok: false,
        statusCode: 401,
        body: { error: 'Session has been revoked. Please sign in again.' },
      };
    }
  }

  if (isUserSuspended(user, now)) {
    const reason = user.suspended_reason || null;
    return {
      ok: false,
      statusCode: 403,
      body: {
        error: reason ? `Account suspended: ${reason}` : 'Your account has been suspended.',
        code: 'ACCOUNT_SUSPENDED',
        reason,
        suspended_until: user.suspended_until || null,
      },
    };
  }

  return { ok: true };
}
