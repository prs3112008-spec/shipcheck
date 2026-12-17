import { matchFindingToConfigKey } from './configGenerators';

function isRouting404StatusFinding(finding) {
  if (!finding || typeof finding !== 'object') return false;
  const text = [
    finding.title,
    finding.description,
    finding.target_location,
    finding.remediation_hint,
    finding.ai_fix_prompt,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (
    /unknown routes return http \d+ instead of 404/i.test(text) ||
    text.includes('unknown routes return http 200') ||
    text.includes('shipcheck-nonexistent-route-404-probe')
  ) {
    return true;
  }

  const mentionsCatchAllRouting =
    /\b(?:catch-?all\b.*\brewrite|spa\b.*\b404|404\b.*\bstatus)\b/i.test(text);
  const mentionsSecurityHeader =
    /\b(?:strict-transport-security|hsts|content-security-policy|\bcsp\b|x-frame-options|clickjacking|x-content-type-options|nosniff|referrer-policy|permissions-policy)\b/i.test(
      text
    );

  return mentionsCatchAllRouting && !mentionsSecurityHeader;
}

/**
 * Returns the deterministic config target key for a finding if it can be fixed via a GitHub Fix PR.
 */
export function getFindingFixTargetKey(finding) {
  if (isRouting404StatusFinding(finding)) {
    return null;
  }
  return matchFindingToConfigKey(finding);
}

/**
 * Checks whether a finding supports One-Click GitHub Fix PR creation.
 */
export function isFindingAutoFixable(finding) {
  return Boolean(getFindingFixTargetKey(finding));
}
