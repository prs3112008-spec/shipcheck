import { useState } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  GitBranch,
  Globe,
  Terminal,
  ArrowLeft,
  Sparkles,
  Copy,
  Check,
} from 'lucide-react';

const SEVERITY_STYLES = {
  critical: 'bg-red-950/80 text-red-300 border-red-700',
  high: 'bg-orange-950/80 text-orange-300 border-orange-700',
  medium: 'bg-amber-950/80 text-amber-300 border-amber-700',
  low: 'bg-sky-950/80 text-sky-300 border-sky-700',
  info: 'bg-zinc-800 text-zinc-300 border-zinc-700',
};

const SAMPLE_REPORT = {
  project_name: 'Local Dukaan Finder',
  target_repo: 'https://github.com/prs3112008-spec/local-dukaan-finder',
  target_url: 'https://local-dukaan-finder.vercel.app',
  overall_score: 92,
  code_score: 98,
  live_score: 85,
  verdict: 'ready_to_ship',
  is_domain_verified: true,
  counts: { critical: 0, high: 0, medium: 1, low: 2, info: 1 },
  findings: [
    {
      module: 'liveProbe',
      severity: 'medium',
      title: 'Missing Content-Security-Policy (CSP) header',
      target_location: 'https://local-dukaan-finder.vercel.app',
      description:
        'No CSP header was detected on the production edge response, increasing exposure to cross-site scripting (XSS) and unauthorized script injection.',
      remediation_hint:
        'Configure a Content-Security-Policy header in vercel.json headers for all routes.',
      ai_fix_prompt:
        'Add a Content-Security-Policy response header in vercel.json allowing self scripts/styles and your Supabase API origin while blocking inline script injection.',
    },
    {
      module: 'liveProbe',
      severity: 'low',
      title: 'Unknown routes return HTTP 200 instead of 404',
      target_location: 'https://local-dukaan-finder.vercel.app/shipcheck-nonexistent-route-404-probe',
      description:
        'Requesting a nonexistent path returned HTTP 200. On Vite + Vercel catch-all rewrites, unknown paths serve index.html with 200 OK—treat as expected for client-routed SPAs or configure edge-level 404 handling.',
      remediation_hint:
        'Use server/edge-level 404 handling if true HTTP 404 status codes are needed for SEO; a client-side React Router "*" route alone will not change the edge status code.',
      ai_fix_prompt:
        'Review vercel.json catch-all rewrites for https://local-dukaan-finder.vercel.app. Keep client-side 404 UI as intentional SPA routing or configure explicit edge 404 rules if SEO crawlers require HTTP 404 status codes.',
    },
    {
      module: 'codeAudit',
      severity: 'low',
      title: 'Frontend API request has no timeout or abort handling',
      target_location: 'src/lib/supabase.js:28',
      description:
        'A fetch call has no AbortController, signal, or timeout in its request options, which can leave UI states hanging on slow mobile networks.',
      remediation_hint:
        'Pass AbortSignal.timeout(...) or an AbortController signal and handle abort errors gracefully in the UI.',
      ai_fix_prompt:
        'Update the fetch call at src/lib/supabase.js:28 to attach an AbortController / AbortSignal.timeout(10000) signal and surface a clean timeout retry state.',
    },
    {
      module: 'uiPolish',
      severity: 'info',
      title: 'Third-party brand assets used without trademark attribution',
      target_location: 'https://local-dukaan-finder.vercel.app',
      description:
        'Third-party brand names appear in image or SVG labels without a visible trademark or affiliation disclaimer on the page.',
      remediation_hint:
        'Add an appropriate trademark and affiliation disclaimer in the footer.',
      ai_fix_prompt:
        'Add a concise footer disclaimer stating that third-party brand names and icons (e.g., WhatsApp) are trademarks of their respective owners.',
    },
  ],
};

export default function SampleReportView({ onBackToSignIn, onCreateAccount }) {
  const [severityFilter, setSeverityFilter] = useState('all');
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [copyError, setCopyError] = useState('');

  const filteredFindings =
    severityFilter === 'all'
      ? SAMPLE_REPORT.findings
      : SAMPLE_REPORT.findings.filter((item) => item.severity === severityFilter);

  async function handleCopyPrompt(prompt, index) {
    setCopyError('');
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedIdx(index);
      setTimeout(() => setCopiedIdx(null), 2000);
    } catch (err) {
      setCopyError(err.message || 'Failed to copy fix prompt.');
    }
  }

  return (
    <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-4 h-4" />
            </div>
            <span className="font-bold text-base tracking-tight text-zinc-100">
              Ship<span className="text-emerald-400">Check</span>
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700">
              LIVE SAMPLE REPORT
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackToSignIn}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Sign In
            </button>
            <button
              type="button"
              onClick={onCreateAccount}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Create Free Account
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        {/* Summary Header Card */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-zinc-400">
                  Sample Pre-Launch Security &amp; Readiness Audit
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-950/70 text-emerald-300 border border-emerald-800">
                  <CheckCircle2 className="w-3 h-3" />
                  Domain Verified
                </span>
              </div>

              <h1 className="text-2xl font-bold text-zinc-100">{SAMPLE_REPORT.project_name}</h1>

              <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-400 pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="w-3.5 h-3.5" />
                  {SAMPLE_REPORT.target_repo}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5" />
                  {SAMPLE_REPORT.target_url}
                </span>
              </div>
            </div>

            <div className="text-right">
              <div className="text-4xl font-extrabold font-mono tabular-nums text-zinc-100">
                {SAMPLE_REPORT.overall_score}
                <span className="text-base text-zinc-500">/100</span>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold px-3 py-1 rounded-full border mt-2 bg-emerald-950 text-emerald-300 border-emerald-700">
                <ShieldCheck className="w-3.5 h-3.5" />
                READY TO SHIP
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-zinc-800">
            <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
              <p className="text-[11px] text-zinc-400">Code Security Score</p>
              <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                {SAMPLE_REPORT.code_score}/100
              </p>
            </div>
            <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
              <p className="text-[11px] text-zinc-400">Live Edge &amp; Trust</p>
              <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                {SAMPLE_REPORT.live_score}/100
              </p>
            </div>
            <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
              <p className="text-[11px] text-zinc-400">Critical / High</p>
              <p className="text-xl font-mono tabular-nums font-bold text-emerald-400 mt-0.5">0</p>
            </div>
            <div className="bg-zinc-950 rounded-xl p-3.5 border border-zinc-800/80">
              <p className="text-[11px] text-zinc-400">Total Findings</p>
              <p className="text-xl font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                {SAMPLE_REPORT.findings.length}
              </p>
            </div>
          </div>
        </div>

        {/* Severity Filter Pills */}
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
              {sev}{' '}
              {sev === 'all'
                ? `(${SAMPLE_REPORT.findings.length})`
                : `(${SAMPLE_REPORT.counts[sev] || 0})`}
            </button>
          ))}
        </div>

        {copyError && (
          <div
            role="alert"
            className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
          >
            {copyError}
          </div>
        )}

        {/* Sample Findings */}
        {filteredFindings.length === 0 ? (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-xs text-zinc-400">
            No sample findings in this severity filter.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredFindings.map((item, idx) => (
              <div
                key={`${item.title}-${idx}`}
                className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${
                          SEVERITY_STYLES[item.severity] || SEVERITY_STYLES.info
                        }`}
                      >
                        {item.severity}
                      </span>
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold bg-zinc-800 text-zinc-300 border-zinc-700">
                        {item.module}
                      </span>
                      <h2 className="text-sm font-semibold text-zinc-100">{item.title}</h2>
                    </div>
                    <p className="text-[11px] font-mono text-zinc-500 break-all">
                      {item.target_location}
                    </p>
                  </div>
                </div>

                <p className="text-xs text-zinc-300 leading-relaxed">{item.description}</p>
                <p className="text-xs text-emerald-400/90">
                  <strong>Fix:</strong> {item.remediation_hint}
                </p>

                <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono text-zinc-400">
                      AI Editor Fix Prompt
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt(item.ai_fix_prompt, idx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                    >
                      {copiedIdx === idx ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          Copied Prompt
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy Fix Prompt
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs font-mono text-zinc-300 whitespace-pre-wrap">
                    {item.ai_fix_prompt}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Bottom CTA */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-zinc-100">
              Ready to audit your own repository and live deployment?
            </h2>
            <p className="text-xs text-zinc-400">
              Run secret scanning, dependency CVE checks, UX resilience, edge security, load
              testing, and copy polish in one workspace.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBackToSignIn}
              className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
            >
              Back to Sign In
            </button>
            <button
              type="button"
              onClick={onCreateAccount}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-zinc-950 transition cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Create Free Account to Audit Your App
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
