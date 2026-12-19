import { Component, useCallback, useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Sparkles,
  LogOut,
  Lock,
  Mail,
  User,
  Loader2,
  Terminal,
  Eye,
  EyeOff,
  Check,
  Circle,
  AlertTriangle,
  KeyRound,
  ArrowLeft,
  Settings,
  X,
  Menu,
  Gift,
  Ban,
} from 'lucide-react';
import { API_BASE, apiRequest, getStoredToken, setStoredToken } from './lib/api';
import {
  capturePendingReferralFromLocation,
  setStoredPendingReferral,
} from './lib/referral';
import BlueprintWorkspace from './components/BlueprintWorkspace';
import AuditWorkspace from './components/AuditWorkspace';
import PublicReportView from './components/PublicReportView';
import CertificateView from './components/CertificateView';
import SampleReportView from './components/SampleReportView';
import StaticPagesView from './components/StaticPagesView';
import LandingPageView from './components/LandingPageView';
import PricingPage from './components/PricingPage';
import AccountSettingsView from './components/AccountSettingsView';
import ContactPage from './components/ContactPage';
import ChangelogPage from './components/ChangelogPage';
import NotFoundPage from './components/NotFoundPage';
import AdminDashboard from './components/AdminDashboard';
import UpgradeModal from './components/UpgradeModal';
import GoogleSignInButton from './components/GoogleSignInButton';

const STATIC_ROUTES = new Set(['/terms', '/privacy', '/privacy-policy', '/about', '/docs']);
const WORKSPACE_ROUTES = new Set(['/', '/audit', '/history', '/blueprint']);
const SUPPORT_EMAIL = String(import.meta.env.VITE_SUPPORT_EMAIL || '').trim();

function normalizePathname(pathname) {
  if (!pathname) return '/';
  return pathname.replace(/\/+$/, '') || '/';
}

function getNormalizedStaticRoute(pathname) {
  const normalized = normalizePathname(pathname);
  return STATIC_ROUTES.has(normalized) ? normalized : null;
}

function GlobalFooter({ onNavigate }) {
  const links = [
    { path: '/about', label: 'About' },
    { path: '/pricing', label: 'Pricing' },
    { path: '/docs', label: 'Docs' },
    { path: '/changelog', label: 'Changelog' },
    { path: '/contact', label: 'Contact' },
    { path: '/terms', label: 'Terms & Scanning Rules' },
    { path: '/privacy', label: 'Privacy Policy' },
  ];

  return (
    <footer className="border-t border-zinc-800/80 bg-zinc-950 py-4 px-4 sm:px-6">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-500">
        <span className="font-mono">ShipCheck v5.2.0</span>
        <nav aria-label="Footer links" className="flex flex-wrap items-center gap-4">
          {links.map((item) => (
            <a
              key={item.path}
              href={item.path}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(item.path);
              }}
              className="hover:text-zinc-300 transition"
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}

function getPublicReportSlug(pathname) {
  const target =
    pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (!target) return null;
  const match = target.match(/^\/report\/([a-z0-9]{10,32})\/?$/i);
  return match ? match[1].toLowerCase() : null;
}

function getPublicCertificateToken(pathname) {
  const target =
    pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '');
  if (!target) return null;
  const match = target.match(/^\/certificate\/([a-z0-9]{10,32})\/?$/i);
  return match ? match[1].toLowerCase() : null;
}

function getInitialResetToken() {
  if (typeof window === 'undefined') return '';
  return new URLSearchParams(window.location.search).get('reset_token') || '';
}

function getInitialHasRefParam() {
  if (typeof window === 'undefined') return false;
  return Boolean(new URLSearchParams(window.location.search).get('ref'));
}

function formatSuspensionDate(iso) {
  if (!iso) return 'Until reviewed by admin';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Until reviewed by admin';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

class AuditWorkspaceErrorBoundary extends Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    console.error('AuditWorkspace render failed:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <section
          role="alert"
          className="rounded-xl border border-red-800 bg-red-950/50 p-6 text-zinc-100"
        >
          <h2 className="text-base font-semibold">The audit workspace could not be displayed.</h2>
          <p className="mt-2 text-sm text-zinc-300">
            Your report is safe. Reload the workspace to try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-lg bg-zinc-800 px-3 py-2 text-sm text-zinc-100 hover:bg-zinc-700"
          >
            Reload workspace
          </button>
        </section>
      );
    }

    return this.props.children;
  }
}

export default function App() {
  const initialResetToken = getInitialResetToken();
  const initialHasRef = getInitialHasRefParam();
  const [pendingReferral, setPendingReferral] = useState(() =>
    capturePendingReferralFromLocation({ isAuthenticated: Boolean(getStoredToken()) })
  );
  const [suspendedInfo, setSuspendedInfo] = useState(null);
  const [currentPath, setCurrentPath] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const normalizedPath = normalizePathname(currentPath);
  const publicSlug = getPublicReportSlug(normalizedPath);
  const certificateToken = getPublicCertificateToken(normalizedPath);
  const staticRoute = getNormalizedStaticRoute(normalizedPath);
  const isContactRoute = normalizedPath === '/contact';
  const isChangelogRoute = normalizedPath === '/changelog';
  const isPricingRoute = normalizedPath === '/pricing';
  const isSettingsRoute = normalizedPath === '/settings';
  const isAdminRoute = normalizedPath === '/admin';
  const isWorkspaceRoute = WORKSPACE_ROUTES.has(normalizedPath);
  const isPublicInfoRoute = Boolean(staticRoute || isContactRoute || isChangelogRoute);
  const isKnownRoute = Boolean(
    publicSlug ||
      certificateToken ||
      isPublicInfoRoute ||
      isPricingRoute ||
      isSettingsRoute ||
      isAdminRoute ||
      isWorkspaceRoute
  );
  const [user, setUser] = useState(null);
  const [billing, setBilling] = useState(null);
  const [upgradeDetail, setUpgradeDetail] = useState(null);
  const [checkingSession, setCheckingSession] = useState(
    !publicSlug && !certificateToken && !isPublicInfoRoute && isKnownRoute
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState(() =>
    normalizedPath === '/blueprint' ? 'blueprint' : 'audit'
  ); // 'audit' | 'blueprint'
  const [auditPrefill, setAuditPrefill] = useState(null);
  const [auditInitialSubTab, setAuditInitialSubTab] = useState(() =>
    normalizedPath === '/history' ? 'history' : 'audit'
  );
  const [serverStatus, setServerStatus] = useState('checking');
  const [healthTimestamp, setHealthTimestamp] = useState('');
  const [coldStartBannerDismissed, setColdStartBannerDismissed] = useState(false);
  const healthProbeRef = useRef({
    abortController: null,
    slowTimer: null,
    timeoutTimer: null,
    active: true,
  });

  // Auth form state
  const [unauthView, setUnauthView] = useState(
    initialResetToken ||
      initialHasRef ||
      isSettingsRoute ||
      isAdminRoute ||
      normalizedPath === '/audit' ||
      normalizedPath === '/history' ||
      normalizedPath === '/blueprint'
      ? 'auth'
      : 'landing'
  ); // 'landing' | 'auth' | 'sample'
  const [authView, setAuthView] = useState(initialResetToken ? 'reset' : 'auth'); // 'auth' | 'reset' | 'sample'
  const [authMode, setAuthMode] = useState(
    initialHasRef || pendingReferral ? 'register' : 'login'
  ); // 'login' | 'register'
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  // Forgot & Reset Password state
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotError, setForgotError] = useState('');
  const [forgotStatus, setForgotStatus] = useState(null);
  const [resetToken, setResetToken] = useState(initialResetToken);
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetCapsLockOn, setResetCapsLockOn] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetSuccess, setResetSuccess] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    function handlePopState() {
      const nextNormalized = normalizePathname(window.location.pathname);
      setCurrentPath(window.location.pathname);
      setMobileMenuOpen(false);
      if (nextNormalized === '/') {
        setUnauthView('landing');
        setAuthView('auth');
        setAuthError('');
        setActiveTab('audit');
        setAuditInitialSubTab('audit');
      } else if (nextNormalized === '/history') {
        setActiveTab('audit');
        setAuditInitialSubTab('history');
      } else if (nextNormalized === '/audit') {
        setActiveTab('audit');
        setAuditInitialSubTab('audit');
      } else if (nextNormalized === '/blueprint') {
        setActiveTab('blueprint');
      }
    }

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const runHealthProbe = useCallback(() => {
    const state = healthProbeRef.current;
    if (state.slowTimer) clearTimeout(state.slowTimer);
    if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
    if (state.abortController) state.abortController.abort();

    const controller = new AbortController();
    state.abortController = controller;
    let settled = false;

    state.slowTimer = setTimeout(() => {
      if (state.active && !settled) {
        setServerStatus('waking');
      }
    }, 2500);

    state.timeoutTimer = setTimeout(() => {
      controller.abort();
    }, 35000);

    fetch(`${API_BASE}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Health check failed (${response.status})`);
        }
        const data = await response.json().catch(() => ({}));
        settled = true;
        if (state.slowTimer) clearTimeout(state.slowTimer);
        if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
        if (state.active) {
          setServerStatus('online');
          setHealthTimestamp(data?.timestamp || new Date().toISOString());
        }
      })
      .catch(() => {
        if (controller.signal.aborted && state.abortController !== controller) {
          return;
        }
        settled = true;
        if (state.slowTimer) clearTimeout(state.slowTimer);
        if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
        if (state.active) {
          setServerStatus('offline');
          setHealthTimestamp('');
        }
      });
  }, []);

  useEffect(() => {
    if (publicSlug || certificateToken || isPublicInfoRoute || !isKnownRoute) return undefined;
    const state = healthProbeRef.current;
    state.active = true;
    runHealthProbe();

    return () => {
      state.active = false;
      if (state.slowTimer) clearTimeout(state.slowTimer);
      if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
      if (state.abortController) state.abortController.abort();
    };
  }, [publicSlug, certificateToken, isPublicInfoRoute, isKnownRoute, runHealthProbe]);

  function handleRetryHealth() {
    setColdStartBannerDismissed(false);
    setServerStatus('checking');
    runHealthProbe();
  }

  const coldStartBanner =
    serverStatus === 'waking' && !coldStartBannerDismissed ? (
      <div
        role="status"
        aria-live="polite"
        className="w-full bg-amber-950/70 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-200"
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
            <span className="truncate">
              Waking up ShipCheck audit engine (~20–30s on free tier)...
            </span>
          </div>
          <button
            type="button"
            onClick={() => setColdStartBannerDismissed(true)}
            aria-label="Dismiss cold-start notice"
            className="p-1 rounded text-amber-300/80 hover:text-amber-100 hover:bg-amber-900/50 transition cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    ) : null;

  useEffect(() => {
    if (publicSlug || certificateToken) return undefined;

    function handleAuthExpired(event) {
      setStoredToken('');
      setUser(null);
      setBilling(null);
      setPassword('');
      setUnauthView('auth');
      setAuthView('auth');
      setAuthError(event?.detail?.message || 'Session expired. Please sign in again.');
    }

    function handleUpgradeRequired(event) {
      if (event?.detail) {
        setUpgradeDetail(event.detail);
      }
    }

    function handleAccountSuspended(event) {
      const detail = event?.detail || {};
      setSuspendedInfo({
        reason: detail.reason || null,
        suspended_until: detail.suspended_until || null,
        message: detail.error || 'Your account has been temporarily suspended.',
      });
    }

    function handleStorageChange(event) {
      if (event.key === 'shipcheck_token' && !event.newValue) {
        setUser(null);
        setBilling(null);
        setSuspendedInfo(null);
        setUnauthView('auth');
        setAuthView('auth');
      }
    }

    window.addEventListener('shipcheck:auth-expired', handleAuthExpired);
    window.addEventListener('shipcheck:upgrade-required', handleUpgradeRequired);
    window.addEventListener('shipcheck:account-suspended', handleAccountSuspended);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('shipcheck:auth-expired', handleAuthExpired);
      window.removeEventListener('shipcheck:upgrade-required', handleUpgradeRequired);
      window.removeEventListener('shipcheck:account-suspended', handleAccountSuspended);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [publicSlug, certificateToken]);

  const refreshBilling = useCallback(async () => {
    if (!getStoredToken()) {
      setBilling(null);
      return null;
    }
    try {
      const data = await apiRequest('/api/billing/me');
      setBilling(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!user?.id) return undefined;
    let active = true;

    apiRequest('/api/billing/me')
      .then((data) => {
        if (active) setBilling(data);
      })
      .catch(() => {
        // Ignore non-fatal billing status fetch failures cleanly
      });

    return () => {
      active = false;
    };
  }, [user?.id]);

  useEffect(() => {
    if (publicSlug || certificateToken || isPublicInfoRoute || !isKnownRoute) return;
    let active = true;
    const token = getStoredToken();

    if (!token) {
      Promise.resolve().then(() => {
        if (active) setCheckingSession(false);
      });
    } else {
      apiRequest('/api/auth/me')
        .then((data) => {
          if (active) setUser(data.user);
        })
        .catch((err) => {
          if (!active) return;
          if (err?.code === 'ACCOUNT_SUSPENDED') {
            setSuspendedInfo({
              reason: err.data?.reason || null,
              suspended_until: err.data?.suspended_until || null,
              message: err.message,
            });
          } else {
            setAuthError(err.message);
          }
        })
        .finally(() => {
          if (active) setCheckingSession(false);
        });
    }

    return () => {
      active = false;
    };
  }, [publicSlug, certificateToken, isPublicInfoRoute, isKnownRoute]);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  function navigateTo(path, { defaultAuthMode } = {}) {
    if (typeof window === 'undefined') return;
    const normalized = normalizePathname(path);
    setMobileMenuOpen(false);
    if (normalized === '/') {
      setUnauthView('landing');
      setAuthView('auth');
      setAuthError('');
      setActiveTab('audit');
      setAuditInitialSubTab('audit');
    } else if (
      !user &&
      (normalized === '/settings' ||
        normalized === '/admin' ||
        normalized === '/audit' ||
        normalized === '/history' ||
        normalized === '/blueprint')
    ) {
      setUnauthView('auth');
      setAuthView('auth');
      setAuthMode(defaultAuthMode || (pendingReferral ? 'register' : 'login'));
    }
    if (normalized === '/history') {
      setActiveTab('audit');
      setAuditInitialSubTab('history');
    } else if (normalized === '/audit') {
      setActiveTab('audit');
      setAuditInitialSubTab('audit');
    } else if (normalized === '/blueprint') {
      setActiveTab('blueprint');
    }
    if (window.location.pathname !== normalized) {
      window.history.pushState({}, '', normalized);
    }
    setCurrentPath(normalized);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleAuditSubTabChange(nextSubTab) {
    setAuditInitialSubTab(nextSubTab);
    if (nextSubTab === 'history') {
      if (normalizedPath !== '/history' && typeof window !== 'undefined') {
        window.history.pushState({}, '', '/history');
        setCurrentPath('/history');
      }
    } else if ((normalizedPath === '/history' || normalizedPath === '/') && typeof window !== 'undefined') {
      window.history.pushState({}, '', '/audit');
      setCurrentPath('/audit');
    }
  }

  if (publicSlug) {
    return <PublicReportView slug={publicSlug} />;
  }

  if (certificateToken) {
    return (
      <CertificateView
        token={certificateToken}
        onNavigate={navigateTo}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  const backHomeTarget = user ? '/audit' : '/';

  if (staticRoute) {
    return (
      <StaticPagesView
        activePath={staticRoute}
        onNavigate={navigateTo}
        onBackHome={() => navigateTo(backHomeTarget)}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  if (isContactRoute) {
    return (
      <ContactPage
        onNavigate={navigateTo}
        onBackHome={() => navigateTo(backHomeTarget)}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  if (isChangelogRoute) {
    return (
      <ChangelogPage
        onNavigate={navigateTo}
        onBackHome={() => navigateTo(backHomeTarget)}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  if (!isKnownRoute) {
    return (
      <NotFoundPage
        path={currentPath}
        isAuthenticated={Boolean(user)}
        onNavigate={navigateTo}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  async function handleGoogleCredential(credential) {
    if (authLoading || !credential) return;
    setAuthError('');
    setAuthLoading(true);

    try {
      const data = await apiRequest('/api/auth/google', {
        method: 'POST',
        body: {
          credential,
          ...(pendingReferral ? { referral_code: pendingReferral } : {}),
        },
      });
      setStoredToken(data.token);
      setUser(data.user);
      setSuspendedInfo(null);
      setPendingReferral('');
      setStoredPendingReferral('');
      setPassword('');
      if (normalizedPath === '/' || normalizedPath === '/audit' || normalizedPath === '/pricing') {
        navigateTo('/audit');
      }
    } catch (err) {
      if (err?.code === 'ACCOUNT_SUSPENDED') {
        setSuspendedInfo({
          reason: err.data?.reason || null,
          suspended_until: err.data?.suspended_until || null,
          message: err.message,
        });
      } else {
        setAuthError(err.message || 'Google Sign-In failed. Please try again.');
      }
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);

    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? {
              full_name: fullName.trim(),
              email: email.trim(),
              password,
              ...(pendingReferral ? { referral_code: pendingReferral } : {}),
            }
          : { email: email.trim(), password };

      const data = await apiRequest(endpoint, { method: 'POST', body });
      setStoredToken(data.token);
      setUser(data.user);
      setSuspendedInfo(null);
      setPendingReferral('');
      setStoredPendingReferral('');
      setPassword('');
      if (normalizedPath === '/' || normalizedPath === '/pricing') {
        navigateTo('/audit');
      }
    } catch (err) {
      if (err?.code === 'ACCOUNT_SUSPENDED') {
        setSuspendedInfo({
          reason: err.data?.reason || null,
          suspended_until: err.data?.suspended_until || null,
          message: err.message,
        });
      } else {
        setAuthError(err.message);
      }
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    setStoredToken('');
    setUser(null);
    setBilling(null);
    setSuspendedInfo(null);
    setUpgradeDetail(null);
    setEmail('');
    setPassword('');
    setFullName('');
    setAuthError('');
    setShowPassword(false);
    setCapsLockOn(false);
    setUnauthView('landing');
    setAuthView('auth');
    if (normalizedPath !== '/') {
      navigateTo('/');
    }
  }

  function handlePasswordKeyEvent(e) {
    setCapsLockOn(Boolean(e.getModifierState?.('CapsLock')));
  }

  function clearResetQueryParam() {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (url.searchParams.has('reset_token')) {
      url.searchParams.delete('reset_token');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }

  function handleBackToSignIn() {
    clearResetQueryParam();
    setUnauthView('auth');
    setAuthView('auth');
    setAuthMode('login');
    setForgotError('');
    setResetError('');
    setResetCapsLockOn(false);
    setShowResetPassword(false);
  }

  function handleBackToHome() {
    clearResetQueryParam();
    setUnauthView('landing');
    setAuthView('auth');
    setAuthError('');
    setForgotError('');
    setResetError('');
    if (normalizedPath !== '/') {
      navigateTo('/');
    }
  }

  async function handleRequestPasswordReset(e) {
    e.preventDefault();
    if (forgotLoading) return;
    setForgotLoading(true);
    setForgotError('');
    setForgotStatus(null);

    try {
      const data = await apiRequest('/api/auth/forgot-password', {
        method: 'POST',
        body: { email: forgotEmail.trim() },
      });
      setForgotStatus({
        message:
          data?.message ||
          'If an account exists for that email, a password reset link has been generated (valid for 15 minutes).',
        emailConfigured: Boolean(data?.emailConfigured),
      });
    } catch (err) {
      setForgotError(err.message || 'Unable to request password reset.');
    } finally {
      setForgotLoading(false);
    }
  }

  async function handleCompletePasswordReset(e) {
    e.preventDefault();
    if (resetLoading) return;
    setResetLoading(true);
    setResetError('');
    setResetSuccess('');

    try {
      const data = await apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: {
          token: resetToken.trim(),
          password: resetPassword,
        },
      });
      clearResetQueryParam();
      setResetToken('');
      setResetPassword('');
      setShowResetPassword(false);
      setResetCapsLockOn(false);
      setResetSuccess(
        data?.message || 'Password updated successfully. You can now sign in with your new password.'
      );
    } catch (err) {
      setResetError(err.message || 'Failed to reset password.');
    } finally {
      setResetLoading(false);
    }
  }

  function handleLaunchAuditFromBlueprint(projectData) {
    setAuditPrefill({
      project_name: projectData?.project_name || '',
      repo_url: projectData?.repo_url || '',
      live_url: projectData?.live_url || '',
      nonce: Date.now(),
    });
    setActiveTab('audit');
    setAuditInitialSubTab('audit');
    navigateTo('/audit');
  }

  const effectiveActiveTab =
    normalizedPath === '/blueprint'
      ? 'blueprint'
      : normalizedPath === '/audit' || normalizedPath === '/history'
        ? 'audit'
        : activeTab;
  const effectiveAuditSubTab =
    normalizedPath === '/history' ? 'history' : auditInitialSubTab;

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-zinc-400">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
          Loading ShipCheck workspace...
        </div>
      </div>
    );
  }

  if (suspendedInfo) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
        {coldStartBanner}
        <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Terminal className="w-4 h-4" />
              </div>
              <span className="font-bold text-base tracking-tight text-zinc-100">
                Ship<span className="text-emerald-400">Check</span>
              </span>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="max-w-md w-full bg-zinc-900 border border-amber-500/30 rounded-2xl p-6 space-y-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                <Ban className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <span className="text-[10px] font-mono uppercase tracking-wider text-amber-400">
                  Access Restricted
                </span>
                <h1 className="text-lg font-bold text-zinc-100 mt-0.5">
                  Account Temporarily Suspended
                </h1>
              </div>
            </div>

            <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-2.5 text-xs">
              <div>
                <div className="text-zinc-500 uppercase text-[10px] tracking-wider">Reason</div>
                <p className="text-zinc-200 mt-0.5 break-words">
                  {suspendedInfo.reason || 'Suspended following administrative review.'}
                </p>
              </div>
              <div>
                <div className="text-zinc-500 uppercase text-[10px] tracking-wider">Duration</div>
                <p className="text-amber-300 mt-0.5 font-medium">
                  {formatSuspensionDate(suspendedInfo.suspended_until)}
                </p>
              </div>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Need an administrative review or believe this happened in error? Reach out via our{' '}
              <a
                href="/contact"
                onClick={(e) => {
                  e.preventDefault();
                  setSuspendedInfo(null);
                  navigateTo('/contact');
                }}
                className="text-emerald-400 hover:text-emerald-300 underline"
              >
                Contact page
              </a>
              {SUPPORT_EMAIL ? (
                <>
                  {' '}
                  or email{' '}
                  <a
                    href={`mailto:${SUPPORT_EMAIL}`}
                    className="text-emerald-400 hover:text-emerald-300 underline font-mono"
                  >
                    {SUPPORT_EMAIL}
                  </a>
                </>
              ) : null}
              .
            </p>

            <button
              type="button"
              onClick={handleLogout}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-semibold text-zinc-100 py-2.5 px-4 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </main>
        <GlobalFooter onNavigate={navigateTo} />
      </div>
    );
  }

  if (isPricingRoute) {
    return (
      <PricingPage
        user={user}
        billing={billing}
        topBanner={coldStartBanner}
        onBackHome={() => navigateTo(backHomeTarget)}
        onOpenAuth={(mode = 'register') => {
          setAuthError('');
          navigateTo('/audit', { defaultAuthMode: mode });
        }}
        onRefreshBilling={refreshBilling}
        footer={<GlobalFooter onNavigate={navigateTo} />}
      />
    );
  }

  if (!user) {
    if (unauthView === 'sample' || authView === 'sample') {
      return (
        <SampleReportView
          onBackToSignIn={() => {
            setUnauthView('auth');
            setAuthView('auth');
            setAuthMode('login');
          }}
          onCreateAccount={() => {
            setUnauthView('auth');
            setAuthMode('register');
            setAuthView('auth');
            setAuthError('');
          }}
        />
      );
    }

    if (unauthView === 'landing' && normalizedPath === '/') {
      return (
        <LandingPageView
          serverStatus={serverStatus}
          healthTimestamp={healthTimestamp}
          onRetryHealth={handleRetryHealth}
          topBanner={coldStartBanner}
          onSignIn={() => {
            setUnauthView('auth');
            setAuthView('auth');
            setAuthMode('login');
            setAuthError('');
          }}
          onGetStarted={() => {
            setUnauthView('auth');
            setAuthView('auth');
            setAuthMode('register');
            setAuthError('');
          }}
          onViewSample={() => {
            setUnauthView('sample');
            setAuthView('sample');
          }}
          onNavigate={navigateTo}
          footer={<GlobalFooter onNavigate={navigateTo} />}
        />
      );
    }

    const passwordChecks = [
      { label: '8+ characters', met: password.length >= 8 },
      { label: '1 number', met: /\d/.test(password) },
      { label: '1 symbol', met: /[^A-Za-z0-9\s]/.test(password) },
    ];
    const metCount = passwordChecks.filter((item) => item.met).length;

    return (
      <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex flex-col">
        {coldStartBanner}
        <div className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="max-w-md w-full space-y-6">
          <div>
            <button
              type="button"
              onClick={handleBackToHome}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Home
            </button>
          </div>
          {/* Brand Header */}
          <div className="text-center space-y-2.5">
            <button
              type="button"
              onClick={handleBackToHome}
              aria-label="Back to ShipCheck home"
              className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 mx-auto hover:bg-emerald-500/20 transition cursor-pointer"
            >
              <Terminal className="w-6 h-6" />
            </button>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100">ShipCheck</h1>
            <p className="text-xs text-zinc-400 max-w-sm mx-auto">
              Pre-launch security, dependency, and live deployment auditor with AI-ready fix
              prompts and 6-doc project blueprints.
            </p>
            <div className="pt-0.5 flex items-center justify-center gap-2">
              <span
                aria-live="polite"
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  serverStatus === 'online'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : serverStatus === 'offline'
                      ? 'bg-red-500/10 text-red-300 border-red-500/30'
                      : serverStatus === 'waking'
                        ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                        : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                }`}
              >
                {(serverStatus === 'waking' || serverStatus === 'checking') && (
                  <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
                )}
                {serverStatus === 'online'
                  ? 'Audit server online'
                  : serverStatus === 'offline'
                    ? 'Audit server offline'
                    : serverStatus === 'waking'
                      ? 'Waking up audit engine (~20–30s)...'
                      : 'Checking audit server...'}
              </span>
              {serverStatus === 'offline' && (
                <button
                  type="button"
                  onClick={handleRetryHealth}
                  className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          </div>

          {authView === 'reset' ? (
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5 shadow-xl">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-zinc-100">Reset Password</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Request a 15-minute reset token or enter one to set a new password.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleBackToSignIn}
                  className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Sign In
                </button>
              </div>

              <form onSubmit={handleRequestPasswordReset} className="space-y-3 pb-4 border-b border-zinc-800">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Account Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                    <input
                      type="email"
                      required
                      placeholder="you@company.com"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                {forgotError && (
                  <div
                    role="alert"
                    className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                  >
                    {forgotError}
                  </div>
                )}

                {forgotStatus && (
                  <div
                    role="status"
                    className="rounded-lg bg-emerald-950/40 border border-emerald-800/70 p-3 text-xs text-emerald-200 space-y-1.5"
                  >
                    <p>{forgotStatus.message}</p>
                    {!forgotStatus.emailConfigured && (
                      <p className="text-[11px] text-amber-200/90">
                        Email delivery is not configured on this free-tier instance. Paste a reset
                        token below if provided by your workspace administrator.
                      </p>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={forgotLoading}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-100 font-semibold text-xs py-2.5 px-4 transition cursor-pointer border border-zinc-700"
                >
                  {forgotLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {forgotLoading ? 'Requesting Reset...' : 'Request Password Reset'}
                </button>
              </form>

              <form onSubmit={handleCompletePasswordReset} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Reset Token
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      name="reset_token"
                      required
                      minLength={16}
                      autoComplete="one-time-code"
                      placeholder="Paste 64-character reset token"
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    New Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                    <input
                      type={showResetPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      placeholder="Min 8 characters"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      onKeyDown={(e) =>
                        setResetCapsLockOn(Boolean(e.getModifierState?.('CapsLock')))
                      }
                      onKeyUp={(e) =>
                        setResetCapsLockOn(Boolean(e.getModifierState?.('CapsLock')))
                      }
                      onBlur={() => setResetCapsLockOn(false)}
                      className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-10 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPassword((prev) => !prev)}
                      aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-2 p-1 rounded text-zinc-400 hover:text-zinc-200 cursor-pointer"
                    >
                      {showResetPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  {resetCapsLockOn && (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Caps Lock is on
                    </p>
                  )}
                </div>

                {resetError && (
                  <div
                    role="alert"
                    className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                  >
                    {resetError}
                  </div>
                )}

                {resetSuccess && (
                  <div
                    role="status"
                    className="rounded-lg bg-emerald-950/50 border border-emerald-800 p-3 text-xs text-emerald-300 space-y-2"
                  >
                    <p>{resetSuccess}</p>
                    <button
                      type="button"
                      onClick={handleBackToSignIn}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400 hover:text-emerald-300 underline cursor-pointer"
                    >
                      Sign in with new password
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={resetLoading}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 font-semibold text-sm py-2.5 px-4 transition cursor-pointer"
                >
                  {resetLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  {resetLoading ? 'Updating Password...' : 'Update Password'}
                </button>
              </form>
            </div>
          ) : (
            <>
              {pendingReferral && (
                <div
                  role="status"
                  className="rounded-xl bg-emerald-950/50 border border-emerald-500/40 px-3.5 py-2.5 flex items-start justify-between gap-2.5 text-xs text-emerald-200"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <Gift className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed break-words">
                      {authMode === 'register' ? (
                        <>
                          Invited via referral code{' '}
                          <strong className="font-mono text-emerald-300">{pendingReferral}</strong>{' '}
                          — complete signup to unlock your 7-day Pro trial.
                        </>
                      ) : (
                        <>
                          Referral code{' '}
                          <strong className="font-mono text-emerald-300">{pendingReferral}</strong>{' '}
                          is saved — switch to{' '}
                          <button
                            type="button"
                            onClick={() => {
                              setAuthMode('register');
                              setAuthError('');
                              setShowPassword(false);
                            }}
                            className="font-semibold text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
                          >
                            Create Account
                          </button>{' '}
                          to apply it to a new account and unlock your 7-day Pro trial.
                        </>
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label="Dismiss referral code banner"
                    onClick={() => {
                      setPendingReferral('');
                      setStoredPendingReferral('');
                    }}
                    className="p-0.5 rounded text-emerald-300/80 hover:text-emerald-100 hover:bg-emerald-900/50 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Auth Card */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5 shadow-xl">
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('login');
                      setAuthError('');
                      setShowPassword(false);
                    }}
                    className={`py-1.5 text-xs font-semibold rounded-md transition cursor-pointer ${
                      authMode === 'login'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('register');
                      setAuthError('');
                      setShowPassword(false);
                    }}
                    className={`py-1.5 text-xs font-semibold rounded-md transition cursor-pointer ${
                      authMode === 'register'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Create Account
                  </button>
                </div>

                <form onSubmit={handleAuthSubmit} className="space-y-4">
                  {authMode === 'register' && (
                    <div>
                      <label className="block text-xs font-medium text-zinc-300 mb-1">
                        Full Name
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                        <input
                          type="text"
                          required
                          minLength={2}
                          placeholder="Alex Morgan"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-zinc-300 mb-1">Email</label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                      <input
                        type="email"
                        required
                        placeholder="you@company.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-zinc-300">Password</label>
                      {authMode === 'login' && (
                        <button
                          type="button"
                          onClick={() => {
                            setAuthView('reset');
                            setForgotEmail(email.trim());
                            setForgotError('');
                            setForgotStatus(null);
                            setResetError('');
                            setResetSuccess('');
                          }}
                          className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        placeholder="Min 8 characters"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={handlePasswordKeyEvent}
                        onKeyUp={handlePasswordKeyEvent}
                        onBlur={() => setCapsLockOn(false)}
                        className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-10 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-2 p-1 rounded text-zinc-400 hover:text-zinc-200 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>

                    {capsLockOn && (
                      <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Caps Lock is on
                      </p>
                    )}

                    {authMode === 'register' && (
                      <div className="mt-2.5 space-y-2">
                        <div className="grid grid-cols-3 gap-1.5" aria-hidden="true">
                          {[1, 2, 3].map((step) => (
                            <div
                              key={step}
                              className={`h-1 rounded-full transition-colors ${
                                metCount >= step
                                  ? metCount === 3
                                    ? 'bg-emerald-500'
                                    : 'bg-amber-400'
                                  : 'bg-zinc-800'
                              }`}
                            />
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          {passwordChecks.map((check) => (
                            <span
                              key={check.label}
                              className={`inline-flex items-center gap-1 text-[11px] transition-colors ${
                                check.met ? 'text-emerald-400' : 'text-zinc-500'
                              }`}
                            >
                              {check.met ? <Check className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
                              {check.label}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {authError && (
                    <div
                      role="alert"
                      className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-xs text-red-300"
                    >
                      {authError}
                    </div>
                  )}

                  {authMode === 'register' && (
                    <p className="text-[11px] text-zinc-500 leading-relaxed">
                      By creating an account, you agree to our{' '}
                      <a
                        href="/terms"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-400 hover:text-emerald-300 underline"
                      >
                        Terms of Service (Authorized Scanning Rules)
                      </a>{' '}
                      and{' '}
                      <a
                        href="/privacy-policy"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-400 hover:text-emerald-300 underline"
                      >
                        Privacy Policy
                      </a>
                      .
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={authLoading}
                    className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 font-semibold text-sm py-2.5 px-4 transition cursor-pointer"
                  >
                    {authLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        {authMode === 'register' ? 'Creating Account...' : 'Signing In...'}
                      </>
                    ) : authMode === 'register' ? (
                      'Create ShipCheck Account'
                    ) : (
                      'Sign In to Dashboard'
                    )}
                  </button>
                </form>

                <GoogleSignInButton
                  mode={authMode}
                  disabled={authLoading}
                  onCredential={handleGoogleCredential}
                  onError={(msg) => setAuthError(msg)}
                />
              </div>

              {/* Guest Live Sample Report CTA */}
              <div className="text-center space-y-1.5">
                <button
                  type="button"
                  onClick={() => setAuthView('sample')}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 py-2.5 px-4 transition cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5 text-emerald-400" />
                  View Live Sample Report
                </button>
                <p className="text-[11px] text-zinc-500">
                  Explore a real pre-launch audit without creating an account
                </p>
              </div>
            </>
          )}
          </div>
        </div>
        <GlobalFooter onNavigate={navigateTo} />
      </div>
    );
  }

  if (isAdminRoute) {
    return (
      <>
        <AdminDashboard
          billing={billing}
          onBackWorkspace={() => navigateTo('/audit')}
          onBillingChanged={refreshBilling}
          footer={<GlobalFooter onNavigate={navigateTo} />}
        />
        <UpgradeModal
          detail={upgradeDetail}
          onClose={() => setUpgradeDetail(null)}
          onNavigate={navigateTo}
        />
      </>
    );
  }

  if (isSettingsRoute) {
    return (
      <>
        <AccountSettingsView
          user={user}
          billing={billing}
          onBackWorkspace={() => {
            setAuditInitialSubTab('audit');
            navigateTo('/audit');
          }}
          onUserUpdated={(updatedUser) => setUser(updatedUser)}
          onBillingUpdated={refreshBilling}
          onRequireUpgrade={setUpgradeDetail}
          onManageApiKeys={() => {
            setActiveTab('audit');
            setAuditInitialSubTab('cicd');
            setAuditPrefill({ nonce: `cicd-${Date.now()}` });
            navigateTo('/audit');
          }}
          onAccountDeleted={() => {
            setStoredToken('');
            setUser(null);
            setBilling(null);
            setUpgradeDetail(null);
            setEmail('');
            setPassword('');
            setFullName('');
            setAuthError('');
            setUnauthView('landing');
            setAuthView('auth');
            navigateTo('/');
          }}
          onNavigate={navigateTo}
          footer={<GlobalFooter onNavigate={navigateTo} />}
        />
        <UpgradeModal
          detail={upgradeDetail}
          onClose={() => setUpgradeDetail(null)}
          onNavigate={navigateTo}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {coldStartBanner}
      {/* Top Navbar */}
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        {/* Mobile Compact Header (< lg) */}
        <div className="flex lg:hidden items-center justify-between h-14 px-4 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100 truncate">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span
              aria-live="polite"
              title={
                serverStatus === 'online'
                  ? 'API Online'
                  : serverStatus === 'offline'
                    ? 'API Offline'
                    : serverStatus === 'waking'
                      ? 'Waking up audit engine...'
                      : 'Checking API health...'
              }
              className={`inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-medium px-1.5 py-0.5 rounded-full border shrink-0 ${
                serverStatus === 'online'
                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                  : serverStatus === 'offline'
                    ? 'bg-red-500/10 text-red-300 border-red-500/30'
                    : serverStatus === 'waking'
                      ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  serverStatus === 'online'
                    ? 'bg-emerald-400'
                    : serverStatus === 'offline'
                      ? 'bg-red-400'
                      : serverStatus === 'waking'
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-zinc-400 animate-pulse'
                }`}
              />
              {serverStatus === 'online'
                ? 'Online'
                : serverStatus === 'offline'
                  ? 'Offline'
                  : serverStatus === 'waking'
                    ? 'Waking'
                    : 'Checking'}
            </span>
            {serverStatus === 'offline' && (
              <button
                type="button"
                onClick={handleRetryHealth}
                className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 transition cursor-pointer shrink-0"
              >
                Retry
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {billing && (
              <button
                type="button"
                onClick={() => navigateTo('/settings')}
                title="View plan limits & monthly usage"
                className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold transition cursor-pointer ${
                  billing.plan === 'pro'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25'
                    : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:bg-zinc-700'
                }`}
              >
                {billing.plan === 'pro' ? 'PRO' : 'FREE'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-workspace-menu"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 transition cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile Slide-Down Drawer (< lg) */}
        {mobileMenuOpen && (
          <div
            id="mobile-workspace-menu"
            className="lg:hidden border-t border-zinc-800 bg-zinc-950/95 px-4 py-3 space-y-3"
          >
            <nav aria-label="Workspace mode switcher" className="grid grid-cols-2 gap-1.5 bg-zinc-900 p-1 rounded-xl border border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('audit');
                  setAuditInitialSubTab('audit');
                  navigateTo('/audit');
                }}
                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  effectiveActiveTab === 'audit'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-300 hover:text-zinc-100'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Pre-Launch Audit
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('blueprint');
                  navigateTo('/blueprint');
                }}
                className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  effectiveActiveTab === 'blueprint'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-300 hover:text-zinc-100'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                6-Doc Blueprint
              </button>
            </nav>

            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-400">
              <span className="truncate">{user.email}</span>
              <span className="text-[10px] font-mono text-zinc-500 shrink-0">v5.2.0</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {billing?.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => navigateTo('/admin')}
                  className="flex-1 min-w-[90px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-xs font-semibold text-amber-300 transition cursor-pointer"
                >
                  Admin
                </button>
              )}
              <button
                type="button"
                onClick={() => navigateTo('/settings')}
                className="flex-1 min-w-[110px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5 text-zinc-300" />
                Settings
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleLogout();
                }}
                className="flex-1 min-w-[110px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-300 transition cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        )}

        {/* Desktop Header (>= lg, preserved) */}
        <div className="hidden lg:flex max-w-7xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 sm:gap-5">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Terminal className="w-4 h-4" />
              </div>
              <span className="font-bold text-base tracking-tight text-zinc-100">
                Ship<span className="text-emerald-400">Check</span>
              </span>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
                v5.2.0
              </span>
              <div className="inline-flex items-center gap-1.5">
                <span
                  aria-live="polite"
                  title={
                    serverStatus === 'online'
                      ? `API Online (${
                          healthTimestamp
                            ? `checked ${new Date(healthTimestamp).toLocaleTimeString()}`
                            : '/api/health OK'
                        })`
                      : serverStatus === 'offline'
                        ? 'API Offline — /api/health unreachable'
                        : serverStatus === 'waking'
                          ? 'Waking up ShipCheck audit engine (~20–30s on free tier)...'
                          : 'Checking API health (/api/health)...'
                  }
                  className={`whitespace-nowrap text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                    serverStatus === 'online'
                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      : serverStatus === 'offline'
                        ? 'bg-red-500/10 text-red-300 border-red-500/30'
                        : serverStatus === 'waking'
                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                  }`}
                >
                  {serverStatus === 'online'
                    ? 'Online'
                    : serverStatus === 'offline'
                      ? 'Offline'
                      : serverStatus === 'waking'
                        ? 'Waking...'
                        : 'Checking...'}
                </span>
                {serverStatus === 'offline' && (
                  <button
                    type="button"
                    onClick={handleRetryHealth}
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 transition cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>

            {/* Mode Switcher */}
            <nav className="flex items-center gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('audit');
                  setAuditInitialSubTab('audit');
                  navigateTo('/audit');
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  effectiveActiveTab === 'audit'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Pre-Launch Audit
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('blueprint');
                  navigateTo('/blueprint');
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  effectiveActiveTab === 'blueprint'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                6-Doc Blueprint
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 ml-auto">
            {billing && (
              <button
                type="button"
                onClick={() => navigateTo('/settings')}
                title="View plan limits & monthly usage"
                className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold transition cursor-pointer ${
                  billing.plan === 'pro'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25'
                    : 'bg-zinc-800 text-zinc-300 border-zinc-700 hover:bg-zinc-700'
                }`}
              >
                {billing.plan === 'pro' ? 'PRO' : 'FREE'}
              </button>
            )}
            {billing?.role === 'admin' && (
              <button
                type="button"
                onClick={() => navigateTo('/admin')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-[11px] font-semibold text-amber-300 transition cursor-pointer"
              >
                Admin
              </button>
            )}
            <span
              title={user.email}
              className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-400 max-w-[200px] truncate"
            >
              {user.email}
            </span>
            <button
              type="button"
              onClick={() => navigateTo('/settings')}
              title="Account Settings"
              aria-label="Account Settings"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-200 transition cursor-pointer whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              <span className="hidden sm:inline">Settings</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs text-zinc-300 transition cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Active V3 Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {effectiveActiveTab === 'audit' ? (
          <AuditWorkspaceErrorBoundary key={auditPrefill?.nonce || 'default'}>
            <AuditWorkspace
              prefillProject={auditPrefill}
              initialSubTab={auditInitialSubTab}
              controlledSubTab={effectiveAuditSubTab}
              onSubTabChange={handleAuditSubTabChange}
              billing={billing}
              onRefreshBilling={refreshBilling}
              onRequireUpgrade={setUpgradeDetail}
            />
          </AuditWorkspaceErrorBoundary>
        ) : (
          <BlueprintWorkspace
            onLaunchAudit={handleLaunchAuditFromBlueprint}
            onRefreshBilling={refreshBilling}
            onRequireUpgrade={setUpgradeDetail}
          />
        )}
      </main>

      <GlobalFooter onNavigate={navigateTo} />
      <UpgradeModal
        detail={upgradeDetail}
        onClose={() => setUpgradeDetail(null)}
        onNavigate={navigateTo}
      />
    </div>
  );
}
