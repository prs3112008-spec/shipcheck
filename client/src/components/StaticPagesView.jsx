import { ArrowLeft, BookOpen, Info, Lock, ShieldAlert, Terminal } from 'lucide-react';

const SUPPORT_EMAIL = String(import.meta.env.VITE_SUPPORT_EMAIL || '').trim();

const PAGE_TABS = [
  { path: '/about', label: 'About', Icon: Info },
  { path: '/docs', label: 'Docs', Icon: BookOpen },
  { path: '/terms', label: 'Terms & Scanning Rules', Icon: ShieldAlert },
  { path: '/privacy-policy', label: 'Privacy Policy', Icon: Lock },
];

export default function StaticPagesView({ activePath, onNavigate, onBackHome, footer = null }) {
  const canonicalPath = activePath === '/privacy' ? '/privacy-policy' : activePath;
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-900/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackHome}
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
            onClick={onBackHome}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to ShipCheck
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <nav
          aria-label="ShipCheck documentation and legal pages"
          className="bg-zinc-900 border border-zinc-800 rounded-xl p-1.5 flex flex-wrap gap-1.5"
        >
          {PAGE_TABS.map(({ path, label, Icon }) => {
            const isActive = canonicalPath === path;
            return (
              <a
                key={path}
                href={path}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(path);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                  isActive
                    ? 'bg-emerald-500 text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </a>
            );
          })}
        </nav>

        {canonicalPath === '/terms' && (
          <article className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-6">
            <header className="space-y-2 border-b border-zinc-800 pb-4">
              <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
                Authorized Use &amp; Legal
              </p>
              <h1 className="text-2xl font-bold text-zinc-100">
                Terms of Service &amp; Authorized Scanning Rules
              </h1>
              <p className="text-xs text-zinc-400">
                By creating a ShipCheck account or running audits, you agree to test only assets
                you own or have explicit authorization to evaluate.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                1. Authorized Targets Only
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                You may submit GitHub repositories, ZIP archives, and live deployment URLs only
                for projects you own or have explicit written permission from the owner to audit.
                Unauthorized probing, scanning, or stress testing of third-party services is
                strictly prohibited.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                2. Domain Ownership Verification
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Active checks—including authenticated RBAC probes with ephemeral bearer tokens,
                verified burst rate-limit checks, and HTTP load testing—are locked until domain
                ownership is verified via the project-specific{' '}
                <code className="text-emerald-300">&lt;meta name=&quot;shipcheck-verify&quot; content=&quot;...&quot; /&gt;</code>{' '}
                tag placed inside the live site&apos;s <code className="text-zinc-200">&lt;head&gt;</code>.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                3. Bounded Load Testing &amp; SSRF Safeguards
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Load tests are strictly capped at a maximum of <strong>50 concurrent connections</strong>{' '}
                and <strong>15 seconds</strong> per run, and target only the verified project
                origin. ShipCheck enforces SSRF protections that block localhost, private RFC 1918
                ranges, loopback addresses, and cloud metadata endpoints.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                4. CI/CD API Key Security
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Scoped <code className="text-zinc-200">sc_live_...</code> keys authorize headless
                scans under your account. Store keys only in encrypted repository secrets (such as
                GitHub Actions Secrets) and revoke compromised keys immediately from the CI/CD tab.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                5. Beta Pro Access, Referrals &amp; Enforcement
              </h2>
              <ul className="text-xs text-zinc-300 leading-relaxed list-disc list-inside space-y-1.5">
                <li>
                  <strong>Free during Beta:</strong> ShipCheck Pro access is currently unlocked
                  free of charge via referral milestones or Beta invite codes (no monetary billing
                  or card checkout is active).
                </li>
                <li>
                  <strong>Referral Integrity:</strong> Self-referrals (including normalized
                  Gmail/Googlemail dot and <code className="text-zinc-200">+tag</code> aliases),
                  duplicate Beta invite code redemptions, and automated alias farming are strictly
                  disallowed.
                </li>
                <li>
                  <strong>Shared-IP Safeguard:</strong> Multiple referral signups sharing a hashed
                  signup IP cluster (<code className="text-zinc-200">&gt;= 2</code> within 7 days)
                  are flagged (<code className="text-zinc-200">shared_ip_cluster</code>) for manual
                  admin review rather than automatically banned, keeping shared campus or office
                  networks safe.
                </li>
                <li>
                  <strong>Account Suspension &amp; Revocation:</strong> Administrators may suspend
                  accounts (timed or indefinite until reviewed, returning{' '}
                  <code className="text-zinc-200">ACCOUNT_SUSPENDED</code> and revoking active
                  sessions) or revoke referral/invite perks for scanning, abuse, or policy
                  violations.
                </li>
              </ul>
              <p className="text-xs text-zinc-400 leading-relaxed pt-1">
                To report unauthorized scanning or abuse, reach out via the{' '}
                <a
                  href="/contact"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/contact');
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
            </section>
          </article>
        )}

        {canonicalPath === '/privacy-policy' && (
          <article className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-6">
            <header className="space-y-2 border-b border-zinc-800 pb-4">
              <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
                Data Handling &amp; Retention
              </p>
              <h1 className="text-2xl font-bold text-zinc-100">Privacy Policy</h1>
              <p className="text-xs text-zinc-400">
                How ShipCheck handles account credentials, referral telemetry, audit logs, uploaded
                source archives, and account deletion.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                1. Data Stored in PostgreSQL
              </h2>
              <ul className="text-xs text-zinc-300 leading-relaxed list-disc list-inside space-y-1.5">
                <li>
                  Account profile: full name, email address, auth provider metadata (
                  <code className="text-zinc-200">local</code>,{' '}
                  <code className="text-zinc-200">google</code>, or{' '}
                  <code className="text-zinc-200">hybrid</code>, optional{' '}
                  <code className="text-zinc-200">google_id</code>), and{' '}
                  <code className="text-zinc-200">bcrypt</code> password hash for local passwords.
                </li>
                <li>Saved projects: project name, repository URL, live deployment URL, verification token, and optional alert webhook URL.</li>
                <li>Audit history &amp; blueprints: generated readiness scores, findings JSON, UI polish summaries, load metrics, and 6-doc Markdown blueprints.</li>
                <li>Optional public sharing: a random <code className="text-zinc-200">public_slug</code> when you explicitly enable public report sharing.</li>
              </ul>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                2. Ephemeral &amp; In-Memory Processing
              </h2>
              <ul className="text-xs text-zinc-300 leading-relaxed list-disc list-inside space-y-1.5">
                <li>
                  <strong>Uploaded Project ZIPs:</strong> Extracted to an isolated temporary workspace
                  for static analysis and deleted immediately in a <code className="text-zinc-200">finally</code>{' '}
                  cleanup step—never retained on disk.
                </li>
                <li>
                  <strong>Ephemeral Bearer Tokens:</strong> Used strictly in memory during the
                  authenticated RBAC probe and wiped immediately after the scan completes; never
                  persisted to database records or logs.
                </li>
                <li>
                  <strong>Password Reset Tokens:</strong> Stored only as SHA-256 hashes with a
                  15-minute expiry and cleared immediately once used.
                </li>
              </ul>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                3. Referral Anti-Abuse, Client Storage &amp; Audit Logs
              </h2>
              <ul className="text-xs text-zinc-300 leading-relaxed list-disc list-inside space-y-1.5">
                <li>
                  <strong>HMAC-SHA256 IP Hashing (Cluster Tag):</strong> During referral signups,
                  ShipCheck stores only a one-way HMAC-SHA256 hash of the signup IP for cluster
                  abuse detection. Raw IP addresses are never stored for referral tracking, and
                  admins see only a truncated 12-character{' '}
                  <code className="text-zinc-200">ip_cluster_tag</code> prefix.
                </li>
                <li>
                  <strong>Gmail / Googlemail Normalization:</strong> For self-referral checks, dots
                  (<code className="text-zinc-200">.</code>) and{' '}
                  <code className="text-zinc-200">+tag</code> suffixes in Gmail and Googlemail
                  addresses are collapsed in memory during attribution without modifying your stored
                  account email.
                </li>
                <li>
                  <strong>Browser <code className="text-zinc-200">localStorage</code>:</strong> When
                  unauthenticated, referral codes from <code className="text-zinc-200">?ref=</code>{' '}
                  are stored under <code className="text-zinc-200">shipcheck_pending_ref</code> until
                  signup completes or you dismiss the notice. Referral parameters are never stored
                  while you are already signed in.
                </li>
                <li>
                  <strong>Operational Audit Trail:</strong> Administrative actions (plan changes,
                  suspensions, session/key revocations, beta codes, referral reviews, and account
                  deletions) are recorded in an append-only{' '}
                  <code className="text-zinc-200">admin_audit_logs</code> table recording actor,
                  action, reason, and timestamp.
                </li>
              </ul>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                4. Retention, Soft Deletion &amp; Permanent Deletion
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Audit reports are private to your account by default. When generating blueprints,
                copy rewrites, or AI fix prompts, only non-secret summaries and prompts are sent to
                the configured Gemini API. Soft-deleted accounts mark{' '}
                <code className="text-zinc-200">deleted_at</code> and immediately invalidate active
                sessions (<code className="text-zinc-200">token_version</code>) and CI/CD API keys.
                Permanent deletion (via Account Settings or confirmed admin deletion) removes your
                user record, projects, scan runs, blueprints, API keys, redemptions, Pro requests,
                and referrals inside a transaction while retaining only non-identifying{' '}
                <code className="text-zinc-200">admin_audit_logs</code> history. For privacy or
                data-deletion questions, reach out via our{' '}
                <a
                  href="/contact"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/contact');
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
            </section>
          </article>
        )}

        {canonicalPath === '/about' && (
          <article className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-6">
            <header className="space-y-2 border-b border-zinc-800 pb-4">
              <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
                About ShipCheck
              </p>
              <h1 className="text-2xl font-bold text-zinc-100">
                Ship Safer Apps From First Prompt to Production Deploy
              </h1>
              <p className="text-xs text-zinc-400">
                Built for solo builders, indie hackers, and student developers who want automated
                pre-launch discipline without enterprise overhead.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                1. Pre-Build 6-Document Blueprint Workflow
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Before writing code in Cursor, VS Code, Windsurf, or Claude Code, ShipCheck
                generates six structured engineering files—<code className="text-zinc-200">PRD.md</code>,{' '}
                <code className="text-zinc-200">Architecture.md</code>,{' '}
                <code className="text-zinc-200">Rules.md</code>,{' '}
                <code className="text-zinc-200">Phases.md</code>,{' '}
                <code className="text-zinc-200">Design.md</code>, and{' '}
                <code className="text-zinc-200">Memory.md</code>—so your AI coding assistant
                enforces parameterized queries, input validation, and clear UX states from day one.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                2. Pre-Deploy Static + Live Audit Pipeline
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Once built, ShipCheck scans repositories or ZIP archives for leaked secrets,
                vulnerable dependencies, database/env hygiene, and frontend UX resilience
                (missing timeouts, missing loading states, &gt;500 KB images), while probing live
                deployments for HTTPS/security headers, cookie consent, trademark attribution,
                error leaks, bounded load performance, and SEO/copy polish.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                3. Free During Beta — Unlock via Referral or Invite Code
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Core security, secret, dependency, and passive live audits are permanently free.
                During Beta, full Pro capabilities (private GitHub repos, bounded 50-connection load
                testing, AI Reachability Verifier, SARIF/SBOM exports, and scheduled drift
                monitoring) can be unlocked with zero checkout friction by referring fellow builders
                or redeeming a Beta invite code on the{' '}
                <a
                  href="/pricing"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('/pricing');
                  }}
                  className="text-emerald-400 hover:text-emerald-300 underline font-medium"
                >
                  Pricing &amp; Beta Unlocks
                </a>{' '}
                page.
              </p>
            </section>
          </article>
        )}

        {canonicalPath === '/docs' && (
          <article className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 sm:p-8 space-y-6">
            <header className="space-y-2 border-b border-zinc-800 pb-4">
              <p className="text-[11px] font-mono uppercase tracking-wider text-emerald-400">
                Documentation &amp; Quickstart
              </p>
              <h1 className="text-2xl font-bold text-zinc-100">ShipCheck Quickstart Guide</h1>
              <p className="text-xs text-zinc-400">
                Four steps to go from idea to verified, CI-gated production launches.
              </p>
            </header>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                1. Generate a 6-Doc Engineering Blueprint
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Open the <strong>6-Doc Blueprint</strong> tab, describe your app idea, stack, and
                features, and download the 6-Markdown ZIP. Drop those files into your project root
                so AI editors share consistent architecture and security rules.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                2. Run GitHub URL &amp; 15 MB ZIP Audits + AI Fix Prompts
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                In <strong>Pre-Launch Audit</strong>, enter a public GitHub URL, upload a local
                project ZIP (excluding <code className="text-zinc-200">node_modules</code> and{' '}
                <code className="text-zinc-200">.git</code>), and/or provide your live deployment
                URL. Use the copyable <strong>AI Editor Fix Prompts</strong> and local remediation
                checklist to resolve findings rapidly.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                3. Verify Domain Ownership &amp; Run Bounded Load Tests
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Save your project with a live URL, copy the{' '}
                <code className="text-emerald-300">&lt;meta name=&quot;shipcheck-verify&quot; ... /&gt;</code>{' '}
                tag into <code className="text-zinc-200">index.html &lt;head&gt;</code>, deploy,
                and click <strong>Verify Tag</strong>. Once verified, unlock the{' '}
                <strong>Load Test</strong> tab and ephemeral bearer token RBAC probes.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                4. Automate Quality Gates in GitHub Actions
              </h2>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Open the <strong>CI/CD</strong> sub-tab, generate an{' '}
                <code className="text-zinc-200">sc_live_...</code> key, store it as{' '}
                <code className="text-zinc-200">SHIPCHECK_API_KEY</code> in GitHub repository
                secrets, and commit the generated{' '}
                <code className="text-zinc-200">.github/workflows/shipcheck.yml</code> workflow to
                block merges below your target score and trigger Discord/Slack alerts.
              </p>
            </section>

            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-zinc-100">
                5. Beta Growth, Referrals &amp; Invite Codes
              </h2>
              <ul className="text-xs text-zinc-300 leading-relaxed list-disc list-inside space-y-1.5">
                <li>
                  <strong>Referral Links (<code className="text-zinc-200">?ref=CODE</code>):</strong>{' '}
                  Share your personal referral link from{' '}
                  <a
                    href="/pricing"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('/pricing');
                    }}
                    className="text-emerald-400 hover:text-emerald-300 underline"
                  >
                    /pricing
                  </a>{' '}
                  or Account Settings. Referred friends receive a trial on signup and count toward
                  your unlock milestone once they complete 1 real audit.
                </li>
                <li>
                  <strong>Beta Invite Codes &amp; Requests:</strong> Redeem single-use invite codes
                  immediately on <code className="text-zinc-200">/pricing</code> or in Settings, or
                  submit a categorized <strong>Pro Access Request</strong> (
                  <code className="text-zinc-200">Beta Tester</code>,{' '}
                  <code className="text-zinc-200">Recruiter Review</code>,{' '}
                  <code className="text-zinc-200">Open-Source Project</code>, or{' '}
                  <code className="text-zinc-200">Commercial Inquiry</code>) for admin review.
                </li>
                <li>
                  <strong>Private GitHub OAuth Pro Gate:</strong> Public GitHub repository URL
                  audits work on Free accounts without OAuth. Connecting GitHub OAuth via{' '}
                  <code className="text-zinc-200">GET /api/github/connect</code> for private
                  repositories requires active Pro access.
                </li>
              </ul>
            </section>
          </article>
        )}
      </main>

      {footer}
    </div>
  );
}
