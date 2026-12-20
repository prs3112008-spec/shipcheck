# ShipCheck (`v5.2.0`)

**ShipCheck** is an automated pre-launch security, edge-hygiene, and readiness auditor for web apps, APIs, and Android APKs. It combines static source/APK scanning, live deployment probing, AI reachability triage, and six-document project blueprinting into a single launch-readiness report with verifiable public certificates.

---

## Core Capabilities (`v5.2.0`)

### 1. Pre-Launch Security & Readiness Audit
- **GitHub Repo, ZIP & Private Repo Audits:** Scans repositories and ZIP archives for exposed `.env` files, hardcoded credentials/tokens, vulnerable dependencies, unindexed SQL foreign keys, unpaginated database queries, UX resilience issues (`AbortController`/loading/empty states), and `>500 KB` raster assets. Private GitHub repository OAuth connects are gated to active Pro accounts (`403 PRO_REQUIRED`).
- **Android APK Slimming & Security Scanner:** Trims oversized `.apk` archives up to 150 MB client-side (`jszip`) and audits binary `AndroidManifest.xml`, DEX secrets, cleartext traffic, debuggable/backup flags, exported components, insecure `WebView` settings, weak crypto, and debug certificates, plus Java/Kotlin Android repos.
- **Live Edge & Trust Probe:** Audits HTTPS/TLS enforcement, `Content-Security-Policy` (CSP), HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, CORS & cookie attributes, JWT hygiene, passive/verified leak paths & source maps, error stack leaks, rate limiting, cookie consent, trademark attribution, broken links, SEO/OG tags, and optional PageSpeed Insights metrics.
- **Public Certificates, SVG Badges & Fix Prompts:** Generates point-in-time shareable verification certificates (`/certificate/:token`), embeddable README SVG badges (`/api/badge/:token.svg`), scope-aware scan diffs, CWE/OWASP tags, CycloneDX 1.5 SBOM / SARIF 2.1.0 exports, copyable AI Editor Fix Prompts, `vercel.json`/`.env.example`/`robots.txt`/`sitemap.xml`/`security.txt` config generators, and automated Fix PRs.

### 2. Six-Document Project Blueprint Generator
- Generates a structured six-document engineering blueprint covering Product Requirements (`PRD`), Architecture, Development Rules, Implementation Phases, Design System, and Project Context, with Markdown/ZIP export and one-click audit launching.

### 3. Beta Pro Access Paths (No Card Checkout)
During Beta, Pro access is unlocked free of charge via:
- **Referral-to-Unlock (`/pricing` & `/settings`):** Captures `?ref=CODE` across both Email/Password and Google Identity Services (`Continue with Google`) signups. Referees qualify once they run 1 real audit. Anti-abuse protections include normalized Gmail/Googlemail dot and `+tag` self-referral detection, canonical IPv4 + `/64` IPv6 network HMAC hashing, and manual-review flagging (`shared_ip_cluster` when `>= 2` signups share a cluster within 7 days, keeping campus/office Wi-Fi safe from auto-bans).
- **Atomic Beta Invite Codes:** Time-limited or usage-capped codes redeemed atomically in `/pricing` or `/settings`.
- **Pro Access Requests:** Categorized requests (`Beta Tester`, `Recruiter Review`, `Open-Source Project`, `Commercial Inquiry`) queued for admin approval.

### 4. Notifications, Official Contact & Disclosure
- **Non-Blocking Brevo Transactional Emails:** Sends lifecycle notifications (admin alert for new Pro access requests, user approval/rejection decisions, referral reward unlocks, account suspension/reactivation notices, password resets, and drift alerts) safely without rolling back database mutations on delivery errors.
- **Official Contact & Security Disclosure:** Public contact form at `/contact` and RFC 9116 disclosure metadata at `/.well-known/security.txt`, with environment-driven destination addresses (`SUPPORT_EMAIL`, `ADMIN_NOTIFICATION_EMAIL`, `VITE_SUPPORT_EMAIL`).

### 5. RBAC Admin Console (`/admin`)
- **Users Management:** Search by email, name, or `referral_code`; filter by plan/status; apply 5 explicit Pro entitlement modes (`set_timed`, `extend_timed`, `exact_date`, `permanent`, `free`) with live expiry previews; suspend/reactivate accounts (`ACCOUNT_SUSPENDED` enforcement); revoke sessions (`token_version`) or API keys; reset monthly quotas; and send password resets.
- **Codes, Requests & Referrals:** Create/toggle Beta invite codes, approve/reject Pro access requests, review/approve/revoke flagged referrals, and tune live referral thresholds and stack caps.
- **Immutable Audit Log & Privacy Scrubbing:** Paginated (`50` entries/page) append-only `admin_audit_logs` timeline with self-protection guardrails; Soft Delete (reversible) is visually separated from Permanent Delete, which removes user data and scrubs raw email/UUID metadata (`scrubbed: true`) in `admin_audit_logs`.

---

## Local Development Setup

### Prerequisites
- Node.js 20+
- PostgreSQL database (local or Neon)

### Environment Configuration
1. **Backend (`server/`):** Copy `server/.env.example` to `server/.env` and fill in the required runtime variables (`PORT`, `NODE_ENV`, `DATABASE_URL`, `JWT_SECRET`, `GEMINI_API_KEY`, `CLIENT_URL`) plus any optional integrations (`GOOGLE_CLIENT_ID`, `BREVO_API_KEY`, `MAIL_FROM_EMAIL`, `SUPPORT_EMAIL`, `ADMIN_NOTIFICATION_EMAIL`, `IP_HASH_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_TOKEN_SECRET`, `PAGESPEED_API_KEY`, etc.).
2. **Frontend (`client/`):** Copy `client/.env.example` to `client/.env` and configure `VITE_API_URL`, plus optional `VITE_GOOGLE_CLIENT_ID` and `VITE_SUPPORT_EMAIL`.

> **Never commit real `.env` files.** Keep secrets strictly in local `.env` files or your deployment provider's environment settings (Vercel / Render).

### Run Locally
```bash
# Install dependencies
npm --prefix server install
npm --prefix client install

# Start API server (port 5000 by default)
npm --prefix server run dev

# Start Vite dev server (port 5173 by default)
npm --prefix client run dev
```

### Verify & Build
```bash
# Client lint & production build
npm --prefix client run lint
npm --prefix client run build

# Server syntax check & unit tests (PowerShell)
Get-ChildItem -Path "server\src" -Recurse -Filter "*.js" | Where-Object { $_.FullName -notlike "*.test.js" } | ForEach-Object { node --check $_.FullName }
$tests = Get-ChildItem -Path "server\src" -Recurse -Filter "*.test.js" | ForEach-Object { $_.FullName }
node --test @tests
```

---

## Stack
- **Client (`client/`):** React 19, Vite, Tailwind CSS v4, Lucide Icons, JSZip
- **Server (`server/`):** Node.js, Express 5, PostgreSQL (`pg`), Zod, Google Auth Library, Helmet, `express-rate-limit` v8, `autocannon`, Brevo API, Google Gemini SDK
