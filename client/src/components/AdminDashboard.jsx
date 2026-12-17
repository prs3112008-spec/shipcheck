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
} from 'lucide-react';
import { apiRequest } from '../lib/api';

const ADMIN_TABS = [
  { key: 'users', label: 'Users & Plans', Icon: Users },
  { key: 'abuse', label: 'Abuse / Blocked Targets', Icon: ShieldAlert },
  { key: 'system', label: 'System & Usage Health', Icon: Activity },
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
  const [error, setError] = useState('');
  const [actionStatus, setActionStatus] = useState('');

  const [overview, setOverview] = useState(null);
  const [users, setUsers] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [abuseEvents, setAbuseEvents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [busyUserId, setBusyUserId] = useState('');

  const loadAdminData = useCallback(async (query = '') => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const encoded = encodeURIComponent(query.trim());
      const [overviewData, usersData, abuseData, logsData] = await Promise.all([
        apiRequest('/api/admin/overview'),
        apiRequest(`/api/admin/users?search=${encoded}`),
        apiRequest('/api/admin/abuse'),
        apiRequest('/api/admin/audit-logs'),
      ]);
      setOverview(overviewData);
      setUsers(Array.isArray(usersData?.users) ? usersData.users : []);
      setAbuseEvents(Array.isArray(abuseData?.events) ? abuseData.events : []);
      setAuditLogs(Array.isArray(logsData?.logs) ? logsData.logs : []);
    } catch (err) {
      setError(err.message || 'Failed to load admin telemetry.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    let active = true;

    Promise.all([
      apiRequest('/api/admin/overview'),
      apiRequest('/api/admin/users?search='),
      apiRequest('/api/admin/abuse'),
      apiRequest('/api/admin/audit-logs'),
    ])
      .then(([overviewData, usersData, abuseData, logsData]) => {
        if (!active) return;
        setOverview(overviewData);
        setUsers(Array.isArray(usersData?.users) ? usersData.users : []);
        setAbuseEvents(Array.isArray(abuseData?.events) ? abuseData.events : []);
        setAuditLogs(Array.isArray(logsData?.logs) ? logsData.logs : []);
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

  async function handleToggleUserPlan(targetUser) {
    if (!targetUser?.id || busyUserId) return;
    const nextPlan = targetUser.effectivePlan === 'pro' ? 'free' : 'pro';
    setBusyUserId(targetUser.id);
    setError('');
    setActionStatus('');

    try {
      await apiRequest(`/api/admin/users/${targetUser.id}/plan`, {
        method: 'PATCH',
        body: { plan: nextPlan, planStatus: 'active', expiresAt: null },
      });
      setActionStatus(`Updated ${targetUser.email} to ${nextPlan.toUpperCase()}.`);
      await loadAdminData(searchTerm);
      if (typeof onBillingChanged === 'function') {
        await onBillingChanged();
      }
    } catch (err) {
      setError(err.message || 'Failed to update user plan.');
    } finally {
      setBusyUserId('');
    }
  }

  async function handleResetQuota(targetUser) {
    if (!targetUser?.id || busyUserId) return;
    setBusyUserId(targetUser.id);
    setError('');
    setActionStatus('');

    try {
      await apiRequest(`/api/admin/users/${targetUser.id}/reset-quota`, {
        method: 'POST',
      });
      setActionStatus(`Reset monthly quota counters for ${targetUser.email}.`);
      await loadAdminData(searchTerm);
      if (typeof onBillingChanged === 'function') {
        await onBillingChanged();
      }
    } catch (err) {
      setError(err.message || 'Failed to reset quota.');
    } finally {
      setBusyUserId('');
    }
  }

  function handleSearchSubmit(e) {
    e.preventDefault();
    loadAdminData(searchTerm);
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

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="max-w-md w-full bg-zinc-900 border border-zinc-800 rounded-2xl p-6 text-center space-y-4">
            <div className="w-11 h-11 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 flex items-center justify-center mx-auto">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-bold text-zinc-100">Access Denied</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              The ShipCheck Admin panel requires administrator privileges. Your account does not
              have permission to view internal billing or abuse telemetry.
            </p>
            <button
              type="button"
              onClick={onBackWorkspace}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Return to Audit Workspace
            </button>
          </div>
        </main>
        {footer}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              ADMIN PANEL
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadAdminData(searchTerm)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${loading ? 'animate-spin' : ''}`} />
              Refresh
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
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-zinc-100">Operations &amp; Entitlements</h1>
            <p className="text-xs text-zinc-400 mt-1">
              Manage Free/Pro plans, monthly quotas, blocked abuse targets, and audit logs.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Admin sections"
            className="bg-zinc-900 border border-zinc-800 rounded-xl p-1 flex flex-wrap gap-1"
          >
            {ADMIN_TABS.map(({ key, label, Icon }) => {
              const isActive = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    isActive
                      ? 'bg-emerald-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl bg-red-950/60 border border-red-800 p-3 text-xs text-red-200"
          >
            {error}
          </div>
        )}

        {actionStatus && (
          <div
            role="status"
            className="rounded-xl bg-emerald-950/50 border border-emerald-800 p-3 text-xs text-emerald-200"
          >
            {actionStatus}
          </div>
        )}

        {activeTab === 'users' && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-zinc-100">
                Users &amp; Plans ({users.length})
              </h2>
              <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Filter by email or name..."
                    className="rounded-lg bg-zinc-950 border border-zinc-800 pl-8 pr-3 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
                >
                  Search
                </button>
              </form>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-[11px] font-mono uppercase text-zinc-400">
                    <th className="py-2.5 pr-4">Email</th>
                    <th className="py-2.5 pr-4">Role</th>
                    <th className="py-2.5 pr-4">Plan</th>
                    <th className="py-2.5 pr-4">Monthly Usage</th>
                    <th className="py-2.5 pr-4">Expires</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {users.map((u) => {
                    const isPro = u.effectivePlan === 'pro';
                    const isBusy = busyUserId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-zinc-950/50">
                        <td className="py-3 pr-4">
                          <div className="font-medium text-zinc-100">{u.email}</div>
                          <div className="text-[11px] text-zinc-500">
                            {u.fullName} · {u.projectCount} projects · {u.scanCount} scans
                          </div>
                        </td>
                        <td className="py-3 pr-4">
                          <span
                            className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${
                              u.role === 'admin'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                            }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="py-3 pr-4">
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${
                              isPro
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                            }`}
                          >
                            {isPro && <Sparkles className="w-2.5 h-2.5" />}
                            {u.effectivePlan}
                          </span>
                        </td>
                        <td className="py-3 pr-4 font-mono tabular-nums text-[11px] text-zinc-300">
                          S:{u.usage.scans_used} · APK:{u.usage.apk_scans_used} · BP:
                          {u.usage.blueprints_used} · LT:{u.usage.load_tests_used}
                        </td>
                        <td className="py-3 pr-4 text-[11px] text-zinc-400 tabular-nums">
                          {u.planExpiresAt ? formatDate(u.planExpiresAt) : 'None'}
                        </td>
                        <td className="py-3 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleUserPlan(u)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                              isPro
                                ? 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700'
                                : 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950'
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin inline" />
                            ) : isPro ? (
                              'Set Free'
                            ) : (
                              'Upgrade to Pro'
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleResetQuota(u)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 transition cursor-pointer disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3 text-emerald-400" />
                            Reset Quota
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {users.length === 0 && !loading && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-zinc-500">
                        No matching users found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'abuse' && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-zinc-100">
              Recent Abuse &amp; Blocked Targets ({abuseEvents.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-[11px] font-mono uppercase text-zinc-400">
                    <th className="py-2.5 pr-4">Time</th>
                    <th className="py-2.5 pr-4">Category</th>
                    <th className="py-2.5 pr-4">Target</th>
                    <th className="py-2.5 pr-4">IP / User</th>
                    <th className="py-2.5">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {abuseEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-zinc-950/50">
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-zinc-400 whitespace-nowrap tabular-nums">
                        {formatDate(ev.created_at)}
                      </td>
                      <td className="py-2.5 pr-4">
                        <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-red-500/10 text-red-300 border border-red-500/30">
                          {ev.category}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-zinc-200 max-w-[240px] truncate">
                        {ev.target || '—'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-[11px] text-zinc-400">
                        {ev.user_email || ev.ip || 'anonymous'}
                      </td>
                      <td className="py-2.5 text-zinc-300 max-w-[320px] truncate">
                        {ev.detail || '—'}
                      </td>
                    </tr>
                  ))}
                  {abuseEvents.length === 0 && !loading && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-zinc-500">
                        No SSRF blocks or rate-limit abuse events recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'system' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
                <p className="text-[11px] text-zinc-400">Total Users</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-zinc-100 mt-1">
                  {overview?.users?.total ?? 0}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  Pro: {overview?.users?.pro ?? 0} · Free: {overview?.users?.free ?? 0}
                </p>
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
                <p className="text-[11px] text-zinc-400">
                  Monthly Scans ({overview?.periodKey || 'UTC'})
                </p>
                <p className="text-2xl font-bold font-mono tabular-nums text-emerald-400 mt-1">
                  {overview?.monthlyUsage?.scans ?? 0}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  APKs: {overview?.monthlyUsage?.apkScans ?? 0} · Load:{' '}
                  {overview?.monthlyUsage?.loadTests ?? 0}
                </p>
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
                <p className="text-[11px] text-zinc-400">Monthly Blueprints</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-zinc-100 mt-1">
                  {overview?.monthlyUsage?.blueprints ?? 0}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  24h Abuse Events: {overview?.abuse?.last24h ?? 0}
                </p>
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
                <p className="text-[11px] text-zinc-400">Node Uptime &amp; Heap</p>
                <p className="text-lg font-bold font-mono tabular-nums text-zinc-100 mt-1">
                  {formatUptime(overview?.system?.uptimeSeconds)}
                </p>
                <p className="text-[11px] text-zinc-500 mt-1">
                  Heap: {overview?.system?.heapUsedMb ?? 0} MB · RSS: {overview?.system?.rssMb ?? 0} MB
                </p>
              </div>
            </div>

            <section className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
              <h2 className="text-sm font-semibold text-zinc-100">
                Recent Admin Audit Logs ({auditLogs.length})
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800 text-[11px] font-mono uppercase text-zinc-400">
                      <th className="py-2.5 pr-4">Time</th>
                      <th className="py-2.5 pr-4">Admin</th>
                      <th className="py-2.5 pr-4">Action</th>
                      <th className="py-2.5 pr-4">Target User</th>
                      <th className="py-2.5">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-zinc-950/50">
                        <td className="py-2.5 pr-4 font-mono text-[11px] text-zinc-400 whitespace-nowrap tabular-nums">
                          {formatDate(log.created_at)}
                        </td>
                        <td className="py-2.5 pr-4 text-zinc-200">{log.admin_email || 'system'}</td>
                        <td className="py-2.5 pr-4 font-mono text-emerald-300">{log.action}</td>
                        <td className="py-2.5 pr-4 text-zinc-300">{log.target_email || '—'}</td>
                        <td className="py-2.5 font-mono text-[11px] text-zinc-400">
                          {JSON.stringify(log.metadata || {})}
                        </td>
                      </tr>
                    ))}
                    {auditLogs.length === 0 && !loading && (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-zinc-500">
                          No admin actions logged yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>

      {footer}
    </div>
  );
}
