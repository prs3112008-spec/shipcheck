import crypto from 'node:crypto';

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildCertificateId(token) {
  const hash = crypto
    .createHash('sha256')
    .update(String(token || 'shipcheck'))
    .digest('hex')
    .toUpperCase();
  return `SC-${hash.slice(0, 4)}-${hash.slice(4, 8)}`;
}

export function sanitizeProjectDisplayName(rawName) {
  let text = String(rawName ?? '').trim();
  if (!text) return 'ShipCheck Project';

  // If someone stored a full GitHub/HTTP repo URL as project_name, extract safe repo slug
  const ghMatch = text.match(/^https?:\/\/(?:www\.)?github\.com\/[^/]+\/([^/?#]+)/i);
  if (ghMatch?.[1]) {
    text = ghMatch[1].replace(/\.git$/i, '');
  } else if (/^https?:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      text = parsed.hostname || 'Web Application';
    } catch {
      text = 'ShipCheck Project';
    }
  }

  text = text
    .replace(/<[^>]*>/g, '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
    .replace(/\b(?:Bearer\s+\S+|gh[pousr]_[A-Za-z0-9_]+|sk_(?:live|test)_[A-Za-z0-9]+|sc_live_[A-Za-z0-9]+)\b/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return 'ShipCheck Project';
  return text.slice(0, 80);
}

export function formatUtcTimestamp(rawDate) {
  const parsed = rawDate ? new Date(rawDate) : new Date();
  const safe = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(safe.getUTCDate()).padStart(2, '0');
  const month = months[safe.getUTCMonth()];
  const year = safe.getUTCFullYear();
  const hours = String(safe.getUTCHours()).padStart(2, '0');
  const mins = String(safe.getUTCMinutes()).padStart(2, '0');
  return {
    iso: safe.toISOString(),
    formattedUtc: `${day} ${month} ${year}, ${hours}:${mins} UTC`,
  };
}

export function resolveCertificateStatus(score) {
  const n = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  if (n >= 80) {
    return { status: 'READY TO SHIP', colorHex: '#10b981', pillBg: '#064e3b', pillBorder: '#059669' };
  }
  if (n >= 50) {
    return { status: 'NEEDS FIXES', colorHex: '#f59e0b', pillBg: '#451a03', pillBorder: '#d97706' };
  }
  return { status: 'BLOCKED', colorHex: '#f43f5e', pillBg: '#4c0519', pillBorder: '#e11d48' };
}

export function buildExecutedChecks(scanRow = {}) {
  const report = scanRow.report_json && typeof scanRow.report_json === 'object' ? scanRow.report_json : {};
  const meta = report.meta && typeof report.meta === 'object' ? report.meta : {};
  const attackSurface =
    report.attackSurface && typeof report.attackSurface === 'object' ? report.attackSurface : {};
  const isApk = String(scanRow.target_repo || '').trim().toLowerCase().startsWith('apk:');

  const hasCodeScore = scanRow.code_score !== null && scanRow.code_score !== undefined;
  const hasLiveScore = scanRow.live_score !== null && scanRow.live_score !== undefined;

  const candidates = [
    {
      key: 'static_code',
      label: 'Static Code & Secret Audit',
      ran:
        !isApk &&
        (hasCodeScore || Number(meta.files_scanned || 0) > 0 || Number(meta.packages_checked || 0) > 0),
    },
    {
      key: 'android_apk',
      label: 'Android .apk & Manifest Audit',
      ran: isApk,
    },
    {
      key: 'live_headers',
      label: 'Live HTTPS, Headers & Edge Trust',
      ran: Boolean(meta.headers_summary) || hasLiveScore,
    },
    {
      key: 'leak_fuzzer',
      label: 'Sensitive Path & Source-Map Probe',
      ran: Boolean(attackSurface?.leakFuzzer && Number(attackSurface.leakFuzzer.checkedPaths || 0) > 0),
    },
    {
      key: 'cors_cookies',
      label: 'CORS & Set-Cookie Hygiene',
      ran: Boolean(attackSurface?.cors?.tested),
    },
    {
      key: 'reachability',
      label: 'AI Reachability Triage',
      ran: Boolean(report.reachability?.verifiedAt),
    },
    {
      key: 'sbom',
      label: 'CycloneDX 1.5 Dependency Inventory',
      ran: Array.isArray(meta.dependencies_inventory) && meta.dependencies_inventory.length > 0,
    },
    {
      key: 'load_test',
      label: 'Bounded Load & Stress Test',
      ran: Boolean(meta.load_test || report.loadTest),
    },
  ];

  return candidates.filter((item) => item.ran).map(({ key, label }) => ({ key, label, passed: true }));
}

export const DEFAULT_PUBLIC_SITE_URL = 'https://shipcheck-sigma.vercel.app';
export const DEFAULT_PUBLIC_SITE_HOST = 'shipcheck-sigma.vercel.app';

function normalizeBaseUrl(rawUrl, fallback) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(cleaned)) return cleaned;
  return fallback;
}

export function resolvePublicSiteOrigin(rawUrl) {
  const firstEntry = String(rawUrl || '').split(',')[0].trim();
  const normalized = normalizeBaseUrl(firstEntry, DEFAULT_PUBLIC_SITE_URL);
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1'
    ) {
      return DEFAULT_PUBLIC_SITE_URL;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return DEFAULT_PUBLIC_SITE_URL;
  }
}

/**
 * Builds a strictly sanitized public Readiness Certificate payload.
 * Never exposes private repo URLs, file paths, env vars, unfixed finding titles/descriptions,
 * stack traces, emails, or tokens.
 */
export function buildPublicCertificate(
  scanRow,
  {
    clientBaseUrl = process.env.CLIENT_URL || DEFAULT_PUBLIC_SITE_URL,
    apiBaseUrl = process.env.RENDER_EXTERNAL_URL || process.env.API_PUBLIC_URL || 'https://shipcheck-api.onrender.com',
  } = {}
) {
  if (!scanRow || scanRow.is_public !== true || !scanRow.public_slug) {
    return null;
  }

  const token = String(scanRow.public_slug).trim().toLowerCase();
  const report = scanRow.report_json && typeof scanRow.report_json === 'object' ? scanRow.report_json : {};

  const overallScore = Math.max(
    0,
    Math.min(100, Math.round(Number(scanRow.overall_score ?? report.overall_score ?? 0) || 0))
  );
  const codeScore =
    scanRow.code_score !== null && scanRow.code_score !== undefined
      ? Math.max(0, Math.min(100, Math.round(Number(scanRow.code_score))))
      : null;
  const liveScore =
    scanRow.live_score !== null && scanRow.live_score !== undefined
      ? Math.max(0, Math.min(100, Math.round(Number(scanRow.live_score))))
      : null;

  const { status, colorHex } = resolveCertificateStatus(overallScore);
  const projectName = sanitizeProjectDisplayName(scanRow.project_name);
  const rawTimestamp = scanRow.created_at ?? scanRow.scannedAt ?? scanRow.scanned_at;
  const { iso: scannedAtIso, formattedUtc } = formatUtcTimestamp(rawTimestamp);

  const rawFixed =
    report?.diff?.summary?.fixed_count ??
    (Array.isArray(report?.diff?.fixed_findings) ? report.diff.fixed_findings.length : 0);
  const issuesFixedCount = Math.max(0, Number(rawFixed) || 0);
  const scoreDelta =
    typeof report?.diff?.score_delta === 'number' && Number.isFinite(report.diff.score_delta)
      ? Math.round(report.diff.score_delta)
      : null;

  const executedChecks = buildExecutedChecks(scanRow);
  const certificateId = buildCertificateId(token);

  const safeClientBase = resolvePublicSiteOrigin(clientBaseUrl);
  const publicSiteHost = (() => {
    try {
      return new URL(safeClientBase).hostname || DEFAULT_PUBLIC_SITE_HOST;
    } catch {
      return DEFAULT_PUBLIC_SITE_HOST;
    }
  })();
  const safeApiBase = normalizeBaseUrl(apiBaseUrl, 'https://shipcheck-api.onrender.com');

  return {
    certificateId,
    token,
    issuer: 'ShipCheck',
    publicSiteUrl: safeClientBase,
    publicSiteHost,
    projectName,
    overallScore,
    codeScore,
    liveScore,
    status,
    statusColorHex: colorHex,
    scannedAt: scannedAtIso,
    scannedAtIso,
    scannedAtUtc: formattedUtc,
    issuesFixedCount,
    scoreDelta,
    executedChecks,
    verificationUrl: `${safeClientBase}/certificate/${token}`,
    previewShareUrl: `${safeApiBase}/api/public/certificate/${token}/preview`,
    ogImageUrl: `${safeApiBase}/api/public/certificate/${token}/og.svg`,
    disclaimer: `Automated point-in-time pre-launch snapshot verified by ShipCheck on ${formattedUtc}. Not a manual penetration test, SOC 2, or ISO 27001 certification.`,
  };
}

export function buildCertificateOgSvg(cert) {
  const safeName = escapeXml(cert.projectName);
  const safeId = escapeXml(cert.certificateId);
  const safeDate = escapeXml(cert.scannedAtUtc);
  const safeStatus = escapeXml(cert.status);
  const { colorHex, pillBg, pillBorder } = resolveCertificateStatus(cert.overallScore);
  const score = Math.max(0, Math.min(100, Number(cert.overallScore) || 0));

  const checksToShow = Array.isArray(cert.executedChecks) ? cert.executedChecks.slice(0, 4) : [];
  const checkPillsSvg = checksToShow
    .map((chk, idx) => {
      const y = 335 + idx * 42;
      return `
        <g transform="translate(72, ${y})">
          <rect x="0" y="0" width="560" height="32" rx="8" fill="#18181b" stroke="#27272a" stroke-width="1" />
          <circle cx="18" cy="16" r="6" fill="#10b981" fill-opacity="0.2" stroke="#10b981" stroke-width="1.5" />
          <path d="M15 16 L17.5 18.5 L21.5 13.5" fill="none" stroke="#34d399" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          <text x="34" y="21" fill="#e4e4e7" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="14" font-weight="600">${escapeXml(
            chk.label
          )}</text>
        </g>
      `;
    })
    .join('');

  const deltaLabel =
    cert.issuesFixedCount > 0
      ? `${cert.issuesFixedCount} issue${cert.issuesFixedCount === 1 ? '' : 's'} fixed since prior scan`
      : typeof cert.scoreDelta === 'number' && cert.scoreDelta > 0
      ? `+${cert.scoreDelta} pts since prior scan`
      : 'Point-in-time automated readiness verification';

  // Ring geometry: r = 92, C = 2*pi*92 = 578.05
  const circumference = 578.05;
  const dashOffset = (circumference * (1 - score / 100)).toFixed(2);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${safeName} ShipCheck Readiness Certificate ${score}/100">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#09090b" />
      <stop offset="100%" stop-color="#111827" />
    </linearGradient>
    <radialGradient id="glowGrad" cx="0.82" cy="0.45" r="0.45">
      <stop offset="0%" stop-color="${colorHex}" stop-opacity="0.22" />
      <stop offset="100%" stop-color="#09090b" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1200" height="630" fill="url(#bgGrad)" />
  <rect width="1200" height="630" fill="url(#glowGrad)" />
  <rect x="28" y="28" width="1144" height="574" rx="24" fill="#09090b" fill-opacity="0.72" stroke="#27272a" stroke-width="2" />

  <!-- Top Header -->
  <g transform="translate(72, 68)">
    <rect x="0" y="0" width="38" height="38" rx="10" fill="#064e3b" stroke="#10b981" stroke-width="1.5" />
    <text x="19" y="25" text-anchor="middle" fill="#34d399" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="16" font-weight="700">&gt;_</text>
    <text x="52" y="25" fill="#f4f4f5" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="22" font-weight="800" letter-spacing="-0.4">ShipCheck</text>
    <text x="180" y="24" fill="#a1a1aa" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="14" font-weight="600" letter-spacing="1.4">PRE-LAUNCH READINESS CERTIFICATE</text>
  </g>

  <g transform="translate(930, 72)">
    <rect x="0" y="0" width="198" height="32" rx="16" fill="#18181b" stroke="#3f3f46" stroke-width="1" />
    <text x="99" y="21" text-anchor="middle" fill="#d4d4d8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700">${safeId}</text>
  </g>

  <!-- Project Name & Status -->
  <text x="72" y="182" fill="#ffffff" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="44" font-weight="800" letter-spacing="-0.8">${safeName}</text>

  <g transform="translate(72, 210)">
    <rect x="0" y="0" width="210" height="36" rx="18" fill="${pillBg}" stroke="${pillBorder}" stroke-width="1.5" />
    <text x="105" y="23" text-anchor="middle" fill="${colorHex}" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="14" font-weight="800" letter-spacing="0.8">${safeStatus}</text>
    <text x="230" y="23" fill="#a1a1aa" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="16" font-weight="500">${escapeXml(
      deltaLabel
    )}</text>
  </g>

  <text x="72" y="294" fill="#71717a" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2">EXECUTED AUTOMATED CHECKS · ${safeDate}</text>
  ${checkPillsSvg}

  <!-- Score Ring -->
  <g transform="translate(965, 315)">
    <circle cx="0" cy="0" r="118" fill="#18181b" stroke="#27272a" stroke-width="2" />
    <circle cx="0" cy="0" r="92" fill="none" stroke="#27272a" stroke-width="16" />
    <circle cx="0" cy="0" r="92" fill="none" stroke="${colorHex}" stroke-width="16" stroke-linecap="round"
      stroke-dasharray="${circumference}" stroke-dashoffset="${dashOffset}" transform="rotate(-90)" />
    <text x="0" y="14" text-anchor="middle" fill="#ffffff" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="60" font-weight="800">${score}</text>
    <text x="0" y="44" text-anchor="middle" fill="#a1a1aa" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="16" font-weight="600">OUT OF 100</text>
  </g>

  <!-- Footer -->
  <line x1="72" y1="538" x2="1128" y2="538" stroke="#27272a" stroke-width="1" />
  <text x="72" y="570" fill="#71717a" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif" font-size="13">Automated point-in-time pre-launch snapshot verified by ShipCheck. Not a manual pentest, SOC 2, or ISO 27001 certification.</text>
  <text x="1128" y="570" text-anchor="end" fill="#34d399" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700">${escapeXml(
    cert.publicSiteHost || DEFAULT_PUBLIC_SITE_HOST
  )}</text>
</svg>`;
}

export function buildCertificatePreviewHtml(cert) {
  const title = `${cert.projectName} — ShipCheck Readiness Score ${cert.overallScore}/100`;
  const checkSummary =
    cert.executedChecks.length > 0
      ? `${cert.executedChecks.length} automated security & edge checks completed`
      : 'Automated pre-launch readiness snapshot';
  const description = `${cert.status} (${cert.overallScore}/100) · ${checkSummary} on ${cert.scannedAtUtc}.`;

  const eTitle = escapeHtml(title);
  const eDesc = escapeHtml(description);
  const eOgImg = escapeHtml(cert.ogImageUrl);
  const eShareUrl = escapeHtml(cert.previewShareUrl);
  const eTargetUrl = escapeHtml(cert.verificationUrl);
  const eDisclaimer = escapeHtml(cert.disclaimer);
  const eCertId = escapeHtml(cert.certificateId);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${eTitle}</title>
  <meta name="description" content="${eDesc}" />
  <meta property="og:title" content="${eTitle}" />
  <meta property="og:description" content="${eDesc}" />
  <meta property="og:image" content="${eOgImg}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:url" content="${eShareUrl}" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="ShipCheck" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${eTitle}" />
  <meta name="twitter:description" content="${eDesc}" />
  <meta name="twitter:image" content="${eOgImg}" />
  <meta http-equiv="refresh" content="0;url=${eTargetUrl}" />
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f4f5; margin: 0; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 540px; width: 100%; background: #18181b; border: 1px solid #27272a; border-radius: 16px; padding: 28px; }
    .badge { display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: .06em; color: #34d399; background: rgba(16,185,129,.12); border: 1px solid rgba(16,185,129,.3); padding: 4px 10px; border-radius: 999px; }
    h1 { font-size: 22px; margin: 14px 0 8px; }
    p { font-size: 14px; color: #a1a1aa; line-height: 1.5; }
    a.btn { display: inline-block; margin-top: 16px; background: #10b981; color: #052e16; font-weight: 700; text-decoration: none; padding: 10px 18px; border-radius: 10px; font-size: 14px; }
    .disc { margin-top: 18px; font-size: 12px; color: #71717a; border-top: 1px solid #27272a; padding-top: 12px; }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">SHIPCHECK VERIFICATION · ${eCertId}</span>
    <h1>${eTitle}</h1>
    <p>${eDesc}</p>
    <a class="btn" href="${eTargetUrl}">Open Full Verification Certificate</a>
    <p class="disc">${eDisclaimer}</p>
  </main>
</body>
</html>`;
}
