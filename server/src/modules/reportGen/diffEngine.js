const LIVE_MODULES = new Set([
  'liveprobe',
  'edgeandheaders',
  'trustandlegal',
  'leakfuzzer',
  'corscookieanalyzer',
  'authprobe',
  'errorleak',
  'jwtinspector',
  'loadtester',
  'uipolish',
]);

const CODE_MODULES = new Set([
  'codeaudit',
  'secretscanner',
  'depscanner',
  'schemahygiene',
  'uxresilience',
]);

const APK_MODULES = new Set(['androidaudit', 'androidscanner']);

function normalizeDiffFindingTitle(title) {
  const clean = String(title || '');
  if (/^Unknown routes return HTTP 50[234] instead of 404$/i.test(clean)) {
    return 'Unknown routes return HTTP 5xx (Service Unavailable) instead of 404';
  }
  return clean;
}

function findingKey(finding) {
  return JSON.stringify([
    finding?.module || '',
    normalizeDiffFindingTitle(finding?.title || ''),
    finding?.target_location || '',
  ]);
}

function finiteScore(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

function compactFinding(finding, status) {
  const details = { ...finding };
  delete details.ai_fix_prompt;
  return { ...details, status };
}

function isApkTargetRepo(targetRepo) {
  return String(targetRepo || '').trim().toLowerCase().startsWith('apk:');
}

function isZipTargetRepo(targetRepo) {
  return String(targetRepo || '').trim().toLowerCase().startsWith('zip:');
}

function getFindingScope(finding, { isApkReport = false } = {}) {
  const mod = String(finding?.module || '').trim().toLowerCase();
  if (LIVE_MODULES.has(mod)) return 'live';
  if (APK_MODULES.has(mod)) return isApkReport ? 'apk' : 'code';
  if (CODE_MODULES.has(mod)) return 'code';
  if (finding?.file) return 'code';
  return 'live';
}

function analyzeReportScope(report) {
  if (!report || typeof report !== 'object') {
    return {
      isApkReport: false,
      executedScopes: new Set(),
      scopeLabel: 'Unknown',
    };
  }

  const findings = Array.isArray(report.findings) ? report.findings : [];
  const rawRepo = String(report.target_repo || '').trim();
  const rawUrl = String(report.target_url || '').trim();
  const isApk = isApkTargetRepo(rawRepo);
  const isZip = isZipTargetRepo(rawRepo);
  const hasCodeScore = finiteScore(report.code_score) !== null;
  const hasLiveScore = finiteScore(report.live_score) !== null;
  const hasExplicitMetadata =
    Boolean(rawRepo) ||
    Boolean(rawUrl) ||
    report.code_score !== undefined ||
    report.live_score !== undefined;

  const executedScopes = new Set();

  if (hasExplicitMetadata) {
    if (isApk) {
      executedScopes.add('apk');
    } else if (rawRepo || hasCodeScore) {
      executedScopes.add('code');
    }
    if (rawUrl || hasLiveScore) {
      executedScopes.add('live');
    }
  } else {
    const inferredApk = findings.some((f) => APK_MODULES.has(String(f?.module || '').toLowerCase())) &&
      !findings.some((f) => CODE_MODULES.has(String(f?.module || '').toLowerCase()));
    for (const f of findings) {
      executedScopes.add(getFindingScope(f, { isApkReport: inferredApk }));
    }
    return {
      isApkReport: inferredApk,
      executedScopes,
      scopeLabel: formatScopeLabel({
        isApk: inferredApk,
        isZip: false,
        hasCode: executedScopes.has('code'),
        hasLive: executedScopes.has('live'),
      }),
    };
  }

  return {
    isApkReport: isApk,
    executedScopes,
    scopeLabel: formatScopeLabel({
      isApk,
      isZip,
      hasCode: executedScopes.has('code'),
      hasLive: executedScopes.has('live'),
    }),
  };
}

function formatScopeLabel({ isApk, isZip, hasCode, hasLive }) {
  if (isApk && hasLive) return 'APK + Live';
  if (isApk) return 'APK';
  if (hasCode && hasLive) return isZip ? 'ZIP + Live' : 'Repo + Live';
  if (hasCode) return isZip ? 'ZIP' : 'Repo';
  if (hasLive) return 'Live Only';
  return 'Audit';
}

export function computeScanDiff(currentReport, previousReport) {
  const currentFindings = Array.isArray(currentReport?.findings) ? currentReport.findings : [];
  const previousFindings = Array.isArray(previousReport?.findings) ? previousReport.findings : [];

  const currentScopeInfo = analyzeReportScope(currentReport);
  const previousScopeInfo = analyzeReportScope(previousReport);

  const overlappingScopes = new Set(
    [...currentScopeInfo.executedScopes].filter((scope) =>
      previousScopeInfo.executedScopes.has(scope)
    )
  );
  const skippedPreviousScopes = [...previousScopeInfo.executedScopes].filter(
    (scope) => !currentScopeInfo.executedScopes.has(scope)
  );
  const scopeChanged = Boolean(previousReport && skippedPreviousScopes.length > 0);

  const previousByKey = new Map();

  for (const finding of previousFindings) {
    const scope = getFindingScope(finding, { isApkReport: previousScopeInfo.isApkReport });
    // Only findings from scopes that also ran in the current scan can be compared or marked FIXED.
    if (!overlappingScopes.has(scope)) continue;
    const key = findingKey(finding);
    const matches = previousByKey.get(key) || [];
    matches.push(finding);
    previousByKey.set(key, matches);
  }

  const taggedFindings = currentFindings.map((finding) => {
    const scope = getFindingScope(finding, { isApkReport: currentScopeInfo.isApkReport });
    if (overlappingScopes.has(scope)) {
      const matches = previousByKey.get(findingKey(finding));
      if (matches?.length) {
        matches.shift();
        return { ...finding, status: 'UNCHANGED' };
      }
    }

    return { ...finding, status: 'NEW' };
  });

  const fixedFindings = [...previousByKey.values()]
    .flat()
    .map((finding) => compactFinding(finding, 'FIXED'));
  const newFindings = taggedFindings
    .filter((finding) => finding.status === 'NEW')
    .map((finding) => compactFinding(finding, 'NEW'));
  const unchangedFindings = taggedFindings
    .filter((finding) => finding.status === 'UNCHANGED')
    .map((finding) => compactFinding(finding, 'UNCHANGED'));
  const previousScore = finiteScore(previousReport?.overall_score);
  const currentScore = finiteScore(currentReport?.overall_score);
  const scoreDelta =
    previousScore !== null && currentScore !== null ? currentScore - previousScore : null;

  const scopeNotice = scopeChanged
    ? `Scan target changed (${previousScopeInfo.scopeLabel} → ${currentScopeInfo.scopeLabel}) — only overlapping checks were compared; previous target findings were not re-checked.`
    : null;

  return {
    has_previous: Boolean(previousReport),
    previous_score: previousScore,
    current_score: currentScore,
    score_delta: scoreDelta,
    trend:
      !previousReport
        ? 'baseline'
        : scoreDelta === null
          ? 'unavailable'
          : scoreDelta > 0
            ? 'improved'
            : scoreDelta < 0
              ? 'regressed'
              : 'unchanged',
    previous_verdict: previousReport?.verdict || null,
    current_verdict: currentReport?.verdict || null,
    verdict_changed: Boolean(
      previousReport?.verdict &&
        currentReport?.verdict &&
        previousReport.verdict !== currentReport.verdict
    ),
    scope_changed: scopeChanged,
    previous_scope_label: previousReport ? previousScopeInfo.scopeLabel : null,
    current_scope_label: currentScopeInfo.scopeLabel,
    overlapping_scopes: [...overlappingScopes],
    skipped_previous_scopes: skippedPreviousScopes,
    scope_notice: scopeNotice,
    summary: {
      fixed_count: fixedFindings.length,
      new_count: newFindings.length,
      unchanged_count: unchangedFindings.length,
    },
    tagged_findings: taggedFindings,
    new_findings: newFindings,
    unchanged_findings: unchangedFindings,
    fixed_findings: fixedFindings,
    resolved_findings: fixedFindings,
  };
}
