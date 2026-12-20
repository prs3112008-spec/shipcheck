import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Loader2,
  Printer,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  AlertTriangle,
  ArrowRight,
  Copy,
  Check,
  ExternalLink,
  BookOpen,
  Info,
} from 'lucide-react';
import { API_BASE } from '../lib/api';
import { downloadCertificatePng } from '../lib/certificateCanvas';

const DEFAULT_PUBLIC_SITE_URL = 'https://shipcheck-sigma.vercel.app';
const DEFAULT_PUBLIC_SITE_HOST = 'shipcheck-sigma.vercel.app';
const DEFAULT_DOCUMENT_TITLE = 'ShipCheck — Pre-Launch Security & Readiness Auditor';

function resolvePublicSiteInfo(certificate) {
  const candidates = [
    certificate?.publicSiteUrl,
    typeof window !== 'undefined' ? window.location.origin : '',
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (host && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1)$/.test(host)) {
        return {
          url: `${parsed.protocol}//${parsed.host}`,
          host: parsed.host,
        };
      }
    } catch {
      // Try next candidate
    }
  }
  return { url: DEFAULT_PUBLIC_SITE_URL, host: DEFAULT_PUBLIC_SITE_HOST };
}

function formatLocalAndUtcTimestamp(scannedAtIso, fallbackUtc) {
  const raw = scannedAtIso || '';
  const date = raw ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return fallbackUtc || '';
  }

  const utcTime = `${String(date.getUTCHours()).padStart(2, '0')}:${String(
    date.getUTCMinutes()
  ).padStart(2, '0')} UTC`;

  try {
    const localDate = date.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    const localTime = date.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const tzPart =
      new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })
        .formatToParts(date)
        .find((part) => part.type === 'timeZoneName')?.value || '';

    if (date.getTimezoneOffset() === 0 || tzPart === 'UTC' || tzPart === 'GMT') {
      return fallbackUtc || `${localDate}, ${utcTime}`;
    }

    const tzLabel = tzPart ? ` ${tzPart}` : '';
    return `${localDate}, ${localTime}${tzLabel} (${utcTime})`;
  } catch {
    return fallbackUtc || '';
  }
}

function getStatusBadgeClasses(status) {
  if (status === 'READY TO SHIP') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
  }
  if (status === 'NEEDS FIXES') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
}

function getScoreTextClass(score) {
  if (score >= 80) return 'text-emerald-400';
  if (score >= 50) return 'text-amber-400';
  return 'text-rose-400';
}

export default function CertificateView({ token, onNavigate, footer }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [certificate, setCertificate] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [downloadingPng, setDownloadingPng] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    document.title = certificate?.projectName
      ? `${certificate.projectName} — ShipCheck Readiness Certificate`
      : 'ShipCheck Readiness Certificate';
    return () => {
      document.title = DEFAULT_DOCUMENT_TITLE;
    };
  }, [certificate?.projectName]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    async function load() {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${API_BASE}/api/public/certificate/${encodeURIComponent(token)}`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || 'Certificate not found or no longer public.');
        }
        if (active) setCertificate(data.certificate || null);
      } catch (err) {
        if (!active) return;
        if (err?.name === 'AbortError') {
          setError('Timed out while loading readiness certificate. Please refresh to retry.');
        } else {
          setError(err.message || 'Unable to load readiness certificate.');
        }
      } finally {
        clearTimeout(timeoutId);
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [token]);

  async function handleCopyLink() {
    if (!certificate) return;
    try {
      await navigator.clipboard.writeText(certificate.previewShareUrl || window.location.href);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Ignore clipboard permission denial
    }
  }

  async function handleDownloadSocialCard() {
    if (!certificate || downloadingPng) return;
    setDownloadingPng(true);
    try {
      await downloadCertificatePng(certificate, 'og');
    } finally {
      setDownloadingPng(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800 bg-zinc-950/90 backdrop-blur sticky top-0 z-20 print:hidden">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <a
            href="/"
            onClick={(e) => {
              if (onNavigate) {
                e.preventDefault();
                onNavigate('/');
              }
            }}
            className="flex items-center gap-2.5 text-zinc-100 hover:text-white"
          >
            <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
              <Terminal className="w-4 h-4 text-emerald-400" />
            </div>
            <span className="font-bold tracking-tight">ShipCheck</span>
            <span className="hidden sm:inline text-xs text-zinc-500">Verification</span>
          </a>

          <div className="flex items-center gap-2">
            {certificate && (
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 sm:px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition-colors cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Print / Save PDF</span>
                <span className="sm:hidden">PDF</span>
              </button>
            )}
            <a
              href="/"
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate('/');
                }
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 sm:px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-colors whitespace-nowrap"
            >
              Audit Your App Free
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {loading ? (
          <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-12 flex items-center justify-center gap-2.5 text-sm text-zinc-400">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
            Verifying ShipCheck Readiness Certificate...
          </div>
        ) : error || !certificate ? (
          <div className="rounded-2xl bg-zinc-900 border border-zinc-800 p-8 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center">
              <ShieldAlert className="w-6 h-6 text-rose-400" />
            </div>
            <h1 className="text-xl font-bold text-zinc-100">Certificate Unavailable</h1>
            <p className="text-sm text-zinc-400 max-w-md mx-auto">
              {error || 'This Readiness Certificate link is invalid or sharing has been turned off.'}
            </p>
            <a
              href="/"
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate('/');
                }
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition-colors"
            >
              Go to ShipCheck
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="cert-print-surface rounded-2xl bg-zinc-900 border border-zinc-800 p-6 sm:p-8 shadow-2xl space-y-6">
              {/* Certificate Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-800 pb-6">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Automated Readiness Certificate
                    </span>
                    <span className="text-xs font-mono px-2.5 py-1 rounded-full bg-zinc-950 border border-zinc-800 text-zinc-300">
                      ID: {certificate.certificateId}
                    </span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                    {certificate.projectName}
                  </h1>
                  <p className="text-xs text-zinc-400">
                    Verified automated snapshot captured on{' '}
                    <span className="text-zinc-200 font-medium tabular-nums">
                      {formatLocalAndUtcTimestamp(
                        certificate.scannedAtIso || certificate.scannedAt,
                        certificate.scannedAtUtc
                      )}
                    </span>
                  </p>
                </div>

                <div className="flex items-center gap-4 bg-zinc-950 border border-zinc-800 rounded-2xl px-5 py-4">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-zinc-500">Readiness Score</div>
                    <div className={`text-4xl font-extrabold tabular-nums ${getScoreTextClass(certificate.overallScore)}`}>
                      {certificate.overallScore}
                      <span className="text-base font-medium text-zinc-500">/100</span>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-bold px-3 py-1.5 rounded-full border ${getStatusBadgeClasses(
                      certificate.status
                    )}`}
                  >
                    {certificate.status}
                  </span>
                </div>
              </div>

            {/* Sub-scores & Progress Delta */}
            {(certificate.codeScore !== null ||
              certificate.liveScore !== null ||
              certificate.issuesFixedCount > 0 ||
              (typeof certificate.scoreDelta === 'number' && certificate.scoreDelta !== 0)) && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {certificate.codeScore !== null && (
                  <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5">
                    <div className="text-xs text-zinc-400">Static / Package Hygiene</div>
                    <div className="text-lg font-bold text-zinc-100 tabular-nums mt-0.5">
                      {certificate.codeScore}/100
                    </div>
                  </div>
                )}
                {certificate.liveScore !== null && (
                  <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5">
                    <div className="text-xs text-zinc-400">Live Edge &amp; Trust Score</div>
                    <div className="text-lg font-bold text-zinc-100 tabular-nums mt-0.5">
                      {certificate.liveScore}/100
                    </div>
                  </div>
                )}
                {(certificate.issuesFixedCount > 0 ||
                  (typeof certificate.scoreDelta === 'number' && certificate.scoreDelta !== 0)) && (
                  <div className="rounded-xl bg-zinc-950 border border-emerald-500/25 p-3.5">
                    <div className="text-xs text-zinc-400">Remediation Progress</div>
                    <div className="text-sm font-semibold text-emerald-300 mt-1 tabular-nums">
                      {certificate.issuesFixedCount > 0
                        ? `${certificate.issuesFixedCount} issue${
                            certificate.issuesFixedCount === 1 ? '' : 's'
                          } fixed since prior scan`
                        : `Score ${certificate.scoreDelta > 0 ? `+${certificate.scoreDelta}` : certificate.scoreDelta} pts vs prior scan`}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Truthful Executed Checks Checklist */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">
                  Executed Automated Checks ({certificate.executedChecks?.length || 0})
                </h2>
                <span className="text-[11px] text-zinc-500">
                  Only modules that actually ran during this scan are listed
                </span>
              </div>

              {Array.isArray(certificate.executedChecks) && certificate.executedChecks.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {certificate.executedChecks.map((check) => (
                    <div
                      key={check.key}
                      className="flex items-center gap-2.5 rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-2.5"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-xs font-medium text-zinc-200">{check.label}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 px-4 py-3 text-xs text-zinc-400">
                  Core automated scan metadata verified.
                </div>
              )}
            </div>

            {/* Public Actions + Issuer Link */}
            {(() => {
              const siteInfo = resolvePublicSiteInfo(certificate);
              const verifyHref =
                certificate.verificationUrl ||
                (typeof window !== 'undefined' ? window.location.href : `${siteInfo.url}/certificate/${token}`);
              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800">
                    <div className="flex flex-wrap items-center gap-2 print:hidden">
                      <button
                        type="button"
                        onClick={handleCopyLink}
                        className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 transition-colors cursor-pointer"
                      >
                        {copiedUrl ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        {copiedUrl ? 'Share Link Copied!' : 'Copy Share Link'}
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadSocialCard}
                        disabled={downloadingPng}
                        className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/30 text-emerald-300 transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {downloadingPng ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        Download 1200×630 PNG Card
                      </button>
                    </div>

                    <a
                      href="/"
                      onClick={(e) => {
                        if (onNavigate) {
                          e.preventDefault();
                          onNavigate('/');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 text-[11px] font-mono text-emerald-400 hover:text-emerald-300 transition-colors"
                    >
                      <span>Verified by ShipCheck · {siteInfo.host}</span>
                      <ExternalLink className="w-3 h-3 print:hidden" />
                    </a>
                  </div>

                  {/* Honest Scope Disclaimer */}
                  <div className="rounded-xl bg-zinc-950/80 border border-zinc-800/80 p-3.5 space-y-1.5">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-zinc-500 shrink-0 mt-0.5" />
                      <p className="text-xs text-zinc-400 leading-relaxed">{certificate.disclaimer}</p>
                    </div>
                    <div className="hidden print:block print:text-[8.5px] text-[9px] leading-tight font-mono text-zinc-600 pl-6 space-y-0.5">
                      <p className="whitespace-nowrap">Verify live snapshot: {verifyHref}</p>
                      <p>Public auditor: {siteInfo.url}</p>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>

          {/* How ShipCheck Verification Works (Web visitors; single compact line kept in PDF via footer above) */}
          <section
            aria-label="How ShipCheck verification works"
            className="rounded-2xl bg-zinc-900/70 border border-zinc-800 p-6 space-y-5 print:hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  How ShipCheck Verification Works
                </h2>
              </div>
              <span className="text-[11px] font-mono text-zinc-400">
                {resolvePublicSiteInfo(certificate).host}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-1.5">
                <div className="text-xs font-semibold text-zinc-100">1. What is ShipCheck?</div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Automated pre-launch security and readiness auditor for web apps, APIs, and Android APKs.
                </p>
              </div>

              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-1.5">
                <div className="text-xs font-semibold text-zinc-100">2. How this snapshot works</div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Runs automated code hygiene, live HTTPS/header, and optional deep surface checks, then publishes only sanitized results (no unfixed finding details, secrets, or private URLs). Dates reflect the exact time that scan ran.
                </p>
              </div>

              <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 space-y-1.5">
                <div className="text-xs font-semibold text-zinc-100">3. Get your app verified</div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Run a free automated audit on your own GitHub repo, ZIP, live URL, or APK and generate your shareable certificate.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <a
                href="/"
                onClick={(e) => {
                  if (onNavigate) {
                    e.preventDefault();
                    onNavigate('/');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition-colors"
              >
                Audit Your App Free
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="/docs"
                onClick={(e) => {
                  if (onNavigate) {
                    e.preventDefault();
                    onNavigate('/docs');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-medium transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
                How It Works / Docs
              </a>
              <a
                href="/about"
                onClick={(e) => {
                  if (onNavigate) {
                    e.preventDefault();
                    onNavigate('/about');
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-zinc-300 text-xs font-medium transition-colors"
              >
                <Info className="w-3.5 h-3.5 text-zinc-400" />
                About
              </a>
            </div>
          </section>
          </div>
        )}
      </main>

      <div className="print:hidden">{footer}</div>
    </div>
  );
}
