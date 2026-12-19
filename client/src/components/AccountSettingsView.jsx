import { useCallback, useEffect, useState } from 'react';
import {
  Terminal,
  ArrowLeft,
  User,
  Lock,
  KeyRound,
  Download,
  Trash2,
  Eye,
  EyeOff,
  Check,
  Circle,
  Loader2,
  AlertTriangle,
  ArrowRight,
  Clock,
  Sparkles,
  CheckCircle2,
  Mail,
  Gift,
  Copy,
  MessageCircle,
  ChevronDown,
  ChevronUp,
  Ticket,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { buildReferralLink, buildWhatsAppShareUrl } from '../lib/referral';
import { formatProReasonCategory } from '../lib/featureLabels';

function formatKeyDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function AccountSettingsView({
  user,
  billing = null,
  onBackWorkspace,
  onUserUpdated,
  onBillingUpdated,
  onRequireUpgrade,
  onManageApiKeys,
  onAccountDeleted,
  onNavigate,
  footer = null,
}) {
  // Profile state
  const [fullName, setFullName] = useState(user?.fullName || user?.full_name || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSuccess, setProfileSuccess] = useState('');
  const [profileError, setProfileError] = useState('');

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [passwordError, setPasswordError] = useState('');

  // API keys overview state
  const [apiKeys, setApiKeys] = useState([]);
  const [loadingKeys, setLoadingKeys] = useState(true);
  const [keysError, setKeysError] = useState('');

  // Data export state
  const [exportingData, setExportingData] = useState(false);
  const [exportSuccess, setExportSuccess] = useState('');
  const [exportError, setExportError] = useState('');

  // Delete account state
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [confirmDeletion, setConfirmDeletion] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const hasPassword = user?.has_password !== false;
  const isGoogleAccount =
    user?.auth_provider === 'google' || user?.auth_provider === 'hybrid' || !hasPassword;

  // Weekly Brevo Digest & Branding preferences state
  const [savingDigest, setSavingDigest] = useState(false);
  const [sendingTestDigest, setSendingTestDigest] = useState(false);
  const [digestFeedback, setDigestFeedback] = useState(null);
  const [savingBranding, setSavingBranding] = useState(false);
  const [brandingFeedback, setBrandingFeedback] = useState(null);

  // Referrals & Beta Invite Code state
  const [growth, setGrowth] = useState(null);
  const [loadingGrowth, setLoadingGrowth] = useState(true);
  const [copiedRefLink, setCopiedRefLink] = useState(false);
  const [friendsExpanded, setFriendsExpanded] = useState(false);
  const [redeemCodeInput, setRedeemCodeInput] = useState('');
  const [redeemingCode, setRedeemingCode] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState(null);

  const refreshGrowth = useCallback(async () => {
    try {
      const data = await apiRequest('/api/account/growth');
      setGrowth(data);
    } catch {
      // Non-fatal
    } finally {
      setLoadingGrowth(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    Promise.all([
      apiRequest('/api/keys').catch((err) => {
        if (active) setKeysError(err.message || 'Failed to load API keys.');
        return null;
      }),
      apiRequest('/api/account/growth').catch(() => null),
    ])
      .then(([keysData, growthData]) => {
        if (!active) return;
        if (keysData) {
          setApiKeys(Array.isArray(keysData?.keys) ? keysData.keys : []);
        }
        if (growthData) {
          setGrowth(growthData);
        }
      })
      .finally(() => {
        if (active) {
          setLoadingKeys(false);
          setLoadingGrowth(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleCopyReferralLink(url) {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedRefLink(true);
      setTimeout(() => setCopiedRefLink(false), 1800);
    } catch {
      // Ignore clipboard failures cleanly
    }
  }

  async function handleRedeemBetaCode(e) {
    e.preventDefault();
    if (redeemingCode || !redeemCodeInput.trim()) return;
    setRedeemingCode(true);
    setRedeemFeedback(null);

    try {
      const res = await apiRequest('/api/account/redeem-code', {
        method: 'POST',
        body: { code: redeemCodeInput.trim().toUpperCase() },
      });
      const expiryLabel = res?.preservedPermanent
        ? 'Permanent Pro preserved'
        : res?.pro_expires_at
          ? `Pro active until ${formatKeyDate(res.pro_expires_at)}`
          : 'Pro unlocked';
      setRedeemFeedback({
        type: 'success',
        text: `Code ${res?.code || ''} redeemed (${res?.durationDays || 30}d) — ${expiryLabel}.`,
      });
      setRedeemCodeInput('');
      await Promise.all([
        typeof onBillingUpdated === 'function' ? onBillingUpdated() : Promise.resolve(),
        refreshGrowth(),
      ]);
    } catch (err) {
      setRedeemFeedback({
        type: 'error',
        text: err.message || 'Failed to redeem invite code.',
      });
    } finally {
      setRedeemingCode(false);
    }
  }

  const passwordChecks = [
    { label: '8+ characters', met: newPassword.length >= 8 },
    { label: '1 number', met: /\d/.test(newPassword) },
    { label: '1 symbol', met: /[^A-Za-z0-9\s]/.test(newPassword) },
  ];

  async function handleSaveProfile(e) {
    e.preventDefault();
    if (savingProfile) return;
    setProfileError('');
    setProfileSuccess('');
    setSavingProfile(true);

    try {
      const data = await apiRequest('/api/auth/profile', {
        method: 'PATCH',
        body: { fullName: fullName.trim() },
      });
      if (data?.user && typeof onUserUpdated === 'function') {
        onUserUpdated(data.user);
        setFullName(data.user.fullName || data.user.full_name || fullName.trim());
      }
      setProfileSuccess('Profile updated successfully.');
    } catch (err) {
      setProfileError(err.message || 'Failed to update profile.');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    if (updatingPassword) return;
    setPasswordError('');
    setPasswordSuccess('');
    setUpdatingPassword(true);

    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setPasswordSuccess('Password updated successfully.');
    } catch (err) {
      setPasswordError(err.message || 'Failed to update password.');
    } finally {
      setUpdatingPassword(false);
    }
  }

  async function handleExportData() {
    if (exportingData) return;
    setExportError('');
    setExportSuccess('');
    setExportingData(true);

    try {
      const payload = await apiRequest('/api/auth/export');
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'shipcheck-account-export.json';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportSuccess('Export downloaded as shipcheck-account-export.json.');
    } catch (err) {
      setExportError(err.message || 'Failed to export account data.');
    } finally {
      setExportingData(false);
    }
  }

  async function handleDeleteAccount(e) {
    e.preventDefault();
    if (deletingAccount || !confirmDeletion) return;
    setDeleteError('');
    setDeletingAccount(true);

    try {
      await apiRequest('/api/auth/account', {
        method: 'DELETE',
        body: hasPassword
          ? { password: deletePassword }
          : { confirmation: deleteConfirmation.trim() },
      });
      if (typeof onAccountDeleted === 'function') {
        onAccountDeleted();
      }
    } catch (err) {
      setDeleteError(err.message || 'Failed to delete account.');
      setDeletingAccount(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Top Header */}
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackWorkspace}
            className="flex items-center gap-2 cursor-pointer"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
              v5.2.0
            </span>
          </button>

          <button
            type="button"
            onClick={onBackWorkspace}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Workspace
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div>
          <h1 className="text-xl font-bold text-zinc-100">Account Settings</h1>
          <p className="text-xs text-zinc-400 mt-1">
            Manage your ShipCheck profile, plan quotas, password, CI/CD API keys, data export, and
            account lifecycle.
          </p>
        </div>

        {/* Plan & Monthly Usage */}
        {(() => {
          const effectivePlan = billing?.plan || 'free';
          const isPro = effectivePlan === 'pro';
          const limits = billing?.limits || {
            scansPerMonth: 15,
            apkScansPerMonth: 2,
            blueprintsPerMonth: 3,
            loadTestsPerMonth: 0,
            fixPrsPerMonth: 3,
            consolidatedFixPr: false,
            privateRepos: false,
            loadTests: false,
            scheduledMonitoring: false,
            sarifExport: false,
          };
          const usage = billing?.usage || {
            scans_used: 0,
            apk_scans_used: 0,
            blueprints_used: 0,
            load_tests_used: 0,
            fix_prs_used: 0,
          };
          const quotaRows = [
            { label: 'Scans', used: usage.scans_used, limit: limits.scansPerMonth },
            { label: 'APK Audits', used: usage.apk_scans_used, limit: limits.apkScansPerMonth },
            { label: 'Blueprints', used: usage.blueprints_used, limit: limits.blueprintsPerMonth },
            { label: 'Load Tests', used: usage.load_tests_used, limit: limits.loadTestsPerMonth },
            {
              label: 'GitHub Fix PRs',
              used: usage.fix_prs_used ?? 0,
              limit: limits.fixPrsPerMonth ?? (isPro ? 50 : 3),
            },
            {
              label: 'Ask ShipCheck',
              used: usage.ask_questions_used ?? 0,
              limit: limits.askQuestionsPerMonth ?? (isPro ? 50 : 5),
            },
          ];
          const featureItems = [
            { label: 'Private GitHub Repos', enabled: Boolean(limits.privateRepos) },
            { label: 'Load Testing', enabled: Boolean(limits.loadTests) },
            { label: 'Drift Monitoring', enabled: Boolean(limits.scheduledMonitoring) },
            { label: 'SARIF Export', enabled: Boolean(limits.sarifExport) },
            { label: 'Consolidated Fix PRs', enabled: Boolean(limits.consolidatedFixPr) },
            { label: 'Active Attack-Surface Prober', enabled: Boolean(limits.activeSurfaceProbe) },
            { label: 'AI Reachability Verifier', enabled: Boolean(limits.reachabilityVerify) },
            { label: 'CycloneDX 1.5 SBOM Export', enabled: Boolean(limits.sbomExport) },
            { label: 'Weekly Brevo Readiness Digest', enabled: Boolean(limits.weeklyDigest) },
          ];

          return (
            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Plan &amp; Monthly Usage
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Billing period: {billing?.periodKey || 'Current UTC Month'} · Status:{' '}
                      <span className="font-mono text-zinc-200">
                        {billing?.planStatus || 'active'}
                      </span>
                      {isPro
                        ? billing?.isPermanentPro || growth?.is_permanent_pro || billing?.role === 'admin'
                          ? ' · Permanent Pro'
                          : (billing?.proExpiresAt || billing?.planExpiresAt)
                            ? ` · Pro active until ${formatKeyDate(billing?.proExpiresAt || billing?.planExpiresAt)}`
                            : ''
                        : ''}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`text-[11px] font-mono uppercase px-2.5 py-0.5 rounded-full border font-semibold ${
                      isPro
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                    }`}
                  >
                    {effectivePlan} plan
                  </span>
                  {!isPro && typeof onNavigate === 'function' && (
                    <button
                      type="button"
                      onClick={() => onNavigate('/pricing')}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
                    >
                      Unlock Pro Free
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {quotaRows.map((row) => {
                  const pct =
                    row.limit > 0
                      ? Math.min(100, Math.round((Number(row.used || 0) / row.limit) * 100))
                      : 0;
                  return (
                    <div
                      key={row.label}
                      className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-300 font-medium">{row.label}</span>
                        <span className="font-mono tabular-nums text-zinc-200">
                          {row.limit > 0 ? `${row.used}/${row.limit}` : 'Pro Only'}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            pct >= 90 ? 'bg-amber-400' : 'bg-emerald-500'
                          }`}
                          style={{ width: `${row.limit > 0 ? pct : 0}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                {featureItems.map((feat) => (
                  <div
                    key={feat.label}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                      feat.enabled
                        ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-500'
                    }`}
                  >
                    {feat.enabled ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <Lock className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    )}
                    <span className="truncate">{feat.label}</span>
                  </div>
                ))}
              </div>
            </section>
          );
        })()}

        {/* Plan, Referrals & Invite Code */}
        {(() => {
          const isPro = (growth?.effective_plan || billing?.plan) === 'pro';
          const isPermanentPro =
            Boolean(growth?.is_permanent_pro) ||
            Boolean(billing?.isPermanentPro) ||
            billing?.role === 'admin' ||
            user?.role === 'admin';
          const expiresAt =
            growth?.pro_expires_at ?? billing?.proExpiresAt ?? billing?.planExpiresAt ?? null;

          const settings = growth?.settings || {
            referral_required_count: 3,
            referral_reward_days: 30,
            referral_referee_trial_days: 7,
          };
          const requiredCount = Math.max(1, Number(settings.referral_required_count || 3));
          const rewardDays = Number(settings.referral_reward_days || 30);
          const trialDays = Number(settings.referral_referee_trial_days || 7);
          const unrewardedQualified = Number(growth?.summary?.unrewarded_qualified ?? 0);
          const progressCount = Math.min(requiredCount, unrewardedQualified);
          const progressPct = Math.min(100, Math.round((progressCount / requiredCount) * 100));

          const referralCode = growth?.referral_code || user?.referral_code || '';
          const referralUrl = buildReferralLink(referralCode, growth?.referral_url || '');
          const referralsList = Array.isArray(growth?.referrals) ? growth.referrals : [];

          return (
            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Gift className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-zinc-100">
                      Plan, Referrals &amp; Invite Code
                    </h2>
                    <p className="text-[11px] text-zinc-400">
                      Refer {requiredCount} friends ({rewardDays}d Pro reward) or redeem an invite
                      code to extend Pro access.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`text-[11px] font-mono uppercase px-2.5 py-0.5 rounded-full border font-semibold ${
                      isPro
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                    }`}
                  >
                    {isPro
                      ? isPermanentPro
                        ? 'Permanent Pro'
                        : expiresAt
                          ? `Pro active until ${formatKeyDate(expiresAt)}`
                          : 'Pro'
                      : 'Free Plan'}
                  </span>
                  {typeof onNavigate === 'function' && (
                    <button
                      type="button"
                      onClick={() => onNavigate('/pricing')}
                      className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 underline cursor-pointer"
                    >
                      View Beta Paths
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Referrals Column */}
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-zinc-200">
                      Referral Progress ({progressCount} / {requiredCount} qualified)
                    </span>
                    <span className="font-mono text-[11px] text-emerald-300">
                      {Number(growth?.summary?.total_earned_referral_days ?? 0)}d earned
                    </span>
                  </div>

                  <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>

                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Friends qualify after signing up and running 1 real audit (they get a{' '}
                    {trialDays}-day Pro trial).
                  </p>

                  {loadingGrowth && !growth ? (
                    <div className="flex items-center gap-2 text-xs text-zinc-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                      Loading referral link...
                    </div>
                  ) : (
                    <>
                      <div className="rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2 text-[11px] font-mono text-emerald-300 break-all">
                        {referralUrl || 'Generating referral link...'}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleCopyReferralLink(referralUrl)}
                          disabled={!referralUrl}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                        >
                          {copiedRefLink ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedRefLink ? 'Copied Link' : 'Copy Link'}
                        </button>
                        <a
                          href={buildWhatsAppShareUrl(referralUrl, trialDays)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-100 transition"
                        >
                          <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                          Share on WhatsApp
                        </a>
                      </div>
                    </>
                  )}

                  {/* Expandable Referred Friends List */}
                  <div className="pt-1 border-t border-zinc-800/80">
                    <button
                      type="button"
                      onClick={() => setFriendsExpanded((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300 hover:text-zinc-100 cursor-pointer"
                    >
                      {friendsExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      Referred Friends ({referralsList.length})
                    </button>

                    {friendsExpanded && (
                      <div className="mt-2.5 space-y-1.5 max-h-48 overflow-y-auto pr-1">
                        {referralsList.length === 0 ? (
                          <p className="text-[11px] text-zinc-500">
                            No friends invited yet. Share your link above to get started.
                          </p>
                        ) : (
                          referralsList.map((refRow) => (
                            <div
                              key={refRow.id}
                              className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0">
                                <span className="font-mono text-zinc-200 truncate block">
                                  {refRow.referee_email}
                                </span>
                                <span className="text-[10px] text-zinc-500">
                                  {formatKeyDate(refRow.created_at)}
                                </span>
                              </div>
                              <span
                                className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-medium capitalize ${
                                  refRow.status === 'qualified'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : refRow.status === 'flagged'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : refRow.status === 'revoked'
                                        ? 'bg-rose-500/20 text-rose-300'
                                        : 'bg-zinc-800 text-zinc-300'
                                }`}
                              >
                                {refRow.status}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Invite Code Redemption Column */}
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3.5 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                    <Ticket className="w-4 h-4 text-emerald-400 shrink-0" />
                    Redeem Beta Invite Code
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Enter an invite code from ShipCheck to immediately activate or extend your Pro
                    plan.
                  </p>
                  <form onSubmit={handleRedeemBetaCode} className="space-y-2.5">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        required
                        value={redeemCodeInput}
                        onChange={(e) => setRedeemCodeInput(e.target.value.toUpperCase())}
                        placeholder="BETA-LAUNCH-30"
                        className="flex-1 min-w-0 rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs font-mono text-zinc-100 uppercase placeholder:normal-case placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="submit"
                        disabled={redeemingCode || !redeemCodeInput.trim()}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                      >
                        {redeemingCode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {redeemingCode ? 'Redeeming...' : 'Redeem Code'}
                      </button>
                    </div>
                    {redeemFeedback && (
                      <div
                        role={redeemFeedback.type === 'error' ? 'alert' : 'status'}
                        className={`rounded-lg px-3 py-2 text-xs border ${
                          redeemFeedback.type === 'error'
                            ? 'bg-red-950/60 border-red-800 text-red-300'
                            : 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                        }`}
                      >
                        {redeemFeedback.text}
                      </div>
                    )}
                  </form>
                  {growth?.latest_pro_request?.status === 'pending' && (
                    <div className="rounded-lg bg-amber-950/30 border border-amber-500/30 px-3 py-2 text-[11px] text-amber-200 flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      Pro access request ({formatProReasonCategory(growth.latest_pro_request.reason_category)}) pending admin
                      review.
                    </div>
                  )}
                </div>
              </div>
            </section>
          );
        })()}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 1. Profile */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">Profile</h2>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-zinc-300">
                    Account Email
                  </label>
                  {isGoogleAccount && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                      Signed in with Google
                    </span>
                  )}
                </div>
                <input
                  type="email"
                  readOnly
                  value={user?.email || ''}
                  className="w-full rounded-lg bg-zinc-950/70 border border-zinc-800 px-3 py-2 text-sm text-zinc-400 cursor-not-allowed"
                />
              </div>

              <div>
                <label
                  htmlFor="settings-full-name"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Full Name
                </label>
                <input
                  id="settings-full-name"
                  type="text"
                  required
                  minLength={1}
                  maxLength={100}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {profileError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                >
                  {profileError}
                </div>
              )}

              {profileSuccess && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-950/50 border border-emerald-800 p-2.5 text-xs text-emerald-300"
                >
                  {profileSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-zinc-950 font-semibold text-xs py-2 px-4 transition cursor-pointer"
              >
                {savingProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </form>
          </section>

          {/* 2. Change Password / Google-Managed Sign-In */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  {hasPassword ? 'Change Password' : 'Google-Managed Sign-In'}
                </h2>
              </div>
              {!hasPassword && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                  Google OAuth
                </span>
              )}
            </div>

            {!hasPassword ? (
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-2.5 text-xs text-zinc-400 leading-relaxed">
                <p className="text-zinc-200 font-medium">
                  This account signs in via Google (<span className="font-mono">{user?.email}</span>).
                </p>
                <p>
                  No local ShipCheck password is stored. Your sign-in security and 2-step
                  verification are managed by your Google Account.
                </p>
              </div>
            ) : (
            <form onSubmit={handleChangePassword} className="space-y-4">
              <div>
                <label
                  htmlFor="settings-current-password"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Current Password
                </label>
                <div className="relative">
                  <input
                    id="settings-current-password"
                    type={showCurrentPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter current password"
                    className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-3 pr-9 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPassword((prev) => !prev)}
                    aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                    className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-300 cursor-pointer"
                  >
                    {showCurrentPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-new-password"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  New Password
                </label>
                <div className="relative">
                  <input
                    id="settings-new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    maxLength={72}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-3 pr-9 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-300 cursor-pointer"
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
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

              {passwordError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                >
                  {passwordError}
                </div>
              )}

              {passwordSuccess && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-950/50 border border-emerald-800 p-2.5 text-xs text-emerald-300"
                >
                  {passwordSuccess}
                </div>
              )}

              <button
                type="submit"
                disabled={updatingPassword}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-60 text-zinc-100 font-semibold text-xs py-2 px-4 transition cursor-pointer"
              >
                {updatingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {updatingPassword ? 'Updating...' : 'Update Password'}
              </button>
            </form>
            )}
          </section>

          {/* 3. CI/CD API Keys Overview */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4 flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-sm font-semibold text-zinc-100">CI/CD API Keys Overview</h2>
                </div>
                <span className="text-[11px] font-mono text-zinc-400 tabular-nums">
                  {apiKeys.filter((k) => !k.revoked_at).length} active
                </span>
              </div>

              {loadingKeys ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400 py-3">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Loading CI/CD keys...
                </div>
              ) : keysError ? (
                <div className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300">
                  {keysError}
                </div>
              ) : apiKeys.length === 0 ? (
                <p className="text-xs text-zinc-500 py-2">
                  No scoped <span className="font-mono text-zinc-300">sc_live_...</span> API keys
                  created yet.
                </p>
              ) : (
                <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                  {apiKeys.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-zinc-200 truncate">{item.name}</p>
                        <p className="text-[11px] font-mono text-zinc-400 truncate">
                          {item.key_prefix}
                        </p>
                      </div>
                      <div className="text-right shrink-0 space-y-0.5">
                        <span
                          className={`inline-block text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${
                            item.revoked_at
                              ? 'bg-zinc-900 text-zinc-500 border-zinc-800'
                              : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {item.revoked_at ? 'Revoked' : 'Active'}
                        </span>
                        {item.created_at && (
                          <p className="flex items-center justify-end gap-1 text-[10px] font-mono text-zinc-500 tabular-nums">
                            <Clock className="w-2.5 h-2.5" />
                            {formatKeyDate(item.created_at)}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={onManageApiKeys}
                className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/30 text-emerald-400 font-semibold text-xs py-2 px-3.5 transition cursor-pointer"
              >
                Manage Keys in Pre-Launch Audit
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </section>

          {/* 4. Data Export & Danger Zone */}
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-5">
            <div className="space-y-3 pb-5 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-zinc-100">Export Account Data</h2>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Download a complete JSON archive of your profile, saved projects, scan reports,
                6-doc blueprints, and CI/CD key metadata.
              </p>

              {exportError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                >
                  {exportError}
                </div>
              )}

              {exportSuccess && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-950/50 border border-emerald-800 p-2.5 text-xs text-emerald-300"
                >
                  {exportSuccess}
                </div>
              )}

              <button
                type="button"
                onClick={handleExportData}
                disabled={exportingData}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-60 text-zinc-100 font-semibold text-xs py-2 px-4 transition cursor-pointer"
              >
                {exportingData ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-emerald-400" />
                )}
                {exportingData ? 'Preparing JSON...' : 'Export My Data (.json)'}
              </button>
            </div>

            <form onSubmit={handleDeleteAccount} className="space-y-3">
              <div className="flex items-center gap-2 text-red-400">
                <AlertTriangle className="w-4 h-4" />
                <h2 className="text-sm font-semibold">Danger Zone — Delete Account</h2>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Permanently deletes your user account, saved projects, scan history, blueprints, and
                CI/CD API keys. This action cannot be undone.
              </p>

              {hasPassword ? (
                <div>
                  <label
                    htmlFor="settings-delete-password"
                    className="block text-xs font-medium text-zinc-300 mb-1"
                  >
                    Confirm with Current Password
                  </label>
                  <div className="relative">
                    <input
                      id="settings-delete-password"
                      type={showDeletePassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder="Enter password to confirm deletion"
                      className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-3 pr-9 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-red-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDeletePassword((prev) => !prev)}
                      aria-label={showDeletePassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-300 cursor-pointer"
                    >
                      {showDeletePassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="settings-delete-confirmation"
                    className="block text-xs font-medium text-zinc-300 mb-1"
                  >
                    Type <span className="font-mono text-red-300">DELETE</span> to confirm
                  </label>
                  <input
                    id="settings-delete-confirmation"
                    type="text"
                    required
                    value={deleteConfirmation}
                    onChange={(e) => setDeleteConfirmation(e.target.value)}
                    placeholder="DELETE"
                    className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-red-500"
                  />
                </div>
              )}

              <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={confirmDeletion}
                  onChange={(e) => setConfirmDeletion(e.target.checked)}
                  className="mt-0.5 rounded border-zinc-700 bg-zinc-950 accent-red-500"
                />
                <span>
                  I understand that all ShipCheck projects, reports, and blueprints will be
                  permanently deleted.
                </span>
              </label>

              {deleteError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                >
                  {deleteError}
                </div>
              )}

              <button
                type="submit"
                disabled={
                  deletingAccount ||
                  !confirmDeletion ||
                  (hasPassword ? !deletePassword : deleteConfirmation.trim() !== 'DELETE')
                }
                className="inline-flex items-center gap-2 rounded-lg bg-red-600/90 hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs py-2 px-4 transition cursor-pointer"
              >
                {deletingAccount ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                {deletingAccount ? 'Deleting Account...' : 'Delete Account'}
              </button>
            </form>
          </section>
        </div>

        {/* Weekly Brevo Readiness Digest Card */}
        <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Mail className="w-4 h-4 text-emerald-400" />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-zinc-100">
                    Weekly Brevo Readiness Digest
                  </h2>
                  <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    Pro
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Opt-in weekly summary of project scores, weekly deltas, open Crit/High counts, and Fix PR activity sent to{' '}
                  <span className="text-zinc-200 font-mono">{user?.email}</span>.
                </p>
              </div>
            </div>

            <span
              className={`text-[11px] font-mono px-2.5 py-0.5 rounded-full border ${
                billing?.weeklyDigestEnabled
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-zinc-950 text-zinc-400 border-zinc-800'
              }`}
            >
              {billing?.weeklyDigestEnabled ? 'Enabled' : 'Opted Out'}
            </span>
          </div>

          {billing?.lastWeeklyDigestAt && (
            <p className="text-[11px] text-zinc-500">
              Last sent: {formatKeyDate(billing.lastWeeklyDigestAt)}
            </p>
          )}

          {digestFeedback && (
            <div
              role={digestFeedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-lg px-3 py-2 text-xs border ${
                digestFeedback.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                  : 'bg-red-950/60 border-red-800 text-red-300'
              }`}
            >
              {digestFeedback.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(billing?.weeklyDigestEnabled)}
                aria-label="Toggle Weekly Brevo Readiness Digest"
                disabled={savingDigest}
                onClick={async () => {
                  if (savingDigest) return;
                  const nextVal = !billing?.weeklyDigestEnabled;
                  if (nextVal && billing?.plan !== 'pro' && typeof onRequireUpgrade === 'function') {
                    onRequireUpgrade({
                      error: 'Upgrade to ShipCheck Pro to enable Weekly Brevo Readiness Digests.',
                      code: 'UPGRADE_REQUIRED',
                      requiredPlan: 'pro',
                      feature: 'weekly_digest',
                    });
                    return;
                  }
                  setSavingDigest(true);
                  setDigestFeedback(null);
                  try {
                    const res = await apiRequest('/api/account/preferences', {
                      method: 'PATCH',
                      body: { weeklyDigestEnabled: nextVal },
                    });
                    setDigestFeedback({
                      type: 'success',
                      text: res?.weeklyDigestEnabled
                        ? 'Weekly Brevo Readiness Digest turned ON.'
                        : 'Weekly Brevo Readiness Digest turned OFF.',
                    });
                    if (typeof onBillingUpdated === 'function') {
                      await onBillingUpdated();
                    }
                  } catch (err) {
                    if (
                      (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
                      typeof onRequireUpgrade === 'function'
                    ) {
                      onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
                    }
                    setDigestFeedback({
                      type: 'error',
                      text: err.message || 'Could not update weekly digest preference.',
                    });
                  } finally {
                    setSavingDigest(false);
                  }
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-60 ${
                  billing?.weeklyDigestEnabled
                    ? 'bg-emerald-500 border-emerald-400'
                    : 'bg-zinc-800 border-zinc-700'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-zinc-950 transition ${
                    billing?.weeklyDigestEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
              <div className="flex items-center gap-2 text-xs">
                <span className="font-mono uppercase font-semibold text-zinc-200">
                  {billing?.weeklyDigestEnabled ? 'ON' : 'OFF'}
                </span>
                <span className="text-zinc-400">
                  {savingDigest
                    ? 'Updating...'
                    : billing?.weeklyDigestEnabled
                      ? 'Weekly digest emails active'
                      : 'Weekly digest emails paused'}
                </span>
                {savingDigest && <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />}
              </div>
            </div>

            <button
              type="button"
              disabled={sendingTestDigest}
              onClick={async () => {
                if (sendingTestDigest) return;
                if (billing?.plan !== 'pro' && typeof onRequireUpgrade === 'function') {
                  onRequireUpgrade({
                    error: 'Upgrade to ShipCheck Pro to send Weekly Brevo Readiness Digests.',
                    code: 'UPGRADE_REQUIRED',
                    requiredPlan: 'pro',
                    feature: 'weekly_digest',
                  });
                  return;
                }
                setSendingTestDigest(true);
                setDigestFeedback(null);
                try {
                  const res = await apiRequest('/api/account/weekly-digest/test', {
                    method: 'POST',
                  });
                  setDigestFeedback({
                    type: 'success',
                    text: res?.message || 'Test weekly digest sent.',
                  });
                } catch (err) {
                  if (
                    (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
                    typeof onRequireUpgrade === 'function'
                  ) {
                    onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
                  }
                  setDigestFeedback({
                    type: 'error',
                    text: err.message || 'Could not send test digest.',
                  });
                } finally {
                  setSendingTestDigest(false);
                }
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-60 text-zinc-100 font-medium text-xs py-2 px-3.5 transition cursor-pointer"
            >
              {sendingTestDigest && <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />}
              {sendingTestDigest ? 'Sending Test...' : 'Send Test Digest'}
            </button>
          </div>
        </section>

        {/* Report & PR Branding Card */}
        <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-zinc-100">
                    Report &amp; Fix PR Branding
                  </h2>
                  <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    Pro
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Hide the subtle <span className="font-mono text-zinc-300">Generated by ShipCheck</span>{' '}
                  footer on exported Markdown reports and GitHub Fix PR descriptions. Public Readiness
                  Certificates always display ShipCheck as the verified issuer.
                </p>
              </div>
            </div>

            <span
              className={`text-[11px] font-mono px-2.5 py-0.5 rounded-full border ${
                billing?.hidePromoAttribution
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-zinc-950 text-zinc-400 border-zinc-800'
              }`}
            >
              {billing?.hidePromoAttribution ? 'Hidden' : 'Shown'}
            </span>
          </div>

          {brandingFeedback && (
            <div
              role={brandingFeedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-lg px-3 py-2 text-xs border ${
                brandingFeedback.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                  : 'bg-red-950/60 border-red-800 text-red-300'
              }`}
            >
              {brandingFeedback.text}
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(billing?.hidePromoAttribution)}
              aria-label="Hide promotional footer in PRs and Markdown exports"
              disabled={savingBranding}
              onClick={async () => {
                if (savingBranding) return;
                const nextVal = !billing?.hidePromoAttribution;
                if (nextVal && billing?.plan !== 'pro' && typeof onRequireUpgrade === 'function') {
                  onRequireUpgrade({
                    error:
                      'Upgrade to ShipCheck Pro to hide promotional footers in Fix PRs and Markdown exports.',
                    code: 'UPGRADE_REQUIRED',
                    requiredPlan: 'pro',
                    feature: 'custom_branding',
                  });
                  return;
                }
                setSavingBranding(true);
                setBrandingFeedback(null);
                try {
                  const res = await apiRequest('/api/account/preferences', {
                    method: 'PATCH',
                    body: { hidePromoAttribution: nextVal },
                  });
                  setBrandingFeedback({
                    type: 'success',
                    text: res?.hidePromoAttribution
                      ? 'Promotional footer hidden on Fix PRs & Markdown exports.'
                      : 'Promotional footer restored on Fix PRs & Markdown exports.',
                  });
                  if (typeof onBillingUpdated === 'function') {
                    await onBillingUpdated();
                  }
                } catch (err) {
                  if (
                    (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
                    typeof onRequireUpgrade === 'function'
                  ) {
                    onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
                  }
                  setBrandingFeedback({
                    type: 'error',
                    text: err.message || 'Could not update branding preference.',
                  });
                } finally {
                  setSavingBranding(false);
                }
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition cursor-pointer disabled:opacity-60 ${
                billing?.hidePromoAttribution
                  ? 'bg-emerald-500 border-emerald-400'
                  : 'bg-zinc-800 border-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-zinc-950 transition ${
                  billing?.hidePromoAttribution ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>

            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium text-zinc-200">
                Hide promotional footer in PRs &amp; .md exports
              </span>
              {savingBranding && <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />}
            </div>
          </div>
        </section>
      </main>

      {footer}
    </div>
  );
}
