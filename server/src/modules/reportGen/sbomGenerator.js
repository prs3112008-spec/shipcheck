import crypto from 'node:crypto';

function encodePurlComponent(raw) {
  return encodeURIComponent(String(raw || '').trim());
}

/**
 * Constructs a valid Package URL (purl) supporting scoped npm packages, PyPI, and Maven.
 */
export function buildPackagePurl({ ecosystem = 'npm', name, version }) {
  const eco = String(ecosystem || 'npm').trim().toLowerCase();
  const cleanName = String(name || '').trim();
  const cleanVersion = String(version || '').trim();
  if (!cleanName) return null;

  let purlBase;
  if (eco === 'npm') {
    if (cleanName.startsWith('@') && cleanName.includes('/')) {
      const [scope, pkg] = cleanName.split('/', 2);
      purlBase = `pkg:npm/${encodePurlComponent(scope)}/${encodePurlComponent(pkg)}`;
    } else {
      purlBase = `pkg:npm/${encodePurlComponent(cleanName)}`;
    }
  } else if (eco === 'pypi') {
    purlBase = `pkg:pypi/${encodePurlComponent(cleanName.toLowerCase())}`;
  } else if (eco === 'maven') {
    if (cleanName.includes(':')) {
      const [group, artifact] = cleanName.split(':', 2);
      purlBase = `pkg:maven/${encodePurlComponent(group)}/${encodePurlComponent(artifact)}`;
    } else {
      purlBase = `pkg:maven/${encodePurlComponent(cleanName)}`;
    }
  } else {
    purlBase = `pkg:${encodePurlComponent(eco)}/${encodePurlComponent(cleanName)}`;
  }

  return cleanVersion && cleanVersion !== 'unknown'
    ? `${purlBase}@${encodePurlComponent(cleanVersion)}`
    : purlBase;
}

function buildComponentRef(ecosystem, name, version) {
  return `${String(ecosystem || 'npm').toLowerCase()}:${String(name || '')}@${String(version || 'unknown')}`;
}

function extractVulnerablePkgFromFinding(finding) {
  const title = String(finding?.title || '');
  const desc = String(finding?.description || '');
  const titleMatch = title.match(/^Vulnerable dependency:\s*([^\s(]+)/i);
  if (titleMatch) return titleMatch[1].trim();
  const descMatch = desc.match(/^"([^"@]+(?:\.[^"@]+)*|@[^/]+\/[^@]+)@/);
  if (descMatch) return descMatch[1].trim();
  return null;
}

/**
 * Generates a pure deterministic CycloneDX 1.5 JSON Software Bill of Materials (SBOM).
 * Never fabricates packages when dependency inventory metadata was not recorded.
 */
export function generateCycloneDxSbom(scan = {}, { now = new Date() } = {}) {
  const report = scan?.report_json && typeof scan.report_json === 'object' ? scan.report_json : {};
  const meta = report.meta && typeof report.meta === 'object' ? report.meta : {};
  const rawInventory = Array.isArray(meta.dependencies_inventory)
    ? meta.dependencies_inventory
    : Array.isArray(scan?.dependencies_inventory)
      ? scan.dependencies_inventory
      : [];

  const projectName = String(scan?.project_name || 'ShipCheck Project').trim() || 'ShipCheck Project';
  const timestamp = (now instanceof Date ? now : new Date(now)).toISOString();

  const components = [];
  const refsByPkgName = new Map();
  const seenRefs = new Set();

  for (const dep of rawInventory) {
    const ecosystem = String(dep?.ecosystem || 'npm').trim().toLowerCase();
    const name = String(dep?.name || '').trim();
    const version = String(dep?.version || 'unknown').trim() || 'unknown';
    if (!name) continue;

    const bomRef = buildComponentRef(ecosystem, name, version);
    if (seenRefs.has(bomRef)) continue;
    seenRefs.add(bomRef);

    const purl = buildPackagePurl({ ecosystem, name, version });
    const component = {
      type: 'library',
      'bom-ref': bomRef,
      name,
      version,
      ...(purl ? { purl } : {}),
      ...(dep?.dev ? { scope: 'optional' } : { scope: 'required' }),
    };

    components.push(component);
    if (!refsByPkgName.has(name.toLowerCase())) {
      refsByPkgName.set(name.toLowerCase(), []);
    }
    refsByPkgName.get(name.toLowerCase()).push(bomRef);
  }

  const findings = Array.isArray(report.findings) ? report.findings : [];
  const vulnerabilities = [];

  for (const finding of findings) {
    const title = String(finding?.title || '');
    const isDepVuln =
      title.toLowerCase().startsWith('vulnerable dependency:') ||
      /\b(?:CVE-\d{4}-\d+|GHSA-[a-z0-9-]+)\b/i.test(`${title} ${finding?.description || ''}`);
    if (!isDepVuln) continue;

    const pkgName = extractVulnerablePkgFromFinding(finding);
    const affectedRefs = pkgName ? refsByPkgName.get(pkgName.toLowerCase()) || [] : [];
    const cveOrGhsaMatch = `${title} ${finding?.description || ''}`.match(
      /\b(CVE-\d{4}-\d+|GHSA-[A-Za-z0-9-]+)\b/i
    );

    vulnerabilities.push({
      id: cveOrGhsaMatch
        ? cveOrGhsaMatch[1].toUpperCase()
        : `SHIPCHECK-${crypto.createHash('sha1').update(title).digest('hex').slice(0, 8).toUpperCase()}`,
      source: { name: 'ShipCheck Security Scanner' },
      ratings: [
        {
          severity: String(finding?.severity || 'medium').toLowerCase(),
        },
      ],
      description: String(finding?.description || title),
      recommendation: String(finding?.remediation_hint || ''),
      ...(affectedRefs.length > 0 ? { affects: affectedRefs.map((ref) => ({ ref })) } : {}),
    });
  }

  const properties = [];
  if (components.length === 0) {
    properties.push({
      name: 'shipcheck:sbom:inventory-status',
      value:
        'No dependency inventory was captured for this scan; audit a repository or ZIP containing supported manifests (e.g., package.json) to populate library components.',
    });
  }

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: [
          {
            type: 'application',
            name: 'ShipCheck',
            version: '5.2.0',
          },
        ],
      },
      component: {
        type: 'application',
        name: projectName,
      },
      ...(properties.length > 0 ? { properties } : {}),
    },
    components,
    ...(vulnerabilities.length > 0 ? { vulnerabilities } : {}),
  };
}
