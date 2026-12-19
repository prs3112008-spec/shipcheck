export const PENDING_REF_STORAGE_KEY = 'shipcheck_pending_ref';

export function sanitizeReferralCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 32);
}

export function getStoredPendingReferral() {
  if (typeof window === 'undefined') return '';
  try {
    return sanitizeReferralCode(window.localStorage.getItem(PENDING_REF_STORAGE_KEY));
  } catch {
    return '';
  }
}

export function setStoredPendingReferral(code) {
  if (typeof window === 'undefined') return '';
  const sanitized = sanitizeReferralCode(code);
  try {
    if (sanitized) {
      window.localStorage.setItem(PENDING_REF_STORAGE_KEY, sanitized);
    } else {
      window.localStorage.removeItem(PENDING_REF_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction failures cleanly
  }
  return sanitized;
}

export function capturePendingReferralFromLocation({ isAuthenticated = false } = {}) {
  if (typeof window === 'undefined' || isAuthenticated) return '';
  const params = new URLSearchParams(window.location.search);
  const fromQuery = sanitizeReferralCode(params.get('ref'));
  if (fromQuery) {
    return setStoredPendingReferral(fromQuery);
  }
  return getStoredPendingReferral();
}

export function buildReferralLink(code, fallbackUrl = '') {
  const cleanCode = sanitizeReferralCode(code);
  if (!cleanCode) return fallbackUrl || '';
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/?ref=${encodeURIComponent(cleanCode)}`;
  }
  return fallbackUrl || '';
}

export function buildWhatsAppShareUrl(referralLink, trialDays = 7) {
  const text = `Audit your app's security, headers & load limits in 60 seconds with ShipCheck — use my invite link for a ${trialDays}-day Pro trial: ${referralLink}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
