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
  reachability_verify: 'AI Reachability Verifier',
  ask_shipcheck: 'Ask ShipCheck AI Assistant',
  sbom_export: 'CycloneDX 1.5 SBOM Export',
  weekly_digest: 'Weekly Brevo Readiness Digest',
  custom_branding: 'White-Label Reports & PRs',
};

export function getFriendlyFeatureLabel(featureKey) {
  return FEATURE_LABELS[String(featureKey || '').trim()] || 'ShipCheck Pro Feature';
}

export const PRO_REASON_CATEGORY_LABELS = {
  beta_tester: 'Beta Tester',
  recruiter_review: 'Recruiter Review',
  open_source: 'Open-Source Project',
  commercial_inquiry: 'Commercial Inquiry',
};

export function formatProReasonCategory(category) {
  const key = String(category || '').trim().toLowerCase();
  if (PRO_REASON_CATEGORY_LABELS[key]) {
    return PRO_REASON_CATEGORY_LABELS[key];
  }
  return key
    ? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : 'General';
}
