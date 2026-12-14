import { mapFindingStandards } from './standardsMapper';

function mapSeverityToSarifLevel(severity) {
  const normalized = String(severity || '').toLowerCase();
  if (normalized === 'critical' || normalized === 'high') return 'error';
  if (normalized === 'medium') return 'warning';
  return 'note';
}

function buildRuleId(finding) {
  const std = mapFindingStandards(finding);
  const slug = String(finding?.title || 'finding')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${std.cweId}/${slug || 'issue'}`;
}

function parseArtifactLocation(targetLocation) {
  const raw = String(targetLocation || '').trim();
  if (!raw || raw.toLowerCase() === 'n/a' || raw.toLowerCase() === 'unknown') {
    return { uri: 'shipcheck-target', startLine: null };
  }

  if (/^https?:\/\//i.test(raw)) {
    return { uri: raw, startLine: null };
  }

  const lineMatch = raw.match(/^(.*?):(\d+)(?::\d+)?$/);
  if (lineMatch) {
    return {
      uri: lineMatch[1].replace(/^\.\//, '') || 'shipcheck-target',
      startLine: Number(lineMatch[2]) || 1,
    };
  }

  return {
    uri: raw.replace(/^\.\//, ''),
    startLine: null,
  };
}

export function buildReportJsonExport(scan) {
  const report = scan?.report_json || {};
  const rawFindings = Array.isArray(report.findings) ? report.findings : [];
  const findings = rawFindings.map((finding) => ({
    ...finding,
    ...mapFindingStandards(finding),
  }));

  return {
    exportedAt: new Date().toISOString(),
    tool: {
      name: 'ShipCheck',
      version: '5.1.0',
    },
    scanId: scan?.id || null,
    projectName: scan?.project_name || 'Untitled Project',
    targetRepo: scan?.target_repo || null,
    targetUrl: scan?.target_url || null,
    auditedAt: scan?.created_at || null,
    scores: {
      overall: scan?.overall_score ?? report.overall_score ?? null,
      code: scan?.code_score ?? report.code_score ?? null,
      live: scan?.live_score ?? report.live_score ?? null,
      verdict: scan?.verdict || report.verdict || null,
    },
    counts: report.counts || null,
    comparison: report.diff || null,
    findings,
  };
}

export function buildSarifReport(scan) {
  const report = scan?.report_json || {};
  const rawFindings = Array.isArray(report.findings) ? report.findings : [];
  const rulesById = new Map();
  const results = [];

  for (const item of rawFindings) {
    const std = mapFindingStandards(item);
    const ruleId = buildRuleId(item);
    const level = mapSeverityToSarifLevel(item.severity);

    if (!rulesById.has(ruleId)) {
      rulesById.set(ruleId, {
        id: ruleId,
        name: String(item.title || 'ShipCheck Finding').slice(0, 120),
        shortDescription: {
          text: String(item.title || 'ShipCheck security or readiness finding'),
        },
        fullDescription: {
          text: String(item.description || item.title || 'ShipCheck finding'),
        },
        help: {
          text: String(
            item.remediation_hint ||
              item.ai_fix_prompt ||
              'Follow ShipCheck remediation guidance and verify configuration.'
          ),
        },
        properties: {
          tags: ['security', std.cweId, std.owaspCategory, String(item.severity || 'info')],
          cwe: std.cweId,
          cweName: std.cweName,
          owasp: std.owaspCategory,
        },
      });
    }

    const { uri, startLine } = parseArtifactLocation(item.target_location);
    const physicalLocation = {
      artifactLocation: { uri },
      ...(startLine ? { region: { startLine } } : {}),
    };

    const messageParts = [String(item.description || item.title || '').trim()];
    if (item.remediation_hint) {
      messageParts.push(`Recommended fix: ${String(item.remediation_hint).trim()}`);
    }

    results.push({
      ruleId,
      level,
      message: {
        text: messageParts.filter(Boolean).join(' '),
      },
      locations: [
        {
          physicalLocation,
        },
      ],
      properties: {
        severity: String(item.severity || 'info'),
        module: item.module || 'shipcheck',
        cweId: std.cweId,
        owaspCategory: std.owaspCategory,
      },
    });
  }

  return {
    $schema:
      'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'ShipCheck',
            semanticVersion: '5.1.0',
            informationUri: 'https://shipcheck-sigma.vercel.app',
            rules: Array.from(rulesById.values()),
          },
        },
        results,
      },
    ],
  };
}
