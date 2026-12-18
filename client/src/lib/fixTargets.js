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
    /unknown routes return http (?:\d+|5xx\b).*instead of 404/i.test(text) ||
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

function isExcludedAttackSurfaceOrActiveCspFinding(finding) {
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

  return (
    text.includes('in report-only mode') ||
    (text.includes('content-security-policy-report-only') && text.includes('not enforcing')) ||
    text.includes('exposed environment file at /.env') ||
    text.includes('/.env.production') ||
    text.includes('/.env.local') ||
    text.includes('/.git/') ||
    text.includes('source map') ||
    text.includes('.js.map') ||
    text.includes('/actuator/env') ||
    text.includes('/backup.sql') ||
    text.includes('/dump.sql') ||
    text.includes('/wp-config.php.bak') ||
    text.includes('/config.json') ||
    text.includes('/server-status') ||
    text.includes('/phpinfo.php') ||
    text.includes('/.ds_store') ||
    text.includes('/openapi.json') ||
    text.includes('/swagger.json') ||
    text.includes('access-control-allow-origin') ||
    text.includes('wildcard cors') ||
    text.includes('origin "null"') ||
    text.includes('arbitrary origin reflected') ||
    text.includes('missing httponly flag') ||
    text.includes('missing secure flag over https') ||
    text.includes('missing samesite attribute') ||
    text.includes('samesite=none without secure') ||
    text.startsWith('jwt ') ||
    text.includes('jwt payload contains') ||
    text.includes('jwt missing') ||
    text.includes('jwt uses') ||
    text.includes('jwt header contains') ||
    text.includes('jwt lifetime exceeds') ||
    text.includes('inspected jwt') ||
    text.includes('.shipcheck.yml') ||
    text.includes('policy ignore') ||
    text.includes('likely_reachable') ||
    text.includes('likely_unreachable') ||
    text.includes('reachability triage')
  );
}

/**
 * Returns the deterministic config target key for a finding if it can be fixed via a GitHub Fix PR.
 */
export function getFindingFixTargetKey(finding) {
  if (isRouting404StatusFinding(finding) || isExcludedAttackSurfaceOrActiveCspFinding(finding)) {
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
