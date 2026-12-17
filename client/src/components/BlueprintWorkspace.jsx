import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  FileText,
  Download,
  Copy,
  Check,
  Sparkles,
  ShieldCheck,
  Trash2,
  FolderArchive,
  AlertCircle,
  Loader2,
  Plus,
  ChevronDown,
  Eye,
  Code,
  Clock,
} from 'lucide-react';
import { apiRequest, downloadBlueprintZip } from '../lib/api';

const DEFAULT_STACK = 'React, Vite, Tailwind CSS, Node.js, Express, PostgreSQL';
const DEFAULT_FEATURES_TEXT =
  'JWT Authentication\nRole-based Access Control\nCRUD Dashboard\nRate Limiting & Input Validation';

function extractSectionBullets(markdown, headingPattern, limit = 6) {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];
  const lines = markdown.split(/\r?\n/);
  let inSection = false;
  let sectionLevel = 0;
  const items = [];

  for (const rawLine of lines) {
    const headingMatch = rawLine.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      if (headingPattern.test(title)) {
        inSection = true;
        sectionLevel = level;
        continue;
      }
      if (inSection && level <= sectionLevel) break;
    }
    if (!inSection) continue;

    const bulletMatch = rawLine.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      const cleaned = bulletMatch[1]
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim();
      if (cleaned) items.push(cleaned);
      if (items.length >= limit) break;
    }
  }

  return items;
}

function extractStackFromDocs(docsJson) {
  const candidates = [
    ...extractSectionBullets(docsJson?.memory, /stack|tech/i, 5),
    ...extractSectionBullets(docsJson?.architecture, /tech\s*stack|stack/i, 5),
  ];
  if (candidates.length === 0) return '';
  return candidates
    .map((line) => line.replace(/^[^:]{2,30}:\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 5)
    .join(', ');
}

function extractFeaturesFromDocs(docsJson) {
  const candidates = [
    ...extractSectionBullets(docsJson?.prd, /functional requirements|core features|features/i, 6),
    ...extractSectionBullets(docsJson?.prd, /user stories/i, 6),
  ];
  return candidates.length > 0 ? candidates.join('\n') : '';
}

function formatBlueprintTimestamp(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const dayMonth = date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
  });
  const time = date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${dayMonth} · ${time}`;
}

const DOC_TABS = [
  { key: 'prd', label: 'PRD.md' },
  { key: 'architecture', label: 'Architecture.md' },
  { key: 'rules', label: 'Rules.md' },
  { key: 'phases', label: 'Phases.md' },
  { key: 'design', label: 'Design.md' },
  { key: 'memory', label: 'Memory.md' },
];

function buildBlueprintBundleMarkdown(blueprint) {
  const title =
    blueprint?.project_name || blueprint?.app_name || blueprint?.title || 'Untitled Project';
  const rawDocs = blueprint?.docs_json || blueprint?.documents || blueprint?.docs || {};

  const docEntries = Array.isArray(rawDocs)
    ? rawDocs.map((doc, idx) => [
        doc?.title || doc?.name || `Document ${idx + 1}`,
        doc?.content || doc?.markdown || '',
      ])
    : Object.entries(rawDocs).map(([key, value]) => [
        typeof value === 'object' && value?.title
          ? value.title
          : key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()),
        typeof value === 'string' ? value : value?.content || value?.markdown || '',
      ]);

  const validDocs = docEntries.filter(([, body]) => String(body || '').trim());
  const generatedAt = blueprint?.created_at || new Date().toISOString();

  const lines = [
    `# ShipCheck 6-Document Engineering Blueprint — ${title}`,
    '',
    `- **Generated At:** ${generatedAt}`,
    blueprint?.repo_url ? `- **Repository URL:** ${blueprint.repo_url}` : null,
    blueprint?.live_url ? `- **Live URL:** ${blueprint.live_url}` : null,
    `- **Included Documents:** ${validDocs.length}`,
    '',
    '## Table of Contents',
    '',
    ...validDocs.map(([docTitle], idx) => `${idx + 1}. ${docTitle}`),
    '',
    '---',
    '',
  ].filter((line) => line !== null);

  validDocs.forEach(([docTitle, body], idx) => {
    lines.push(`## ${idx + 1}. ${docTitle}`, '', String(body).trim(), '', '---', '');
  });

  return lines.join('\n');
}

export default function BlueprintWorkspace({
  onLaunchAudit,
  onRefreshBilling = null,
  onRequireUpgrade = null,
}) {
  const [appName, setAppName] = useState('');
  const [description, setDescription] = useState('');
  const [stack, setStack] = useState(DEFAULT_STACK);
  const [featuresText, setFeaturesText] = useState(DEFAULT_FEATURES_TEXT);

  const [blueprints, setBlueprints] = useState([]);
  const [activeBlueprint, setActiveBlueprint] = useState(null);
  const [activeDocKey, setActiveDocKey] = useState('prd');
  const [viewMode, setViewMode] = useState('preview');
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const downloadMenuRef = useRef(null);

  const [loadingList, setLoadingList] = useState(true);
  const [selectingId, setSelectingId] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [generating, setGenerating] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copiedDoc, setCopiedDoc] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!showDownloadMenu) return;
    function handleOutsideClick(event) {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(event.target)) {
        setShowDownloadMenu(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [showDownloadMenu]);

  function populateFormFromBlueprint(bp) {
    if (!bp) return;
    setAppName(bp.app_name || bp.project_name || '');
    setDescription(bp.description || bp.prompt_summary || '');
    setStack(bp.stack || extractStackFromDocs(bp.docs_json) || DEFAULT_STACK);
    if (Array.isArray(bp.features) && bp.features.length > 0) {
      setFeaturesText(bp.features.join('\n'));
    } else {
      setFeaturesText(extractFeaturesFromDocs(bp.docs_json) || DEFAULT_FEATURES_TEXT);
    }
  }

  function handleNewBlueprint() {
    setActiveBlueprint(null);
    setActiveDocKey('prd');
    setError('');
    setAppName('');
    setDescription('');
    setStack(DEFAULT_STACK);
    setFeaturesText(DEFAULT_FEATURES_TEXT);
  }

  async function loadBlueprints() {
    try {
      const data = await apiRequest('/api/blueprints');
      setBlueprints(data.blueprints || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    let active = true;

    apiRequest('/api/blueprints')
      .then(async (data) => {
        if (!active) return;
        const list = data.blueprints || [];
        setBlueprints(list);
        if (list.length > 0) {
          const detail = await apiRequest(`/api/blueprints/${list[0].id}`);
          if (active && detail?.blueprint) {
            setActiveBlueprint(detail.blueprint);
            setActiveDocKey('prd');
            populateFormFromBlueprint(detail.blueprint);
          }
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleGenerate(e) {
    e.preventDefault();
    setError('');
    setGenerating(true);

    const features = featuresText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    try {
      const data = await apiRequest('/api/blueprints/generate', {
        method: 'POST',
        body: {
          app_name: appName.trim(),
          description: description.trim(),
          stack: stack.trim(),
          features,
        },
      });

      setActiveBlueprint(data.blueprint);
      setActiveDocKey('prd');
      setLoadingList(true);
      await loadBlueprints();
      if (typeof onRefreshBilling === 'function') {
        onRefreshBilling();
      }
    } catch (err) {
      if ((err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') && typeof onRequireUpgrade === 'function') {
        onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED', feature: 'blueprints' });
      }
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  }

  async function handleSelectBlueprint(id) {
    if (!id || selectingId) return;
    setError('');
    setConfirmDeleteId('');
    setSelectingId(id);
    try {
      const data = await apiRequest(`/api/blueprints/${id}`);
      setActiveBlueprint(data.blueprint);
      setActiveDocKey('prd');
      populateFormFromBlueprint(data.blueprint);
    } catch (err) {
      setError(err.message);
    } finally {
      setSelectingId('');
    }
  }

  async function handleDeleteBlueprint(id, e) {
    e.stopPropagation();
    if (!id || deletingId) return;
    setError('');
    setDeletingId(id);
    try {
      await apiRequest(`/api/blueprints/${id}`, { method: 'DELETE' });
      setConfirmDeleteId('');
      if (activeBlueprint?.id === id) {
        setActiveBlueprint(null);
      }
      setLoadingList(true);
      await loadBlueprints();
    } catch (err) {
      setError(err.message);
    } finally {
      setDeletingId('');
    }
  }

  async function handleDownloadZip() {
    if (!activeBlueprint) return;
    setDownloading(true);
    setError('');
    try {
      await downloadBlueprintZip(activeBlueprint.id, activeBlueprint.app_name);
    } catch (err) {
      setError(err.message);
    } finally {
      setDownloading(false);
    }
  }

  function handleDownloadAllBlueprintDocs() {
    if (!activeBlueprint) return;
    const markdown = buildBlueprintBundleMarkdown(activeBlueprint);
    const slug = String(
      activeBlueprint.project_name || activeBlueprint.app_name || activeBlueprint.title || 'project'
    )
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'project';

    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-shipcheck-6doc-blueprint.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleCopyCurrentDoc() {
    if (!activeBlueprint?.docs_json?.[activeDocKey]) return;
    try {
      await navigator.clipboard.writeText(activeBlueprint.docs_json[activeDocKey]);
      setCopiedDoc(activeDocKey);
      setTimeout(() => setCopiedDoc(''), 2000);
    } catch (err) {
      setError(err.message || 'Failed to copy document to clipboard.');
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Column: Generator Form + Saved Blueprints */}
      <div className="lg:col-span-5 space-y-6">
        <form
          onSubmit={handleGenerate}
          className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              6-Doc Engineering Blueprint
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleNewBlueprint}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                New Blueprint
              </button>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-400">
                Gemini AI
              </span>
            </div>
          </div>

          <p className="text-xs text-zinc-400 leading-relaxed">
            Generate PRD, Architecture, Security Rules, Phases, Design, and Memory Markdown files
            before your first AI prompt (Cursor, VS Code, Windsurf, Claude Code).
          </p>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">App Name *</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={120}
              placeholder="e.g., Acme Platform"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">
              Product Description & Problem *
            </label>
            <textarea
              required
              minLength={10}
              maxLength={2000}
              rows={3}
              placeholder="Describe what the app does, target users, and core workflows..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">Tech Stack</label>
            <input
              type="text"
              maxLength={300}
              value={stack}
              onChange={(e) => setStack(e.target.value)}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">
              Key Features (one per line)
            </label>
            <textarea
              rows={4}
              value={featuresText}
              onChange={(e) => setFeaturesText(e.target.value)}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg bg-red-950/50 border border-red-800/70 p-3 text-xs text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={generating}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-zinc-950 font-semibold text-sm py-2.5 px-4 transition cursor-pointer"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Generating 6 Markdown Files (~12s)...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                Generate 6-Doc Blueprint
              </>
            )}
          </button>
        </form>

        {/* Saved Blueprints History */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-zinc-200 mb-3">Saved Blueprints</h3>

          {loadingList ? (
            <div className="flex items-center gap-2 text-xs text-zinc-400 py-4">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading blueprints...
            </div>
          ) : blueprints.length === 0 ? (
            <p className="text-xs text-zinc-500 py-3">
              No blueprints yet. Generate your first 6-doc architecture pack above.
            </p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {blueprints.map((bp) => {
                const selected = activeBlueprint?.id === bp.id;
                const formattedTime = formatBlueprintTimestamp(bp.created_at || bp.updated_at);
                const awaitingConfirm = confirmDeleteId === bp.id;
                return (
                  <div
                    key={bp.id}
                    onClick={() => handleSelectBlueprint(bp.id)}
                    className={`flex items-center justify-between gap-3 p-3 rounded-lg border text-left cursor-pointer transition ${
                      selected
                        ? 'bg-emerald-950/30 border-emerald-500/60'
                        : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {bp.app_name}
                          {selectingId === bp.id && (
                            <Loader2 className="inline w-3 h-3 ml-1.5 animate-spin text-emerald-400" />
                          )}
                        </p>
                        {formattedTime && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono tabular-nums text-zinc-500 shrink-0">
                            <Clock className="w-2.5 h-2.5" />
                            {formattedTime}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-500 truncate mt-0.5">{bp.prompt_summary}</p>
                    </div>
                    {awaitingConfirm ? (
                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={deletingId === bp.id}
                          onClick={(e) => handleDeleteBlueprint(bp.id, e)}
                          className="px-2 py-1 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-[10px] font-semibold text-red-300 disabled:opacity-50 transition cursor-pointer"
                        >
                          {deletingId === bp.id ? 'Deleting...' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === bp.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId('');
                          }}
                          className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-300 transition cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={deletingId === bp.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(bp.id);
                        }}
                        title="Delete blueprint"
                        aria-label={`Delete ${bp.app_name}`}
                        className="p-1.5 text-zinc-500 hover:text-red-400 disabled:opacity-50 rounded transition cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Interactive 6-File Preview + ZIP Download */}
      <div className="lg:col-span-7">
        {!activeBlueprint ? (
          <div className="h-full min-h-[420px] bg-zinc-900/60 border border-dashed border-zinc-800 rounded-xl flex flex-col items-center justify-center p-8 text-center">
            <FolderArchive className="w-10 h-10 text-zinc-600 mb-3" />
            <h3 className="text-base font-medium text-zinc-300">No Blueprint Selected</h3>
            <p className="text-xs text-zinc-500 max-w-md mt-1">
              Fill out your app idea on the left or pick a saved blueprint to preview all 6
              Markdown documents and download the ready-to-use ZIP archive.
            </p>
          </div>
        ) : (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden flex flex-col">
            {/* Header Bar */}
            <div className="p-4 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 bg-zinc-900">
              <div>
                <h3 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-emerald-400" />
                  {activeBlueprint.app_name}
                </h3>
                <p className="text-xs text-zinc-400">6 Engineering Markdown Docs Ready</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {typeof onLaunchAudit === 'function' && (
                  <button
                    type="button"
                    onClick={() =>
                      onLaunchAudit({
                        project_name:
                          activeBlueprint.project_name ||
                          activeBlueprint.app_name ||
                          activeBlueprint.title ||
                          '',
                        repo_url: activeBlueprint.repo_url || '',
                        live_url: activeBlueprint.live_url || '',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 font-semibold text-xs transition cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Audit This Project
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleCopyCurrentDoc}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                >
                  {copiedDoc === activeDocKey ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy File
                    </>
                  )}
                </button>

                <div ref={downloadMenuRef} className="relative inline-flex items-stretch">
                  <button
                    type="button"
                    onClick={handleDownloadZip}
                    disabled={downloading}
                    className="flex items-center gap-1.5 pl-3 pr-2.5 py-1.5 rounded-l-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-xs font-semibold text-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed transition cursor-pointer"
                  >
                    {downloading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    Download ZIP
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDownloadMenu((prev) => !prev)}
                    aria-label="More download options"
                    aria-expanded={showDownloadMenu}
                    className="px-2 py-1.5 rounded-r-lg bg-zinc-900 hover:bg-zinc-800 border-y border-r border-emerald-500/30 text-emerald-400 transition cursor-pointer"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  {showDownloadMenu && (
                    <div className="absolute right-0 top-full mt-1.5 w-52 rounded-xl bg-zinc-900 border border-zinc-700 shadow-xl py-1 z-20">
                      <button
                        type="button"
                        onClick={() => {
                          setShowDownloadMenu(false);
                          handleDownloadAllBlueprintDocs();
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        Download Combined (.md)
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 6 File Tabs + Preview/Raw Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950 px-2 pt-2">
              <div className="flex overflow-x-auto gap-1">
                {DOC_TABS.map((tab) => {
                  const active = activeDocKey === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setActiveDocKey(tab.key)}
                      className={`px-3 py-2 text-xs font-mono rounded-t-lg border-t border-x transition whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-zinc-900 text-emerald-400 border-zinc-800 font-semibold'
                          : 'bg-transparent text-zinc-400 border-transparent hover:text-zinc-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div
                role="group"
                aria-label="Markdown view mode"
                className="inline-flex items-center rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 mb-1.5 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                    viewMode === 'preview'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  Preview
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('raw')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                    viewMode === 'raw'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  <Code className="w-3 h-3" />
                  Raw
                </button>
              </div>
            </div>

            {/* Markdown Content Viewer */}
            <div className="p-5 bg-zinc-950/70 max-h-[620px] overflow-y-auto">
              {viewMode === 'preview' ? (
                <div className="prose prose-invert prose-sm max-w-none prose-headings:text-zinc-100 prose-p:text-zinc-300 prose-strong:text-zinc-100 prose-a:text-emerald-400 prose-code:text-emerald-300 prose-pre:bg-zinc-900 prose-pre:border prose-pre:border-zinc-800 prose-li:text-zinc-300">
                  <ReactMarkdown>
                    {activeBlueprint.docs_json?.[activeDocKey] || 'Document empty.'}
                  </ReactMarkdown>
                </div>
              ) : (
                <pre className="text-xs font-mono text-zinc-200 whitespace-pre-wrap leading-relaxed">
                  {activeBlueprint.docs_json?.[activeDocKey] || 'Document empty.'}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
