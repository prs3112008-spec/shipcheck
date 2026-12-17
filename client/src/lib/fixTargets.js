import { matchFindingToConfigKey } from './configGenerators';

/**
 * Returns the deterministic config target key for a finding if it can be fixed via a GitHub Fix PR.
 */
export function getFindingFixTargetKey(finding) {
  return matchFindingToConfigKey(finding);
}

/**
 * Checks whether a finding supports One-Click GitHub Fix PR creation.
 */
export function isFindingAutoFixable(finding) {
  return Boolean(matchFindingToConfigKey(finding));
}
