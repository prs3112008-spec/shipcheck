const STANDARD_RULES = [
  {
    match: ({ title, moduleName, description }) =>
      moduleName === 'secretscanner' ||
      /hardcoded|secret|api key|private key|credential|service role|service_role|jwt secret|env var|client bundle|\.env\b/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-798',
    cweName: 'Use of Hard-coded Credentials',
    owaspCategory: 'OWASP A07:2021',
  },
  {
    match: ({ title, moduleName, description }) =>
      moduleName === 'authprobe' ||
      /broken access|unauthenticated|rbac|protected route|authorization|unauthorized access|admin route/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-284',
    cweName: 'Improper Access Control',
    owaspCategory: 'OWASP A01:2021',
  },
  {
    match: ({ title, description }) =>
      /sql injection|raw sql|parameterized|sqli/i.test(`${title} ${description}`),
    cweId: 'CWE-89',
    cweName: 'Improper Neutralization of Special Elements in SQL Command',
    owaspCategory: 'OWASP A03:2021',
  },
  {
    match: ({ title, description }) =>
      /\bxss\b|cross-site scripting|dangerouslysetinnerhtml|innerhtml|eval\(/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-79',
    cweName: 'Improper Neutralization of Input During Web Page Generation',
    owaspCategory: 'OWASP A03:2021',
  },
  {
    match: ({ title, moduleName, description }) =>
      moduleName === 'depscanner' ||
      /vulnerab|advisory|\bcve\b|outdated package|dependency|dependencies|npm audit/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-1395',
    cweName: 'Dependency on Vulnerable Third-Party Component',
    owaspCategory: 'OWASP A06:2021',
  },
  {
    match: ({ title, description }) =>
      /clickjacking|x-frame-options|frame-ancestors/i.test(`${title} ${description}`),
    cweId: 'CWE-1021',
    cweName: 'Improper Restriction of Rendered UI Layers or Frames',
    owaspCategory: 'OWASP A05:2021',
  },
  {
    match: ({ title, description }) =>
      /rate limit|429|throttl|brute force/i.test(`${title} ${description}`),
    cweId: 'CWE-770',
    cweName: 'Allocation of Resources Without Limits or Throttling',
    owaspCategory: 'OWASP A04:2021',
  },
  {
    match: ({ title, moduleName, description }) =>
      moduleName === 'loadtester' ||
      moduleName === 'uxresilience' ||
      /timeout|abortcontroller|loading|empty-state|latency|p95|p99|throughput|over 500 kb|500 kb|heavy image|large image/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-400',
    cweName: 'Uncontrolled Resource Consumption',
    owaspCategory: 'OWASP A05:2021',
  },
  {
    match: ({ title, description }) =>
      /cookie consent|set-cookie|tracking script|privacy policy/i.test(`${title} ${description}`),
    cweId: 'CWE-359',
    cweName: 'Exposure of Private Personal Information to an Unauthorized Actor',
    owaspCategory: 'OWASP A01:2021',
  },
  {
    match: ({ title, moduleName, description }) =>
      moduleName === 'edgeandheaders' ||
      /\bcsp\b|content-security-policy|\bhsts\b|strict-transport|referrer-policy|x-content-type-options|security header|\bcors\b|https|ssl|tls/i.test(
        `${title} ${description}`
      ),
    cweId: 'CWE-693',
    cweName: 'Protection Mechanism Failure',
    owaspCategory: 'OWASP A05:2021',
  },
];

const FALLBACK_STANDARD = {
  cweId: 'CWE-200',
  cweName: 'Exposure of Sensitive Information to an Unauthorized Actor',
  owaspCategory: 'OWASP A05:2021',
};

/**
 * Maps a ShipCheck finding to CWE and OWASP Top 10 metadata.
 */
export function mapFindingStandards(finding) {
  if (!finding || typeof finding !== 'object') {
    return { ...FALLBACK_STANDARD };
  }

  if (finding.cweId && finding.owaspCategory) {
    return {
      cweId: finding.cweId,
      cweName: finding.cweName || finding.cweId,
      owaspCategory: finding.owaspCategory,
    };
  }

  const context = {
    title: String(finding.title || ''),
    description: String(finding.description || ''),
    moduleName: String(finding.module || '').toLowerCase(),
  };

  for (const rule of STANDARD_RULES) {
    if (rule.match(context)) {
      return {
        cweId: rule.cweId,
        cweName: rule.cweName,
        owaspCategory: rule.owaspCategory,
      };
    }
  }

  return { ...FALLBACK_STANDARD };
}

export function enrichFindingsWithStandards(findings) {
  if (!Array.isArray(findings)) return [];
  return findings.map((finding) => ({
    ...finding,
    ...mapFindingStandards(finding),
  }));
}
