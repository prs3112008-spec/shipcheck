# ShipCheck Roadmap & Architecture Overview

## Current Production Stack
- **Frontend:** React + Vite + Tailwind CSS on **Vercel** (with serverless cached SVG README badge proxy at `/api/badge/[token].svg`).
- **Backend API:** Node.js + Express (`helmet`, sliding-window rate limiting, strict SSRF protection) on **Render**.
- **Database:** **Neon PostgreSQL** (`pg` pool with idempotent startup schema migrations).
- **AI & Email:** **Google Gemini 2.5 Flash** (6-Doc Blueprints, copy polish, and contextual AI Editor Fix Prompts) + **Brevo** HTTPS SMTP API (password resets, `/contact` delivery, and post-launch drift alerts).

## Completed Foundations (`v5.1.0` & Steps 1–7)
- **6-Doc Blueprint Studio (`blueprint.routes.js`, `docGenerator.js`):** Generates `PRD.md`, `Architecture.md`, `Rules.md`, `Phases.md`, `Design.md`, and `Memory.md` with Markdown preview, raw view, single/ZIP exports, and direct Audit launch.
- **Multi-Surface Pre-Launch Scanner (`codeAudit/`, `liveProbe/`, `scan.routes.js`):**
  - Static GitHub/ZIP audits: secrets (`secretScanner`), npm CVEs (`depScanner`), schema/env hygiene (`schemaHygiene`), UX resilience & >500 KB assets (`uxResilience`), Android `.apk`/repo security (`androidScanner`), plus multi-target workspace grouping (`workspaceGroup.js`).
  - Live deployment probes: security headers & PaaS awareness (`edgeAndHeaders`), legal/cookie/brand attribution (`trustAndLegal`, `htmlMetaParser`), 404/error leaks (`errorLeak`), ephemeral RBAC probes (`authProbe`), bounded `autocannon` load profiler (`loadRunner`, `loadGuard`), and UI/SEO copy polish (`polishAuditor`, `copyAuditor`).
- **Standards, Remediation & Reporting (`reportGen/`, `fixGenerator/`):** CWE/OWASP tagging (`standardsMapper`), scan-to-scan diffs (`diffEngine`), Markdown/JSON/SARIF 2.1.0 exports, `AGENT_FIX_PLAN.md`, 1-click config generators (`vercel.json`, `.env.example`, `robots.txt`, `sitemap.xml`, `security.txt`), and unified inline patch diffs (`patchDiffGenerator`).
- **GitHub & Automation (`modules/github/`, `modules/monitoring/`):** Encrypted GitHub OAuth for private repo audits (`githubOAuth`), automated PR bot comments (`prCommentBot`, `/api/ci/audit`), Discord/Slack Release Gate webhooks (`webhookNotifier`), and scheduled Daily/Weekly post-launch drift monitoring (`driftMonitor`).
- **Trust & Routing (`trustEndpoints.js`, `public.routes.js`, `auth.routes.js`):** RFC 9116 `/.well-known/security.txt`, `/audit`, `/history`, `/blueprint`, `/settings`, `/docs`, `/changelog`, `/contact`, public `/report/:slug`, and branded `404`/`500` views.

---

## Phase 1: SaaS Billing, Quotas & Admin Panel *(Completed)*
- Free & Pro entitlement tiers stored on `users` with monthly UTC quota tracking (`usage_counters`), webhook idempotency (`billing_events`), immutable audit trail (`admin_audit_logs`), and security telemetry (`abuse_events`).
- Quota & feature enforcement (`planGuard.js`) returning structured HTTP `402 UPGRADE_REQUIRED` payloads for Pro features (`Load Testing`, `Drift Monitoring`, `Private GitHub Repos`, `SARIF Export`, `Consolidated Fix PRs`) and monthly ceilings.
- Billing status & Razorpay webhook verification (`/api/billing/me`, `/api/billing/webhook`) plus an admin-only control plane (`/api/admin/*` and 3-tab `/admin` dashboard).

## Phase 2: One-Click & Consolidated GitHub Fix PRs *(Completed)*
- Pure allowlisted fix bundle builder (`githubFixPr/fixBuilder.js`) supporting safe `vercel.json` header merges, placeholder `.env.example`, `security.txt` (`public/.well-known/` or `.well-known/`), `robots.txt`, and `sitemap.xml` with pre-commit secret scanning and layout checks.
- Atomic GitHub Git Data API workflow (`githubFixPr/githubPrClient.js`, `/api/github/fix-pr/*`, `fix_prs` audit history table) with preview-before-commit modal (`FixPrModal.jsx`), per-finding `Open Fix PR`, Pro-gated `Create Consolidated Fix PR`, and monthly Fix PR quotas (`3` Free / `50` Pro).

## Phase 3: Live Attack-Surface Probers *(Completed)*
- Safe read-only live attack-surface analysis routed strictly through SSRF-guarded `fetchPublicHttp`:
  - **CSP Report-Only Detection (`edgeAndHeaders.js`):** Distinguishes active `Content-Security-Policy-Report-Only` from missing CSP with clear console-review promotion guidance (`LOW`), and prevents duplicate Fix PR generation.
  - **Leak & Source-Map Fuzzer (`leakFuzzer.js`):** Soft-404 catch-all baseline filtering, passive `.env`/`.git` checks, Pro + verified extended path probing (`/actuator/env`, dumps, OpenAPI/Swagger), `.env` key-only redaction, and `.js.map` source-map verification (`active_surface_probe`).
  - **CORS & `Set-Cookie` Security Analyzer (`corsCookieAnalyzer.js`):** Arbitrary & `null` origin reflection probes with credential awareness plus `HttpOnly`/`Secure`/`SameSite` attribute checks (never storing cookie values).
  - **In-Memory JWT Inspector (`jwtInspector.js` + browser mirror):** Zero-persistence inspection of `alg: none`, risky `jwk`/`jku`/`x5u` headers, expiry/TTL, and sensitive claim key names (values omitted).

## Phase 4: AI Verification, SBOM & Policy-as-Code *(Completed)*
- **Gemini Reachability Verifier (`reachabilityVerifier.js`, `POST /api/scans/:id/verify-reachability`):** Pro on-demand advisory triage over secret-scrubbed static/dependency findings cached in `scan_runs.report_json` without mutating scores.
- **Ask ShipCheck Report Assistant (`askShipCheck.js`, `POST /api/scans/:id/ask`, `AskShipCheckDrawer.jsx`):** Sanitized grounded report chat drawer with prompt-injection defense, starter chips, and monthly quotas (`5` Free / `50` Pro).
- **CycloneDX 1.5 SBOM Export (`sbomGenerator.js`, `GET /api/scans/:id/sbom.json`):** Pro valid CycloneDX 1.5 JSON generator with URL-encoded `purl` identifiers and CVE/GHSA vulnerability mappings (`depScanner.js` inventory capture).
- **Policy-as-Code (`.shipcheck.yml`, `policyEngine.js`):** Safe 16 KB strict YAML subset parser with `min_score`, `fail_on`, reason- & expiration-validated `ignore_findings`, transparent `policyIgnored` badges, CI/CD gate enforcement, and `.shipcheck.yml` template generator.
- **Weekly Brevo Readiness Digests (`weeklyDigest.js`, `/api/account/*`, `/api/billing/digest/unsubscribe`):** Pro opt-in weekly email digests with 7-day deduplication, HTML escaping, one-click HMAC unsubscribe, and `Send Test Digest`.

## Phase 4.5: Shareable Readiness Certificate & Multi-Platform Share Kit *(Completed)*
- **Sanitized Public Certificates & OG Link Previews (`certificateBuilder.js`, `/api/public/certificate/:token*`):** Strictly sanitized point-in-time snapshot (`SC-XXXX-XXXX`), truthful executed-checks checklist, zero leakage of unfixed findings/env keys/private URLs, dynamic `1200x630` SVG OG preview card (`/og.svg`), and crawler-ready HTML OG meta tags (`/preview`).
- **Certificate Page & Multi-Platform Share Kit (`CertificateView.jsx`, `certificateCanvas.js`, `ShareCertificateModal.jsx`):** Public `/certificate/:token` page with Print/Save PDF, browser `<canvas>` PNG exports (`1200x630`, `1080x1350`, `1080x1920`), direct LinkedIn/WhatsApp/X/Facebook links, conditional `navigator.share` file sharing, README badge linking to `/certificate/:token`, and Pro branding controls (`/api/account/preferences`).
