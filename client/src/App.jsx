import { Component, useEffect, useState } from 'react';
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
  AlertTriangle,
} from 'lucide-react';
import { apiRequest, getStoredToken, setStoredToken } from './lib/api';
import BlueprintWorkspace from './components/BlueprintWorkspace';
import AuditWorkspace from './components/AuditWorkspace';
import PublicReportView from './components/PublicReportView';

function getPublicReportSlug() {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/report\/([a-z0-9]{10,32})\/?$/i);
  return match ? match[1].toLowerCase() : null;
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
  const publicSlug = getPublicReportSlug();
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(!publicSlug);
  const [activeTab, setActiveTab] = useState('audit'); // 'audit' | 'blueprint'
  const [auditPrefill, setAuditPrefill] = useState(null);
  const [serverStatus, setServerStatus] = useState('waking');
  const [healthTimestamp, setHealthTimestamp] = useState('');

  // Auth form state
  const [authMode, setAuthMode] = useState('login'); // 'login' | 'register'
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);

  useEffect(() => {
    if (publicSlug) return;
    let active = true;

    apiRequest('/api/health')
      .then((data) => {
        if (active) {
          setServerStatus('online');
          setHealthTimestamp(data?.timestamp || new Date().toISOString());
        }
      })
      .catch(() => {
        if (active) {
          setServerStatus('offline');
          setHealthTimestamp('');
        }
      });

    return () => {
      active = false;
    };
  }, [publicSlug]);

  useEffect(() => {
    if (publicSlug) return undefined;

    function handleAuthExpired(event) {
      setStoredToken('');
      setUser(null);
      setPassword('');
      setAuthError(event?.detail?.message || 'Session expired. Please sign in again.');
    }

    window.addEventListener('shipcheck:auth-expired', handleAuthExpired);
    return () => {
      window.removeEventListener('shipcheck:auth-expired', handleAuthExpired);
    };
  }, [publicSlug]);

  useEffect(() => {
    if (publicSlug) return;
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
          if (active) setAuthError(err.message);
        })
        .finally(() => {
          if (active) setCheckingSession(false);
        });
    }

    return () => {
      active = false;
    };
  }, [publicSlug]);

  if (publicSlug) {
    return <PublicReportView slug={publicSlug} />;
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setAuthError('');
    setAuthLoading(true);

    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? { full_name: fullName.trim(), email: email.trim(), password }
          : { email: email.trim(), password };

      const data = await apiRequest(endpoint, { method: 'POST', body });
      setStoredToken(data.token);
      setUser(data.user);
      setPassword('');
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setAuthLoading(false);
    }
  }

  function handleLogout() {
    setStoredToken('');
    setUser(null);
    setEmail('');
    setPassword('');
    setFullName('');
    setAuthError('');
    setShowPassword(false);
    setCapsLockOn(false);
  }

  function handlePasswordKeyEvent(e) {
    setCapsLockOn(Boolean(e.getModifierState?.('CapsLock')));
  }

  function handleLaunchAuditFromBlueprint(projectData) {
    setAuditPrefill({
      project_name: projectData?.project_name || '',
      repo_url: projectData?.repo_url || '',
      live_url: projectData?.live_url || '',
      nonce: Date.now(),
    });
    setActiveTab('audit');
  }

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

  if (!user) {
    const passwordChecks = [
      { label: '8+ characters', met: password.length >= 8 },
      { label: '1 number', met: /\d/.test(password) },
      { label: '1 symbol', met: /[^A-Za-z0-9\s]/.test(password) },
    ];
    const metCount = passwordChecks.filter((item) => item.met).length;

    return (
      <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full space-y-6">
          {/* Brand Header */}
          <div className="text-center space-y-2.5">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100">ShipCheck</h1>
            <p className="text-xs text-zinc-400 max-w-sm mx-auto">
              Pre-launch security, dependency, and live deployment auditor with AI-ready fix
              prompts and 6-doc project blueprints.
            </p>
            <div className="pt-0.5">
              <span
                aria-live="polite"
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  serverStatus === 'online'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : serverStatus === 'offline'
                      ? 'bg-red-500/10 text-red-300 border-red-500/30'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                }`}
              >
                {serverStatus === 'waking' && <Loader2 className="w-3 h-3 animate-spin text-amber-400" />}
                {serverStatus === 'online'
                  ? 'Audit server online'
                  : serverStatus === 'offline'
                    ? 'Audit server offline'
                    : 'Waking up audit server (~20s)...'}
              </span>
            </div>
          </div>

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
                  <label className="block text-xs font-medium text-zinc-300 mb-1">Full Name</label>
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
                <label className="block text-xs font-medium text-zinc-300 mb-1">Password</label>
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
                          <Check className="w-3 h-3" />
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
                  By creating an account, you agree to our Terms of Service (Authorized Scanning
                  Rules) and Privacy Policy.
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
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Terminal className="w-4 h-4" />
              </div>
              <span className="font-bold text-base tracking-tight text-zinc-100">
                Ship<span className="text-emerald-400">Check</span>
              </span>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
                v5.1.0
              </span>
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
                      : 'Checking API health (/api/health)...'
                }
                className={`whitespace-nowrap text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                  serverStatus === 'online'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : serverStatus === 'offline'
                      ? 'bg-red-500/10 text-red-300 border-red-500/30'
                      : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                }`}
              >
                {serverStatus === 'online'
                  ? 'Online'
                  : serverStatus === 'offline'
                    ? 'Offline'
                    : 'Waking server...'}
              </span>
            </div>

            {/* Mode Switcher */}
            <nav className="flex items-center gap-1 bg-zinc-950 p-1 rounded-lg border border-zinc-800">
              <button
                type="button"
                onClick={() => setActiveTab('audit')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  activeTab === 'audit'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Pre-Launch Audit
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('blueprint')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  activeTab === 'blueprint'
                    ? 'bg-emerald-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                6-Doc Blueprint
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden md:inline text-xs text-zinc-400">{user.email}</span>
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Active V3 Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'audit' ? (
          <AuditWorkspaceErrorBoundary key={auditPrefill?.nonce || 'default'}>
            <AuditWorkspace prefillProject={auditPrefill} />
          </AuditWorkspaceErrorBoundary>
        ) : (
          <BlueprintWorkspace onLaunchAudit={handleLaunchAuditFromBlueprint} />
        )}
      </main>
    </div>
  );
}
