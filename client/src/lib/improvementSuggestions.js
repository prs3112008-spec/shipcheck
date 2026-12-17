const PRIORITY_ORDER = { high: 1, medium: 2, low: 3 };

function normalizeListText(findings = []) {
  return (Array.isArray(findings) ? findings : [])
    .map((f) => `${f?.title || ''} ${f?.description || ''} ${f?.target_location || ''}`)
    .join(' ')
    .toLowerCase();
}

export function detectTargetStackProfile({ project = null, report = null, findings = [], activeScan = null } = {}) {
  const targetRepo = String(activeScan?.target_repo || project?.repo_url || '').toLowerCase();
  const targetUrl = String(activeScan?.target_url || project?.live_url || '').toLowerCase();
  const findingText = normalizeListText(findings);
  const edgeProvider = String(report?.meta?.headers_summary?.edgeProvider || '').toLowerCase();

  if (
    targetRepo.startsWith('apk:') ||
    findingText.includes('androidmanifest.xml') ||
    findingText.includes('classes.dex') ||
    findingText.includes('android ')
  ) {
    return { stackProfile: 'apk', stackLabel: 'Android APK' };
  }

  const hasApiSignals =
    targetUrl.includes('onrender.com') ||
    targetUrl.includes('://api.') ||
    targetUrl.endsWith('/api') ||
    edgeProvider.includes('render') ||
    findingText.includes('express') ||
    findingText.includes('x-powered-by');

  const hasFrontendSignals =
    targetUrl.includes('vercel.app') ||
    edgeProvider.includes('vercel') ||
    Boolean(report?.meta?.trust_checks) ||
    findingText.includes('react') ||
    findingText.includes('vite') ||
    findingText.includes('viewport') ||
    findingText.includes('og:title');

  if (hasApiSignals && !hasFrontendSignals) {
    return { stackProfile: 'api', stackLabel: 'Backend API' };
  }

  if (hasApiSignals && hasFrontendSignals) {
    return { stackProfile: 'fullstack', stackLabel: 'Full-Stack Web' };
  }

  if (targetRepo && !targetUrl && !hasFrontendSignals) {
    return { stackProfile: 'fullstack', stackLabel: 'Full-Stack App' };
  }

  return { stackProfile: 'spa', stackLabel: 'Web SPA' };
}

/**
 * Generates deterministic, stack-aware "What to Add Next" product & engineering suggestions
 * beyond immediate bug fixes.
 */
export function buildImprovementSuggestions({
  project = null,
  activeScan = null,
  report = null,
  findings = [],
} = {}) {
  const { stackProfile, stackLabel } = detectTargetStackProfile({
    project,
    report,
    findings,
    activeScan,
  });
  const findingText = normalizeListText(findings);
  const headersSummary = report?.meta?.headers_summary || {};
  const trustChecks = report?.meta?.trust_checks || {};
  const projectLabel = activeScan?.project_name || project?.name || 'your app';
  const suggestions = [];

  // 1. Report-Only CSP enforcement follow-up
  if (headersSummary.cspReportOnly && !headersSummary.csp) {
    suggestions.push({
      id: 'promote-csp-enforcing',
      priority: 'high',
      category: 'Security Hardening',
      title: 'Promote Content-Security-Policy-Report-Only to Enforcing Mode',
      whyItMatters:
        'Your deployment logs CSP violations safely in Report-Only mode, but browsers still execute blocked scripts until enforcing mode is turned on.',
      whatToAdd:
        'Open DevTools Console on your live site, verify zero legitimate script/font/connect violations, then rename Content-Security-Policy-Report-Only to Content-Security-Policy in vercel.json.',
      actionPrompt: `Review our vercel.json headers and Content-Security-Policy-Report-Only directives for ${projectLabel}. Confirm all third-party script, style, font, and API connect-src origins are allowlisted, then switch the header key to enforcing Content-Security-Policy.`,
    });
  }

  // 2. Automated CI/CD Release Gate
  suggestions.push({
    id: 'cicd-release-gate',
    priority: 'high',
    category: 'Release Automation',
    title: 'Add Automated PR & Push Quality Gate (shipcheck.yml)',
    whyItMatters:
      'Running ShipCheck manually before deploys misses regressions introduced in hotfixes and pull requests.',
    whatToAdd:
      'Add .github/workflows/shipcheck.yml with SHIPCHECK_API_KEY and a min_score >= 80 gate so every PR gets an automated readiness comment.',
    actionPrompt: `Create .github/workflows/shipcheck.yml for ${projectLabel} that runs on pull_request and push to main, posts an audit check against SHIPCHECK_API_KEY secret, and blocks merges below score 80.`,
  });

  // 3. Error Tracking & Alerting
  suggestions.push({
    id: 'runtime-error-monitoring',
    priority: 'high',
    category: 'Observability',
    title: 'Add Production Error Tracking & Crash Alerting',
    whyItMatters:
      'Silent runtime exceptions in user browsers or background jobs stay invisible without centralized error aggregation and release tagging.',
    whatToAdd:
      stackProfile === 'apk'
        ? 'Integrate Firebase Crashlytics (or Sentry Android) with release version tags and obfuscated mapping upload.'
        : 'Wire Sentry (or structured error telemetry) with source maps/release tags and scrub PII/tokens before sending events.',
    actionPrompt: `Add production error tracking for ${projectLabel} (${stackLabel}) that captures unhandled exceptions with release version metadata while stripping authorization headers, cookies, and tokens before reporting.`,
  });

  // Stack-specific HIGH & MEDIUM suggestions
  if (stackProfile === 'api' || stackProfile === 'fullstack') {
    suggestions.push({
      id: 'api-health-readiness',
      priority: 'high',
      category: 'Reliability',
      title: 'Add /api/health Readiness Endpoint & Graceful Shutdown',
      whyItMatters:
        'Zero-downtime deploys and Render/Docker orchestrators rely on fast health probes and clean DB pool draining during restarts.',
      whatToAdd:
        'Expose an unauthenticated GET /api/health endpoint checking DB connectivity with a short timeout and attach SIGTERM pool drain handlers.',
      actionPrompt: `Implement an unauthenticated GET /api/health endpoint returning { ok: true, timestamp } plus SIGTERM graceful shutdown draining active HTTP and database connections.`,
    });

    if (!findingText.includes('rate limit')) {
      suggestions.push({
        id: 'endpoint-rate-limits',
        priority: 'medium',
        category: 'Abuse Protection',
        title: 'Add Per-Route Rate Limiting on Auth & Expensive Mutations',
        whyItMatters:
          'Even behind reverse proxies, auth login, password reset, and AI/export endpoints need tight sliding-window caps.',
        whatToAdd:
          'Apply strict IP + user sliding-window rate limits returning HTTP 429 and Retry-After headers on /auth/* and heavy endpoints.',
        actionPrompt: `Add sliding-window rate limiting middleware on authentication and compute-heavy routes in ${projectLabel} returning HTTP 429 with a Retry-After header.`,
      });
    }

    suggestions.push({
      id: 'startup-env-validation',
      priority: 'medium',
      category: 'Configuration Safety',
      title: 'Validate Required Environment Variables on Server Boot',
      whyItMatters:
        'Failing late on the first user request with undefined JWT or DB secrets causes cryptic 500s in production.',
      whatToAdd:
        'Validate required env vars cleanly at process startup using Zod and exit with clear missing-key diagnostics (without printing values).',
      actionPrompt: `Add a startup environment validation module with Zod in ${projectLabel} that verifies required production environment variables on boot without logging secret values.`,
    });
  }

  if (stackProfile === 'spa' || stackProfile === 'fullstack') {
    suggestions.push({
      id: 'offline-error-boundary',
      priority: 'high',
      category: 'UX Resilience',
      title: 'Add React Error Boundary, Request Timeouts & Offline Recovery UI',
      whyItMatters:
        'Unhandled component crashes or stalled network fetches leave users staring at a blank screen.',
      whatToAdd:
        'Wrap root routes in a friendly ErrorBoundary with Retry button, and ensure fetch calls use AbortController timeouts with user-visible retry states.',
      actionPrompt: `Add a root React ErrorBoundary with fallback UI and Retry action, plus consistent AbortController request timeouts and offline/error banners in ${projectLabel}.`,
    });

    if (!trustChecks.hasCustom404) {
      suggestions.push({
        id: 'custom-404-view',
        priority: 'medium',
        category: 'Navigation & UX',
        title: 'Polish Client/Edge 404 Page & Navigation Recovery',
        whyItMatters:
          'Returning a clean branded Not Found page with a Home link keeps broken external links from bouncing users.',
        whatToAdd:
          'Ensure unknown routes render a styled 404 view with helpful navigation links (and edge HTTP 404 status if SEO/crawling matters).',
        actionPrompt: `Add a clean branded NotFound (404) fallback view with clear navigation back to the main workspace in ${projectLabel}.`,
      });
    }

    suggestions.push({
      id: 'a11y-keyboard-pass',
      priority: 'medium',
      category: 'Accessibility',
      title: 'Add Focus Rings, ARIA Labels & Keyboard Modal Navigation',
      whyItMatters:
        'Icon-only buttons and custom modals break screen readers and keyboard-only users without explicit aria-labels and Escape handling.',
      whatToAdd:
        'Audit interactive icon buttons for aria-label, visible focus-visible outlines, semantic headings, and Escape-to-close handlers on dialogs.',
      actionPrompt: `Audit ${projectLabel} UI components for WCAG basics: add aria-label on icon-only buttons, visible focus-visible rings, logical heading hierarchy, and Escape key handling on modals.`,
    });

    suggestions.push({
      id: 'seo-web-basics',
      priority: 'low',
      category: 'Discoverability & Trust',
      title: 'Complete robots.txt, sitemap.xml & /.well-known/security.txt',
      whyItMatters:
        'Search crawlers and security researchers expect standard crawl directives and RFC 9116 vulnerability contact metadata.',
      whatToAdd:
        'Serve robots.txt, sitemap.xml, and public/.well-known/security.txt (with Contact and Expires fields) plus Open Graph social preview tags.',
      actionPrompt: `Add robots.txt, sitemap.xml, and RFC 9116 public/.well-known/security.txt plus Open Graph meta tags for ${projectLabel}.`,
    });
  }

  if (stackProfile === 'apk') {
    suggestions.push({
      id: 'apk-r8-signing',
      priority: 'high',
      category: 'Mobile Release Hardening',
      title: 'Enable R8 Code Shrinking & Play App Signing Verification',
      whyItMatters:
        'Disabling R8 leaves readable symbol names in classes.dex and increases APK download size.',
      whatToAdd:
        'Set isMinifyEnabled = true and isShrinkResources = true in app/build.gradle(.kts) release buildType, and verify APK v2/v3 release keystore signing.',
      actionPrompt: `Verify release build configuration in ${projectLabel}: enable R8 minification and resource shrinking (isMinifyEnabled = true, isShrinkResources = true) with keep rules and release keystore signing.`,
    });

    suggestions.push({
      id: 'apk-network-security-config',
      priority: 'medium',
      category: 'Network Security',
      title: 'Add Android network_security_config.xml With Cleartext Disabled',
      whyItMatters:
        'Explicitly locking down cleartextTrafficPermitted="false" prevents accidental HTTP regressions across bundled SDKs.',
      whatToAdd:
        'Create res/xml/network_security_config.xml disabling cleartext traffic globally and reference it from AndroidManifest.xml.',
      actionPrompt: `Add res/xml/network_security_config.xml with cleartextTrafficPermitted="false" and bind android:networkSecurityConfig in AndroidManifest.xml for ${projectLabel}.`,
    });
  }

  // Cross-stack LOW suggestions
  if (!project?.has_alert_webhook || project?.monitor_frequency === 'off' || !project?.monitor_frequency) {
    suggestions.push({
      id: 'post-launch-monitoring',
      priority: 'low',
      category: 'Continuous Posture',
      title: 'Enable Weekly Drift Monitoring & Discord/Slack Alerts',
      whyItMatters:
        'DNS changes, expired SSL certificates, or new header regressions after deployment are caught automatically by scheduled checks.',
      whatToAdd:
        'Configure a Discord or Slack webhook and turn on Daily/Weekly scheduled drift monitoring under the CI/CD tab (Pro).',
      actionPrompt: `Review post-launch monitoring setup for ${projectLabel}: verify HTTPS certificate expiry, live headers, and webhook alerts stay green across deployments.`,
    });
  }

  suggestions.push({
    id: 'automated-dependency-updates',
    priority: 'low',
    category: 'Supply Chain',
    title: 'Add Dependabot / Renovate Automated Dependency Updates',
    whyItMatters:
      'Scheduled dependency PRs catch upstream CVEs early before they pile up into breaking major upgrades.',
    whatToAdd:
      'Add .github/dependabot.yml (weekly schedule, grouped minor/patch updates) matching your package ecosystem.',
    actionPrompt: `Create .github/dependabot.yml with weekly security and minor/patch dependency update PRs for ${projectLabel}.`,
  });

  suggestions.sort((a, b) => (PRIORITY_ORDER[a.priority] || 9) - (PRIORITY_ORDER[b.priority] || 9));

  return {
    stackProfile,
    stackLabel,
    suggestions,
  };
}

const GROUP_SECTIONS = [
  { key: 'high', label: 'HIGH Priority' },
  { key: 'medium', label: 'MEDIUM Priority' },
  { key: 'low', label: 'LOW Priority' },
];

/**
 * Formats improvement suggestions into a clean Markdown prompt grouped by priority (HIGH -> MEDIUM -> LOW).
 */
export function formatSuggestionsPrompt({
  projectName = 'your app',
  stackLabel = 'Web App',
  suggestions = [],
  filterPriority = 'all',
} = {}) {
  const normalizedFilter = ['high', 'medium', 'low'].includes(String(filterPriority || '').toLowerCase())
    ? String(filterPriority).toLowerCase()
    : 'all';

  const list = Array.isArray(suggestions) ? suggestions : [];
  const filtered =
    normalizedFilter === 'all'
      ? list
      : list.filter((item) => String(item?.priority || '').toLowerCase() === normalizedFilter);

  if (filtered.length === 0) {
    return '';
  }

  const lines = [
    `# Launch Improvement Plan for ${String(projectName || 'your app').trim() || 'your app'} (${stackLabel})`,
    `Priority Scope: ${normalizedFilter === 'all' ? 'ALL (HIGH -> MEDIUM -> LOW)' : normalizedFilter.toUpperCase()}`,
    '',
    'Implement each improvement below while preserving existing features, strict input validation, and clean error/secret hygiene:',
    '',
  ];

  let counter = 1;
  for (const section of GROUP_SECTIONS) {
    const items = filtered.filter(
      (item) => String(item?.priority || '').toLowerCase() === section.key
    );
    if (items.length === 0) continue;

    lines.push(`## ${section.label}`);
    lines.push('');

    for (const item of items) {
      lines.push(`### ${counter}. ${item.title} [${item.category}]`);
      lines.push(`- **Why it matters:** ${item.whyItMatters}`);
      lines.push(`- **What to add:** ${item.whatToAdd}`);
      lines.push(`- **Implementation prompt:** ${item.actionPrompt}`);
      lines.push('');
      counter += 1;
    }
  }

  return lines.join('\n').trim();
}
