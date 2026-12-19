import { useState } from 'react';
import {
  Terminal,
  Sparkles,
  ShieldCheck,
  GitBranch,
  ArrowRight,
  Eye,
  FileCode2,
  CheckCircle2,
  Loader2,
  Zap,
  Lock,
  Copy,
  Check,
} from 'lucide-react';

const PREVIEW_TABS = [
  { key: 'audit', label: 'Audit Report', Icon: ShieldCheck },
  { key: 'blueprint', label: '6-Doc Blueprint', Icon: FileCode2 },
  { key: 'cicd', label: 'CI/CD & Badge', Icon: GitBranch },
];

const SAMPLE_README_BADGE =
  '[![ShipCheck Audit](https://shipcheck.vercel.app/api/badge/cloudpulse-api.svg)](https://shipcheck.vercel.app/report/cloudpulse-api)';

const SAMPLE_WORKFLOW_YAML = `name: ShipCheck Release Gate
on: [push, pull_request]
jobs:
  shipcheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run ShipCheck Pre-Launch Audit
        run: |
          curl -fsSL -X POST "$SHIPCHECK_API_URL/api/ci/scan" \\
            -H "x-shipcheck-key: \${{ secrets.SHIPCHECK_API_KEY }}" \\
            -H "Content-Type: application/json" \\
            -d '{"project_id":"proj_cloudpulse_api","fail_below":80}'`;

const WORKFLOW_STEPS = [
  {
    step: '01',
    title: '1. Generate 6-Doc Blueprint',
    Icon: Sparkles,
    summary:
      'Turn an app idea into PRD.md, Architecture.md, Rules.md, Phases.md, Design.md, and Memory.md before writing code in Cursor, VS Code, Windsurf, or Claude Code.',
  },
  {
    step: '02',
    title: '2. Audit Code, Edge & Load',
    Icon: ShieldCheck,
    summary:
      'Scan GitHub repos or 15 MB local ZIPs for leaked keys, unsafe dependencies, missing headers, RBAC gaps, SEO/cookie issues, and bounded 50-connection traffic bursts.',
  },
  {
    step: '03',
    title: '3. Apply AI Fixes & Gate CI',
    Icon: Zap,
    summary:
      'Copy deterministic, editor-ready fix prompts for every finding, share a verified report URL, embed a cached README badge, and enforce quality gates in GitHub Actions.',
  },
];

export default function LandingPageView({
  serverStatus = 'checking',
  healthTimestamp = '',
  onRetryHealth,
  topBanner = null,
  onSignIn,
  onGetStarted,
  onViewSample,
  onNavigate,
  footer = null,
}) {
  const [previewTab, setPreviewTab] = useState('audit');
  const [copiedSnippet, setCopiedSnippet] = useState('');

  async function handleCopySnippet(key, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSnippet(key);
      setTimeout(() => setCopiedSnippet(''), 1800);
    } catch {
      // Ignore clipboard permission denials cleanly on landing preview
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      {topBanner}
      {/* Top Header */}
      <header className="border-b border-zinc-800/80 bg-zinc-900/85 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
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
            </div>

            <div className="hidden sm:inline-flex items-center gap-1.5">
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
                        ? 'Waking up audit server (~20–30s on free tier)...'
                        : 'Checking audit server health...'
                }
                className={`inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full border font-medium ${
                  serverStatus === 'online'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : serverStatus === 'offline'
                      ? 'bg-red-500/10 text-red-300 border-red-500/30'
                      : serverStatus === 'waking'
                        ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                        : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                }`}
              >
                {(serverStatus === 'waking' || serverStatus === 'checking') ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-amber-400" />
                ) : (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      serverStatus === 'online' ? 'bg-emerald-400 animate-pulse' : 'bg-red-400'
                    }`}
                  />
                )}
                {serverStatus === 'online'
                  ? 'Online'
                  : serverStatus === 'offline'
                    ? 'Offline'
                    : serverStatus === 'waking'
                      ? 'Waking...'
                      : 'Checking...'}
              </span>
              {serverStatus === 'offline' && typeof onRetryHealth === 'function' && (
                <button
                  type="button"
                  onClick={onRetryHealth}
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>

            <nav aria-label="Landing navigation" className="hidden md:flex items-center gap-1 ml-2">
              <a
                href="/docs"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/docs');
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 transition"
              >
                Docs
              </a>
              <a
                href="/about"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/about');
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 transition"
              >
                About
              </a>
              <a
                href="/pricing"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('/pricing');
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70 transition"
              >
                Pricing
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSignIn}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 hover:text-white hover:bg-zinc-800 border border-zinc-800 transition cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={onGetStarted}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs transition cursor-pointer"
            >
              Get Started
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-12 pb-10 sm:pt-16 sm:pb-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            <div className="lg:col-span-6 space-y-5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
                <Lock className="w-3.5 h-3.5" />
                Pre-Build Blueprints + Pre-Deploy Verification
              </div>

              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-zinc-100 leading-tight">
                Ship full-stack apps without leaking keys, headers, or{' '}
                <span className="text-emerald-400">production readiness</span>.
              </h1>

              <p className="text-sm sm:text-base text-zinc-400 leading-relaxed max-w-xl">
                ShipCheck pairs a 6-Document Engineering Blueprint generator before your first AI
                prompt with automated static code, live edge, RBAC, SEO/cookie, and bounded load
                audits before every launch.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onGetStarted}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-sm transition cursor-pointer"
                >
                  Get Started Free
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onViewSample}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 font-medium text-sm transition cursor-pointer"
                >
                  <Eye className="w-4 h-4 text-emerald-400" />
                  View Live Sample Report
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-zinc-500 pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  In-memory ZIP &amp; ephemeral tokens
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  Copy-ready AI Editor Fix Prompts
                </span>
              </div>

              <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/25 px-3.5 py-2.5 inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="text-emerald-200 font-medium">
                  Free during Beta — Unlock Pro via Referral or Invite Code
                </span>
                <a
                  href="/pricing"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/pricing');
                  }}
                  className="text-emerald-400 hover:text-emerald-300 font-semibold underline cursor-pointer"
                >
                  See Plans &amp; Beta Unlocks →
                </a>
              </div>
            </div>

            {/* Interactive Product Preview Card */}
            <div className="lg:col-span-6">
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden shadow-2xl">
                <div className="px-4 py-3 border-b border-zinc-800 bg-zinc-950/70 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500/70" />
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500/70" />
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/70" />
                    <span className="text-[11px] font-mono text-zinc-400 ml-1">
                      cloudpulse-api
                    </span>
                  </div>

                  <div
                    role="tablist"
                    aria-label="ShipCheck sample outputs"
                    className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 gap-0.5"
                  >
                    {PREVIEW_TABS.map(({ key, label, Icon }) => {
                      const active = previewTab === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setPreviewTab(key)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                            active
                              ? 'bg-emerald-500 text-zinc-950 font-semibold'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="p-5 space-y-4">
                  {previewTab === 'audit' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800">
                        <div>
                          <p className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                            Launch Readiness Report
                          </p>
                          <h2 className="text-base font-semibold text-zinc-100">
                            CloudPulse API
                          </h2>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <span className="text-2xl font-mono tabular-nums font-bold text-emerald-400">
                            91<span className="text-sm text-zinc-500">/100</span>
                          </span>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-emerald-950 text-emerald-300 border border-emerald-700">
                            READY TO SHIP
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-2.5">
                          <p className="text-[10px] text-zinc-400">Code Security</p>
                          <p className="text-sm font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                            98/100
                          </p>
                        </div>
                        <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-2.5">
                          <p className="text-[10px] text-zinc-400">Live Edge &amp; Trust</p>
                          <p className="text-sm font-mono tabular-nums font-bold text-zinc-100 mt-0.5">
                            83/100
                          </p>
                        </div>
                        <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-2.5">
                          <p className="text-[10px] text-zinc-400">Critical / High</p>
                          <p className="text-sm font-mono tabular-nums font-bold text-emerald-400 mt-0.5">
                            0
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded border bg-amber-950/80 text-amber-300 border-amber-700 font-semibold">
                            MEDIUM
                          </span>
                          <span className="text-[10px] font-mono text-zinc-500">
                            liveProbe · vercel.json
                          </span>
                        </div>
                        <p className="text-xs font-medium text-zinc-100">
                          Missing Content-Security-Policy (CSP) header
                        </p>
                        <div className="rounded-lg bg-zinc-900 border border-zinc-800 p-2.5">
                          <p className="text-[10px] font-mono uppercase text-emerald-400 mb-1">
                            AI Editor Fix Prompt
                          </p>
                          <p className="text-[11px] font-mono text-zinc-300 leading-relaxed">
                            Add a strict Content-Security-Policy header in vercel.json allowing self
                            assets and your API origin while blocking inline script injection.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {previewTab === 'blueprint' && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          'PRD.md',
                          'Architecture.md',
                          'Rules.md',
                          'Phases.md',
                          'Design.md',
                          'Memory.md',
                        ].map((doc, idx) => (
                          <span
                            key={doc}
                            className={`px-2 py-1 rounded text-[11px] font-mono border ${
                              idx === 2
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 font-semibold'
                                : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                            }`}
                          >
                            {doc}
                          </span>
                        ))}
                      </div>

                      <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2 text-xs font-mono text-zinc-300 leading-relaxed">
                        <p className="text-emerald-400 font-semibold"># Security &amp; Guardrails</p>
                        <p>- Validate every request body with Zod before DB writes.</p>
                        <p>- Never expose service-role keys in VITE_* env variables.</p>
                        <p>- Enforce parameterized SQL and strict SSRF URL validation.</p>
                        <p>- Return 401/403 on all unauthenticated admin routes.</p>
                      </div>

                      <p className="text-[11px] text-zinc-400">
                        Export all 6 docs together as a ZIP pack or a single combined Markdown file.
                      </p>
                    </div>
                  )}

                  {previewTab === 'cicd' && (
                    <div className="space-y-3.5">
                      <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-zinc-300">
                            GitHub README Badge (Edge Cached)
                          </span>
                          <div className="inline-flex items-center rounded overflow-hidden text-[11px] font-mono border border-zinc-700">
                            <span className="bg-zinc-900 text-zinc-200 px-2 py-0.5">ShipCheck</span>
                            <span className="bg-emerald-500 text-zinc-950 font-bold px-2 py-0.5">
                              91/100 Ready
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-2">
                          <code className="text-[11px] font-mono text-emerald-300 truncate">
                            {SAMPLE_README_BADGE}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopySnippet('badge', SAMPLE_README_BADGE)}
                            aria-label="Copy sample badge Markdown"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] text-zinc-200 shrink-0 cursor-pointer"
                          >
                            {copiedSnippet === 'badge' ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            {copiedSnippet === 'badge' ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      </div>

                      <pre className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 text-[11px] font-mono text-zinc-300 overflow-x-auto leading-relaxed">
                        {SAMPLE_WORKFLOW_YAML}
                      </pre>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3-Step Workflow Grid */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-16">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {WORKFLOW_STEPS.map(({ step, title, summary, Icon }) => (
              <div
                key={step}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <Icon className="w-4 h-4" />
                  </div>
                  <span className="text-[11px] font-mono text-zinc-500">{step}</span>
                </div>
                <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
                <p className="text-xs text-zinc-400 leading-relaxed">{summary}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      {footer}
    </div>
  );
}
