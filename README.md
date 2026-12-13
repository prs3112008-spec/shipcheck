# ShipCheck

ShipCheck helps teams assess whether an application is ready to launch. It combines repository and live-deployment audits, actionable remediation prompts, readiness reporting, and AI-assisted project planning.

## Release highlights

### V1 - Pre-launch audit and project blueprint

- Scans repositories for exposed secrets, vulnerable dependencies, and schema or code-hygiene issues.
- Audits live deployments for security headers, trust and legal pages, error leaks, and rate limiting.
- Produces a launch-readiness score, prioritized findings, and AI-ready fix prompts.
- Generates a six-document project blueprint covering product requirements, architecture, development rules, phases, design, and project context.

### V2 - Verified-domain probes and shareable reports

- Adds domain ownership verification before deeper authenticated-route probes.
- Probes authenticated routes and role-based access controls on verified deployments.
- Tracks changes between scans and exports Markdown reports.
- Supports public reports and embeddable SVG readiness badges.

### V3 - CI/CD release workflows

- Adds scoped CI/CD API keys, configurable quality gates, and GitHub Actions workflow generation.
- Provides a remediation checklist with projected readiness scores.
- Adds release-gate webhook notifications and a downloadable blueprint bundle with a one-click audit launcher.

### V4 - Load and stress testing

- Runs bounded HTTP load tests against verified deployment origins.
- Reports latency percentiles, throughput, status counts, and load-related findings.

### V5 - UI, performance, SEO, and copy polish

- Audits page response time, HTML size, SEO and accessibility signals, and same-origin broken links.
- Optionally retrieves mobile PageSpeed Insights metrics.
- Detects leftover placeholder copy and uses Gemini to suggest clearer, more natural rewrites.
- Saves polish results and findings alongside the project's latest scan report.

### v5.1.0 - Privacy, attribution, UX resilience, and heavy asset checks

- Flags `Set-Cookie` headers or analytics scripts (`gtag`, `fbq`, `hotjar`, `clarity`, `mixpanel`, `segment`) without a visible cookie consent notice.
- Flags third-party brand logos and SVG labels missing a trademark or affiliation disclaimer.
- Scans extracted frontend code for `fetch`/`axios` calls missing `AbortController`, `signal`, or `timeout`, and `useEffect` requests missing loading or empty-state UI.
- Flags >500 KB (`512,000`-byte) raster images in both repository audits and bounded live `HEAD` probes.

## Technology

- **Client:** React, Vite, Tailwind CSS
- **Server:** Node.js, Express, PostgreSQL
- **AI:** Google Gemini

The client application is in `client/` and the API server is in `server/`.
