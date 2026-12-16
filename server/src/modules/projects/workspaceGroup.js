/**
 * Normalizes a workspace group identifier to a clean kebab-case string (max 80 chars), or null.
 */
export function normalizeWorkspaceGroup(rawValue) {
  if (rawValue === null || rawValue === undefined) return null;
  const trimmed = String(rawValue)
    .replace(/<[^>]*>/g, '')
    .trim()
    .toLowerCase();
  if (!trimmed) return null;

  const cleaned = trimmed
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 80)
    .replace(/[-_.]+$/g, '');

  return cleaned || null;
}

/**
 * Classifies a project target into Web, API, Repo, or APK based on URL/name signals.
 */
export function deriveTargetAssetType(project) {
  const name = String(project?.name || '').toLowerCase();
  const repoUrl = String(project?.repo_url || '').toLowerCase();
  const liveUrl = String(project?.live_url || '').toLowerCase();

  if (
    name.includes('apk') ||
    name.includes('android') ||
    repoUrl.includes('android') ||
    liveUrl.endsWith('.apk')
  ) {
    return 'APK';
  }

  if (liveUrl) {
    if (
      /\/\/api[.-]|[-.]api\.|\/api(\/|$)|onrender\.com|railway\.app|fly\.dev/i.test(liveUrl) ||
      /\b(api|backend|server)\b/.test(name)
    ) {
      return 'API';
    }
    return 'Web';
  }

  if (repoUrl) {
    return 'Repo';
  }

  return 'Web';
}

/**
 * Computes combined readiness score and target pills for multi-target workspace groups.
 */
export function buildWorkspaceGroupSummary({ projects = [], selectedProject = null, scans = [] } = {}) {
  const groupKey = normalizeWorkspaceGroup(
    selectedProject?.workspaceGroup ?? selectedProject?.workspace_group ?? null
  );
  if (!groupKey) return null;

  const groupedProjects = projects.filter(
    (item) => normalizeWorkspaceGroup(item?.workspaceGroup ?? item?.workspace_group) === groupKey
  );
  if (groupedProjects.length < 2) return null;

  const targets = groupedProjects.map((target) => {
    const matchingScan = scans.find((scan) => scan?.project_id === target.id) || null;
    const rawScore =
      matchingScan?.overall_score ?? target?.latest_score ?? null;
    const numericScore =
      rawScore !== null && rawScore !== undefined && Number.isFinite(Number(rawScore))
        ? Math.max(0, Math.min(100, Math.round(Number(rawScore))))
        : null;

    return {
      id: target.id,
      name: target.name,
      assetType: deriveTargetAssetType(target),
      score: numericScore,
      scanId: matchingScan?.id || target?.latest_scan_id || null,
      isVerified: Boolean(target.is_verified),
    };
  });

  const scoredTargets = targets.filter((t) => typeof t.score === 'number');
  const combinedScore =
    scoredTargets.length > 0
      ? Math.round(scoredTargets.reduce((sum, item) => sum + item.score, 0) / scoredTargets.length)
      : null;

  return {
    groupKey,
    targetCount: targets.length,
    scoredTargetCount: scoredTargets.length,
    combinedScore,
    targets,
  };
}
