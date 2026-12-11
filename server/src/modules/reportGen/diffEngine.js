function findingKey(finding) {
  return JSON.stringify([
    finding?.module || '',
    finding?.title || '',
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

export function computeScanDiff(currentReport, previousReport) {
  const currentFindings = Array.isArray(currentReport?.findings) ? currentReport.findings : [];
  const previousFindings = Array.isArray(previousReport?.findings) ? previousReport.findings : [];
  const previousByKey = new Map();

  for (const finding of previousFindings) {
    const key = findingKey(finding);
    const matches = previousByKey.get(key) || [];
    matches.push(finding);
    previousByKey.set(key, matches);
  }

  const taggedFindings = currentFindings.map((finding) => {
    const matches = previousByKey.get(findingKey(finding));
    if (matches?.length) {
      matches.shift();
      return { ...finding, status: 'UNCHANGED' };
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
