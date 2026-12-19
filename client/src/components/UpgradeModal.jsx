import { Sparkles, X, CheckCircle2, ArrowRight, Settings } from 'lucide-react';
import { FEATURE_LABELS, getFriendlyFeatureLabel } from '../lib/featureLabels';

function getFriendlyUpgradeMessage(detail, featureTitle) {
  const rawMessage = String(detail?.error || '').trim();
  if (!rawMessage) {
    return `${featureTitle} is included in the ShipCheck Pro plan.`;
  }

  let normalized = rawMessage;
  for (const [key, label] of Object.entries(FEATURE_LABELS)) {
    normalized = normalized.split(key).join(label);
  }
  return normalized;
}

const PRO_HIGHLIGHTS = [
  '200 security scans & 25 Android .apk audits per month',
  '50 AI 6-Doc Engineering Blueprints per month',
  'Private GitHub repository OAuth audits',
  'Bounded 50-connection load tests (30 runs/month)',
  'Daily/Weekly scheduled drift monitoring & Brevo alerts',
  'SARIF 2.1.0 exports for GitHub Code Scanning',
];

export default function UpgradeModal({ detail, onClose, onNavigate }) {
  if (!detail) return null;

  const featureKey = detail.feature || '';
  const featureTitle = getFriendlyFeatureLabel(featureKey);
  const friendlyMessage = getFriendlyUpgradeMessage(detail, featureTitle);
  const hasQuotaInfo =
    detail.used !== undefined && detail.limit !== undefined && detail.limit !== null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upgrade-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm px-4 py-6"
    >
      <div className="max-w-md w-full bg-zinc-900 border border-emerald-500/30 rounded-2xl p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                ShipCheck Pro
              </span>
              <h2 id="upgrade-modal-title" className="text-base font-bold text-zinc-100">
                Unlock ShipCheck Pro Free
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upgrade dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-1.5">
          <p className="text-xs font-semibold text-zinc-100">{featureTitle}</p>
          <p className="text-xs text-zinc-400 leading-relaxed">{friendlyMessage}</p>
          <p className="text-[11px] text-emerald-300/90 pt-0.5">
            Free during Beta — unlock via friend referrals or an invite code (no credit card).
          </p>
          {hasQuotaInfo && (
            <p className="text-[11px] font-mono text-amber-300 tabular-nums pt-1">
              Usage this month: {detail.used}/{detail.limit} ({detail.periodKey || 'UTC'})
            </p>
          )}
        </div>

        <ul className="space-y-2">
          {PRO_HIGHLIGHTS.map((item) => (
            <li key={item} className="flex items-start gap-2 text-xs text-zinc-300">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>{item}</span>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              onClose();
              onNavigate('/pricing');
            }}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
          >
            Unlock Pro Free
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onNavigate('/settings');
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-emerald-400" />
            Plan &amp; Referrals
          </button>
        </div>
      </div>
    </div>
  );
}
