export const FEATURE_LABELS = {
  drift_monitoring: 'Scheduled Post-Launch Drift Monitoring',
  load_testing: 'Bounded Load Testing',
  private_repos: 'Private GitHub Repository Audits',
  sarif_export: 'SARIF 2.1.0 Export',
  scans: 'Monthly Security Scans',
  apk_audits: 'Android .apk Audits',
  blueprints: '6-Doc Engineering Blueprints',
  consolidated_fix_pr: 'Consolidated GitHub Fix PRs',
  fix_prs: 'Monthly GitHub Fix PRs',
  active_surface_probe: 'Active Attack-Surface Prober',
};

export function getFriendlyFeatureLabel(featureKey) {
  return FEATURE_LABELS[String(featureKey || '').trim()] || 'ShipCheck Pro Feature';
}
