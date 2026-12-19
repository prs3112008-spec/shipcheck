import { useCallback, useEffect, useState } from 'react';
import {
  Terminal,
  ArrowLeft,
  ArrowRight,
  Sparkles,
  CheckCircle2,
  Gift,
  Ticket,
  Copy,
  Check,
  MessageCircle,
  Loader2,
  Clock,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { buildReferralLink, buildWhatsAppShareUrl } from '../lib/referral';
import {
  PRO_REASON_CATEGORY_LABELS,
  formatProReasonCategory,
} from '../lib/featureLabels';

const FREE_FEATURES = [
  '15 security scans & 2 Android .apk audits / month',
  '3 AI 6-Doc Engineering Blueprints / month',
  '3 GitHub Fix PRs & 5 Ask ShipCheck Q&As / month',
  'Public GitHub repos, local ZIPs & live passive edge probe',
  'Shareable Readiness Certificate & Markdown/PDF export',
];

const PRO_FEATURES = [
  '200 security scans & 25 Android .apk audits / month',
  '50 AI 6-Doc Engineering Blueprints / month',
  '50 GitHub Fix PRs + Consolidated multi-fix PRs',
  '50 Ask ShipCheck Q&As / month',
  'Private GitHub repositories via OAuth',
  'Bounded 50-connection Load Tests (30 runs / month)',
  'Active Attack-Surface Prober & AI Reachability Verifier',
  'Scheduled Drift Monitoring & Weekly Brevo Digests',
  'SARIF 2.1.0 & CycloneDX 1.5 SBOM exports',
];

const REASON_CATEGORIES = Object.entries(PRO_REASON_CATEGORY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function PricingPage({
  user = null,
  billing = null,
  topBanner = null,
  onBackHome,
  onOpenAuth,
  onRefreshBilling,
  footer = null,
}) {
  const isSignedIn = Boolean(user);
  const [growth, setGrowth] = useState(null);
  const [loadingGrowth, setLoadingGrowth] = useState(Boolean(user));
  const [copiedLink, setCopiedLink] = useState(false);

  // Redeem code state
  const [inviteCode, setInviteCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemError, setRedeemError] = useState('');
  const [redeemSuccess, setRedeemSuccess] = useState('');

  // Request beta code state
  const [requestOpen, setRequestOpen] = useState(false);
  const [reasonCategory, setReasonCategory] = useState('beta_tester');
  const [requestMessage, setRequestMessage] = useState('');
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [requestSuccess, setRequestSuccess] = useState('');

  const loadGrowth = useCallback(async () => {
    if (!isSignedIn) return;
    setLoadingGrowth(true);
    try {
      const data = await apiRequest('/api/account/growth');
      setGrowth(data);
    } catch {
      // Leave fallback defaults cleanly on transient error
    } finally {
      setLoadingGrowth(false);
    }
  }, [isSignedIn]);

  useEffect(() => {
    if (!isSignedIn) return undefined;
    let active = true;

    apiRequest('/api/account/growth')
      .then((data) => {
        if (active) setGrowth(data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingGrowth(false);
      });

    return () => {
      active = false;
    };
  }, [isSignedIn]);

  const settings = growth?.settings || {
    referral_required_count: 3,
    referral_reward_days: 30,
    referral_referee_trial_days: 7,
    referral_max_stacked_days: 180,
  };
  const requiredCount = Math.max(1, Number(settings.referral_required_count || 3));
  const rewardDays = Number(settings.referral_reward_days || 30);
  const trialDays = Number(settings.referral_referee_trial_days || 7);

  const referralCode = growth?.referral_code || user?.referral_code || '';
  const referralUrl = buildReferralLink(referralCode, growth?.referral_url || '');
  const unrewardedQualified = Number(growth?.summary?.unrewarded_qualified ?? 0);
  const totalQualified = Number(growth?.summary?.qualified ?? 0);
  const progressCount = Math.min(requiredCount, unrewardedQualified);
  const progressPct = Math.min(100, Math.round((progressCount / requiredCount) * 100));

  const effectivePlan = growth?.effective_plan || billing?.plan || 'free';
  const isPro = effectivePlan === 'pro';
  const isPermanentPro =
    Boolean(growth?.is_permanent_pro) ||
    Boolean(billing?.isPermanentPro) ||
    billing?.role === 'admin' ||
    user?.role === 'admin';
  const proExpiresAt = growth?.pro_expires_at ?? billing?.proExpiresAt ?? billing?.planExpiresAt ?? null;
  const latestRequest = growth?.latest_pro_request || null;
  const hasPendingRequest = latestRequest?.status === 'pending';

  async function handleCopyReferralLink() {
    if (!referralUrl) return;
    try {
      await navigator.clipboard.writeText(referralUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore clipboard denials cleanly
    }
  }

  async function handleRedeemCode(e) {
    e.preventDefault();
    if (redeeming || !inviteCode.trim()) return;
    setRedeeming(true);
    setRedeemError('');
    setRedeemSuccess('');

    try {
      const res = await apiRequest('/api/account/redeem-code', {
        method: 'POST',
        body: { code: inviteCode.trim().toUpperCase() },
      });
      const expiryLabel = res?.preservedPermanent
        ? 'Permanent Pro preserved'
        : res?.pro_expires_at
          ? `Pro active until ${formatShortDate(res.pro_expires_at)}`
          : 'Pro unlocked';
      setRedeemSuccess(`Code ${res?.code || ''} redeemed (${res?.durationDays || 30}d) — ${expiryLabel}.`);
      setInviteCode('');
      await Promise.all([
        typeof onRefreshBilling === 'function' ? onRefreshBilling() : Promise.resolve(),
        loadGrowth(),
      ]);
    } catch (err) {
      setRedeemError(err.message || 'Could not redeem invite code.');
    } finally {
      setRedeeming(false);
    }
  }

  async function handleRequestProSubmit(e) {
    e.preventDefault();
    if (submittingRequest) return;
    setSubmittingRequest(true);
    setRequestError('');
    setRequestSuccess('');

    try {
      await apiRequest('/api/account/request-pro', {
        method: 'POST',
        body: {
          reason_category: reasonCategory,
          message: requestMessage.trim(),
        },
      });
      setRequestSuccess('Your Pro access request has been submitted for review.');
      setRequestMessage('');
      await loadGrowth();
    } catch (err) {
      setRequestError(err.message || 'Could not submit Pro access request.');
    } finally {
      setSubmittingRequest(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {topBanner}
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackHome}
            className="flex items-center gap-2 cursor-pointer"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100">
              Ship<span className="text-emerald-400">Check</span>
            </span>
          </button>

          <div className="flex items-center gap-2">
            {isSignedIn ? (
              <button
                type="button"
                onClick={onBackHome}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Workspace
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
                >
                  Create Free Account
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
        {/* Hero */}
        <section className="text-center max-w-2xl mx-auto space-y-3">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
            <Sparkles className="w-3.5 h-3.5" />
            Free during Beta — Unlock via Referral or Invite Code
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-100">
            ShipCheck Plans &amp; Beta Pro Unlocks
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
            No credit card or checkout required. Start free with core security, secret, and header
            audits, or unlock full Pro capacity by inviting friends or redeeming an invite code.
          </p>
          {isSignedIn && (
            <div className="pt-1 flex justify-center">
              <span
                className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full border ${
                  isPro
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                }`}
              >
                Current Plan: <strong className="uppercase">{effectivePlan}</strong>
                {isPro &&
                  (isPermanentPro
                    ? ' · Permanent Pro'
                    : proExpiresAt
                      ? ` · Active until ${formatShortDate(proExpiresAt)}`
                      : '')}
              </span>
            </div>
          )}
        </section>

        {/* Tier Comparison Grid */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold text-zinc-100">Free</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Essential pre-launch checks for solo builders
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-2xl font-bold text-zinc-100">$0</div>
                  <div className="text-[11px] text-zinc-500">forever</div>
                </div>
              </div>
              <ul className="space-y-2.5">
                {FREE_FEATURES.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-xs text-zinc-300">
                    <CheckCircle2 className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            {!isSignedIn && (
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="w-full py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-semibold text-zinc-100 transition cursor-pointer"
              >
                Start Free
              </button>
            )}
          </div>

          <div className="bg-zinc-900 border border-emerald-500/40 rounded-2xl p-6 flex flex-col justify-between space-y-5 shadow-lg shadow-emerald-950/20">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-zinc-100">Pro</h2>
                    <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Beta Unlock
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Full security, load testing, AI verification &amp; CI automation
                  </p>
                </div>
                <div className="text-right">
                  <div className="text-2xl font-bold text-emerald-400">$0</div>
                  <div className="text-[11px] text-emerald-300/80">during Beta</div>
                </div>
              </div>
              <ul className="space-y-2.5">
                {PRO_FEATURES.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-xs text-zinc-200">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/25 px-3.5 py-2.5 text-[11px] text-emerald-200">
              Unlock Pro right below by referring {requiredCount} friends or redeeming a Beta
              invite code.
            </div>
          </div>
        </section>

        {/* Two Side-by-Side Unlock Paths */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Path 1: Referral Card */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4 min-w-0">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Gift className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-zinc-100">
                  Refer {requiredCount} Friends → {rewardDays} Days of Pro
                </h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Friends count once they sign up and run 1 real audit — both of you unlock Pro
                  perks (friends get a {trialDays}-day Pro trial on signup).
                </p>
              </div>
            </div>

            {isSignedIn ? (
              loadingGrowth && !growth ? (
                <div className="flex items-center gap-2 text-xs text-zinc-400 py-4">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                  Loading your referral link...
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Progress Bar */}
                  <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-zinc-200">
                        Unlock Progress ({progressCount} / {requiredCount} qualified)
                      </span>
                      <span className="font-mono text-[11px] text-emerald-300">
                        {totalQualified} total qualified ·{' '}
                        {Number(growth?.summary?.total_earned_referral_days ?? 0)}d earned
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    {Number(growth?.summary?.pending ?? 0) > 0 && (
                      <p className="text-[11px] text-zinc-400">
                        {growth.summary.pending} friend(s) signed up and awaiting their first audit.
                      </p>
                    )}
                  </div>

                  {/* Link & Share */}
                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-zinc-400">
                      Your Referral Invite Link
                    </label>
                    <div className="rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs font-mono text-emerald-300 break-all">
                      {referralUrl || 'Generating...'}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleCopyReferralLink}
                        disabled={!referralUrl}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                      >
                        {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedLink ? 'Copied Link' : 'Copy Link'}
                      </button>
                      <a
                        href={buildWhatsAppShareUrl(referralUrl, trialDays)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-100 transition"
                      >
                        <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />
                        Share on WhatsApp
                      </a>
                    </div>
                  </div>
                </div>
              )
            ) : (
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3">
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Sign up in seconds to generate your personal <code className="text-emerald-300">?ref=</code>{' '}
                  invite link and start earning {rewardDays}-day Pro unlocks.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register')}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
                >
                  Create Free Account to Get Your Referral Link
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Path 2: Beta Invite Code + Request Form */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 space-y-4 min-w-0">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <Ticket className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-zinc-100">Have a Beta Invite Code?</h3>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Redeem a ShipCheck invite code to activate timed Pro immediately, or request a
                  code for testing, hiring reviews, or open-source work.
                </p>
              </div>
            </div>

            {isSignedIn ? (
              <div className="space-y-4">
                <form onSubmit={handleRedeemCode} className="space-y-2.5">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      required
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                      placeholder="Enter invite code (e.g. BETA-LAUNCH-30)"
                      className="flex-1 min-w-0 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs font-mono text-zinc-100 uppercase placeholder:normal-case placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="submit"
                      disabled={redeeming || !inviteCode.trim()}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                    >
                      {redeeming && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {redeeming ? 'Redeeming...' : 'Redeem Code'}
                    </button>
                  </div>

                  {redeemError && (
                    <div
                      role="alert"
                      className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
                    >
                      {redeemError}
                    </div>
                  )}
                  {redeemSuccess && (
                    <div
                      role="status"
                      className="rounded-lg bg-emerald-950/50 border border-emerald-800 px-3 py-2 text-xs text-emerald-300"
                    >
                      {redeemSuccess}
                    </div>
                  )}
                </form>

                {/* Request a Beta Code */}
                <div className="border-t border-zinc-800 pt-4 space-y-3">
                  {hasPendingRequest ? (
                    <div className="rounded-xl bg-amber-950/30 border border-amber-500/30 p-3.5 flex items-start gap-2.5 text-xs">
                      <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="font-semibold text-amber-200">Request pending review</div>
                        <div className="text-[11px] text-amber-300/80">
                          Category: {formatProReasonCategory(latestRequest.reason_category)} · Submitted{' '}
                          {formatShortDate(latestRequest.created_at)}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setRequestOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                      >
                        {requestOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        Request a Beta Code
                      </button>

                      {latestRequest && latestRequest.status !== 'pending' && (
                        <div className="text-[11px] text-zinc-400">
                          Previous request ({formatProReasonCategory(latestRequest.reason_category)}):{' '}
                          <span className="font-semibold uppercase text-zinc-200">
                            {latestRequest.status}
                          </span>
                          {latestRequest.admin_note ? ` — ${latestRequest.admin_note}` : ''}
                        </div>
                      )}

                      {requestOpen && (
                        <form
                          onSubmit={handleRequestProSubmit}
                          className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3"
                        >
                          <label className="block space-y-1 text-xs">
                            <span className="text-zinc-300 font-medium block">Category</span>
                            <select
                              value={reasonCategory}
                              onChange={(e) => setReasonCategory(e.target.value)}
                              className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
                            >
                              {REASON_CATEGORIES.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="block space-y-1 text-xs">
                            <span className="text-zinc-300 font-medium block">
                              Short note (optional)
                            </span>
                            <textarea
                              rows={2}
                              maxLength={600}
                              value={requestMessage}
                              onChange={(e) => setRequestMessage(e.target.value)}
                              placeholder="Tell us what you are shipping or evaluating..."
                              className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                            />
                          </label>

                          {requestError && (
                            <div
                              role="alert"
                              className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
                            >
                              {requestError}
                            </div>
                          )}
                          {requestSuccess && (
                            <div
                              role="status"
                              className="rounded-lg bg-emerald-950/50 border border-emerald-800 px-3 py-2 text-xs text-emerald-300"
                            >
                              {requestSuccess}
                            </div>
                          )}

                          <button
                            type="submit"
                            disabled={submittingRequest}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-semibold text-zinc-100 transition cursor-pointer disabled:opacity-50"
                          >
                            {submittingRequest && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {submittingRequest ? 'Submitting...' : 'Submit Request'}
                          </button>
                        </form>
                      )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3">
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Sign in or create a free ShipCheck account to redeem an invite code or request
                  Pro beta access.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenAuth('login')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-semibold text-zinc-100 transition cursor-pointer"
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuth('register')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
                  >
                    Create Free Account
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      {footer}
    </div>
  );
}
