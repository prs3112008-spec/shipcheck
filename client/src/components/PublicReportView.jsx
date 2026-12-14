import { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  Globe,
  GitBranch,
  CheckCircle2,
  Loader2,
  Terminal,
  ArrowUpRight,
  TrendingUp,
  TrendingDown,
  Minus,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { mapFindingStandards } from '../lib/standardsMapper';

const SEVERITY_STYLES = {
  critical: 'bg-red-950/80 text-red-300 border-red-700',
  high: 'bg-orange-950/80 text-orange-300 border-orange-700',
  medium: 'bg-amber-950/80 text-amber-300 border-amber-700',
  low: 'bg-sky-950/80 text-sky-300 border-sky-700',
  info: 'bg-zinc-800 text-zinc-300 border-zinc-700',
};

function formatDelta(delta) {
  if (delta === null || delta === undefined || Number.isNaN(Number(delta))) return null;
  const num = Number(delta);
  if (num > 0) {
    return {
      text: `+${num} pts`,
      classes: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/80',
      Icon: TrendingUp,
    };
  }
  if (num < 0) {
    return {
      text: `${num} pts`,
      classes: 'bg-red-950/80 text-red-300 border-red-700/80',
      Icon: TrendingDown,
    };
  }
  return {
    text: '0 pts',
    classes: 'bg-zinc-800 text-zinc-300 border-zinc-700',
    Icon: Minus,
  };
}

export default function PublicReportView({ slug }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [severityFilter, setSeverityFilter] = useState('all');

  useEffect(() => {
    let cancelled = false;

    async function fetchPublicReport() {
      setLoading(true);
      setError('');
      try {
        const data = await apiRequest(`/api/public/report/${encodeURIComponent(slug)}`);
        if (!cancelled) {
          setReport(data.report);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Public report not found');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchPublicReport();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const verdictBadge = {
    ready_to_ship: {
      label: 'READY TO SHIP',
      classes: 'bg-emerald-950 text-emerald-300 border-emerald-700',
      Icon: ShieldCheck,
    },
    needs_fixes: {
      label: 'NEEDS FIXES',
      classes: 'bg-amber-950 text-amber-300 border-amber-700',
      Icon: ShieldAlert,
    },
    blocked: {
      label: 'RELEASE BLOCKED',
      classes: 'bg-red-950 text-red-300 border-red-700',
      Icon: ShieldX,
    },
  }[report?.verdict || 'needs_fixes'];

  const findings = Array.isArray(report?.findings) ? report.findings : [];
  const filteredFindings =
    severityFilter === 'all'
      ? findings
      : findings.filter((f) => f.severity === severityFilter);

  const deltaBadge = report?.diff?.has_previous ? formatDelta(report.diff.score_delta) : null;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {/* Public Top Navbar */}
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <a href="/" className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-700">
              PUBLIC REPORT
            </span>
          </a>

          <a
            href="/"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950 transition whitespace-nowrap"
          >
            Audit Your Own App on ShipCheck
            <ArrowUpRight className="w-3.5 h-3.5" />
          </a>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8">
        {loading ? (
          <div className="min-h-[360px] flex items-center justify-center gap-2.5 text-sm text-zinc-400">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
            Loading public readiness report...
          </div>
        ) : error || !report ? (
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-8 text-center max-w-lg mx-auto space-y-3">
            <ShieldX className="w-10 h-10 text-zinc-500 mx-auto" />
            <h1 className="text-lg font-semibold text-zinc-100">Report Unavailable</h1>
            <p className="text-xs text-zinc-400">
              {error ||
                'This audit report does not exist or public sharing has been disabled by its owner.'}
            </p>
            <div className="pt-2">
              <a
                href="/"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100"
              >
                Go to ShipCheck Home
              </a>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Summary Header Card */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-zinc-400">
                      Pre-Launch Security & Readiness Audit
                    </span>
                    {report.is_domain_verified && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-950/70 text-emerald-300 border border-emerald-800">
                        <CheckCircle2 className="w-3 h-3" />
                        Domain Verified
                      </span>
                    )}
                  </div>

                  <h1 className="text-2xl font-bold text-zinc-100">{report.project_name}</h1>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-400 pt-1">
                    {report.target_repo && !report.target_repo.startsWith('zip:') && (
                      <a
                        href={report.target_repo}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 hover:text-zinc-200"
                      >
                        <GitBranch className="w-3.5 h-3.5" />
                        {report.target_repo}
                      </a>
                    )}
                    {report.target_url && (
                      <a
                        href={report.target_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 hover:text-zinc-200"
                      >
                        <Globe className="w-3.5 h-3.5" />
                        {report.target_url}
                      </a>
                    )}
                  </div>

                  {report.created_at && (
                    <p className="text-[11px] text-zinc-500">
                      Audited on {new Date(report.created_at).toLocaleString()}
                    </p>
                  )}
                </div>

                <div className="text-right">
                  <div className="flex items-center justify-end gap-2">
                    {deltaBadge && (
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-mono font-semibold px-2 py-0.5 rounded border ${deltaBadge.classes}`}
                      >
                        <deltaBadge.Icon className="w-3 h-3" />
                        {deltaBadge.text}
                      </span>
                    )}
                    <div className="text-4xl font-extrabold font-mono tabular-nums text-zinc-100">
                      {report.overall_score}
                      <span className="text-base text-zinc-500">/100</span>
                    </div>
                  </div>

                  {verdictBadge && (
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-mono font-semibold px-3 py-1 rounded-full border mt-2 ${verdictBadge.classes}`}
                    >
                      <verdictBadge.Icon className="w-3.5 h-3.5" />
                      {verdictBadge.label}
                    </span>
                  )}
                </div>
              </div>

              {/* Score Breakdown Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-zinc-800">
                <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Code Security Score</p>
                  <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                    {report.code_score !== null ? `${report.code_score}/100` : 'N/A'}
                  </p>
                </div>
                <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Live Edge & Trust</p>
                  <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                    {report.live_score !== null ? `${report.live_score}/100` : 'N/A'}
                  </p>
                </div>
                <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Critical / High</p>
                  <p
                    className={`text-xl font-mono tabular-nums font-bold mt-0.5 ${
                      (report.counts?.critical || 0) + (report.counts?.high || 0) > 0
                        ? 'text-red-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {(report.counts?.critical || 0) + (report.counts?.high || 0)}
                  </p>
                </div>
                <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Total Findings</p>
                  <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                    {findings.length}
                  </p>
                </div>
              </div>
            </div>

            {/* Severity Filters */}
            <div className="flex flex-wrap items-center gap-2">
              {['all', 'critical', 'high', 'medium', 'low', 'info'].map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`px-3 py-1 rounded-full text-xs font-mono tabular-nums uppercase border transition cursor-pointer ${
                    severityFilter === sev
                      ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {sev} {sev === 'all' ? `(${findings.length})` : `(${report.counts?.[sev] || 0})`}
                </button>
              ))}
            </div>

            {/* Findings List */}
            {filteredFindings.length === 0 ? (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-xs text-zinc-400">
                No findings in this severity filter.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredFindings.map((item, idx) => {
                  const standards = mapFindingStandards(item);
                  return (
                  <div
                    key={`${item.title}-${idx}`}
                    className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${
                            SEVERITY_STYLES[item.severity] || SEVERITY_STYLES.info
                          }`}
                        >
                          {item.severity}
                        </span>
                        {item.module && (
                          <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold bg-zinc-800 text-zinc-300 border-zinc-700">
                            {item.module}
                          </span>
                        )}
                        <span
                          title={standards.cweName}
                          className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 text-zinc-300 border-zinc-700"
                        >
                          {standards.cweId}
                        </span>
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 text-emerald-300/90 border-emerald-500/30">
                          {standards.owaspCategory}
                        </span>
                        <h2 className="text-sm font-semibold text-zinc-100">{item.title}</h2>
                      </div>
                      {item.target_location && (
                        <p className="text-[11px] font-mono text-zinc-500 break-all">
                          {item.target_location}
                        </p>
                      )}
                    </div>

                    <p className="text-xs text-zinc-300 leading-relaxed">{item.description}</p>
                    <p className="text-xs text-emerald-400/90">
                      <strong>Recommended Fix:</strong> {item.remediation_hint}
                    </p>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
