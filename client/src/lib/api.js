export const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:5000').replace(
  /\/$/,
  ''
);
const API_TIMEOUT_MS = 60_000;

export function getStoredToken() {
  return localStorage.getItem('shipcheck_token') || '';
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem('shipcheck_token', token);
  } else {
    localStorage.removeItem('shipcheck_token');
  }
}

export async function apiRequest(path, { method = 'GET', body, isFormData = false } = {}) {
  const token = getStoredToken();
  const headers = {};

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (!isFormData && body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: isFormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const isCredentialChallengeRoute =
      path.startsWith('/api/auth/login') ||
      path.startsWith('/api/auth/register') ||
      path.startsWith('/api/auth/google') ||
      path.startsWith('/api/auth/forgot-password') ||
      path.startsWith('/api/auth/reset-password') ||
      path.startsWith('/api/auth/change-password') ||
      path.startsWith('/api/auth/account');

    if (response.status === 401 && !isCredentialChallengeRoute) {
      if (token) {
        setStoredToken('');
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('shipcheck:auth-expired', {
            detail: { message: data.error || 'Session expired. Please sign in again.' },
          })
        );
      }
    }
    if (
      ((response.status === 402 && data?.code === 'UPGRADE_REQUIRED') ||
        (response.status === 403 && data?.code === 'PRO_REQUIRED')) &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(
        new CustomEvent('shipcheck:upgrade-required', {
          detail: data,
        })
      );
    }
    if (response.status === 403 && data?.code === 'ACCOUNT_SUSPENDED' && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('shipcheck:account-suspended', {
          detail: data,
        })
      );
    }
    const detailMessage =
      Array.isArray(data.details) && data.details[0]?.message ? `: ${data.details[0].message}` : '';
    const err = new Error(
      (data.error || `Request failed with status ${response.status}`) + detailMessage
    );
    err.status = response.status;
    err.code = data.code || null;
    err.data = data;
    throw err;
  }

  return data;
}

export async function downloadBlueprintZip(blueprintId, appName = 'project') {
  const token = getStoredToken();
  const response = await fetch(`${API_BASE}/api/blueprints/${blueprintId}/zip`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || 'Failed to download blueprint ZIP');
  }

  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  const slug = appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  link.href = url;
  link.download = `${slug}-blueprint.zip`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}
