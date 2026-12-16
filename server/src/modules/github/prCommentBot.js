import { generateFindingPatchDiff } from '../fixGenerator/patchDiffGenerator.js';
import { mapFindingStandards } from '../reportGen/standardsMapper.js';

export const PR_BOT_MARKER = '<!-- shipcheck-pr-bot -->';

const SEVERITY_ORDER = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * Extracts { owner, repo } from a GitHub HTTPS URL or owner/repo slug.
 */
export function parseGithubOwnerRepo(repoUrl) {
  const raw = String(repoUrl || '').trim();
  if (!raw) return null;

  const urlMatch = raw.match(
    /^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?\/?(?:[?#].*)?$/i
  );
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }

  const slugMatch = raw.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/);
  if (slugMatch) {
    return { owner: slugMatch[1], repo: slugMatch[2] };
  }

  return null;
}

/**
 * Renders the ShipCheck Pull Request comment Markdown with summary table, diff stats, and inline patch diffs.
 */
export function buildPrAuditCommentMarkdown({
  projectName = 'Project',
  score = 0,
  delta = null,
  threshold = null,
  passed = true,
  findings = [],
  diffSummary = null,
  reportUrl = '',
  codeScore = null,
  liveScore = null,
  counts = null,
} = {}) {
  const numericScore = Math.max(0, Math.min(100, Math.round(Number(score ?? 0))));
  const statusLabel = passed ? 'PASSED' : 'BLOCKED';
  const scoreDisplay =
    typeof delta === 'number' && delta !== 0
      ? `${numericScore}/100 (${delta > 0 ? `+${delta}` : delta})`
      : `${numericScore}/100`;
  const thresholdDisplay =
    threshold !== null && threshold !== undefined ? `${Math.round(Number(threshold))}/100` : 'N/A';
  const codeDisplay =
    codeScore !== null && codeScore !== undefined ? `${Math.round(Number(codeScore))}/100` : 'N/A';
  const liveDisplay =
    liveScore !== null && liveScore !== undefined ? `${Math.round(Number(liveScore))}/100` : 'N/A';

  const normalizedFindings = Array.isArray(findings) ? findings : [];
  const criticalCount =
    counts?.critical ??
    normalizedFindings.filter((f) => String(f?.severity).toLowerCase() === 'critical').length;
  const highCount =
    counts?.high ??
    normalizedFindings.filter((f) => String(f?.severity).toLowerCase() === 'high').length;

  const lines = [
    PR_BOT_MARKER,
    `## ShipCheck Pre-Launch Audit — ${statusLabel}`,
    '',
    `**Project:** ${String(projectName || 'Project')}`,
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Score | ${scoreDisplay} |`,
    `| Threshold | ${thresholdDisplay} |`,
    `| Code Security | ${codeDisplay} |`,
    `| Live Edge | ${liveDisplay} |`,
    `| Critical / High | ${criticalCount} / ${highCount} |`,
  ];

  if (diffSummary?.summary) {
    const fixed = Number(diffSummary.summary.fixed_count ?? 0);
    const added = Number(diffSummary.summary.new_count ?? 0);
    const unchanged = Number(diffSummary.summary.unchanged_count ?? 0);
    lines.push(
      '',
      '### Scan Comparison',
      `- **Fixed:** ${fixed} | **New:** ${added} | **Unchanged:** ${unchanged}`
    );
  }

  const topFindings = [...normalizedFindings]
    .sort((a, b) => {
      const rankA = SEVERITY_ORDER[String(a?.severity || 'info').toLowerCase()] ?? 4;
      const rankB = SEVERITY_ORDER[String(b?.severity || 'info').toLowerCase()] ?? 4;
      return rankA - rankB;
    })
    .slice(0, 5);

  if (topFindings.length > 0) {
    lines.push('', `### Top Findings (${topFindings.length} of ${normalizedFindings.length})`);

    topFindings.forEach((rawFinding, idx) => {
      const finding = { ...rawFinding, ...mapFindingStandards(rawFinding) };
      const severity = String(finding?.severity || 'info').toUpperCase();
      const standardTags = [
        finding?.cweId || finding?.cwe_id,
        finding?.owaspCategory || finding?.owasp_category,
      ]
        .filter(Boolean)
        .join(' · ');
      const tagSuffix = standardTags ? ` (\`${standardTags}\`)` : '';
      const locationSuffix = finding?.target_location
        ? ` — Target: \`${finding.target_location}\``
        : '';
      const patchDiff = generateFindingPatchDiff(finding);

      lines.push(
        '',
        `${idx + 1}. **[${severity}] ${finding?.title || 'Audit Finding'}**${tagSuffix}${locationSuffix}`,
        '<details>',
        '<summary>Inline Patch Diff</summary>',
        '',
        '```diff',
        patchDiff,
        '```',
        '</details>'
      );
    });
  } else {
    lines.push('', 'No open findings detected in this run.');
  }

  if (reportUrl) {
    lines.push('', `[View Full ShipCheck Report](${reportUrl})`);
  }

  return lines.join('\n');
}

/**
 * Posts a new PR comment or updates the existing ShipCheck bot comment identified by <!-- shipcheck-pr-bot -->.
 */
export async function postOrUpdatePrComment({
  owner,
  repo,
  prNumber,
  token,
  body,
  fetchImpl = fetch,
}) {
  const cleanOwner = String(owner || '').trim();
  const cleanRepo = String(repo || '').trim();
  const parsedPr = Number(prNumber);
  const cleanToken = String(token || '').trim();

  if (!cleanOwner || !cleanRepo || !Number.isInteger(parsedPr) || parsedPr <= 0 || !cleanToken) {
    return { posted: false, reason: 'Missing owner, repo, valid PR number, or GitHub token.' };
  }

  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ShipCheck-PR-Bot',
    'Content-Type': 'application/json',
  };

  const listUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/issues/${parsedPr}/comments?per_page=100`;
  const listRes = await fetchImpl(listUrl, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(8000),
  });

  if (!listRes.ok) {
    return {
      posted: false,
      reason: `GitHub comment lookup failed (HTTP ${listRes.status}).`,
    };
  }

  const existingComments = await listRes.json().catch(() => []);
  const existingBotComment = Array.isArray(existingComments)
    ? existingComments.find((comment) => String(comment?.body || '').includes(PR_BOT_MARKER))
    : null;

  if (existingBotComment?.id) {
    const patchUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/issues/comments/${existingBotComment.id}`;
    const patchRes = await fetchImpl(patchUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(8000),
    });

    if (!patchRes.ok) {
      return {
        posted: false,
        reason: `GitHub comment update failed (HTTP ${patchRes.status}).`,
      };
    }

    const updated = await patchRes.json().catch(() => ({}));
    return {
      posted: true,
      updated: true,
      commentId: updated.id || existingBotComment.id,
      commentUrl: updated.html_url || existingBotComment.html_url || '',
    };
  }

  const postUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/issues/${parsedPr}/comments`;
  const postRes = await fetchImpl(postUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ body }),
    signal: AbortSignal.timeout(8000),
  });

  if (!postRes.ok) {
    return {
      posted: false,
      reason: `GitHub comment creation failed (HTTP ${postRes.status}).`,
    };
  }

  const created = await postRes.json().catch(() => ({}));
  return {
    posted: true,
    updated: false,
    commentId: created.id || null,
    commentUrl: created.html_url || '',
  };
}
