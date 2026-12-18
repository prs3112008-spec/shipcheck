import { useEffect, useState } from 'react';
import {
  Award,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Printer,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { API_BASE } from '../lib/api';
import {
  CERTIFICATE_CANVAS_PRESETS,
  downloadCertificatePng,
  renderCertificatePngBlob,
} from '../lib/certificateCanvas';

function buildFallbackCertificate(scan, projectName, origin) {
  if (!scan?.public_slug) return null;
  const token = String(scan.public_slug).trim().toLowerCase();
  const score = Math.max(0, Math.min(100, Math.round(Number(scan.overall_score) || 0)));
  const status = score >= 80 ? 'READY TO SHIP' : score >= 50 ? 'NEEDS FIXES' : 'BLOCKED';
  const report = scan.report_json || {};
  const meta = report.meta || {};
  const attackSurface = report.attackSurface || {};
  const isApk = String(scan.target_repo || '').startsWith('apk:');

  const checks = [];
  if (!isApk && (scan.code_score !== null && scan.code_score !== undefined)) {
    checks.push({ key: 'static_code', label: 'Static Code & Secret Audit', passed: true });
  }
  if (isApk) {
    checks.push({ key: 'android_apk', label: 'Android .apk & Manifest Audit', passed: true });
  }
  if (meta.headers_summary || (scan.live_score !== null && scan.live_score !== undefined)) {
    checks.push({ key: 'live_headers', label: 'Live HTTPS, Headers & Edge Trust', passed: true });
  }
  if (attackSurface?.leakFuzzer && Number(attackSurface.leakFuzzer.checkedPaths || 0) > 0) {
    checks.push({ key: 'leak_fuzzer', label: 'Sensitive Path & Source-Map Probe', passed: true });
  }
  if (attackSurface?.cors?.tested) {
    checks.push({ key: 'cors_cookies', label: 'CORS & Set-Cookie Hygiene', passed: true });
  }
  if (report.reachability?.verifiedAt) {
    checks.push({ key: 'reachability', label: 'AI Reachability Triage', passed: true });
  }
  if (Array.isArray(meta.dependencies_inventory) && meta.dependencies_inventory.length > 0) {
    checks.push({ key: 'sbom', label: 'CycloneDX 1.5 Dependency Inventory', passed: true });
  }
  if (meta.load_test || report.loadTest) {
    checks.push({ key: 'load_test', label: 'Bounded Load & Stress Test', passed: true });
  }

  const parsedDate = scan.created_at ? new Date(scan.created_at) : new Date();
  const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const scannedAtUtc = `${safeDate.toUTCString().replace('GMT', 'UTC')}`;
  const cleanOrigin = origin || (typeof window !== 'undefined' ? window.location.origin : 'https://shipcheck-sigma.vercel.app');

  return {
    certificateId: `SC-${token.slice(0, 4).toUpperCase()}-${token.slice(4, 8).toUpperCase()}`,
    token,
    issuer: 'ShipCheck',
    publicSiteUrl: cleanOrigin.includes('localhost') || cleanOrigin.includes('127.0.0.1') ? 'https://shipcheck-sigma.vercel.app' : cleanOrigin,
    publicSiteHost:
      cleanOrigin.includes('localhost') || cleanOrigin.includes('127.0.0.1')
        ? 'shipcheck-sigma.vercel.app'
        : (() => {
            try {
              return new URL(cleanOrigin).hostname;
            } catch {
              return 'shipcheck-sigma.vercel.app';
            }
          })(),
    projectName: projectName || scan.project_name || 'ShipCheck Project',
    overallScore: score,
    status,
    scannedAtIso: safeDate.toISOString(),
    scannedAtUtc,
    issuesFixedCount: Number(report?.diff?.summary?.fixed_count || 0) || 0,
    executedChecks: checks,
    verificationUrl: `${cleanOrigin}/certificate/${token}`,
    previewShareUrl: `${API_BASE}/api/public/certificate/${token}/preview`,
    ogImageUrl: `${API_BASE}/api/public/certificate/${token}/og.svg`,
    disclaimer: `Automated point-in-time pre-launch snapshot verified by ShipCheck. Not a manual penetration test, SOC 2, or ISO 27001 certification.`,
  };
}

export default function ShareCertificateModal({
  isOpen,
  onClose,
  scan,
  projectName,
  publicBadgeUrl,
  readmeBadgeMarkdown,
  onCopyBadge,
  badgeCopied,
}) {
  const [fetchedCertificate, setFetchedCertificate] = useState(null);
  const [loadedToken, setLoadedToken] = useState('');
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [copiedDirect, setCopiedDirect] = useState(false);
  const [downloadingPreset, setDownloadingPreset] = useState('');
  const [sharingNative, setSharingNative] = useState(false);
  const [actionError, setActionError] = useState('');

  const token = scan?.public_slug || '';
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://shipcheck-sigma.vercel.app';
  const loading = Boolean(isOpen && token && loadedToken !== token);
  const certificate =
    fetchedCertificate && fetchedCertificate.token === token
      ? fetchedCertificate
      : buildFallbackCertificate(scan, projectName, origin);

  useEffect(() => {
    if (!isOpen || !token) return undefined;

    let active = true;
    fetch(`${API_BASE}/api/public/certificate/${encodeURIComponent(token)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.certificate) {
          setFetchedCertificate({
            ...data.certificate,
            token: data.certificate.token || token,
            verificationUrl: `${origin}/certificate/${data.certificate.token || token}`,
          });
        }
      })
      .catch(() => {
        // Keep client fallback snapshot
      })
      .finally(() => {
        if (active) setLoadedToken(token);
      });

    return () => {
      active = false;
    };
  }, [isOpen, token, origin]);

  useEffect(() => {
    if (!isOpen) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !certificate) return null;

  const shareUrl = certificate.previewShareUrl;
  const directCertUrl = certificate.verificationUrl;
  const publicSiteHost = certificate.publicSiteHost || 'shipcheck-sigma.vercel.app';
  const shareSummary = `Verified ${certificate.projectName} on ShipCheck (${certificate.overallScore}/100 — ${certificate.status}). Inspect the automated pre-launch certificate & verify your own app free at ${publicSiteHost}`;

  const socialLinks = [
    {
      label: 'LinkedIn',
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`,
      classes: 'bg-[#0A66C2]/15 hover:bg-[#0A66C2]/25 border-[#0A66C2]/40 text-sky-300',
    },
    {
      label: 'WhatsApp',
      href: `https://wa.me/?text=${encodeURIComponent(`${shareSummary}: ${shareUrl}`)}`,
      classes: 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-300',
    },
    {
      label: 'X',
      href: `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareSummary)}&url=${encodeURIComponent(shareUrl)}`,
      classes: 'bg-zinc-800 hover:bg-zinc-700 border-zinc-700 text-zinc-100',
    },
    {
      label: 'Facebook',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`,
      classes: 'bg-blue-500/15 hover:bg-blue-500/25 border-blue-500/40 text-blue-300',
    },
  ];

  async function copyValue(text, setter) {
    setActionError('');
    try {
      await navigator.clipboard.writeText(text);
      setter(true);
      setTimeout(() => setter(false), 2000);
    } catch {
      setActionError('Clipboard copy failed. You can copy the URL directly below.');
    }
  }

  async function handleDownloadPreset(presetKey) {
    if (downloadingPreset) return;
    setActionError('');
    setDownloadingPreset(presetKey);
    try {
      await downloadCertificatePng(certificate, presetKey);
    } catch (err) {
      setActionError(err.message || 'Could not generate PNG image.');
    } finally {
      setDownloadingPreset('');
    }
  }

  async function handleNativeShare() {
    if (!canNativeShare || sharingNative) return;
    setActionError('');
    setSharingNative(true);
    try {
      const pngBlob = await renderCertificatePngBlob(certificate, 'og');
      const pngFile = new File([pngBlob], `${certificate.token}-shipcheck-certificate.png`, {
        type: 'image/png',
      });
      if (navigator.canShare?.({ files: [pngFile] })) {
        await navigator.share({
          title: `${certificate.projectName} — ShipCheck Readiness Certificate`,
          text: shareSummary,
          url: shareUrl,
          files: [pngFile],
        });
      } else {
        await navigator.share({
          title: `${certificate.projectName} — ShipCheck Readiness Certificate`,
          text: shareSummary,
          url: shareUrl,
        });
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setActionError(err.message || 'Native share could not be completed.');
      }
    } finally {
      setSharingNative(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-cert-modal-title"
    >
      <div className="w-full max-w-2xl rounded-2xl bg-zinc-900 border border-zinc-800 shadow-2xl overflow-hidden my-auto">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30">
              <Award className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h2 id="share-cert-modal-title" className="text-sm font-bold text-zinc-100">
                Readiness Certificate &amp; Multi-Platform Share Kit
              </h2>
              <p className="text-[11px] text-zinc-400">
                Sanitized public snapshot — unfixed findings, files, keys, and private URLs stay hidden.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close certificate share modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {actionError && (
            <div
              role="alert"
              className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
            >
              {actionError}
            </div>
          )}

          {/* Certificate Visual Preview */}
          <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    <ShieldCheck className="w-3 h-3" />
                    {certificate.certificateId}
                  </span>
                  {loading && <Loader2 className="w-3 h-3 animate-spin text-zinc-500" />}
                </div>
                <p className="text-base font-bold text-white">{certificate.projectName}</p>
                <p className="text-[11px] text-zinc-400">{certificate.scannedAtUtc}</p>
              </div>

              <div className="text-right">
                <div className="text-2xl font-extrabold tabular-nums text-emerald-400">
                  {certificate.overallScore}
                  <span className="text-xs font-medium text-zinc-500">/100</span>
                </div>
                <span className="inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-700/80">
                  {certificate.status}
                </span>
              </div>
            </div>

            {Array.isArray(certificate.executedChecks) && certificate.executedChecks.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-2 border-t border-zinc-800/80">
                {certificate.executedChecks.map((chk) => (
                  <span
                    key={chk.key}
                    className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300"
                  >
                    <Check className="w-3 h-3 text-emerald-400" />
                    {chk.label}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80 text-[11px]">
              <span className="text-zinc-500">Verified with ShipCheck</span>
              <span className="font-mono text-emerald-400">{publicSiteHost}</span>
            </div>
          </div>

          {/* Shareable Links */}
          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-xs font-medium text-zinc-300">
                  Social OG Preview Link (LinkedIn · WhatsApp · X · Facebook)
                </span>
                <button
                  type="button"
                  onClick={() => copyValue(shareUrl, setCopiedPreview)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer shrink-0"
                >
                  {copiedPreview ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedPreview ? 'Copied!' : 'Copy Share Link'}
                </button>
              </div>
              <div className="w-full overflow-x-auto rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2">
                <code className="whitespace-nowrap text-[11px] font-mono text-zinc-300">
                  {shareUrl}
                </code>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-xs font-medium text-zinc-300">
                  Direct Certificate Verification Page
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => copyValue(directCertUrl, setCopiedDirect)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                  >
                    {copiedDirect ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {copiedDirect ? 'Copied!' : 'Copy URL'}
                  </button>
                  <a
                    href={directCertUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200"
                  >
                    Open
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
              <div className="w-full overflow-x-auto rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2">
                <code className="whitespace-nowrap text-[11px] font-mono text-emerald-300">
                  {directCertUrl}
                </code>
              </div>
            </div>
          </div>

          {/* Direct Platform Share Row */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-300 block">Share Directly To</span>
            <div className="flex flex-wrap gap-2">
              {socialLinks.map((item) => (
                <a
                  key={item.label}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition ${item.classes}`}
                >
                  {item.label}
                  <ExternalLink className="w-3 h-3" />
                </a>
              ))}

              {canNativeShare && (
                <button
                  type="button"
                  onClick={handleNativeShare}
                  disabled={sharingNative}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-300 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
                >
                  {sharingNative ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
                  Native Share
                </button>
              )}
            </div>
          </div>

          {/* Download Social Image Cards + Print PDF */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-zinc-300 block">
              Download Social Image Cards &amp; PDF
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {Object.values(CERTIFICATE_CANVAS_PRESETS).map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => handleDownloadPreset(preset.key)}
                  disabled={Boolean(downloadingPreset)}
                  className="inline-flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 transition cursor-pointer disabled:opacity-60"
                >
                  <span className="font-medium">{preset.label}</span>
                  {downloadingPreset === preset.key ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                </button>
              ))}

              <a
                href={directCertUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 transition"
              >
                <span className="font-medium">Print / Save PDF Certificate</span>
                <Printer className="w-3.5 h-3.5 text-zinc-400" />
              </a>
            </div>
          </div>

          {/* GitHub README Badge */}
          {readmeBadgeMarkdown && (
            <div className="space-y-2 pt-2 border-t border-zinc-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {publicBadgeUrl && (
                    <img src={publicBadgeUrl} alt="ShipCheck Audit Badge" className="h-5" />
                  )}
                  <span className="text-xs font-medium text-zinc-300">GitHub README Badge</span>
                </div>
                <button
                  type="button"
                  onClick={onCopyBadge}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                >
                  {badgeCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {badgeCopied ? 'Copied!' : 'Copy Badge Markdown'}
                </button>
              </div>
              <code className="block w-full whitespace-nowrap overflow-x-auto rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-[11px] font-mono text-emerald-300">
                {readmeBadgeMarkdown}
              </code>
            </div>
          )}

          <p className="text-[11px] text-zinc-500 leading-relaxed pt-2 border-t border-zinc-800">
            {certificate.disclaimer}
          </p>
        </div>
      </div>
    </div>
  );
}
