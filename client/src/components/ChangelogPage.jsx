import { Terminal, ArrowLeft, Sparkles, ShieldCheck, Layers, Rocket, Shield } from 'lucide-react';

const RELEASES = [
  {
    version: 'v5.2.0',
    tag: 'Latest · Dec 2026',
    title: 'RBAC Admin Console, Referral-to-Unlock Engine, Invite Codes & Hardened Gates',
    Icon: Shield,
    highlights: [
      'Upgraded the RBAC Admin Console (/admin) across 5 focused tabs (Users, Codes & Requests, Referrals & Knobs, Audit Log, System & Abuse) with 5 explicit Pro entitlement modes, live expiry preview, referral_code search, self-protection guardrails, and an immutable admin_audit_logs trail.',
      'Launched the Referral-to-Unlock engine (?ref=CODE capture across Email and Google OAuth, 1-audit referee qualification, normalized Gmail alias checks, and shared-IP cluster review flags), atomic Beta Invite Codes, Pro Access Requests, the /pricing page, and the Settings referral card.',
      'Enforced PRO feature gates cleanly across UpgradeModal -> /pricing, clickable Load Test gating for Free users, and active-Pro verification on GET /api/github/connect (403 PRO_REQUIRED) with retryable GitHub connection error recovery.',
      'Hardened production reliability with user-keyed express-rate-limit v8 buckets, strict PostgreSQL TLS verification (rejectUnauthorized: true), and a dedicated Account Temporarily Suspended (ACCOUNT_SUSPENDED) UX screen.',
    ],
  },
  {
    version: 'v5.1.0',
    tag: 'APK & Trust',
    title: 'Android APK Scanner, Cold-Start Gate, Config Generators & Trust Routes',
    Icon: Rocket,
    highlights: [
      'Added compiled Android .apk & Java/Kotlin static security scanner (debuggable manifest, backup flag, cleartext HTTP, exported components, insecure WebView, DEX secrets, and debug certificates) with browser-side APK trimming up to 150 MB.',
      'Enforced verified domain ownership and sliding-window rate limits on bounded autocannon load tests, plus Render free-tier /api/health wake-up status banners.',
      'Shipped one-click generators for vercel.json security headers, .env.example, robots.txt, sitemap.xml, and RFC 9116 security.txt directly inside Audit findings.',
      'Added Cookie Consent, Trademark/IP attribution, UX timeout/loading-state checks, >500 KB image auditing, deep-link URLs (/audit, /history, /blueprint, /docs, /changelog, /contact), /.well-known/security.txt, and branded 404/500 pages.',
    ],
  },
  {
    version: 'v5.0.0',
    tag: 'Standards & Exports',
    title: 'CWE/OWASP Tagging, SARIF 2.1.0 Exports, Security Hardening & Account Settings',
    Icon: ShieldCheck,
    highlights: [
      'Mapped audit findings to CWE IDs and OWASP Top 10 categories with inline badges across private and public reports.',
      'Added SARIF 2.1.0 (GitHub Code Scanning compatible) and structured JSON report downloads alongside Markdown and 1-click AGENT_FIX_PLAN.md.',
      'Hardened SSRF redirect hop validation, Discord/Slack/Zapier/Make HTTPS webhook allowlists with HTTP 429 Retry-After reporting, and ZIP bomb limits.',
      'Introduced the /settings page (profile updates, password changes, full JSON account data export, and account deletion) plus the public landing showcase.',
    ],
  },
  {
    version: 'v3.0.0',
    tag: 'Automation',
    title: 'Scan Comparison Diffs, Load Profiler, Polish Auditor & CI/CD Gates',
    Icon: Layers,
    highlights: [
      'Added scan-over-scan regression diffs (New vs. Resolved findings), chronological history trend charts, and percentile latency visuals.',
      'Integrated UI, Performance & Copy Polish checks (SEO meta/OG unification, link integrity, accessibility, and AI copy rewrites).',
      'Enabled scoped sc_live_ API keys, GitHub Actions workflow snippets, cached public SVG README badges, and automated Discord/Slack Release Gate webhooks.',
    ],
  },
  {
    version: 'v1.0.0',
    tag: 'Foundation',
    title: '6-Doc Engineering Blueprint Studio & Core Static/Live Security Audit',
    Icon: Sparkles,
    highlights: [
      'Launched Gemini-powered 6-Doc Blueprint generator producing PRD.md, Architecture.md, Rules.md, Phases.md, Design.md, and Memory.md with 1-click ZIP export.',
      'Built core static secret detection, dependency advisory auditing, live TLS/header probes, and deterministic AI Editor Fix Prompts.',
    ],
  },
];

export default function ChangelogPage({ onNavigate, onBackHome, footer = null }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackHome}
            className="flex items-center gap-2 text-left cursor-pointer"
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

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/docs')}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
            >
              Docs
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/contact')}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
            >
              Contact
            </button>
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to ShipCheck
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
            Release Changelog
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-zinc-100">
            What&apos;s Shipped in ShipCheck
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 max-w-2xl">
            Key milestones from our initial 6-Doc Blueprint generator to full-stack static, APK,
            live edge, load, and CI/CD release gating.
          </p>
        </div>

        <div className="space-y-4">
          {RELEASES.map((release) => {
            const Icon = release.Icon;
            return (
              <article
                key={release.version}
                className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 sm:p-6 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-zinc-100">
                          {release.version}
                        </span>
                        <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                          {release.tag}
                        </span>
                      </div>
                      <h2 className="text-sm font-semibold text-zinc-200 mt-0.5">
                        {release.title}
                      </h2>
                    </div>
                  </div>
                </div>

                <ul className="space-y-2 pt-1">
                  {release.highlights.map((item) => (
                    <li
                      key={item}
                      className="flex items-start gap-2.5 text-xs text-zinc-300 leading-relaxed"
                    >
                      <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </main>

      {footer}
    </div>
  );
}
