import { useCallback, useEffect, useState } from 'react';
import {
  Terminal,
  ArrowLeft,
  Users,
  ShieldAlert,
  Activity,
  Search,
  RefreshCw,
  RotateCcw,
  Loader2,
  Lock,
  Sparkles,
  Ticket,
  UserPlus,
  ClipboardList,
  Copy,
  Check,
  Ban,
  CheckCircle2,
  KeyRound,
  LogOut,
  Mail,
  Trash2,
  X,
  Sliders,
  AlertTriangle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatProReasonCategory } from '../lib/featureLabels';

const ADMIN_TABS = [
  { key: 'users', label: 'Users', Icon: Users },
  { key: 'growth', label: 'Codes & Requests', Icon: Ticket },
  { key: 'referrals', label: 'Referrals & Knobs', Icon: UserPlus },
  { key: 'audit', label: 'Audit Log', Icon: ClipboardList },
  { key: 'system', label: 'System & Abuse', Icon: Activity },
];

function formatDate(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatShortDate(iso) {
  if (!iso) return 'Permanent';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function pluralize(n, singular, plural = `${singular}s`) {
  return Number(n) === 1 ? singular : plural;
}

function toLocalDateTimeInputValue(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (val) => String(val).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatPlanLabel(plan, expiresAt, isPermanent = false) {
  if (String(plan || '').toLowerCase() !== 'pro') return 'FREE';
  if (isPermanent || !expiresAt) return 'PRO (Permanent)';
  return `PRO (Expires ${formatShortDate(expiresAt)})`;
}

function computePlanPreview(userRow, { mode, days, exactDateStr, nowMs }) {
  if (!userRow) return null;
  const isPermCurrent = userRow.role === 'admin' || userRow.isPermanentPro || (userRow.effectivePlan === 'pro' && !userRow.proExpiresAt);
  const currentLabel = formatPlanLabel(userRow.effectivePlan, userRow.proExpiresAt, isPermCurrent);

  let newLabel = 'FREE';
  let invalid = false;

  if (mode === 'free') {
    newLabel = 'FREE';
  } else if (mode === 'permanent') {
    newLabel = 'PRO (Permanent — No expiry)';
  } else if (mode === 'set_timed') {
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) {
      newLabel = 'Enter valid days (1–3650)';
      invalid = true;
    } else {
      const nextIso = new Date(nowMs + n * 86_400_000).toISOString();
      newLabel = `PRO (Expires ${formatShortDate(nextIso)})`;
    }
  } else if (mode === 'extend_timed') {
    if (isPermCurrent) {
      newLabel = 'PRO (Permanent — preserved)';
    } else {
      const n = Number(days);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        newLabel = 'Enter valid days (1–3650)';
        invalid = true;
      } else {
        const existingMs = userRow.proExpiresAt ? new Date(userRow.proExpiresAt).getTime() : 0;
        const baseMs = Number.isFinite(existingMs) && existingMs > nowMs ? existingMs : nowMs;
        const nextIso = new Date(baseMs + n * 86_400_000).toISOString();
        newLabel = `PRO (Expires ${formatShortDate(nextIso)})`;
      }
    }
  } else if (mode === 'exact_date') {
    const parsed = exactDateStr ? new Date(exactDateStr) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      newLabel = 'Pick a future expiration date';
      invalid = true;
    } else if (parsed.getTime() <= nowMs) {
      newLabel = 'Invalid — date must be in the future';
      invalid = true;
    } else {
      newLabel = `PRO (Expires ${formatShortDate(parsed.toISOString())})`;
    }
  }

  return { currentLabel, newLabel, invalid };
}

function summarizeAuditMetadata(log) {
  const m = log?.metadata;
  if (!m || typeof m !== 'object') return null;

  if (log.action === 'update_user_plan') {
    if (m.previousPlan || m.newPlan) {
      const prevLabel =
        String(m.previousPlan || 'free').toLowerCase() === 'pro'
          ? m.previousExpiresAt
            ? `PRO (${formatShortDate(m.previousExpiresAt)})`
            : 'PRO (Permanent)'
          : 'FREE';
      const nextLabel =
        String(m.newPlan || 'free').toLowerCase() === 'pro'
          ? m.newExpiresAt
            ? `PRO (${formatShortDate(m.newExpiresAt)})`
            : 'PRO (Permanent)'
          : 'FREE';
      const modeTag = m.mode ? ` · ${m.mode}${m.days ? ` (${m.days}d)` : ''}` : '';
      return `${prevLabel} → ${nextLabel}${modeTag}`;
    }
    const legacyPlan = m.plan ? String(m.plan).toUpperCase() : 'PLAN';
    const legacyExp = m.expiresAt ? `until ${formatShortDate(m.expiresAt)}` : 'Permanent';
    return `${legacyPlan} (${legacyExp})`;
  }

  if (log.action === 'beta_code_created' || log.action === 'beta_code_updated') {
    return `${m.code || 'Code'}${m.duration_days ? ` · ${m.duration_days}d Pro` : ''}${m.max_uses ? ` · max ${m.max_uses}` : ''}`;
  }
  if (log.action === 'pro_request_resolved') {
    return `${m.decision || 'resolved'}${m.daysGranted ? ` · ${m.daysGranted}d Pro` : ''}${m.category ? ` · ${m.category}` : ''}`;
  }
  if (log.action === 'user_suspended') {
    return m.suspendedUntil ? `Until ${formatDate(m.suspendedUntil)}` : 'Indefinite suspension';
  }
  if (log.action === 'user_sessions_revoked') {
    return m.tokenVersion ? `Session version v${m.tokenVersion}` : null;
  }
  if (log.action === 'user_api_keys_revoked') {
    return typeof m.revokedCount === 'number' ? `Revoked ${m.revokedCount} API ${pluralize(m.revokedCount, 'key')}` : null;
  }
  if (log.action === 'user_permanently_deleted') {
    return m.scrubbed || !m.deletedEmail
      ? 'Account permanently deleted (PII scrubbed)'
      : `Deleted ${m.deletedEmail}`;
  }
  if (log.action === 'approve_referral') {
    return `${m.previousStatus || ''} → ${m.nextStatus || ''}${m.rewardedReferrer ? ' · referrer rewarded' : ''}`;
  }
  if (log.action === 'reset_user_quota' && m.periodKey) {
    return `Billing period ${m.periodKey}`;
  }
  return null;
}

function formatUptime(seconds) {
  const s = Math.max(0, Number(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${h}h ${m}m ${rem}s`;
}

export default function AdminDashboard({
  billing,
  onBackWorkspace,
  onBillingChanged,
  footer = null,
}) {
  const isAdmin = billing?.role === 'admin';
  const [activeTab, setActiveTab] = useState('users');
  const [loading, setLoading] = useState(isAdmin);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [error, setError] = useState('');
  const [actionStatus, setActionStatus] = useState('');

  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [planFilter, setPlanFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [betaCodes, setBetaCodes] = useState([]);
  const [proRequests, setProRequests] = useState([]);
  const [requestFilter, setRequestFilter] = useState('all');
  const [referrals, setReferrals] = useState([]);
  const [referralFilter, setReferralFilter] = useState('all');
  const [settingsForm, setSettingsForm] = useState({
    referral_required_count: 3,
    referral_reward_days: 30,
    referral_referee_trial_days: 7,
    referral_max_stacked_days: 180,
  });

  const [abuseEvents, setAbuseEvents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);

  // User Actions Modal state
  const [selectedUser, setSelectedUser] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const [modalError, setModalError] = useState('');
  const [previewNowMs, setPreviewNowMs] = useState(0);
  const [planMode, setPlanMode] = useState('set_timed');
  const [planDays, setPlanDays] = useState('30');
  const [planExactDate, setPlanExactDate] = useState('');
  const [planReason, setPlanReason] = useState('');
  const [suspendReason, setSuspendReason] = useState('');
  const [suspendUntil, setSuspendUntil] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [confirmSoftDelete, setConfirmSoftDelete] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  // Create Beta Code form state
  const [newCode, setNewCode] = useState('');
  const [newCodeDays, setNewCodeDays] = useState('30');
  const [newCodeMaxUses, setNewCodeMaxUses] = useState('');
  const [newCodeExpiresAt, setNewCodeExpiresAt] = useState('');
  const [newCodeNote, setNewCodeNote] = useState('');
  const [creatingCode, setCreatingCode] = useState(false);
  const [copiedCodeId, setCopiedCodeId] = useState('');

  // Pro request resolve inputs keyed by request id
  const [resolveDaysById, setResolveDaysById] = useState({});
  const [resolveNoteById, setResolveNoteById] = useState({});
  const [savingSettings, setSavingSettings] = useState(false);
  const [busyRowId, setBusyRowId] = useState('');

  const loadOverview = useCallback(async () => {
    if (!isAdmin) return;
    const overviewData = await apiRequest('/api/admin/overview');
    setOverview(overviewData);
  }, [isAdmin]);

  const loadUsers = useCallback(
    async ({ query = searchTerm, plan = planFilter, status = statusFilter } = {}) => {
      if (!isAdmin) return;
      setLoadingUsers(true);
      setError('');
      try {
        const params = new URLSearchParams({
          search: query.trim(),
          plan,
          status,
        });
        const usersData = await apiRequest(`/api/admin/users?${params.toString()}`);
        const loadedUsers = Array.isArray(usersData?.users) ? usersData.users : [];
        setUsers(loadedUsers);
        setSelectedUser((prev) => {
          if (!prev) return null;
          return loadedUsers.find((u) => u.id === prev.id) || null;
        });
      } catch (err) {
        setError(err.message || 'Failed to load users.');
        throw err;
      } finally {
        setLoadingUsers(false);
      }
    },
    [isAdmin, searchTerm, planFilter, statusFilter]
  );

  const loadGrowthTab = useCallback(
    async ({ reqStatus = requestFilter } = {}) => {
      if (!isAdmin) return;
      setLoading(true);
      setError('');
      try {
        const [codesData, requestsData] = await Promise.all([
          apiRequest('/api/admin/beta-codes'),
          apiRequest(`/api/admin/pro-requests?status=${encodeURIComponent(reqStatus)}`),
        ]);
        setBetaCodes(Array.isArray(codesData?.codes) ? codesData.codes : []);
        setProRequests(Array.isArray(requestsData?.requests) ? requestsData.requests : []);
      } catch (err) {
        setError(err.message || 'Failed to load codes and requests.');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [isAdmin, requestFilter]
  );

  const loadReferralsTab = useCallback(
    async ({ refStatus = referralFilter } = {}) => {
      if (!isAdmin) return;
      setLoading(true);
      setError('');
      try {
        const [referralsData, settingsData] = await Promise.all([
          apiRequest(`/api/admin/referrals?status=${encodeURIComponent(refStatus)}`),
          apiRequest('/api/admin/settings'),
        ]);
        setReferrals(Array.isArray(referralsData?.referrals) ? referralsData.referrals : []);
        if (settingsData?.settings) {
          setSettingsForm({
            referral_required_count: Number(settingsData.settings.referral_required_count ?? 3),
            referral_reward_days: Number(settingsData.settings.referral_reward_days ?? 30),
            referral_referee_trial_days: Number(
              settingsData.settings.referral_referee_trial_days ?? 7
            ),
            referral_max_stacked_days: Number(
              settingsData.settings.referral_max_stacked_days ?? 180
            ),
          });
        }
      } catch (err) {
        setError(err.message || 'Failed to load referrals and settings.');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [isAdmin, referralFilter]
  );

  const loadAuditTab = useCallback(
    async ({ logPage = auditPage } = {}) => {
      if (!isAdmin) return;
      setLoading(true);
      setError('');
      try {
        const logsData = await apiRequest(`/api/admin/audit-logs?page=${logPage}&limit=50`);
        setAuditLogs(Array.isArray(logsData?.logs) ? logsData.logs : []);
        setAuditTotal(Number(logsData?.total ?? 0));
      } catch (err) {
        setError(err.message || 'Failed to load audit logs.');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [isAdmin, auditPage]
  );

  const loadSystemTab = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const [overviewData, abuseData] = await Promise.all([
        apiRequest('/api/admin/overview'),
        apiRequest('/api/admin/abuse'),
      ]);
      setOverview(overviewData);
      setAbuseEvents(Array.isArray(abuseData?.events) ? abuseData.events : []);
    } catch (err) {
      setError(err.message || 'Failed to load system & abuse telemetry.');
      throw err;
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  async function handleRefresh() {
    if (!isAdmin || refreshing) return;
    setRefreshing(true);
    setError('');
    try {
      await loadOverview();
      if (activeTab === 'users') {
        await loadUsers();
      } else if (activeTab === 'growth') {
        await loadGrowthTab();
      } else if (activeTab === 'referrals') {
        await loadReferralsTab();
      } else if (activeTab === 'audit') {
        await loadAuditTab();
      } else if (activeTab === 'system') {
        await loadSystemTab();
      }
      setError('');
    } catch (err) {
      setError(err.message || 'Failed to refresh admin console.');
    } finally {
      setRefreshing(false);
    }
  }

  function handleTabSelect(nextTab) {
    setActiveTab(nextTab);
    if (nextTab === 'users') {
      loadUsers().catch(() => {});
    } else if (nextTab === 'growth') {
      loadGrowthTab().catch(() => {});
    } else if (nextTab === 'referrals') {
      loadReferralsTab().catch(() => {});
    } else if (nextTab === 'audit') {
      loadAuditTab().catch(() => {});
    } else if (nextTab === 'system') {
      loadSystemTab().catch(() => {});
    }
  }

  useEffect(() => {
    if (!isAdmin) return undefined;
    let active = true;

    Promise.all([
      apiRequest('/api/admin/overview'),
      apiRequest('/api/admin/users?search=&plan=all&status=all'),
    ])
      .then(([overviewData, usersData]) => {
        if (!active) return;
        setOverview(overviewData);
        setUsers(Array.isArray(usersData?.users) ? usersData.users : []);
        setError('');
      })
      .catch((err) => {
        if (active) setError(err.message || 'Failed to load admin telemetry.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAdmin]);

  function openUserActions(userRow) {
    const now = Date.now();
    setSelectedUser(userRow);
    setPreviewNowMs(now);
    const defaultMode =
      userRow.isPermanentPro || userRow.role === 'admin' ? 'permanent' : 'set_timed';
    setPlanMode(defaultMode);
    setPlanDays('30');
    setPlanExactDate(toLocalDateTimeInputValue(new Date(now + 30 * 86_400_000)));
    setPlanReason('');
    setSuspendReason(userRow.suspendedReason || '');
    setSuspendUntil('');
    setActionReason('');
    setConfirmSoftDelete(false);
    setDeleteConfirmText('');
    setModalError('');
  }

  function closeUserModal() {
    if (busyAction) return;
    setSelectedUser(null);
    setModalError('');
  }

  async function runUserModalAction(actionKey, fn, fallbackMessage) {
    if (!selectedUser || busyAction) return;
    setBusyAction(actionKey);
    setModalError('');
    setError('');
    setActionStatus('');
    try {
      const resData = await fn();
      const statusMsg =
        (resData && typeof resData.message === 'string' && resData.message) || fallbackMessage;
      setActionStatus(statusMsg);
      await Promise.all([loadOverview(), loadUsers()]);
      if (typeof onBillingChanged === 'function') {
        await onBillingChanged();
      }
      if (actionKey === 'hard_delete') {
        setSelectedUser(null);
      }
    } catch (err) {
      setModalError(err.message || 'Admin action failed.');
    } finally {
      setBusyAction('');
    }
  }

  async function handlePlanSubmit(e) {
    e.preventDefault();
    if (!selectedUser) return;
    setPreviewNowMs(Date.now());

    const body = {
      mode: planMode,
      reason: planReason.trim(),
    };
    if (planMode === 'set_timed' || planMode === 'extend_timed') {
      body.days = Number(planDays || 0);
    } else if (planMode === 'exact_date') {
      if (!planExactDate) {
        setModalError('Please choose an expiration date and time.');
        return;
      }
      const parsed = new Date(planExactDate);
      if (Number.isNaN(parsed.getTime())) {
        setModalError('Invalid expiration date format.');
        return;
      }
      body.expiresAt = parsed.toISOString();
    }

    await runUserModalAction(
      'plan',
      () =>
        apiRequest(`/api/admin/users/${selectedUser.id}/plan`, {
          method: 'POST',
          body,
        }),
      `Updated plan for ${selectedUser.email}.`
    );
  }

  async function handleSuspendSubmit(e) {
    e.preventDefault();
    if (!selectedUser) return;
    const untilIso = suspendUntil ? new Date(suspendUntil).toISOString() : null;
    await runUserModalAction(
      'suspend',
      () =>
        apiRequest(`/api/admin/users/${selectedUser.id}/suspend`, {
          method: 'POST',
          body: {
            reason: suspendReason.trim(),
            suspended_until: untilIso,
          },
        }),
      `Suspended ${selectedUser.email} and revoked active sessions.`
    );
  }

  async function handleCreateBetaCode(e) {
    e.preventDefault();
    if (creatingCode) return;
    setCreatingCode(true);
    setError('');
    setActionStatus('');
    try {
      const expiresIso = newCodeExpiresAt ? new Date(newCodeExpiresAt).toISOString() : null;
      await apiRequest('/api/admin/beta-codes', {
        method: 'POST',
        body: {
          code: newCode.trim().toUpperCase(),
          duration_days: Number(newCodeDays || 30),
          max_uses: newCodeMaxUses ? Number(newCodeMaxUses) : null,
          expires_at: expiresIso,
          note: newCodeNote.trim() || undefined,
        },
      });
      setActionStatus(`Created invite code ${newCode.trim().toUpperCase()}.`);
      setNewCode('');
      setNewCodeDays('30');
      setNewCodeMaxUses('');
      setNewCodeExpiresAt('');
      setNewCodeNote('');
      await Promise.all([loadOverview(), loadGrowthTab()]);
    } catch (err) {
      setError(err.message || 'Failed to create beta code.');
    } finally {
      setCreatingCode(false);
    }
  }

  async function handleToggleBetaCode(codeRow) {
    if (busyRowId) return;
    setBusyRowId(codeRow.id);
    setError('');
    try {
      await apiRequest(`/api/admin/beta-codes/${codeRow.id}`, {
        method: 'PATCH',
        body: { is_active: !codeRow.is_active },
      });
      setActionStatus(
        `${codeRow.code} marked ${!codeRow.is_active ? 'active' : 'inactive'}.`
      );
      await Promise.all([loadOverview(), loadGrowthTab()]);
    } catch (err) {
      setError(err.message || 'Failed to update beta code.');
    } finally {
      setBusyRowId('');
    }
  }

  async function handleResolveProRequest(reqRow, decision) {
    if (busyRowId) return;
    setBusyRowId(reqRow.id);
    setError('');
    setActionStatus('');
    try {
      const days = Number(resolveDaysById[reqRow.id] || 30);
      const adminNote = (resolveNoteById[reqRow.id] || '').trim();
      await apiRequest(`/api/admin/pro-requests/${reqRow.id}/resolve`, {
        method: 'POST',
        body: {
          decision,
          days,
          admin_note: adminNote || undefined,
        },
      });
      setActionStatus(
        decision === 'approved'
          ? `Approved ${reqRow.email} for ${days}d Pro.`
          : `Rejected Pro request from ${reqRow.email}.`
      );
      await Promise.all([loadOverview(), loadGrowthTab()]);
    } catch (err) {
      setError(err.message || 'Failed to resolve Pro access request.');
    } finally {
      setBusyRowId('');
    }
  }

  async function handleReferralAction(refRow, action) {
    if (busyRowId) return;
    setBusyRowId(refRow.id);
    setError('');
    setActionStatus('');
    try {
      await apiRequest(`/api/admin/referrals/${refRow.id}/${action}`, {
        method: 'POST',
        body: { reason: action === 'approve' ? 'Approved via Admin Console' : 'Revoked via Admin Console' },
      });
      setActionStatus(
        action === 'approve'
          ? `Approved referral for ${refRow.referee_email}.`
          : `Revoked referral for ${refRow.referee_email}.`
      );
      await Promise.all([loadOverview(), loadReferralsTab()]);
    } catch (err) {
      setError(err.message || 'Failed to update referral.');
    } finally {
      setBusyRowId('');
    }
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    if (savingSettings) return;
    setSavingSettings(true);
    setError('');
    setActionStatus('');
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PATCH',
        body: {
          referral_required_count: Number(settingsForm.referral_required_count),
          referral_reward_days: Number(settingsForm.referral_reward_days),
          referral_referee_trial_days: Number(settingsForm.referral_referee_trial_days),
          referral_max_stacked_days: Number(settingsForm.referral_max_stacked_days),
        },
      });
      setActionStatus('Saved live referral program thresholds.');
      await loadReferralsTab();
    } catch (err) {
      setError(err.message || 'Failed to save referral settings.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleCopyCode(codeRow) {
    try {
      await navigator.clipboard.writeText(codeRow.code);
      setCopiedCodeId(codeRow.id);
      setTimeout(() => setCopiedCodeId(''), 1600);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  }

  function handleSearchSubmit(e) {
    e.preventDefault();
    loadUsers({ query: searchTerm, plan: planFilter, status: statusFilter }).catch(() => {});
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
        <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Terminal className="w-4 h-4" />
              </div>
              <span className="font-bold text-base tracking-tight">
                Ship<span className="text-emerald-400">Check</span>
              </span>
            </div>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Workspace
            </button>
          </div>
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-6 text-center space-y-3">
            <Lock className="w-8 h-8 text-amber-400 mx-auto" />
            <h1 className="text-lg font-semibold text-zinc-100">Admin Access Required</h1>
            <p className="text-xs text-zinc-400">
              This console is restricted to accounts with <code className="text-zinc-200">role = admin</code>.
            </p>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  const totalAuditPages = Math.max(1, Math.ceil(auditTotal / 50));
  const isAnyModalBusy = Boolean(busyAction);
  const isSelfSelected = Boolean(
    selectedUser &&
      ((billing?.userId && selectedUser.id === billing.userId) ||
        (billing?.email &&
          selectedUser.email &&
          selectedUser.email.toLowerCase() === billing.email.toLowerCase()))
  );
  const planPreview = selectedUser
    ? computePlanPreview(selectedUser, {
        mode: planMode,
        days: planDays,
        exactDateStr: planExactDate,
        nowMs: previewNowMs,
      })
    : null;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 truncate">
              <span className="font-bold text-base tracking-tight">
                Ship<span className="text-emerald-400">Check</span>
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                ADMIN CONSOLE
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing || loading || loadingUsers}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing || loading || loadingUsers ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">
                {refreshing ? 'Refreshing...' : 'Refresh'}
              </span>
            </button>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Workspace</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* KPI Summary */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Users</div>
            <div className="mt-1 text-xl font-bold text-zinc-100">{overview?.users?.total ?? '—'}</div>
            <div className="text-[11px] text-zinc-400">
              {overview?.users?.suspended ?? 0} suspended
            </div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Pro Accounts</div>
            <div className="mt-1 text-xl font-bold text-emerald-400">{overview?.users?.pro ?? '—'}</div>
            <div className="text-[11px] text-zinc-400">
              {overview?.users?.free ?? 0} free
              {overview?.users?.proSuspended
                ? ` · ${overview.users.proSuspended} suspended Pro`
                : ''}
            </div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Pro Requests</div>
            <div className="mt-1 text-xl font-bold text-amber-300">
              {overview?.growth?.pendingProRequests ?? 0}
            </div>
            <div className="text-[11px] text-zinc-400">pending review</div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Active Codes</div>
            <div className="mt-1 text-xl font-bold text-sky-300">
              {overview?.growth?.activeBetaCodes ?? 0}
            </div>
            <div className="text-[11px] text-zinc-400">beta invite codes</div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Flagged Refs</div>
            <div className="mt-1 text-xl font-bold text-rose-300">
              {overview?.growth?.flaggedReferrals ?? 0}
            </div>
            <div className="text-[11px] text-zinc-400">need review</div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 uppercase tracking-wider">Scans (Month)</div>
            <div className="mt-1 text-xl font-bold text-zinc-100">
              {overview?.monthlyUsage?.scans ?? 0}
            </div>
            <div className="text-[11px] text-zinc-400">
              {overview?.monthlyUsage?.apkScans ?? 0} APK · {overview?.monthlyUsage?.loadTests ?? 0} load
            </div>
          </div>
        </section>

        {error && (
          <div className="bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs px-4 py-3 rounded-xl flex items-center justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} className="text-rose-300 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {actionStatus && (
          <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs px-4 py-3 rounded-xl flex items-center justify-between gap-3">
            <span>{actionStatus}</span>
            <button type="button" onClick={() => setActionStatus('')} className="text-emerald-300 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Sub-Navigation Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-zinc-800">
          {ADMIN_TABS.map(({ key, label, Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleTabSelect(key)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-t-lg text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer border-b-2 transition ${
                  active
                    ? 'border-emerald-400 text-emerald-300 bg-zinc-900'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: USERS */}
        {activeTab === 'users' && (
          <section className="space-y-4">
            <form
              onSubmit={handleSearchSubmit}
              className="flex flex-wrap items-center gap-2 bg-zinc-900 border border-zinc-800 rounded-xl p-3"
            >
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search email, name, or ref code..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <select
                value={planFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setPlanFilter(next);
                  loadUsers({ plan: next }).catch(() => {});
                }}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
              >
                <option value="all">All Plans</option>
                <option value="pro">Pro</option>
                <option value="free">Free</option>
                <option value="admin">Admins</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setStatusFilter(next);
                  loadUsers({ status: next }).catch(() => {});
                }}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="deleted">Soft-Deleted</option>
              </select>
              <button
                type="submit"
                disabled={loadingUsers}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {loadingUsers && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {loadingUsers ? 'Filtering...' : 'Filter'}
              </button>
            </form>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400 bg-zinc-950/60">
                      <th className="py-3 px-4 font-medium">User</th>
                      <th className="py-3 px-4 font-medium">Auth & Status</th>
                      <th className="py-3 px-4 font-medium">Plan & Expiry</th>
                      <th className="py-3 px-4 font-medium">Usage & Activity</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {loadingUsers && users.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-zinc-500">
                          Loading users...
                        </td>
                      </tr>
                    ) : users.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-zinc-500">
                          {loading ? 'Loading users...' : 'No matching users found.'}
                        </td>
                      </tr>
                    ) : (
                      users.map((u) => (
                        <tr key={u.id} className="hover:bg-zinc-800/30">
                          <td className="py-3 px-4 align-top">
                            <div className="font-medium text-zinc-100 flex items-center gap-1.5">
                              <span>{u.fullName || 'Unnamed User'}</span>
                              {u.role === 'admin' && (
                                <span className="px-1.5 py-0.5 text-[10px] rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">
                                  ADMIN
                                </span>
                              )}
                            </div>
                            <div className="text-zinc-400 font-mono text-[11px]">{u.email}</div>
                            {u.referralCode && (
                              <div className="text-[10px] text-zinc-500 font-mono mt-0.5">
                                Ref: {u.referralCode}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 align-top space-y-1">
                            <span className="inline-block px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px] uppercase">
                              {u.authProvider || 'local'}
                            </span>
                            <div>
                              {u.deletedAt ? (
                                <span className="inline-block px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 text-[10px]">
                                  Deleted
                                </span>
                              ) : u.isSuspended ? (
                                <span className="inline-block px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px]">
                                  Suspended
                                </span>
                              ) : (
                                <span className="inline-block px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px]">
                                  Active
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 align-top">
                            {u.deletedAt ? (
                              <span className="inline-block px-2 py-0.5 rounded bg-zinc-800/80 text-zinc-500 border border-zinc-700/60 text-[10px]">
                                {u.plan === 'pro' || u.effectivePlan === 'pro'
                                  ? 'Inactive (was Pro)'
                                  : '—'}
                              </span>
                            ) : u.effectivePlan === 'pro' ? (
                              <div className="space-y-0.5">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">
                                  <Sparkles className="w-3 h-3" />
                                  PRO {u.isPermanentPro || u.role === 'admin' ? '(Permanent)' : '(Timed)'}
                                </span>
                                <div className="text-[11px] text-zinc-400">
                                  {u.role === 'admin' || u.isPermanentPro
                                    ? 'No expiry'
                                    : `Expires ${formatShortDate(u.proExpiresAt)}`}
                                </div>
                              </div>
                            ) : (
                              <span className="inline-block px-2 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[10px]">
                                FREE
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 align-top text-[11px] text-zinc-400">
                            <div>
                              {u.scanCount} {pluralize(u.scanCount, 'scan')} · {u.projectCount}{' '}
                              {pluralize(u.projectCount, 'project')}
                            </div>
                            <div className="text-zinc-500">
                              Month: {u.usage?.scans_used ?? 0}{' '}
                              {pluralize(u.usage?.scans_used ?? 0, 'scan')},{' '}
                              {u.usage?.load_tests_used ?? 0} load
                            </div>
                            <div className="text-zinc-500">Last: {formatDate(u.lastActivityAt)}</div>
                          </td>
                          <td className="py-3 px-4 align-top text-right">
                            <button
                              type="button"
                              onClick={() => openUserActions(u)}
                              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer"
                            >
                              Actions
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {/* TAB 2: CODES & PRO REQUESTS */}
        {activeTab === 'growth' && (
          <section className="space-y-6">
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">Create Beta Invite Code</h2>
                <p className="text-xs text-zinc-400">
                  Codes grant timed Pro access atomically when redeemed in user Settings.
                </p>
              </div>
              <form onSubmit={handleCreateBetaCode} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
                  <label className="space-y-1 block">
                    <span className="text-zinc-400 font-medium block">Code</span>
                    <input
                      type="text"
                      required
                      value={newCode}
                      onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                      placeholder="BETA-LAUNCH-30"
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 uppercase"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-zinc-400 font-medium block">Duration (days)</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      required
                      value={newCodeDays}
                      onChange={(e) => setNewCodeDays(e.target.value)}
                      placeholder="30"
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-zinc-400 font-medium block">Max uses</span>
                    <input
                      type="number"
                      min={1}
                      value={newCodeMaxUses}
                      onChange={(e) => setNewCodeMaxUses(e.target.value)}
                      placeholder="Blank = unlimited"
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-zinc-400 font-medium block">Expires (optional)</span>
                    <input
                      type="datetime-local"
                      value={newCodeExpiresAt}
                      onChange={(e) => setNewCodeExpiresAt(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="space-y-1 block sm:col-span-2 lg:col-span-1">
                    <span className="text-zinc-400 font-medium block">Note</span>
                    <input
                      type="text"
                      value={newCodeNote}
                      onChange={(e) => setNewCodeNote(e.target.value)}
                      placeholder="e.g. Recruiter batch"
                      className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100"
                    />
                  </label>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={creatingCode}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {creatingCode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {creatingCode ? 'Creating...' : 'Create Code'}
                  </button>
                </div>
              </form>

              <div className="overflow-x-auto border border-zinc-800 rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-950/60 text-zinc-400">
                      <th className="py-2.5 px-3">Code</th>
                      <th className="py-2.5 px-3">Duration</th>
                      <th className="py-2.5 px-3">Uses</th>
                      <th className="py-2.5 px-3">Expires</th>
                      <th className="py-2.5 px-3">Note</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {betaCodes.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-zinc-500">
                          No beta invite codes created yet.
                        </td>
                      </tr>
                    ) : (
                      betaCodes.map((c) => (
                        <tr key={c.id} className="hover:bg-zinc-800/30">
                          <td className="py-2.5 px-3 font-mono font-semibold text-zinc-100">
                            {c.code}
                          </td>
                          <td className="py-2.5 px-3 text-emerald-300">{c.duration_days}d Pro</td>
                          <td className="py-2.5 px-3 text-zinc-300">
                            {c.used_count} / {c.max_uses ?? '∞'}
                          </td>
                          <td className="py-2.5 px-3 text-zinc-400">
                            {c.expires_at ? formatDate(c.expires_at) : 'No expiry'}
                          </td>
                          <td className="py-2.5 px-3 text-zinc-400 max-w-xs truncate">
                            {c.note || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopyCode(c)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px] cursor-pointer"
                                title="Copy invite code"
                              >
                                {copiedCodeId === c.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span className="text-emerald-300">Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>Copy</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busyRowId === c.id}
                                onClick={() => handleToggleBetaCode(c)}
                                className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                                  c.is_active
                                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25'
                                    : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
                                }`}
                              >
                                {c.is_active ? 'Active' : 'Inactive'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Pro Access Requests */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Pro Access Requests</h2>
                  <p className="text-xs text-zinc-400">
                    Review recruiter, open-source, beta-tester, and commercial Pro requests.
                  </p>
                </div>
                <select
                  value={requestFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRequestFilter(next);
                    loadGrowthTab({ reqStatus: next }).catch(() => {});
                  }}
                  className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                >
                  <option value="all">All Requests</option>
                  <option value="pending">Pending</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>

              <div className="space-y-2.5">
                {proRequests.length === 0 ? (
                  <div className="py-8 text-center text-xs text-zinc-500 border border-zinc-800 rounded-lg">
                    No Pro access requests in this filter.
                  </div>
                ) : (
                  proRequests.map((reqRow) => (
                    <div
                      key={reqRow.id}
                      className="border border-zinc-800 rounded-lg p-3.5 bg-zinc-950/50 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-zinc-100">
                            {reqRow.user_name || reqRow.email}
                          </span>
                          <span className="font-mono text-[11px] text-zinc-400">{reqRow.email}</span>
                          <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 text-[10px]">
                            {formatProReasonCategory(reqRow.reason_category)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                              reqRow.status === 'pending'
                                ? 'bg-amber-500/20 text-amber-300'
                                : reqRow.status === 'approved'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {reqRow.status}
                          </span>
                        </div>
                        {reqRow.message && (
                          <p className="text-xs text-zinc-300">{reqRow.message}</p>
                        )}
                        <div className="text-[11px] text-zinc-500">
                          Submitted {formatDate(reqRow.created_at)}
                          {reqRow.admin_note ? ` · Note: ${reqRow.admin_note}` : ''}
                        </div>
                      </div>

                      {reqRow.status === 'pending' && (
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400">
                            <span>Days</span>
                            <input
                              type="number"
                              min={1}
                              max={365}
                              value={resolveDaysById[reqRow.id] ?? '30'}
                              onChange={(e) =>
                                setResolveDaysById((prev) => ({ ...prev, [reqRow.id]: e.target.value }))
                              }
                              className="w-16 px-2.5 py-1.5 rounded bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                              title="Days to grant"
                            />
                          </label>
                          <input
                            type="text"
                            value={resolveNoteById[reqRow.id] ?? ''}
                            onChange={(e) =>
                              setResolveNoteById((prev) => ({ ...prev, [reqRow.id]: e.target.value }))
                            }
                            placeholder="Optional note"
                            className="w-40 px-2.5 py-1.5 rounded bg-zinc-900 border border-zinc-700 text-xs text-zinc-100"
                          />
                          <button
                            type="button"
                            disabled={busyRowId === reqRow.id}
                            onClick={() => handleResolveProRequest(reqRow, 'approved')}
                            className="px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busyRowId === reqRow.id}
                            onClick={() => handleResolveProRequest(reqRow, 'rejected')}
                            className="px-3 py-1.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30 text-xs font-medium cursor-pointer disabled:opacity-60"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        )}

        {/* TAB 3: REFERRALS & KNOBS */}
        {activeTab === 'referrals' && (
          <section className="space-y-6">
            <form
              onSubmit={handleSaveSettings}
              className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-emerald-400" />
                  <h2 className="text-sm font-semibold text-zinc-100">
                    Referral Program Thresholds (Live)
                  </h2>
                </div>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-zinc-400 block">Qualified Referrals Needed (N)</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={settingsForm.referral_required_count}
                    onChange={(e) =>
                      setSettingsForm((s) => ({ ...s, referral_required_count: e.target.value }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-zinc-400 block">Referrer Reward (Days)</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={settingsForm.referral_reward_days}
                    onChange={(e) =>
                      setSettingsForm((s) => ({ ...s, referral_reward_days: e.target.value }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-zinc-400 block">Friend Signup Trial (Days)</span>
                  <input
                    type="number"
                    min={0}
                    max={90}
                    value={settingsForm.referral_referee_trial_days}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        referral_referee_trial_days: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-zinc-400 block">Max Stacked Pro (Days)</span>
                  <input
                    type="number"
                    min={7}
                    max={730}
                    value={settingsForm.referral_max_stacked_days}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        referral_max_stacked_days: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </label>
              </div>
            </form>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Referrals & Abuse Review</h2>
                  <p className="text-xs text-zinc-400">
                    Clustered IPs are flagged for review without auto-banning shared campus networks.
                  </p>
                </div>
                <select
                  value={referralFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setReferralFilter(next);
                    loadReferralsTab({ refStatus: next }).catch(() => {});
                  }}
                  className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                >
                  <option value="all">All Statuses</option>
                  <option value="flagged">Flagged</option>
                  <option value="pending">Pending</option>
                  <option value="qualified">Qualified</option>
                  <option value="revoked">Revoked</option>
                </select>
              </div>

              <div className="overflow-x-auto border border-zinc-800 rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-950/60 text-zinc-400">
                      <th className="py-2.5 px-3">Referrer</th>
                      <th className="py-2.5 px-3">Referee</th>
                      <th className="py-2.5 px-3">Status & Flags</th>
                      <th className="py-2.5 px-3">Cluster Tag</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {referrals.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-zinc-500">
                          No referral records matching this filter.
                        </td>
                      </tr>
                    ) : (
                      referrals.map((r) => (
                        <tr key={r.id} className="hover:bg-zinc-800/30">
                          <td className="py-2.5 px-3">
                            <div className="text-zinc-100">{r.referrer_email || r.referrer_id}</div>
                            <div className="text-[10px] font-mono text-zinc-500">
                              Code: {r.referral_code_used}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="text-zinc-200">{r.referee_email || r.referee_id}</div>
                            <div className="text-[10px] text-zinc-500">
                              Joined {formatDate(r.created_at)}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 space-y-1">
                            <span
                              className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${
                                r.status === 'qualified'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : r.status === 'flagged'
                                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                    : r.status === 'revoked'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-zinc-800 text-zinc-300'
                              }`}
                            >
                              {r.status}
                              {r.rewarded_at ? ' · rewarded' : ''}
                            </span>
                            {r.flag_reason && (
                              <div className="text-[10px] text-amber-300 font-mono">
                                {r.flag_reason}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-zinc-400">
                            {r.ip_cluster_tag ? (
                              <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                hash:{r.ip_cluster_tag}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right space-x-1.5">
                            {r.status !== 'revoked' && (
                              <>
                                {(r.status === 'flagged' || r.status === 'pending') && (
                                  <button
                                    type="button"
                                    disabled={busyRowId === r.id}
                                    onClick={() => handleReferralAction(r, 'approve')}
                                    className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/30 text-[11px] cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busyRowId === r.id}
                                  onClick={() => handleReferralAction(r, 'revoke')}
                                  className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/30 text-[11px] cursor-pointer"
                                >
                                  Revoke
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}

        {/* TAB 4: AUDIT LOG */}
        {activeTab === 'audit' && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">Immutable Admin Audit Log</h2>
                <p className="text-xs text-zinc-400">
                  Append-only operational trail ({auditTotal} total entries).
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  disabled={auditPage <= 1}
                  onClick={() => {
                    const nextPage = Math.max(1, auditPage - 1);
                    setAuditPage(nextPage);
                    loadAuditTab({ logPage: nextPage }).catch(() => {});
                  }}
                  className="px-3 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="text-zinc-400">
                  Page {auditPage} / {totalAuditPages}
                </span>
                <button
                  type="button"
                  disabled={auditPage >= totalAuditPages}
                  onClick={() => {
                    const nextPage = auditPage + 1;
                    setAuditPage(nextPage);
                    loadAuditTab({ logPage: nextPage }).catch(() => {});
                  }}
                  className="px-3 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-zinc-800 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 bg-zinc-950/60 text-zinc-400">
                    <th className="py-2.5 px-3">Timestamp</th>
                    <th className="py-2.5 px-3">Actor</th>
                    <th className="py-2.5 px-3">Action</th>
                    <th className="py-2.5 px-3">Target</th>
                    <th className="py-2.5 px-3">Reason & Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-zinc-500">
                        No audit events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-zinc-800/30">
                        <td className="py-2.5 px-3 text-zinc-400 whitespace-nowrap">
                          {formatDate(log.created_at)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-zinc-300">
                          {log.admin_email || 'system'}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="px-2 py-0.5 rounded bg-zinc-800 text-emerald-300 font-mono text-[11px]">
                            {log.action}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-zinc-300">
                          {log.target_email ||
                            (log.action === 'user_permanently_deleted'
                              ? 'PII scrubbed'
                              : log.metadata?.deletedEmail || '—')}
                        </td>
                        <td className="py-2.5 px-3 text-zinc-300 max-w-md space-y-1">
                          {log.reason && <div className="text-zinc-100">{log.reason}</div>}
                          {(() => {
                            const summary = summarizeAuditMetadata(log);
                            return summary ? (
                              <div className="text-[11px] text-emerald-300/90 font-medium">
                                {summary}
                              </div>
                            ) : null;
                          })()}
                          {log.metadata && Object.keys(log.metadata).length > 0 && (
                            <details className="text-[10px] text-zinc-500">
                              <summary className="cursor-pointer hover:text-zinc-300 select-none inline-block">
                                Raw metadata
                              </summary>
                              <div className="mt-1 font-mono text-zinc-400 break-all bg-zinc-950/70 border border-zinc-800/80 rounded p-1.5">
                                {JSON.stringify(log.metadata)}
                              </div>
                            </details>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 5: SYSTEM & ABUSE */}
        {activeTab === 'system' && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
                <div className="text-zinc-500 uppercase text-[11px]">Process Uptime</div>
                <div className="text-lg font-bold text-zinc-100">
                  {formatUptime(overview?.system?.uptimeSeconds)}
                </div>
                <div className="text-zinc-400">Node {overview?.system?.nodeVersion || '—'}</div>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
                <div className="text-zinc-500 uppercase text-[11px]">Memory Footprint</div>
                <div className="text-lg font-bold text-zinc-100">
                  {overview?.system?.rssMb ?? '—'} MB RSS
                </div>
                <div className="text-zinc-400">Heap: {overview?.system?.heapUsedMb ?? '—'} MB</div>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
                <div className="text-zinc-500 uppercase text-[11px]">Abuse Events</div>
                <div className="text-lg font-bold text-amber-300">
                  {overview?.abuse?.last24h ?? 0} (24h)
                </div>
                <div className="text-zinc-400">{overview?.abuse?.total ?? 0} total recorded</div>
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-800 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-400" />
                <h3 className="text-xs font-semibold text-zinc-200">
                  Recent Abuse / SSRF / Rate-Limit Events
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 bg-zinc-950/60 text-zinc-400">
                      <th className="py-2.5 px-3">Time</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-3">User / IP</th>
                      <th className="py-2.5 px-3">Target</th>
                      <th className="py-2.5 px-3">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {abuseEvents.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-zinc-500">
                          No abuse events logged.
                        </td>
                      </tr>
                    ) : (
                      abuseEvents.map((ev) => (
                        <tr key={ev.id} className="hover:bg-zinc-800/30">
                          <td className="py-2.5 px-3 text-zinc-400 whitespace-nowrap">
                            {formatDate(ev.created_at)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-amber-300">{ev.category}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-zinc-300">
                            {ev.user_email || ev.ip || 'anonymous'}
                          </td>
                          <td className="py-2.5 px-3 text-zinc-400 max-w-xs truncate">{ev.target}</td>
                          <td className="py-2.5 px-3 text-zinc-400 max-w-sm truncate">{ev.detail}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* USER ACTIONS MODAL */}
      {selectedUser && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeUserModal();
          }}
        >
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-5 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
              <div>
                <h2 className="text-base font-semibold text-zinc-100">
                  Manage {selectedUser.fullName || selectedUser.email}
                </h2>
                <p className="text-xs font-mono text-zinc-400">
                  {selectedUser.email} · {selectedUser.authProvider} · token_v{selectedUser.tokenVersion}
                </p>
              </div>
              <button
                type="button"
                disabled={isAnyModalBusy}
                onClick={closeUserModal}
                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isSelfSelected && (
              <div className="bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs px-3.5 py-2.5 rounded-xl flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>
                  This is your active admin account — destructive self-actions are disabled.
                </span>
              </div>
            )}

            {modalError && (
              <div className="bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs px-3.5 py-2.5 rounded-xl flex items-center justify-between gap-2">
                <span>{modalError}</span>
                <button
                  type="button"
                  onClick={() => setModalError('')}
                  className="text-rose-300 hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* 1. Plan Control */}
            <form onSubmit={handlePlanSubmit} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                Manage Pro Entitlement
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <select
                  value={planMode}
                  disabled={isAnyModalBusy}
                  onChange={(e) => {
                    const nextMode = e.target.value;
                    setPlanMode(nextMode);
                    setPreviewNowMs(Date.now());
                    setModalError('');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50"
                >
                  <option value="set_timed">Set Timed Pro (Days from Today)</option>
                  <option value="extend_timed">Extend Timed Pro (+Days)</option>
                  <option value="exact_date">Set Exact Expiry Date</option>
                  <option value="permanent">Grant Permanent Pro</option>
                  <option value="free" disabled={isSelfSelected}>
                    Revert to Free{isSelfSelected ? ' (Disabled for self)' : ''}
                  </option>
                </select>
                {(planMode === 'set_timed' || planMode === 'extend_timed') && (
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    required
                    disabled={isAnyModalBusy}
                    value={planDays}
                    onChange={(e) => {
                      setPlanDays(e.target.value);
                      setPreviewNowMs(Date.now());
                    }}
                    placeholder="Days (1–3650)"
                    className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50"
                  />
                )}
                {planMode === 'exact_date' && (
                  <input
                    type="datetime-local"
                    required
                    disabled={isAnyModalBusy}
                    value={planExactDate}
                    onChange={(e) => {
                      setPlanExactDate(e.target.value);
                      setPreviewNowMs(Date.now());
                    }}
                    className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50"
                  />
                )}
                <input
                  type="text"
                  required
                  disabled={isAnyModalBusy}
                  value={planReason}
                  onChange={(e) => setPlanReason(e.target.value)}
                  placeholder="Reason (required for audit log)"
                  className={`px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50 ${
                    planMode === 'permanent' || planMode === 'free' ? '' : 'sm:col-span-2'
                  }`}
                />
              </div>

              {planPreview && (
                <div
                  className={`text-[11px] px-3 py-2 rounded-lg border ${
                    planPreview.invalid
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                      : 'bg-zinc-900/90 border-zinc-800 text-zinc-300'
                  }`}
                >
                  <span className="text-zinc-400">Preview: </span>
                  <span className="font-medium text-zinc-200">Current: {planPreview.currentLabel}</span>
                  <span className="mx-1.5 text-zinc-500">→</span>
                  <span
                    className={`font-semibold ${
                      planPreview.invalid
                        ? 'text-rose-300'
                        : planMode === 'free'
                          ? 'text-amber-300'
                          : 'text-emerald-300'
                    }`}
                  >
                    New: {planPreview.newLabel}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={
                  isAnyModalBusy ||
                  Boolean(planPreview?.invalid) ||
                  (isSelfSelected && planMode === 'free')
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busyAction === 'plan' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {busyAction === 'plan' ? 'Applying...' : 'Apply Plan Change'}
              </button>
            </form>

            {/* 2. Suspend / Reactivate */}
            <form onSubmit={handleSuspendSubmit} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Ban className="w-3.5 h-3.5 text-amber-400" />
                Account Access & Suspension
              </div>
              {selectedUser.isSuspended ? (
                <div className="space-y-2">
                  <div className="text-xs text-amber-300">
                    Currently suspended: {selectedUser.suspendedReason || 'No reason provided'}
                    {selectedUser.suspendedUntil ? ` (until ${formatDate(selectedUser.suspendedUntil)})` : ' (Indefinite)'}
                  </div>
                  <button
                    type="button"
                    disabled={isAnyModalBusy}
                    onClick={() =>
                      runUserModalAction(
                        'reactivate',
                        () =>
                          apiRequest(`/api/admin/users/${selectedUser.id}/reactivate`, {
                            method: 'POST',
                            body: { reason: actionReason.trim() || 'Suspension lifted' },
                          }),
                        `Reactivated ${selectedUser.email}.`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 border border-emerald-500/30 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {busyAction === 'reactivate' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {busyAction === 'reactivate' ? 'Reactivating...' : 'Reactivate Account'}
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <input
                      type="text"
                      required
                      disabled={isAnyModalBusy || isSelfSelected}
                      value={suspendReason}
                      onChange={(e) => setSuspendReason(e.target.value)}
                      placeholder="Suspension reason (required)"
                      className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50"
                    />
                    <input
                      type="datetime-local"
                      disabled={isAnyModalBusy || isSelfSelected}
                      value={suspendUntil}
                      onChange={(e) => setSuspendUntil(e.target.value)}
                      title="Optional suspension end date"
                      className="px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 disabled:opacity-50"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isAnyModalBusy || isSelfSelected}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/30 text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {busyAction === 'suspend' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Ban className="w-3.5 h-3.5" />
                    )}
                    {busyAction === 'suspend' ? 'Suspending...' : 'Suspend Account & Revoke Sessions'}
                  </button>
                </div>
              )}
            </form>

            {/* 3. Sessions, API Keys, Quota, Password Reset */}
            <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-3">
              <div className="text-xs font-semibold text-zinc-200">
                Security & Support Controls
              </div>
              <input
                type="text"
                disabled={isAnyModalBusy}
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder="Optional audit note for quick actions..."
                className="w-full px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 disabled:opacity-50"
              />
              <div className="flex flex-wrap gap-2 text-xs">
                <button
                  type="button"
                  disabled={isAnyModalBusy}
                  onClick={() =>
                    runUserModalAction(
                      'revoke_sessions',
                      () =>
                        apiRequest(`/api/admin/users/${selectedUser.id}/revoke-sessions`, {
                          method: 'POST',
                          body: { reason: actionReason.trim() || undefined },
                        }),
                      `Revoked all active sessions for ${selectedUser.email}.`
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busyAction === 'revoke_sessions' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogOut className="w-3.5 h-3.5" />
                  )}
                  {busyAction === 'revoke_sessions' ? 'Revoking...' : 'Revoke Sessions'}
                </button>
                <button
                  type="button"
                  disabled={isAnyModalBusy}
                  onClick={() =>
                    runUserModalAction(
                      'revoke_keys',
                      () =>
                        apiRequest(`/api/admin/users/${selectedUser.id}/revoke-api-keys`, {
                          method: 'POST',
                          body: { reason: actionReason.trim() || undefined },
                        }),
                      `Revoked active API keys for ${selectedUser.email}.`
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busyAction === 'revoke_keys' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  {busyAction === 'revoke_keys' ? 'Revoking...' : 'Revoke API Keys'}
                </button>
                <button
                  type="button"
                  disabled={isAnyModalBusy}
                  onClick={() =>
                    runUserModalAction(
                      'reset_quota',
                      () =>
                        apiRequest(`/api/admin/users/${selectedUser.id}/reset-quota`, {
                          method: 'POST',
                        }),
                      `Reset monthly usage quota for ${selectedUser.email}.`
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {busyAction === 'reset_quota' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  {busyAction === 'reset_quota' ? 'Resetting...' : 'Reset Quota'}
                </button>
                <button
                  type="button"
                  disabled={isAnyModalBusy || !selectedUser.hasPassword}
                  title={
                    selectedUser.hasPassword
                      ? 'Send Brevo password reset email'
                      : 'Google-only account has no local password'
                  }
                  onClick={() =>
                    runUserModalAction(
                      'password_reset',
                      () =>
                        apiRequest(`/api/admin/users/${selectedUser.id}/send-password-reset`, {
                          method: 'POST',
                        }),
                      `Sent password reset email to ${selectedUser.email}.`
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {busyAction === 'password_reset' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Mail className="w-3.5 h-3.5" />
                  )}
                  {busyAction === 'password_reset'
                    ? 'Sending...'
                    : selectedUser.hasPassword
                      ? 'Send Password Reset'
                      : 'Google-Only (No Password)'}
                </button>
              </div>
            </div>

            {/* 4. Soft Delete (Reversible) vs Permanent Delete (Danger Zone) */}
            <div className="space-y-3">
              {!selectedUser.deletedAt && (
                <div className="bg-amber-950/15 border border-amber-500/30 rounded-xl p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-amber-200">
                        Soft Delete (Reversible)
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        Marks the account as deleted, preserves audit/scan history row, and revokes active sessions and API keys. No confirmation phrase required.
                      </p>
                    </div>
                    {!confirmSoftDelete ? (
                      <button
                        type="button"
                        disabled={isAnyModalBusy || isSelfSelected}
                        onClick={() => setConfirmSoftDelete(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 border border-amber-500/40 text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Soft Delete Account
                      </button>
                    ) : (
                      <div className="flex items-center gap-2 text-xs shrink-0">
                        <button
                          type="button"
                          disabled={isAnyModalBusy}
                          onClick={() => setConfirmSoftDelete(false)}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-40"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isAnyModalBusy || isSelfSelected}
                          onClick={() =>
                            runUserModalAction(
                              'soft_delete',
                              () =>
                                apiRequest(`/api/admin/users/${selectedUser.id}/soft-delete`, {
                                  method: 'POST',
                                  body: { reason: actionReason.trim() || 'Soft-deleted by admin' },
                                }),
                              `Soft-deleted ${selectedUser.email}.`
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {busyAction === 'soft_delete' && (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          )}
                          {busyAction === 'soft_delete' ? 'Soft deleting...' : 'Confirm Soft Delete'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="bg-rose-950/20 border border-rose-500/35 rounded-xl p-4 space-y-2.5">
                <div>
                  <div className="text-xs font-semibold text-rose-200 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                    Danger Zone — Permanent Delete
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    Irreversibly erases the user, projects, scans, and API keys, and writes a PII-scrubbed audit record.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <input
                    type="text"
                    disabled={isAnyModalBusy || isSelfSelected}
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder="Type DELETE to enable permanent removal"
                    className="flex-1 min-w-[210px] px-3 py-1.5 rounded-lg bg-zinc-950 border border-rose-500/30 text-zinc-100 disabled:opacity-40"
                  />
                  <button
                    type="button"
                    disabled={
                      isAnyModalBusy || isSelfSelected || deleteConfirmText.trim() !== 'DELETE'
                    }
                    onClick={() =>
                      runUserModalAction(
                        'hard_delete',
                        () =>
                          apiRequest(`/api/admin/users/${selectedUser.id}`, {
                            method: 'DELETE',
                            body: {
                              confirm: 'DELETE',
                              reason: actionReason.trim() || 'Permanently deleted by admin',
                            },
                          }),
                        `Permanently deleted ${selectedUser.email}.`
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {busyAction === 'hard_delete' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {busyAction === 'hard_delete' ? 'Deleting...' : 'Permanent Delete'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {footer}
    </div>
  );
}
