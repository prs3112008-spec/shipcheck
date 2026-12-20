export const CONFIG_FILE_KEYS = [
  'vercel.json',
  '.env.example',
  'robots.txt',
  'sitemap.xml',
  'security.txt',
  '.shipcheck.yml',
];

function resolveOriginAndHost(liveUrl) {
  const raw = String(liveUrl || '').trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return {
          origin: parsed.origin,
          hostname: parsed.hostname.toLowerCase(),
        };
      }
    } catch {
      // Fall back cleanly to neutral example domain
    }
  }
  return {
    origin: 'https://example.com',
    hostname: 'example.com',
  };
}

function placeholderForEnvKey(keyName) {
  const upper = String(keyName || '').toUpperCase();
  if (upper === 'PORT') return '5000';
  if (upper.includes('DATABASE_URL')) return 'postgresql://<user>:<password>@<host>:5432/<db>';
  if (upper === 'JWT_SECRET') return 'change-me-in-production';
  if (upper.endsWith('_URL') || upper.includes('ORIGIN')) return 'https://your-service.example.com';
  if (upper.includes('EMAIL') || upper.includes('MAIL_FROM')) return 'noreply@example.com';
  if (upper.includes('SECRET') || upper.includes('PASSWORD') || upper.includes('TOKEN')) {
    return 'change-me-in-production';
  }
  return 'YOUR_API_KEY_HERE';
}

function extractEnvKeysFromFindings(findings, explicitKeys = []) {
  const keys = new Set(
    (Array.isArray(explicitKeys) ? explicitKeys : [])
      .map((k) => String(k || '').trim())
      .filter((k) => /^[A-Z][A-Z0-9_]{1,63}$/.test(k))
  );

  const envRefRegex = /\b(?:process\.env|import\.meta\.env)\.([A-Z][A-Z0-9_]{1,63})\b/g;
  const knownVarRegex =
    /\b((?:VITE|NEXT_PUBLIC|REACT_APP|SUPABASE|STRIPE)_[A-Z0-9_]{2,50}|DATABASE_URL|JWT_SECRET|GEMINI_API_KEY|BREVO_API_KEY|API_KEY|WEBHOOK_SECRET)\b/g;

  for (const finding of Array.isArray(findings) ? findings : []) {
    const haystack = [
      finding?.title,
      finding?.description,
      finding?.target_location,
      finding?.remediation_hint,
    ]
      .filter(Boolean)
      .join(' ');

    envRefRegex.lastIndex = 0;
    let match;
    while ((match = envRefRegex.exec(haystack)) !== null) {
      keys.add(match[1]);
    }

    knownVarRegex.lastIndex = 0;
    while ((match = knownVarRegex.exec(haystack)) !== null) {
      keys.add(match[1]);
    }
  }

  if (keys.size === 0) {
    return ['PORT', 'DATABASE_URL', 'JWT_SECRET'];
  }

  return Array.from(keys).sort();
}

/**
 * Generates deterministic ready-to-drop configuration and security files for a ShipCheck project.
 */
export function generateFixFiles({
  projectName = 'ShipCheck Project',
  liveUrl = '',
  findings = [],
  envKeys = [],
} = {}) {
  const { origin, hostname } = resolveOriginAndHost(liveUrl);
  const now = new Date();
  const todayDate = now.toISOString().slice(0, 10);
  const oneYearLater = new Date(now.getTime());
  oneYearLater.setUTCFullYear(oneYearLater.getUTCFullYear() + 1);
  const expiresIso = oneYearLater.toISOString();

  const vercelConfig = {
    headers: [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          },
        ],
      },
    ],
    rewrites: [
      {
        source: '/(.*)',
        destination: '/index.html',
      },
    ],
  };

  const extractedVars = extractEnvKeysFromFindings(findings, envKeys);
  const envExampleContent = [
    `# ${String(projectName || 'ShipCheck Project').trim()} — Environment Variables Template`,
    '# Copy to .env for local development and set real values in your hosting dashboard.',
    '# Never commit real secrets or private keys to Git.',
    '',
    ...extractedVars.map((key) => `${key}=${placeholderForEnvKey(key)}`),
    '',
  ].join('\n');

  const robotsContent = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');

  const sitemapPaths = [
    { path: '/', priority: '1.0', changefreq: 'weekly' },
    { path: '/about', priority: '0.7', changefreq: 'monthly' },
    { path: '/privacy', priority: '0.5', changefreq: 'yearly' },
    { path: '/terms', priority: '0.5', changefreq: 'yearly' },
  ];
  const sitemapContent = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapPaths.map(
      ({ path, priority, changefreq }) =>
        `  <url>\n    <loc>${origin}${path}</loc>\n    <lastmod>${todayDate}</lastmod>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`
    ),
    '</urlset>',
    '',
  ].join('\n');

  const securityTxtContent = [
    `# Security Policy for ${String(projectName || hostname).trim()} (RFC 9116)`,
    `Contact: mailto:security@${hostname}`,
    `Expires: ${expiresIso}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    '',
  ].join('\n');

  const shipcheckPolicyContent = [
    `# ShipCheck Policy-as-Code (${String(projectName || hostname).trim()})`,
    'version: 1',
    'min_score: 80',
    'fail_on: [critical, high]',
    '',
    '# Optional scoped suppressions (always require a reason + expires date):',
    '# ignore_findings:',
    '#   - title: "Public API schema exposed at /openapi.json"',
    '#     reason: "Intentional public API documentation"',
    '#     expires: "2027-06-30"',
    '',
    'checks:',
    '  require_env_example: true',
    '  require_seo_tags: true',
    '',
  ].join('\n');

  return {
    'vercel.json': {
      key: 'vercel.json',
      filename: 'vercel.json',
      targetHint: 'Save to project root (vercel.json)',
      mimeType: 'application/json;charset=utf-8',
      content: `${JSON.stringify(vercelConfig, null, 2)}\n`,
    },
    '.env.example': {
      key: '.env.example',
      filename: '.env.example',
      targetHint: 'Save to project root (.env.example)',
      mimeType: 'text/plain;charset=utf-8',
      content: envExampleContent,
    },
    'robots.txt': {
      key: 'robots.txt',
      filename: 'robots.txt',
      targetHint: 'Save to public/robots.txt',
      mimeType: 'text/plain;charset=utf-8',
      content: robotsContent,
    },
    'sitemap.xml': {
      key: 'sitemap.xml',
      filename: 'sitemap.xml',
      targetHint: 'Save to public/sitemap.xml',
      mimeType: 'application/xml;charset=utf-8',
      content: sitemapContent,
    },
    'security.txt': {
      key: 'security.txt',
      filename: 'security.txt',
      targetHint: 'Save to public/.well-known/security.txt',
      mimeType: 'text/plain;charset=utf-8',
      content: securityTxtContent,
    },
    '.shipcheck.yml': {
      key: '.shipcheck.yml',
      filename: '.shipcheck.yml',
      targetHint: 'Save to repository root (.shipcheck.yml)',
      mimeType: 'text/yaml;charset=utf-8',
      content: shipcheckPolicyContent,
    },
  };
}

/**
 * Maps a ShipCheck audit finding to one of the 5 auto-generated config filenames, or null.
 */
export function matchFindingToConfigKey(finding) {
  if (!finding || typeof finding !== 'object') return null;

  const text = [
    finding.title,
    finding.description,
    finding.target_location,
    finding.remediation_hint,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (text.includes('security.txt')) return 'security.txt';
  if (text.includes('robots.txt')) return 'robots.txt';
  if (text.includes('sitemap.xml')) return 'sitemap.xml';

  if (
    text.includes('.env.example') ||
    text.includes('process.env.') ||
    text.includes('import.meta.env.') ||
    /\bhardcoded\b.*\b(secret|key|token)\b/.test(text) ||
    /\bexposed\b.*\b(env|key)\b/.test(text)
  ) {
    return '.env.example';
  }

  if (
    text.includes('vercel.json') ||
    text.includes('strict-transport-security') ||
    text.includes('hsts') ||
    text.includes('content-security-policy') ||
    /\bcsp\b/.test(text) ||
    text.includes('x-frame-options') ||
    text.includes('clickjacking') ||
    text.includes('x-content-type-options') ||
    text.includes('nosniff') ||
    text.includes('referrer-policy') ||
    text.includes('permissions-policy') ||
    text.includes('unknown routes return http 200')
  ) {
    return 'vercel.json';
  }

  return null;
}
