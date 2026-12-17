import { useEffect, useState } from 'react';
import {
  GitPullRequest,
  X,
  Loader2,
  AlertTriangle,
  ExternalLink,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Lock,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

function extractOwnerRepoFromUrl(rawUrl) {
  const clean = String(rawUrl || '').trim();
  const match = clean.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?(?:[?#].*)?$/i
  );
  if (match) return match[1];
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(clean)) return clean;
  return '';
}

export default function FixPrModal({
  request,
  githubStatus,
  githubRepos = [],
  onClose,
  onConnectGithub,
  onRequireUpgrade,
  onCreated,
}) {
  const initialRepoSlug = extractOwnerRepoFromUrl(
    request?.repoFullName || request?.targetRepo || ''
  );

  const [repoFullName, setRepoFullName] = useState(initialRepoSlug);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [needsGithubConnect, setNeedsGithubConnect] = useState(false);

  const [prTitle, setPrTitle] = useState('');
  const [expandedPaths, setExpandedPaths] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [createdPr, setCreatedPr] = useState(null);

  useEffect(() => {
    if (!request?.scanId) return undefined;
    let active = true;

    const targetSlug = repoFullName || initialRepoSlug;
    if (!targetSlug) {
      Promise.resolve().then(() => {
        if (!active) return;
        setLoadingPreview(false);
        setPreview(null);
        setPreviewError(
          'Select a GitHub repository below to preview and open an automated Fix PR.'
        );
      });
      return () => {
        active = false;
      };
    }

    apiRequest('/api/github/fix-pr/preview', {
      method: 'POST',
      body: {
        scanId: request.scanId,
        repoFullName: targetSlug,
        mode: request.mode || 'single',
        ...(request.findingId ? { findingId: request.findingId } : {}),
        ...(Array.isArray(request.findingIds) && request.findingIds.length > 0
          ? { findingIds: request.findingIds }
          : {}),
        ...(Array.isArray(request.configKeys) && request.configKeys.length > 0
          ? { configKeys: request.configKeys }
          : {}),
      },
    })
      .then((data) => {
        if (!active) return;
        setPreview(data);
        setPrTitle(data?.prTitle || 'fix(security): ShipCheck automated remediation');
        setPreviewError('');
        setNeedsGithubConnect(false);
        const firstPath = data?.files?.[0]?.path;
        setExpandedPaths(firstPath ? { [firstPath]: true } : {});
      })
      .catch((err) => {
        if (!active) return;
        if (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') {
          if (typeof onRequireUpgrade === 'function') {
            onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
          }
          onClose();
          return;
        }
        if (err?.code === 'GITHUB_NOT_CONNECTED' || err?.code === 'GITHUB_REAUTH_REQUIRED') {
          setNeedsGithubConnect(true);
        }
        setPreview(null);
        setPreviewError(err.message || 'Could not generate Fix PR preview.');
      })
      .finally(() => {
        if (active) setLoadingPreview(false);
      });

    return () => {
      active = false;
    };
  }, [request, repoFullName, initialRepoSlug, onClose, onRequireUpgrade]);

  if (!request) return null;

  function handleRepoSelect(nextSlug) {
    setRepoFullName(nextSlug);
    setLoadingPreview(Boolean(nextSlug));
    setPreviewError('');
    setCreatedPr(null);
    setSubmitError('');
  }

  async function handleConfirmOpenPr() {
    if (submitting || !preview || preview.noChanges || !preview.canPush) return;
    setSubmitting(true);
    setSubmitError('');

    try {
      const data = await apiRequest('/api/github/fix-pr', {
        method: 'POST',
        body: {
          scanId: request.scanId,
          repoFullName: preview.repoFullName,
          mode: request.mode || 'single',
          ...(request.findingId ? { findingId: request.findingId } : {}),
          ...(Array.isArray(request.findingIds) && request.findingIds.length > 0
            ? { findingIds: request.findingIds }
            : {}),
          ...(Array.isArray(request.configKeys) && request.configKeys.length > 0
            ? { configKeys: request.configKeys }
            : {}),
          prTitle: prTitle.trim() || preview.prTitle,
        },
      });

      if (data?.noChanges) {
        setPreview((prev) => ({
          ...prev,
          noChanges: true,
          files: [],
          skipped: data.skipped || prev?.skipped || [],
        }));
        return;
      }

      setCreatedPr(data?.pr || null);
      if (typeof onCreated === 'function') {
        onCreated(data);
      }
    } catch (err) {
      if (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') {
        if (typeof onRequireUpgrade === 'function') {
          onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
        }
        onClose();
        return;
      }
      setSubmitError(err.message || 'Failed to open Pull Request on GitHub.');
    } finally {
      setSubmitting(false);
    }
  }

  const fileList = Array.isArray(preview?.files) ? preview.files : [];
  const skippedList = Array.isArray(preview?.skipped) ? preview.skipped : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="fix-pr-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm px-4 py-6"
    >
      <div className="max-w-2xl w-full max-h-[90vh] flex flex-col bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <GitPullRequest className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                {request.mode === 'consolidated' ? 'Consolidated Fix PR' : 'One-Click Fix PR'}
              </span>
              <h2 id="fix-pr-modal-title" className="text-sm font-bold text-zinc-100 truncate">
                {createdPr
                  ? `Pull Request #${createdPr.pr_number} Opened`
                  : 'Review & Open GitHub Pull Request'}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Fix PR dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Optional target repo picker when ZIP scan or switching connected repo */}
          {(!initialRepoSlug || githubRepos.length > 0) && !createdPr && (
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-zinc-400">
                Target GitHub Repository
              </label>
              <select
                value={repoFullName}
                onChange={(e) => handleRepoSelect(e.target.value)}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500"
              >
                <option value="">-- Choose a repository --</option>
                {initialRepoSlug &&
                  !githubRepos.some((r) => r.fullName === initialRepoSlug) && (
                    <option value={initialRepoSlug}>{initialRepoSlug}</option>
                  )}
                {githubRepos.map((repo) => (
                  <option key={repo.id} value={repo.fullName}>
                    [{repo.private ? 'Private' : 'Public'}] {repo.fullName}
                  </option>
                ))}
              </select>
            </div>
          )}

          {loadingPreview && (
            <div className="py-10 flex flex-col items-center justify-center gap-2.5 text-xs text-zinc-400">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
              <span>Inspecting repository layout &amp; computing clean config diffs...</span>
            </div>
          )}

          {!loadingPreview && previewError && (
            <div className="rounded-xl bg-red-950/50 border border-red-800 p-4 space-y-3 text-xs text-red-200">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{previewError}</span>
              </div>
              {needsGithubConnect && typeof onConnectGithub === 'function' && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onConnectGithub();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 font-medium cursor-pointer"
                >
                  <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
                  {githubStatus?.connected ? 'Reconnect GitHub' : 'Connect GitHub'}
                </button>
              )}
            </div>
          )}

          {!loadingPreview && createdPr && (
            <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/30 p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-zinc-100">{createdPr.title}</p>
                  <p className="text-xs text-zinc-400 font-mono">
                    {createdPr.repo_full_name} · branch {createdPr.branch_name}
                  </p>
                </div>
              </div>
              <a
                href={createdPr.pr_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                View Pull Request #{createdPr.pr_number} on GitHub
              </a>
            </div>
          )}

          {!loadingPreview && preview && !createdPr && (
            <>
              {/* Repo & Branch Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 text-xs">
                <div>
                  <span className="block text-[10px] font-mono uppercase text-zinc-500">
                    Repository &amp; Base Branch
                  </span>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-zinc-100">{preview.repoFullName}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
                      {preview.defaultBranch}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        preview.isPrivate
                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                      }`}
                    >
                      {preview.isPrivate ? 'Private' : 'Public'}
                    </span>
                  </div>
                </div>

                <div>
                  <span className="block text-[10px] font-mono uppercase text-zinc-500">
                    New Fix Branch
                  </span>
                  <p className="mt-1 font-mono text-emerald-300 truncate" title={preview.branchPreview}>
                    {preview.branchPreview}
                  </p>
                </div>
              </div>

              {!preview.canPush && (
                <div className="rounded-xl bg-amber-950/40 border border-amber-500/30 p-3 text-xs text-amber-200 flex items-start gap-2">
                  <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Your connected GitHub token has read-only access to{' '}
                    <code className="text-amber-100">{preview.repoFullName}</code>. Reconnect
                    GitHub with write access or pick a repository you own.
                  </span>
                </div>
              )}

              {preview.noChanges ? (
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-4 text-xs text-zinc-300">
                  All proposed configuration fixes are already applied on{' '}
                  <code className="text-emerald-300">{preview.defaultBranch}</code>. No empty Pull
                  Request was created.
                </div>
              ) : (
                <>
                  <div>
                    <label
                      htmlFor="fix-pr-title"
                      className="block text-[11px] font-medium text-zinc-400 mb-1"
                    >
                      Pull Request Title
                    </label>
                    <input
                      id="fix-pr-title"
                      type="text"
                      maxLength={120}
                      value={prTitle}
                      onChange={(e) => setPrTitle(e.target.value)}
                      className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  {/* Files list + expandable diffs */}
                  <div className="space-y-2">
                    <span className="block text-[11px] font-medium text-zinc-400">
                      Proposed File Changes ({fileList.length})
                    </span>
                    {fileList.map((file) => {
                      const isOpen = Boolean(expandedPaths[file.path]);
                      return (
                        <div
                          key={file.path}
                          className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedPaths((prev) => ({
                                ...prev,
                                [file.path]: !prev[file.path],
                              }))
                            }
                            className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-zinc-900/60 transition cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {isOpen ? (
                                <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              )}
                              <span
                                className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border shrink-0 ${
                                  file.action === 'create'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                }`}
                              >
                                {file.action}
                              </span>
                              <span className="font-mono text-xs text-zinc-100 truncate">
                                {file.path}
                              </span>
                            </div>
                            <span className="text-[11px] text-zinc-400 truncate max-w-[220px]">
                              {file.summary}
                            </span>
                          </button>

                          {isOpen && file.diffPreview && (
                            <pre className="border-t border-zinc-800 p-3 text-[11px] font-mono overflow-x-auto leading-relaxed bg-zinc-950">
                              {file.diffPreview.split('\n').map((line, i) => {
                                const cls =
                                  line.startsWith('+++') || line.startsWith('---')
                                    ? 'text-zinc-200 font-semibold'
                                    : line.startsWith('@@')
                                      ? 'text-sky-400'
                                      : line.startsWith('+')
                                        ? 'text-emerald-300 bg-emerald-950/35 block px-1 -mx-1'
                                        : line.startsWith('-')
                                          ? 'text-red-300 bg-red-950/35 block px-1 -mx-1'
                                          : 'text-zinc-400';
                                return (
                                  <span key={i} className={`block ${cls}`}>
                                    {line || ' '}
                                  </span>
                                );
                              })}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {skippedList.length > 0 && (
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-1.5">
                  <span className="block text-[11px] font-mono uppercase text-zinc-400">
                    Skipped ({skippedList.length})
                  </span>
                  <ul className="space-y-1 text-xs text-zinc-400">
                    {skippedList.map((item, idx) => (
                      <li key={idx}>
                        <code className="text-zinc-200">{item.target}</code> — {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  className="rounded-xl bg-red-950/60 border border-red-800 p-3 text-xs text-red-200"
                >
                  {submitError}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-zinc-800 bg-zinc-950/60 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
          >
            {createdPr ? 'Done' : 'Cancel'}
          </button>

          {!createdPr && preview && !preview.noChanges && (
            <button
              type="button"
              onClick={handleConfirmOpenPr}
              disabled={submitting || !preview.canPush || fileList.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold transition cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitPullRequest className="w-3.5 h-3.5" />
              )}
              {submitting ? 'Opening Pull Request...' : 'Open Pull Request'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
