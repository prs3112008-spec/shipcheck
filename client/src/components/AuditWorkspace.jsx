import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  ShieldX,
  Play,
  Globe,
  GitBranch,
  Upload,
  Copy,
  Check,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Plus,
  Clock,
  TrendingUp,
  TrendingDown,
  Minus,
  Share2,
  Link2,
  ExternalLink,
  Download,
  Lock,
  KeyRound,
  Trash2,
  Terminal,
  CheckSquare,
  Square,
  RotateCcw,
  Bell,
  Send,
  Activity,
  Pencil,
  Eye,
  EyeOff,
  X,
  FileArchive,
  ChevronDown,
  FileCode2,
  Layers,
  GitPullRequest,
  Lightbulb,
  Shield,
  ChevronRight,
  Sparkles,
  MessageSquare,
  FileCheck2,
  Award,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { buildMasterFixPlan } from '../lib/masterFixPlan';
import { mapFindingStandards } from '../lib/standardsMapper';
import { buildReportJsonExport, buildSarifReport } from '../lib/reportExporters';
import {
  CONFIG_FILE_KEYS,
  generateFixFiles,
  matchFindingToConfigKey,
} from '../lib/configGenerators';
import { isFindingAutoFixable } from '../lib/fixTargets';
import { inspectJwtInMemory, JWT_FORMAT_ERROR_MESSAGE } from '../lib/jwtInspector';
import {
  buildImprovementSuggestions,
  formatSuggestionsPrompt,
} from '../lib/improvementSuggestions';
import { deriveProjectName } from '../lib/projectNaming';
import { generateFindingPatchDiff } from '../lib/patchDiffGenerator';
import {
  buildWorkspaceGroupSummary,
  normalizeWorkspaceGroup,
} from '../lib/workspaceGroup';
import {
  MAX_APK_INPUT_BYTES,
  MAX_ZIP_UPLOAD_BYTES,
  prepareUploadArchive,
} from '../lib/apkSlimmer';
import { LoadLatencyChart, HistoryScoreChart } from './AuditCharts';
import FixPrModal from './FixPrModal';
import AskShipCheckDrawer from './AskShipCheckDrawer';
import ShareCertificateModal from './ShareCertificateModal';
import BadgeSnippetPanel from './BadgeSnippetPanel';

const LOAD_TEST_PRESETS = [
  { name: 'Light', connections: 10, duration: 5 },
  { name: 'Standard', connections: 25, duration: 10 },
  { name: 'Peak Burst', connections: 50, duration: 15 },
];

const POLISH_CHECK_LABELS = {
  title: 'Page title',
  description: 'Meta description',
  viewport: 'Viewport',
  ogTitle: 'Open Graph title',
  ogDescription: 'Open Graph description',
  imageAlt: 'Image alt text',
  cookieConsent: 'Cookie consent',
  brandAttribution: 'Brand attribution',
};

const SEVERITY_STYLES = {
  critical: 'bg-red-950/80 text-red-300 border-red-700',
  high: 'bg-orange-950/80 text-orange-300 border-orange-700',
  medium: 'bg-amber-950/80 text-amber-300 border-amber-700',
  low: 'bg-sky-950/80 text-sky-300 border-sky-700',
  info: 'bg-zinc-800 text-zinc-300 border-zinc-700',
};

const FINDING_STATUS_STYLES = {
  FIXED: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/80',
  NEW: 'bg-red-950/80 text-red-300 border-red-700/80',
  UNCHANGED: 'bg-zinc-800 text-zinc-300 border-zinc-700',
};

function findingKey(finding) {
  return JSON.stringify([
    finding?.module || '',
    finding?.title || '',
    finding?.target_location || '',
  ]);
}

function formatDeltaBadge(delta) {
  if (delta === null || delta === undefined || Number.isNaN(Number(delta))) return null;
  const value = Number(delta);
  if (value > 0) {
    return {
      text: `+${value}`,
      classes: 'bg-emerald-950/80 text-emerald-300 border-emerald-700/80',
      Icon: TrendingUp,
    };
  }
  if (value < 0) {
    return {
      text: `${value}`,
      classes: 'bg-red-950/80 text-red-300 border-red-700/80',
      Icon: TrendingDown,
    };
  }
  return {
    text: '0',
    classes: 'bg-zinc-800 text-zinc-300 border-zinc-700',
    Icon: Minus,
  };
}

function buildMarkdownReport(scan, { includeFreeAttribution = false } = {}) {
  const report = scan?.report_json || {};
  const diff = report.diff || null;
  const findings = Array.isArray(report.findings) ? report.findings : [];
  const counts = report.counts || {};

  const verdictLabel =
    {
      ready_to_ship: 'READY TO SHIP',
      needs_fixes: 'NEEDS FIXES',
      blocked: 'RELEASE BLOCKED',
    }[scan?.verdict] || 'NEEDS FIXES';

  const lines = [
    `# ShipCheck Launch Readiness Report — ${scan?.project_name || 'Untitled Project'}`,
    '',
    `- **Overall Score:** ${scan?.overall_score ?? 0}/100 (**${verdictLabel}**)`,
    `- **Code Security Score:** ${
      scan?.code_score !== null && scan?.code_score !== undefined
        ? `${scan.code_score}/100`
        : 'N/A'
    }`,
    `- **Live Edge & Trust Score:** ${
      scan?.live_score !== null && scan?.live_score !== undefined
        ? `${scan.live_score}/100`
        : 'N/A'
    }`,
    `- **Domain Verified:** ${
      report.is_domain_verified ? 'Yes (Deep Probe Enabled)' : 'No (Passive Probe Only)'
    }`,
  ];

  if (scan?.target_repo) lines.push(`- **Repository / Source:** ${scan.target_repo}`);
  if (scan?.target_url) lines.push(`- **Live URL:** ${scan.target_url}`);
  if (scan?.created_at) lines.push(`- **Audited At:** ${new Date(scan.created_at).toISOString()}`);

  lines.push(
    '',
    '## Severity Summary',
    '',
    '| Critical | High | Medium | Low | Info | Total |',
    '| :---: | :---: | :---: | :---: | :---: | :---: |',
    `| ${counts.critical || 0} | ${counts.high || 0} | ${counts.medium || 0} | ${
      counts.low || 0
    } | ${counts.info || 0} | ${findings.length} |`
  );

  if (diff?.has_previous) {
    const deltaStr = diff.score_delta > 0 ? `+${diff.score_delta}` : `${diff.score_delta ?? 0}`;
    lines.push(
      '',
      '## Re-Scan Comparison vs. Previous Audit',
      '',
      `- **Score Change:** ${deltaStr} pts (${diff.trend || 'unchanged'})`,
      `- **Fixed:** ${diff.summary?.fixed_count ?? 0} | **New:** ${
        diff.summary?.new_count ?? 0
      } | **Unchanged:** ${diff.summary?.unchanged_count ?? 0}`
    );

    if (Array.isArray(diff.fixed_findings) && diff.fixed_findings.length > 0) {
      lines.push('', '### Resolved Since Last Scan');
      for (const item of diff.fixed_findings) {
        lines.push(`- ~~${item.title}~~ (\`${item.target_location || 'general'}\`)`);
      }
    }

    if (Array.isArray(diff.new_findings) && diff.new_findings.length > 0) {
      lines.push('', '### New Regressions');
      for (const item of diff.new_findings) {
        lines.push(`- **${item.title}** (\`${item.target_location || 'general'}\`)`);
      }
    }
  }

  lines.push('', '## Detailed Findings & AI Fix Prompts', '');

  if (findings.length === 0) {
    lines.push('No issues detected. Ready to ship!');
  } else {
    findings.forEach((item, idx) => {
      const severity = String(item.severity || 'info').toUpperCase();
      const status = item.status ? ` [${String(item.status).toUpperCase()}]` : '';
      lines.push(
        `### ${idx + 1}. [${severity}]${status} ${item.title}`,
        `- **Target:** \`${item.target_location || 'general'}\` (${item.module || 'audit'})`,
        `- **Details:** ${item.description || ''}`,
        `- **Recommended Fix:** ${item.remediation_hint || ''}`
      );

      if (item.ai_fix_prompt) {
        lines.push(
          '',
          '**AI Editor Fix Prompt:**',
          '````text',
          item.ai_fix_prompt.trim(),
          '````'
        );
      }
      lines.push('');
    });
  }

  if (includeFreeAttribution) {
    lines.push('', '---', '_Generated by ShipCheck — Free Pre-Launch Auditor_');
  }

  return lines.join('\n');
}

function buildGitHubActionsWorkflow({
  projectName = 'My Project',
  repoUrl = '',
  liveUrl = '',
  minScore = 80,
  failOnGate = true,
}) {
  const configuredApi = String(import.meta.env.VITE_API_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const apiBase =
    configuredApi && !configuredApi.includes('localhost') && !configuredApi.includes('127.0.0.1')
      ? configuredApi
      : 'https://shipcheck-api.onrender.com';

  const payload = {
    project_name: String(projectName || 'My Project').trim() || 'My Project',
    min_score: Math.min(100, Math.max(0, Number(minScore) || 0)),
    fail_on_gate: Boolean(failOnGate),
  };

  if (String(repoUrl || '').trim()) {
    payload.repo_url = String(repoUrl).trim();
  }
  if (String(liveUrl || '').trim()) {
    payload.live_url = String(liveUrl).trim();
  }

  const safeJsonPayload = JSON.stringify(payload).replace(/'/g, "'\\''");

  return [
    'name: ShipCheck Readiness Gate',
    '',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    '    branches: [main]',
    '    types: [opened, synchronize, reopened]',
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  pull-requests: write',
    '  contents: read',
    '',
    'jobs:',
    '  shipcheck-audit:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Run ShipCheck Pre-Launch Audit & PR Bot',
    '        env:',
    '          SHIPCHECK_API_KEY: ${{ secrets.SHIPCHECK_API_KEY }}',
    '          PR_NUMBER: ${{ github.event.pull_request.number }}',
    '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    '        run: |',
    '          if [ -z "$SHIPCHECK_API_KEY" ]; then',
    '            echo "Error: SHIPCHECK_API_KEY repository secret is not set."',
    '            exit 1',
    '          fi',
    '',
    '          PAYLOAD=$(jq -n \\',
    `            --argjson base '${safeJsonPayload}' \\`,
    '            --arg pr_num "$PR_NUMBER" \\',
    '            --arg gh_token "$GITHUB_TOKEN" \\',
    '            \'$base + (if ($pr_num | length) > 0 then {prNumber: ($pr_num | tonumber), githubToken: $gh_token} else {} end)\')',
    '',
    `          RESPONSE=$(curl -sS -w "\\n%{http_code}" -X POST "${apiBase}/api/ci/audit" \\`,
    '            -H "Authorization: Bearer $SHIPCHECK_API_KEY" \\',
    '            -H "Content-Type: application/json" \\',
    '            -d "$PAYLOAD")',
    '',
    '          HTTP_STATUS=$(echo "$RESPONSE" | tail -n1)',
    '          BODY=$(echo "$RESPONSE" | sed \'$d\')',
    '',
    '          echo "HTTP Status: $HTTP_STATUS"',
    '          echo "$BODY"',
    '',
    '          if [ "$HTTP_STATUS" -ge 400 ]; then',
    '            echo "ShipCheck quality gate failed!"',
    '            exit 1',
    '          fi',
  ].join('\n');
}

const SEVERITY_PENALTY = {
  critical: 25,
  high: 12,
  medium: 5,
  low: 2,
  info: 0,
};

function getFindingChecklistKey(finding, index = 0) {
  return [
    finding?.module || 'audit',
    finding?.severity || 'info',
    finding?.title || 'untitled',
    finding?.target_location || '',
    index,
  ].join('::');
}

function computeProjectedReadiness(scan, checkedKeysSet) {
  const findings = Array.isArray(scan?.report_json?.findings) ? scan.report_json.findings : [];

  if (!scan || !(checkedKeysSet instanceof Set) || checkedKeysSet.size === 0) {
    return null;
  }

  const annotated = findings.map((item, idx) => ({
    item,
    checked: checkedKeysSet.has(getFindingChecklistKey(item, idx)),
  }));

  const remaining = annotated.filter((entry) => !entry.checked).map((entry) => entry.item);

  const checkedActionableCount = annotated.filter(
    (entry) =>
      entry.checked &&
      (SEVERITY_PENALTY[String(entry.item?.severity || 'info').toLowerCase()] ?? 0) > 0
  ).length;

  const hasCodeScore = scan.code_score !== null && scan.code_score !== undefined;
  const hasLiveScore = scan.live_score !== null && scan.live_score !== undefined;

  const projectBucketScore = (actualScore, bucketEntries) => {
    const base = Math.min(100, Math.max(0, Number(actualScore ?? 0)));
    const lostPoints = Math.max(0, 100 - base);
    if (lostPoints === 0 || bucketEntries.length === 0) {
      return base;
    }

    let totalWeight = 0;
    let checkedWeight = 0;

    for (const entry of bucketEntries) {
      const sev = String(entry.item?.severity || 'info').toLowerCase();
      const weight = SEVERITY_PENALTY[sev] ?? 0;
      totalWeight += weight;
      if (entry.checked) {
        checkedWeight += weight;
      }
    }

    if (totalWeight === 0 || checkedWeight === 0) {
      return base;
    }
    if (checkedWeight >= totalWeight) {
      return 100;
    }

    const reclaimed = Math.min(
      lostPoints,
      Math.max(1, Math.round((checkedWeight / totalWeight) * lostPoints))
    );
    return Math.min(100, base + reclaimed);
  };

  const LIVE_MODULES = new Set(['liveProbe', 'headerScanner', 'tlsScanner', 'routeProbe']);
  const isLiveFinding = (item) =>
    LIVE_MODULES.has(String(item?.module || '')) ||
    (!item?.file && !['codeAudit', 'depScanner', 'secretScanner'].includes(String(item?.module || '')));

  const codeEntries = annotated.filter((entry) => !isLiveFinding(entry.item));
  const liveEntries = annotated.filter((entry) => isLiveFinding(entry.item));

  const projectedCodeScore = hasCodeScore
    ? projectBucketScore(scan.code_score, codeEntries)
    : null;
  const projectedLiveScore = hasLiveScore
    ? projectBucketScore(scan.live_score, liveEntries)
    : null;

  const actualOverall = Number(scan.overall_score ?? 0);
  let projectedOverall = actualOverall;
  if (hasCodeScore && hasLiveScore) {
    projectedOverall = Math.round((projectedCodeScore + projectedLiveScore) / 2);
  } else if (hasCodeScore) {
    projectedOverall = projectedCodeScore;
  } else if (hasLiveScore) {
    projectedOverall = projectedLiveScore;
  }

  projectedOverall = Math.max(actualOverall, projectedOverall);
  if (checkedActionableCount > 0 && projectedOverall === actualOverall && actualOverall < 100) {
    projectedOverall = Math.min(100, actualOverall + 1);
  }

  const remainingCritical = remaining.filter(
    (f) => String(f?.severity || '').toLowerCase() === 'critical'
  ).length;

  const projectedVerdict =
    remainingCritical > 0 ? 'blocked' : projectedOverall >= 80 ? 'ready' : 'needs_fixes';

  return {
    checkedCount: annotated.length - remaining.length,
    totalCount: annotated.length,
    projectedOverall,
    delta: projectedOverall - actualOverall,
    projectedCodeScore,
    projectedLiveScore,
    projectedVerdict,
  };
}

function formatScoreComparison(previousScore, currentScore, delta) {
  if (
    previousScore === null ||
    previousScore === undefined ||
    delta === null ||
    delta === undefined ||
    Number.isNaN(Number(delta))
  ) {
    return null;
  }

  const numericDelta = Number(delta);
  return `${previousScore} -> ${currentScore} (${numericDelta > 0 ? '+' : ''}${numericDelta})`;
}

function formatLoadMetric(value, fractionDigits = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return fractionDigits > 0 ? numeric.toFixed(fractionDigits) : Math.round(numeric).toLocaleString();
}

function formatScanTimestamp(value, { includeYear = false } = {}) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getSavedPolishAudit(scan) {
  const uiPolish = scan?.report_json?.uiPolish ?? null;
  if (!uiPolish) return null;

  const reportFindings = Array.isArray(scan?.report_json?.findings)
    ? scan.report_json.findings
    : [];
  const findings = reportFindings.filter((finding) => finding?.module === 'uiPolish');
  return { ...uiPolish, findings };
}

function getSavedLoadTest(scan) {
  const loadTest = scan?.report_json?.loadTest ?? null;
  if (!loadTest) return null;

  const reportFindings = Array.isArray(scan?.report_json?.findings)
    ? scan.report_json.findings
    : [];
  const findings = reportFindings.filter((finding) => finding?.module === 'loadTester');
  return { loadTest, findings };
}

export default function AuditWorkspace({
  prefillProject = null,
  initialSubTab = 'audit',
  controlledSubTab = null,
  onSubTabChange = null,
  billing = null,
  onRefreshBilling = null,
  onRequireUpgrade = null,
}) {
  const [projects, setProjects] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [localAuditSubTab, setLocalAuditSubTab] = useState(initialSubTab || 'audit');
  const activeAuditSubTab = controlledSubTab || localAuditSubTab;
  const [mobilePanel, setMobilePanel] = useState(() =>
    initialSubTab === 'history' || initialSubTab === 'cicd' ? 'setup' : 'report'
  );

  function setActiveAuditSubTab(nextTab) {
    setLocalAuditSubTab(nextTab);
    if (nextTab !== 'audit') {
      setMobilePanel('setup');
    }
    if (typeof onSubTabChange === 'function') {
      onSubTabChange(nextTab);
    }
  }
  const [showNewProject, setShowNewProject] = useState(false);

  // New / Edit project form state
  const [newProjName, setNewProjName] = useState('');
  const [isNewProjNameManual, setIsNewProjNameManual] = useState(false);
  const [newProjRepo, setNewProjRepo] = useState('');
  const [newProjUrl, setNewProjUrl] = useState('');
  const [newProjGroup, setNewProjGroup] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);
  const [editingProj, setEditingProj] = useState(false);
  const [confirmDeleteProj, setConfirmDeleteProj] = useState(false);
  const [deletingProj, setDeletingProj] = useState(false);
  const [projectFormError, setProjectFormError] = useState('');

  // Ad-hoc / override scan inputs
  const [projectName, setProjectName] = useState(prefillProject?.project_name || '');
  const [isLabelManuallyEdited, setIsLabelManuallyEdited] = useState(
    Boolean(prefillProject?.project_name)
  );
  const [repoUrl, setRepoUrl] = useState(prefillProject?.repo_url || '');
  const [liveUrl, setLiveUrl] = useState(prefillProject?.live_url || '');
  const [zipFile, setZipFile] = useState(null);
  const [zipSlimMeta, setZipSlimMeta] = useState(null);
  const [slimmingApk, setSlimmingApk] = useState(false);
  const [isDraggingZip, setIsDraggingZip] = useState(false);
  const [zipDropError, setZipDropError] = useState('');
  const zipInputRef = useRef(null);
  const [githubStatus, setGithubStatus] = useState({
    configured: false,
    connected: false,
    username: null,
    avatarUrl: null,
  });
  const [githubStatusLoading, setGithubStatusLoading] = useState(true);
  const [githubLoadError, setGithubLoadError] = useState('');
  const [githubConnecting, setGithubConnecting] = useState(false);
  const [githubDisconnecting, setGithubDisconnecting] = useState(false);
  const [githubRepos, setGithubRepos] = useState([]);
  const [githubReposLoading, setGithubReposLoading] = useState(false);
  const [selectedGithubRepoUrl, setSelectedGithubRepoUrl] = useState('');
  const [githubNotice, setGithubNotice] = useState(() => {
    if (typeof window === 'undefined') return null;
    const param = new URLSearchParams(window.location.search).get('github');
    if (param === 'connected') {
      return {
        type: 'success',
        text: 'GitHub connected — private repository audits are now enabled.',
      };
    }
    if (param === 'error') {
      return {
        type: 'error',
        text: 'GitHub OAuth authorization failed or was cancelled.',
      };
    }
    return null;
  });
  const [protectedPathsInput, setProtectedPathsInput] = useState('');
  const [probeBearerToken, setProbeBearerToken] = useState('');
  const [showBearerToken, setShowBearerToken] = useState(false);

  // Domain verification state
  const verifySectionRef = useRef(null);
  const [highlightVerifyBox, setHighlightVerifyBox] = useState(false);
  const [verifyInfo, setVerifyInfo] = useState(null);
  const [verifyError, setVerifyError] = useState('');
  const [verifyingDomain, setVerifyingDomain] = useState(false);
  const [copiedVerifyTag, setCopiedVerifyTag] = useState(false);
  const [loadTestPreset, setLoadTestPreset] = useState(LOAD_TEST_PRESETS[1]);
  const [loadTestRunning, setLoadTestRunning] = useState(false);
  const [loadTestResult, setLoadTestResult] = useState(null);
  const [loadTestFindings, setLoadTestFindings] = useState([]);
  const [loadTestError, setLoadTestError] = useState('');
  const [copiedLoadPromptIdx, setCopiedLoadPromptIdx] = useState(null);
  const [polishAuditRunning, setPolishAuditRunning] = useState(false);
  const [polishAuditError, setPolishAuditError] = useState('');
  const [polishAuditResult, setPolishAuditResult] = useState(null);
  const [copiedPolishItem, setCopiedPolishItem] = useState('');

  // Scan execution & reports
  const [scanning, setScanning] = useState(false);
  const scanLockRef = useRef(false);
  const [scans, setScans] = useState([]);
  const [activeScan, setActiveScan] = useState(null);
  const [checkedFindingKeys, setCheckedFindingKeys] = useState([]);
  const [hideCheckedFindings, setHideCheckedFindings] = useState(false);
  const [severityFilter, setSeverityFilter] = useState('all');
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [copiedMasterPrompt, setCopiedMasterPrompt] = useState(false);
  const [activeConfigKey, setActiveConfigKey] = useState('');
  const [copiedConfigKey, setCopiedConfigKey] = useState('');
  const configPreviewRef = useRef(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const exportMenuRef = useRef(null);
  const [promptCopyError, setPromptCopyError] = useState('');
  const [sharingScan, setSharingScan] = useState(false);
  const sharingLockRef = useRef(false);
  const [copiedShareType, setCopiedShareType] = useState('');
  const [shareError, setShareError] = useState('');
  const [showShareModal, setShowShareModal] = useState(false);
  const [openingShareModal, setOpeningShareModal] = useState(false);
  const [dismissedCertNudgeScanIds, setDismissedCertNudgeScanIds] = useState(() => new Set());
  const [error, setError] = useState('');

  useEffect(() => {
    if (!showExportMenu) return undefined;
    function handleOutsideExportClick(event) {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target)) {
        setShowExportMenu(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideExportClick);
    return () => document.removeEventListener('mousedown', handleOutsideExportClick);
  }, [showExportMenu]);

  useEffect(() => {
    if (!verifyInfo?.verified) return;
    const timer = setTimeout(() => {
      setVerifyInfo(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [verifyInfo]);

  function syncDerivedProjectLabel({
    nextRepoUrl = repoUrl,
    nextLiveUrl = liveUrl,
    nextZipName = zipFile?.name || '',
  } = {}) {
    if (isLabelManuallyEdited && projectName.trim() !== '') return;
    const derived = deriveProjectName({
      projectLabel: '',
      repoUrl: nextRepoUrl,
      liveUrl: nextLiveUrl,
      zipFileName: nextZipName,
      selectedProjectName: '',
    });
    if (derived !== 'your project') {
      setProjectName(derived);
      setIsLabelManuallyEdited(false);
    } else if (!isLabelManuallyEdited) {
      setProjectName('');
    }
  }

  function syncNewProjectName({ nextRepo = newProjRepo, nextUrl = newProjUrl } = {}) {
    if (editingProj) return;
    if (isNewProjNameManual && newProjName.trim() !== '') return;

    const derived = deriveProjectName({
      projectLabel: '',
      repoUrl: nextRepo,
      liveUrl: nextUrl,
      zipFileName: '',
      selectedProjectName: '',
    });
    if (derived !== 'your project') {
      setNewProjName(derived);
      setIsNewProjNameManual(false);
    } else if (!isNewProjNameManual) {
      setNewProjName('');
    }
  }

  async function handleSelectedZipFile(file) {
    if (!file) return;
    const isApkName = /\.apk$/i.test(file.name || '');
    const isZipName = /\.zip$/i.test(file.name || '');
    if (!isApkName && !isZipName) {
      setZipDropError('Only .zip or .apk archives are supported.');
      return;
    }
    if (isZipName && file.size > MAX_ZIP_UPLOAD_BYTES) {
      setZipDropError('ZIP file exceeds the 15 MB limit.');
      return;
    }
    if (isApkName && file.size > MAX_APK_INPUT_BYTES) {
      setZipDropError('Android APK exceeds the 150 MB limit.');
      return;
    }

    setZipDropError('');
    setZipSlimMeta(null);
    if (isApkName) {
      setSlimmingApk(true);
    }

    try {
      const prepared = await prepareUploadArchive(file);
      setZipFile(prepared.uploadFile);
      setZipSlimMeta(prepared.wasSlimmed ? prepared : null);
      syncDerivedProjectLabel({ nextZipName: prepared.originalName });
    } catch (err) {
      setZipFile(null);
      setZipSlimMeta(null);
      setZipDropError(err.message || 'Failed to prepare archive for upload.');
    } finally {
      setSlimmingApk(false);
    }
  }
  const [apiKeys, setApiKeys] = useState([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [revokingKeyId, setRevokingKeyId] = useState(null);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState('');
  const [copiedNewKey, setCopiedNewKey] = useState(false);
  const [keyError, setKeyError] = useState('');
  const [webhookUrlInput, setWebhookUrlInput] = useState('');
  const [showWebhookUrl, setShowWebhookUrl] = useState(false);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [verifyingWebhook, setVerifyingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookFeedback, setWebhookFeedback] = useState(null);
  const [ciMinScore, setCiMinScore] = useState(80);
  const [ciFailOnGate, setCiFailOnGate] = useState(true);
  const [copiedWorkflow, setCopiedWorkflow] = useState(false);
  const [workflowCopyError, setWorkflowCopyError] = useState('');
  const [prPreviewOpen, setPrPreviewOpen] = useState(false);
  const [prPreviewLoading, setPrPreviewLoading] = useState(false);
  const [prPreviewMarkdown, setPrPreviewMarkdown] = useState('');
  const [prPreviewError, setPrPreviewError] = useState('');
  const [copiedPrPreview, setCopiedPrPreview] = useState(false);
  const [monitorFrequency, setMonitorFrequency] = useState('off');
  const [monitorAlertEmail, setMonitorAlertEmail] = useState(true);
  const [savingMonitor, setSavingMonitor] = useState(false);
  const [runningMonitor, setRunningMonitor] = useState(false);
  const [monitorFeedback, setMonitorFeedback] = useState(null);
  const [expandedDiffKeys, setExpandedDiffKeys] = useState({});
  const [expandedPromptKeys, setExpandedPromptKeys] = useState({});
  const [copiedDiffKey, setCopiedDiffKey] = useState('');
  const [fixPrRequest, setFixPrRequest] = useState(null);
  const [fixPrHistory, setFixPrHistory] = useState([]);
  const [fixPrHistoryLoading, setFixPrHistoryLoading] = useState(false);
  const [lastFixPrBanner, setLastFixPrBanner] = useState(null);
  const [loadingProjectReport, setLoadingProjectReport] = useState(false);
  const projectLoadRequestIdRef = useRef(0);
  const projectLoadAbortRef = useRef(null);
  const [reportViewMode, setReportViewMode] = useState('findings');
  const [suggestionPriorityFilter, setSuggestionPriorityFilter] = useState('all');
  const [copiedSuggestionId, setCopiedSuggestionId] = useState('');
  const [copiedAllSuggestions, setCopiedAllSuggestions] = useState(false);
  const [jwtInspectorOpen, setJwtInspectorOpen] = useState(false);
  const [reportJwtInspectorOpen, setReportJwtInspectorOpen] = useState(false);
  const [jwtInspectorInput, setJwtInspectorInput] = useState('');
  const [showJwtInspectorInput, setShowJwtInspectorInput] = useState(false);
  const [jwtInspectorResult, setJwtInspectorResult] = useState(null);
  const [jwtInspectorError, setJwtInspectorError] = useState('');
  const [verifyingReachability, setVerifyingReachability] = useState(false);
  const [reachabilityError, setReachabilityError] = useState('');
  const [askDrawerOpen, setAskDrawerOpen] = useState(false);
  const [askDrawerSessionKey, setAskDrawerSessionKey] = useState(0);
  const [downloadingSbom, setDownloadingSbom] = useState(false);

  const generatedWorkflowYaml = buildGitHubActionsWorkflow({
    projectName,
    repoUrl,
    liveUrl,
    minScore: ciMinScore,
    failOnGate: ciFailOnGate,
  });
  const activeScanId = activeScan?.id || '';
  const checkedKeySet = new Set(checkedFindingKeys);
  const projectedSummary = computeProjectedReadiness(activeScan, checkedKeySet);

  const loadGithubStatusAndRepos = useCallback(async (isActiveFn = () => true) => {
    setGithubStatusLoading(true);
    setGithubLoadError('');
    try {
      const statusData = await apiRequest('/api/github/status');
      if (!isActiveFn()) return;

      const nextStatus = {
        configured: Boolean(statusData?.configured),
        connected: Boolean(statusData?.connected),
        username: statusData?.username || null,
        avatarUrl: statusData?.avatarUrl || null,
      };
      setGithubStatus(nextStatus);

      if (nextStatus.connected) {
        setGithubReposLoading(true);
        try {
          const reposData = await apiRequest('/api/github/repos');
          if (isActiveFn()) {
            setGithubRepos(Array.isArray(reposData?.repos) ? reposData.repos : []);
          }
        } catch (repoErr) {
          if (isActiveFn()) {
            setGithubNotice({
              type: 'error',
              text: repoErr.message || 'Unable to load your GitHub repositories.',
              retryable: true,
            });
          }
        } finally {
          if (isActiveFn()) setGithubReposLoading(false);
        }
      }
    } catch (err) {
      if (isActiveFn()) {
        setGithubLoadError(err?.message || 'Unable to check GitHub connection');
      }
    } finally {
      if (isActiveFn()) setGithubStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    async function loadApiKeys() {
      try {
        const data = await apiRequest('/api/keys');
        if (active) setApiKeys(Array.isArray(data?.keys) ? data.keys : []);
      } catch (err) {
        if (active) setKeyError(err.message || 'Failed to load API keys.');
      }
    }

    loadApiKeys();

    async function loadFixPrHistory() {
      try {
        const data = await apiRequest('/api/github/fix-pr/history?limit=15');
        if (active && Array.isArray(data?.history)) {
          setFixPrHistory(data.history);
        }
      } catch {
        // Keep Fix PR history non-blocking on mount
      }
    }

    loadFixPrHistory();

    if (typeof window !== 'undefined') {
      const currentUrl = new URL(window.location.href);
      if (currentUrl.searchParams.has('github')) {
        currentUrl.searchParams.delete('github');
        window.history.replaceState(
          {},
          '',
          `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`
        );
      }
    }

    Promise.resolve().then(() => loadGithubStatusAndRepos(() => active));

    Promise.all([apiRequest('/api/projects'), apiRequest('/api/scans')])
      .then(async ([projData, scanData]) => {
        if (!active) return;

        const projList = projData.projects || [];
        const scanList = scanData.scans || [];
        setProjects(projList);
        setScans(scanList);

        if (projList.length > 0 && !prefillProject?.project_name) {
          const first = projList[0];
          setSelectedProjectId(first.id);
          setProjectName(first.name || '');
          setIsLabelManuallyEdited(Boolean(first.name));
          setRepoUrl(first.repo_url || '');
          setLiveUrl(first.live_url || '');
          setMonitorFrequency(first.monitorFrequency || 'off');
          setMonitorAlertEmail(first.monitorAlertEmail !== false);
          const firstProjScan = scanList.find((s) => s.project_id === first.id);
          if (firstProjScan) {
            const detail = await apiRequest(`/api/scans/${firstProjScan.id}`);
            if (active) activateScan(detail.scan);
          } else {
            if (active) activateScan(null);
          }
        } else if (scanList.length > 0) {
          const detail = await apiRequest(`/api/scans/${scanList[0].id}`);
          if (active) activateScan(detail.scan);
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      });

    return () => {
      active = false;
      projectLoadAbortRef.current?.abort();
    };
  }, [prefillProject?.project_name, loadGithubStatusAndRepos]);

  function activateScan(scan) {
    setActiveScan(scan);
    setExpandedPromptKeys({});
    if (!scan?.id) {
      setCheckedFindingKeys([]);
      return;
    }

    try {
      const raw = localStorage.getItem(`shipcheck_remediation_${scan.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      setCheckedFindingKeys(Array.isArray(parsed) ? parsed : []);
    } catch {
      setCheckedFindingKeys([]);
    }
  }

  function toggleFindingChecked(findingKey) {
    if (!activeScanId || !findingKey) return;
    setCheckedFindingKeys((prev) => {
      const exists = prev.includes(findingKey);
      const next = exists ? prev.filter((item) => item !== findingKey) : [...prev, findingKey];
      try {
        localStorage.setItem(`shipcheck_remediation_${activeScanId}`, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors.
      }
      return next;
    });
  }

  function resetRemediationChecklist() {
    if (!activeScanId) return;
    setCheckedFindingKeys([]);
    setHideCheckedFindings(false);
    try {
      localStorage.removeItem(`shipcheck_remediation_${activeScanId}`);
    } catch {
      // Ignore storage errors.
    }
  }

  async function handleCreateApiKey(e) {
    e.preventDefault();
    if (creatingKey) return;
    setCreatingKey(true);
    setKeyError('');
    setNewlyCreatedKey('');
    setCopiedNewKey(false);

    try {
      const data = await apiRequest('/api/keys', {
        method: 'POST',
        body: {
          name: newKeyName.trim() || 'GitHub Actions CI',
        },
      });
      if (data?.plaintext_key) {
        setNewlyCreatedKey(data.plaintext_key);
      }
      if (data?.key) {
        setApiKeys((prev) => [data.key, ...prev]);
      }
      setNewKeyName('');
    } catch (err) {
      setKeyError(err.message || 'Failed to generate API key.');
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeApiKey(keyId) {
    if (!keyId || revokingKeyId) return;
    setRevokingKeyId(keyId);
    setKeyError('');

    try {
      const data = await apiRequest(`/api/keys/${keyId}`, {
        method: 'DELETE',
      });
      setApiKeys((prev) =>
        prev.map((item) =>
          item.id === keyId
            ? { ...item, revoked_at: data?.key?.revoked_at || new Date().toISOString() }
            : item
        )
      );
    } catch (err) {
      setKeyError(err.message || 'Failed to revoke API key.');
    } finally {
      setRevokingKeyId(null);
    }
  }

  async function handleSaveProjectWebhook(clearExisting = false) {
    const projectId = selectedProject?.id;
    if (!projectId || savingWebhook) return;

    setSavingWebhook(true);
    setWebhookFeedback(null);

    try {
      const payloadUrl = clearExisting ? '' : webhookUrlInput.trim();
      const data = await apiRequest(`/api/projects/${projectId}/webhook`, {
        method: 'PATCH',
        body: { webhook_url: payloadUrl },
      });

      if (data?.project) {
        setProjects((prev) =>
          prev.map((project) => (project.id === projectId ? { ...project, ...data.project } : project))
        );
      }
      setWebhookUrlInput('');
      setWebhookFeedback({
        type: 'success',
        text: clearExisting ? 'Release gate webhook removed.' : 'Release gate webhook saved.',
      });
    } catch (err) {
      setWebhookFeedback({
        type: 'error',
        text: err.message || 'Failed to update webhook.',
      });
    } finally {
      setSavingWebhook(false);
    }
  }

  async function handleTestProjectWebhook() {
    const projectId = selectedProject?.id;
    if (!projectId || testingWebhook) return;

    setTestingWebhook(true);
    setWebhookFeedback(null);

    try {
      const data = await apiRequest(`/api/projects/${projectId}/webhook/test`, {
        method: 'POST',
        body: {
          webhook_url: webhookUrlInput.trim() || undefined,
        },
      });

      setWebhookFeedback({
        type: 'success',
        text: `Test alert delivered (${data?.provider || 'webhook'}).`,
      });
    } catch (err) {
      setWebhookFeedback({
        type: 'error',
        text: err.message || 'Webhook test failed.',
      });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function handleVerifyWebhook() {
    if (!webhookUrlInput.trim() || verifyingWebhook) return;

    setVerifyingWebhook(true);
    setWebhookFeedback(null);

    try {
      const data = await apiRequest('/api/projects/webhook/verify', {
        method: 'POST',
        body: {
          webhookUrl: webhookUrlInput.trim(),
          projectName: activeProjectDisplayName,
        },
      });

      setWebhookFeedback({
        type: 'success',
        text: data?.message || 'Webhook verified — test alert delivered.',
      });
    } catch (err) {
      setWebhookFeedback({
        type: 'error',
        text: err.message || 'Webhook verification failed.',
      });
    } finally {
      setVerifyingWebhook(false);
    }
  }

  async function handleCopyNewApiKey() {
    if (!newlyCreatedKey) return;
    try {
      await navigator.clipboard.writeText(newlyCreatedKey);
      setCopiedNewKey(true);
      setTimeout(() => setCopiedNewKey(false), 2000);
    } catch (err) {
      setKeyError(err.message || 'Failed to copy API key.');
    }
  }

  async function handleCopyWorkflow() {
    try {
      await navigator.clipboard.writeText(generatedWorkflowYaml);
      setCopiedWorkflow(true);
      setWorkflowCopyError('');
      setTimeout(() => setCopiedWorkflow(false), 2000);
    } catch (err) {
      setWorkflowCopyError(err.message || 'Failed to copy workflow YAML.');
    }
  }

  function handleDownloadWorkflow() {
    const blob = new Blob([generatedWorkflowYaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'shipcheck.yml';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function syncProjectLatestReport(projectId) {
    projectLoadRequestIdRef.current += 1;
    const requestId = projectLoadRequestIdRef.current;

    if (projectLoadAbortRef.current) {
      projectLoadAbortRef.current.abort();
      projectLoadAbortRef.current = null;
    }

    if (!projectId) {
      setLoadingProjectReport(false);
      activateScan(null);
      setPolishAuditResult(null);
      return;
    }

    const controller = new AbortController();
    projectLoadAbortRef.current = controller;
    setLoadingProjectReport(true);

    try {
      const cachedMatch = scans.find((s) => s.project_id === projectId);
      let targetScanId = cachedMatch?.id || '';

      if (!targetScanId) {
        const listRes = await apiRequest(`/api/scans?project_id=${encodeURIComponent(projectId)}`, {
          signal: controller.signal,
        });
        if (projectLoadRequestIdRef.current !== requestId) return;
        const projScans = Array.isArray(listRes?.scans) ? listRes.scans : [];
        targetScanId = projScans[0]?.id || '';
      }

      if (!targetScanId) {
        if (projectLoadRequestIdRef.current !== requestId) return;
        activateScan(null);
        setPolishAuditResult(null);
        return;
      }

      const detailRes = await apiRequest(`/api/scans/${targetScanId}`, {
        signal: controller.signal,
      });
      if (projectLoadRequestIdRef.current !== requestId) return;
      activateScan(detailRes.scan || null);
      setPolishAuditResult({
        projectId,
        uiPolish: getSavedPolishAudit(detailRes.scan),
      });
    } catch (err) {
      if (err?.name === 'AbortError' || projectLoadRequestIdRef.current !== requestId) return;
      setError(err.message || 'Failed to load latest audit report for selected project.');
    } finally {
      if (projectLoadRequestIdRef.current === requestId) {
        setLoadingProjectReport(false);
      }
    }
  }

  function handleSelectProject(id) {
    setSelectedProjectId(id);
    setShowNewProject(false);
    setEditingProj(false);
    setConfirmDeleteProj(false);
    setProjectFormError('');
    setVerifyInfo(null);
    setVerifyError('');
    setCopiedVerifyTag(false);
    setError('');
    setShareError('');
    setPromptCopyError('');
    setPolishAuditError('');
    setPolishAuditResult(null);
    setLoadTestResult(null);
    setLoadTestFindings([]);
    setLoadTestError('');
    setWebhookUrlInput('');
    setWebhookFeedback(null);
    setMonitorFeedback(null);
    setSeverityFilter('all');
    setReportViewMode('findings');
    setSuggestionPriorityFilter('all');
    setHideCheckedFindings(false);
    setExpandedDiffKeys({});
    setExpandedPromptKeys({});
    setActiveConfigKey('');
    setLastFixPrBanner(null);
    setFixPrRequest(null);
    setJwtInspectorInput('');
    setShowJwtInspectorInput(false);
    setJwtInspectorResult(null);
    setJwtInspectorError('');
    setReportJwtInspectorOpen(false);
    setReachabilityError('');
    setAskDrawerOpen(false);
    setAskDrawerSessionKey((prev) => prev + 1);
    setZipFile(null);
    setZipSlimMeta(null);
    setZipDropError('');
    if (zipInputRef.current) zipInputRef.current.value = '';

    const found = projects.find((p) => p.id === id);
    if (found) {
      setProjectName(found.name || '');
      setIsLabelManuallyEdited(Boolean(found.name));
      setRepoUrl(found.repo_url || '');
      setLiveUrl(found.live_url || '');
      setSelectedGithubRepoUrl(found.repo_url || '');
      setMonitorFrequency(found.monitorFrequency || 'off');
      setMonitorAlertEmail(found.monitorAlertEmail !== false);
    } else {
      setProjectName('');
      setIsLabelManuallyEdited(false);
      setRepoUrl('');
      setLiveUrl('');
      setSelectedGithubRepoUrl('');
      setMonitorFrequency('off');
      setMonitorAlertEmail(true);
    }

    syncProjectLatestReport(id);
  }

  function openNewProjectForm() {
    setShowNewProject((v) => !v);
    setEditingProj(false);
    setConfirmDeleteProj(false);
    setProjectFormError('');
    setNewProjName('');
    setIsNewProjNameManual(false);
    setNewProjRepo('');
    setNewProjUrl('');
    setNewProjGroup('');
  }

  function openEditProjectForm() {
    if (!selectedProject) return;
    setShowNewProject(false);
    setConfirmDeleteProj(false);
    setProjectFormError('');
    setNewProjName(selectedProject.name || '');
    setIsNewProjNameManual(true);
    setNewProjRepo(selectedProject.repo_url || '');
    setNewProjUrl(selectedProject.live_url || '');
    setNewProjGroup(selectedProject.workspaceGroup || selectedProject.workspace_group || '');
    setEditingProj(true);
  }

  async function handleCreateProject(e) {
    e.preventDefault();
    if (creatingProj) return;
    setCreatingProj(true);
    setProjectFormError('');

    try {
      const payload = { name: newProjName.trim() };
      if (newProjRepo.trim()) payload.repo_url = newProjRepo.trim();
      if (newProjUrl.trim()) payload.live_url = newProjUrl.trim();
      const normalizedGroup = normalizeWorkspaceGroup(newProjGroup);
      if (normalizedGroup) payload.workspaceGroup = normalizedGroup;

      const data = await apiRequest('/api/projects', {
        method: 'POST',
        body: payload,
      });

      const created = data.project;
      setProjects((prev) => [created, ...prev]);
      setSelectedProjectId(created.id);
      setVerifyInfo(null);
      setVerifyError('');
      setCopiedVerifyTag(false);
      setLoadTestResult(null);
      setLoadTestFindings([]);
      setLoadTestError('');
      setWebhookUrlInput('');
      setWebhookFeedback(null);
      setMonitorFeedback(null);
      setMonitorFrequency(created.monitorFrequency || 'off');
      setMonitorAlertEmail(created.monitorAlertEmail !== false);
      setProjectName(created.name || '');
      setRepoUrl(created.repo_url || '');
      setLiveUrl(created.live_url || '');
      setNewProjName('');
      setNewProjRepo('');
      setNewProjUrl('');
      setNewProjGroup('');
      setShowNewProject(false);
      setPolishAuditError('');
    } catch (err) {
      setProjectFormError(err.message || 'Failed to save project.');
    } finally {
      setCreatingProj(false);
    }
  }

  async function handleUpdateProject(e) {
    e.preventDefault();
    if (!selectedProject?.id || creatingProj) return;
    setCreatingProj(true);
    setProjectFormError('');

    try {
      const payload = {
        name: newProjName.trim(),
        repo_url: newProjRepo.trim() || null,
        live_url: newProjUrl.trim() || null,
        workspaceGroup: normalizeWorkspaceGroup(newProjGroup),
      };
      const data = await apiRequest(`/api/projects/${selectedProject.id}`, {
        method: 'PATCH',
        body: payload,
      });

      const updated = data.project;
      setProjects((prev) =>
        prev.map((p) => (p.id === updated.id ? { ...p, ...updated } : p))
      );
      setProjectName(updated.name || '');
      setRepoUrl(updated.repo_url || '');
      setLiveUrl(updated.live_url || '');
      setVerifyInfo(null);
      setVerifyError('');
      setCopiedVerifyTag(false);
      setEditingProj(false);
    } catch (err) {
      setProjectFormError(err.message || 'Failed to update project.');
    } finally {
      setCreatingProj(false);
    }
  }

  async function handleDeleteProject() {
    if (!selectedProject?.id || deletingProj) return;
    setDeletingProj(true);
    setProjectFormError('');

    try {
      const deletedId = selectedProject.id;
      await apiRequest(`/api/projects/${deletedId}`, { method: 'DELETE' });
      setProjects((prev) => prev.filter((p) => p.id !== deletedId));
      setSelectedProjectId('');
      setProjectName('');
      setRepoUrl('');
      setLiveUrl('');
      setVerifyInfo(null);
      setVerifyError('');
      setCopiedVerifyTag(false);
      setConfirmDeleteProj(false);
      setEditingProj(false);
      setLoadTestResult(null);
      setLoadTestFindings([]);
      setLoadTestError('');
      setWebhookUrlInput('');
      setWebhookFeedback(null);
      setMonitorFeedback(null);
      setMonitorFrequency('off');
      setMonitorAlertEmail(true);
      setPolishAuditError('');
      setJwtInspectorInput('');
      setShowJwtInspectorInput(false);
      setJwtInspectorResult(null);
      setJwtInspectorError('');
      setReportJwtInspectorOpen(false);
      setReachabilityError('');
      setAskDrawerOpen(false);
      setAskDrawerSessionKey((prev) => prev + 1);
      activateScan(null);
    } catch (err) {
      setProjectFormError(err.message || 'Failed to delete project.');
    } finally {
      setDeletingProj(false);
    }
  }

  async function handleVerifyDomain() {
    if (!selectedProjectId || verifyingDomain) return;
    setVerifyingDomain(true);
    setVerifyInfo(null);
    setVerifyError('');

    try {
      const res = await apiRequest(`/api/scans/verify-domain/${selectedProjectId}`, {
        method: 'POST',
      });
      setVerifyInfo(res);
      if (res.verified) {
        setProjects((prev) =>
          prev.map((p) => (p.id === selectedProjectId ? { ...p, is_verified: true } : p))
        );
      }
    } catch (err) {
      setVerifyError(err.message || 'Domain verification check failed.');
    } finally {
      setVerifyingDomain(false);
    }
  }

  async function handleConnectGithub() {
    if (billing && billing.plan !== 'pro' && billing.role !== 'admin') {
      if (typeof onRequireUpgrade === 'function') {
        onRequireUpgrade({
          error: 'Private GitHub Repos requires ShipCheck Pro.',
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: 'private_repos',
        });
      }
      return;
    }

    if (githubConnecting) return;
    setGithubConnecting(true);
    setGithubNotice(null);

    try {
      const data = await apiRequest('/api/github/connect');
      if (!data?.url) {
        throw new Error('Server did not return a GitHub authorization URL.');
      }
      window.location.assign(data.url);
    } catch (err) {
      if (
        (err?.status === 402 || err?.status === 403 || err?.code === 'UPGRADE_REQUIRED' || err?.code === 'PRO_REQUIRED') &&
        typeof onRequireUpgrade === 'function'
      ) {
        onRequireUpgrade(
          err.data || { error: err.message, code: 'UPGRADE_REQUIRED', feature: 'private_repos' }
        );
      } else {
        setGithubNotice({
          type: 'error',
          text: err.message || 'Could not start GitHub OAuth connection.',
        });
      }
      setGithubConnecting(false);
    }
  }

  async function handleDisconnectGithub() {
    if (githubDisconnecting) return;
    setGithubDisconnecting(true);
    setGithubNotice(null);

    try {
      await apiRequest('/api/github/disconnect', { method: 'DELETE' });
      setGithubStatus((prev) => ({
        ...prev,
        connected: false,
        username: null,
        avatarUrl: null,
      }));
      setGithubRepos([]);
      setSelectedGithubRepoUrl('');
      setGithubNotice({
        type: 'success',
        text: 'GitHub disconnected. Public GitHub scans remain available.',
      });
    } catch (err) {
      setGithubNotice({
        type: 'error',
        text: err.message || 'Failed to disconnect GitHub.',
      });
    } finally {
      setGithubDisconnecting(false);
    }
  }

  function handleSelectGithubRepo(htmlUrl) {
    setSelectedGithubRepoUrl(htmlUrl);
    if (!htmlUrl) return;
    setRepoUrl(htmlUrl);
    syncDerivedProjectLabel({ nextRepoUrl: htmlUrl });
  }

  async function handleCopyVerifyTag() {
    if (!selectedProject?.verification_token) return;
    const tag = `<meta name="shipcheck-verify" content="${selectedProject.verification_token}" />`;
    try {
      await navigator.clipboard.writeText(tag);
      setCopiedVerifyTag(true);
      setVerifyError('');
      setTimeout(() => setCopiedVerifyTag(false), 2000);
    } catch (err) {
      setVerifyError(err.message || 'Failed to copy verification meta tag.');
    }
  }

  async function handleRunLoadTest() {
    if (billing && billing.plan !== 'pro' && billing.role !== 'admin') {
      if (typeof onRequireUpgrade === 'function') {
        onRequireUpgrade({
          error: 'Bounded 50-connection Load Testing requires ShipCheck Pro.',
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: 'load_testing',
        });
      }
      return;
    }

    if (!selectedProject?.id || !selectedProject.is_verified || loadTestRunning) return;

    setLoadTestRunning(true);
    setLoadTestError('');
    try {
      const data = await apiRequest(`/api/projects/${selectedProject.id}/load-test`, {
        method: 'POST',
        body: {
          connections: loadTestPreset.connections,
          duration: loadTestPreset.duration,
        },
      });
      setLoadTestResult(data.loadTest || null);
      setLoadTestFindings(
        Array.isArray(data.findings)
          ? data.findings.filter((finding) => finding?.module === 'loadTester')
          : []
      );
      if (typeof onRefreshBilling === 'function') {
        onRefreshBilling();
      }
    } catch (err) {
      if (
        (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
        typeof onRequireUpgrade === 'function'
      ) {
        onRequireUpgrade(
          err.data || { error: err.message, code: 'UPGRADE_REQUIRED', feature: 'load_testing' }
        );
      }
      setLoadTestError(err.message || 'Load test failed.');
    } finally {
      setLoadTestRunning(false);
    }
  }

  async function handleCopyLoadPrompt(prompt, index) {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedLoadPromptIdx(index);
      setTimeout(() => setCopiedLoadPromptIdx(null), 2000);
    } catch (err) {
      setLoadTestError(err.message || 'Failed to copy the AI fix prompt.');
    }
  }

  async function handleRunPolishAudit() {
    if (!selectedProject?.id || !selectedProject.live_url || polishAuditRunning) return;

    setPolishAuditRunning(true);
    setPolishAuditError('');
    try {
      const data = await apiRequest(`/api/projects/${selectedProject.id}/polish-audit`, {
        method: 'POST',
        body: { targetUrl: selectedProject.live_url },
      });
      const responseUiPolish = data?.uiPolish ?? null;
      if (!responseUiPolish) {
        throw new Error('The server returned no polish audit result.');
      }
      const findings = Array.isArray(data?.findings) ? data.findings : [];
      const uiPolish = { ...responseUiPolish, findings };
      setPolishAuditResult({ projectId: selectedProject.id, uiPolish });

      const latestProjectScan = scans.find((scan) => scan.project_id === selectedProject.id);
      if (latestProjectScan && activeScan?.id === latestProjectScan.id) {
        setActiveScan((previous) =>
          previous?.id === latestProjectScan.id
            ? {
                ...previous,
                report_json: {
                  ...(previous.report_json || {}),
                  uiPolish: data?.uiPolish ?? null,
                  findings: [
                    ...(Array.isArray(previous.report_json?.findings)
                      ? previous.report_json.findings.filter(
                          (finding) => finding?.module !== 'uiPolish'
                        )
                      : []),
                    ...findings,
                  ],
                },
              }
            : previous
        );
      }
    } catch (err) {
      setPolishAuditError(err.message || 'Polish and copy audit failed.');
    } finally {
      setPolishAuditRunning(false);
    }
  }

  async function handleCopyPolishText(text, key) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPolishItem(key);
      setTimeout(() => setCopiedPolishItem(''), 2000);
    } catch (err) {
      setPolishAuditError(err.message || 'Failed to copy the requested text.');
    }
  }

  async function handleRunScan(e) {
    e.preventDefault();
    if (scanning || scanLockRef.current) return;
    scanLockRef.current = true;
    setScanning(true);
    setError('');

    try {
      const effectiveProjectName =
        projectName.trim() ||
        deriveProjectName({
          projectLabel: '',
          repoUrl,
          liveUrl,
          zipFileName: zipFile?.name || '',
          selectedProjectName: selectedProject?.name || '',
        });
      const resolvedScanProjectName =
        effectiveProjectName !== 'your project' ? effectiveProjectName : '';

      let data;
      if (zipFile) {
        const formData = new FormData();
        formData.append('project_zip', zipFile);
        if (selectedProjectId) formData.append('project_id', selectedProjectId);
        if (resolvedScanProjectName) formData.append('project_name', resolvedScanProjectName);
        if (repoUrl.trim()) formData.append('repo_url', repoUrl.trim());
        if (liveUrl.trim()) formData.append('live_url', liveUrl.trim());
        if (protectedPathsInput.trim()) {
          formData.append('protected_paths', protectedPathsInput.trim());
        }
        if (probeBearerToken.trim()) {
          formData.append('probe_bearer_token', probeBearerToken.trim());
        }

        data = await apiRequest('/api/scans/run', {
          method: 'POST',
          body: formData,
          isFormData: true,
        });
      } else {
        const payload = {};
        if (selectedProjectId) payload.project_id = selectedProjectId;
        if (resolvedScanProjectName) payload.project_name = resolvedScanProjectName;
        if (repoUrl.trim()) payload.repo_url = repoUrl.trim();
        if (liveUrl.trim()) payload.live_url = liveUrl.trim();
        if (protectedPathsInput.trim()) payload.protected_paths = protectedPathsInput.trim();
        if (probeBearerToken.trim()) payload.probe_bearer_token = probeBearerToken.trim();

        data = await apiRequest('/api/scans/run', {
          method: 'POST',
          body: payload,
        });
      }

      if (data?.webhook_alert?.triggered) {
        setWebhookFeedback(
          data.webhook_alert.sent
            ? {
                type: 'success',
                text: 'Release gate alert delivered to your configured webhook.',
              }
            : {
                type: 'error',
                text: 'Release gate alert triggered, but webhook delivery failed.',
              }
        );
      }

      activateScan(data.scan);
      setMobilePanel('report');
      const completedProjectName =
        data?.scan?.project_name && data.scan.project_name !== 'Untitled Project'
          ? data.scan.project_name
          : resolvedScanProjectName;
      if (completedProjectName) {
        setProjectName(completedProjectName);
      }
      setSeverityFilter('all');
      setZipFile(null);
      setZipSlimMeta(null);
      if (zipInputRef.current) zipInputRef.current.value = '';

      const scanListData = await apiRequest('/api/scans');
      setScans(scanListData.scans || []);
      if (typeof onRefreshBilling === 'function') {
        onRefreshBilling();
      }
    } catch (err) {
      if (
        (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
        typeof onRequireUpgrade === 'function'
      ) {
        onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
      }
      setError(err.message);
    } finally {
      scanLockRef.current = false;
      setScanning(false);
      setProbeBearerToken('');
    }
  }

  async function handleOpenPastScan(scanId) {
    setError('');
    try {
      const data = await apiRequest(`/api/scans/${scanId}`);
      activateScan(data.scan);
      setMobilePanel('report');
      setSeverityFilter('all');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCopyPrompt(promptText, idx) {
    setPromptCopyError('');
    try {
      await navigator.clipboard.writeText(promptText);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy fix prompt to clipboard.');
    }
  }

  function handleTogglePatchDiff(key) {
    setExpandedDiffKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  function handleTogglePrompt(key) {
    setExpandedPromptKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  async function handleCopyPatchDiff(diffText, key) {
    setPromptCopyError('');
    try {
      await navigator.clipboard.writeText(diffText);
      setCopiedDiffKey(key);
      setTimeout(() => setCopiedDiffKey(''), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy patch diff to clipboard.');
    }
  }

  async function handlePreviewPrComment() {
    if (prPreviewLoading) return;
    if (prPreviewOpen && prPreviewMarkdown) {
      setPrPreviewOpen(false);
      return;
    }

    setPrPreviewOpen(true);
    setPrPreviewLoading(true);
    setPrPreviewError('');
    try {
      const data = await apiRequest('/api/github/pr-preview', {
        method: 'POST',
        body: {
          scanId: activeScan?.id || undefined,
          projectId: selectedProject?.id || undefined,
          minScore: Math.min(100, Math.max(0, Number(ciMinScore) || 80)),
          projectName: activeReportProjectName,
        },
      });
      setPrPreviewMarkdown(data?.markdown || '');
    } catch (err) {
      setPrPreviewError(err.message || 'Could not generate PR comment preview.');
    } finally {
      setPrPreviewLoading(false);
    }
  }

  async function handleCopyPrPreview() {
    if (!prPreviewMarkdown) return;
    setPrPreviewError('');
    try {
      await navigator.clipboard.writeText(prPreviewMarkdown);
      setCopiedPrPreview(true);
      setTimeout(() => setCopiedPrPreview(false), 2000);
    } catch (err) {
      setPrPreviewError(err.message || 'Failed to copy PR comment Markdown.');
    }
  }

  async function handleSaveMonitorSchedule() {
    const projectId = selectedProject?.id;
    if (!projectId || savingMonitor) return;

    setSavingMonitor(true);
    setMonitorFeedback(null);

    try {
      const data = await apiRequest(`/api/projects/${projectId}/monitor`, {
        method: 'PATCH',
        body: {
          frequency: monitorFrequency,
          alertEmail: monitorAlertEmail,
        },
      });

      if (data?.project) {
        setProjects((prev) =>
          prev.map((project) => (project.id === projectId ? { ...project, ...data.project } : project))
        );
        setMonitorFrequency(data.project.monitorFrequency || 'off');
        setMonitorAlertEmail(data.project.monitorAlertEmail !== false);
      }

      setMonitorFeedback({
        type: 'success',
        text:
          monitorFrequency === 'off'
            ? 'Scheduled drift monitoring disabled.'
            : `Scheduled drift monitoring saved (${monitorFrequency}).`,
      });
    } catch (err) {
      setMonitorFeedback({
        type: 'error',
        text: err.message || 'Failed to update drift monitoring schedule.',
      });
    } finally {
      setSavingMonitor(false);
    }
  }

  async function handleRunDriftCheckNow() {
    const projectId = selectedProject?.id;
    if (!projectId || runningMonitor) return;

    setRunningMonitor(true);
    setMonitorFeedback(null);

    try {
      const data = await apiRequest(`/api/projects/${projectId}/monitor/run`, {
        method: 'POST',
      });

      if (data?.project) {
        setProjects((prev) =>
          prev.map((project) => (project.id === projectId ? { ...project, ...data.project } : project))
        );
      }
      if (data?.scan) {
        setScans((prev) => [data.scan, ...prev.filter((item) => item.id !== data.scan.id)]);
        activateScan(data.scan);
        setSeverityFilter('all');
      }

      const reasonsText =
        Array.isArray(data?.reasons) && data.reasons.length > 0 ? ` ${data.reasons.join(' ')}` : '';

      setMonitorFeedback({
        type: data?.driftDetected ? 'warning' : 'success',
        text: data?.driftDetected
          ? `Drift Detected (${data?.score ?? 0}/100).${reasonsText}`
          : `Healthy — live deployment scored ${data?.score ?? 0}/100 with no regressions.`,
      });
    } catch (err) {
      setMonitorFeedback({
        type: 'error',
        text: err.message || 'Failed to execute drift check.',
      });
    } finally {
      setRunningMonitor(false);
    }
  }

  function getReportSlug() {
    return (
      String(activeReportProjectName || 'shipcheck')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'shipcheck'
    );
  }

  function triggerBlobDownload(content, mimeType, filename) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleDownloadMarkdown() {
    if (!activeScan) return;
    const includeFreeAttribution = !billing || billing.plan !== 'pro' || !billing.hidePromoAttribution;
    const markdown = buildMarkdownReport(activeScan, { includeFreeAttribution });
    triggerBlobDownload(markdown, 'text/markdown;charset=utf-8', `${getReportSlug()}-shipcheck-report.md`);
  }

  function handleDownloadSarif() {
    if (!activeScan) return;
    if (billing && billing.plan !== 'pro') {
      if (typeof onRequireUpgrade === 'function') {
        onRequireUpgrade({
          error: 'SARIF 2.1.0 Code Scanning exports require ShipCheck Pro.',
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: 'sarif_export',
        });
      }
      return;
    }
    const sarif = buildSarifReport(activeScan);
    triggerBlobDownload(
      JSON.stringify(sarif, null, 2),
      'application/sarif+json;charset=utf-8',
      `${getReportSlug()}-shipcheck-report.sarif`
    );
  }

  function handleDownloadJsonReport() {
    if (!activeScan) return;
    const jsonExport = buildReportJsonExport(activeScan);
    triggerBlobDownload(
      JSON.stringify(jsonExport, null, 2),
      'application/json;charset=utf-8',
      `${getReportSlug()}-shipcheck-report.json`
    );
  }

  async function handleDownloadSbom() {
    if (!activeScan?.id || downloadingSbom) return;
    if (billing && billing.plan !== 'pro') {
      if (typeof onRequireUpgrade === 'function') {
        onRequireUpgrade({
          error: 'CycloneDX 1.5 SBOM exports require ShipCheck Pro.',
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: 'sbom_export',
        });
      }
      return;
    }

    setDownloadingSbom(true);
    setError('');
    try {
      const sbomData = await apiRequest(`/api/scans/${activeScan.id}/sbom.json`);
      triggerBlobDownload(
        JSON.stringify(sbomData, null, 2),
        'application/vnd.cyclonedx+json;charset=utf-8',
        `${getReportSlug()}-sbom.cdx.json`
      );
    } catch (err) {
      if (
        (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
        typeof onRequireUpgrade === 'function'
      ) {
        onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
      }
      setError(err.message || 'Failed to download CycloneDX 1.5 SBOM.');
    } finally {
      setDownloadingSbom(false);
    }
  }

  async function handleVerifyReachability() {
    if (!activeScan?.id || verifyingReachability) return;
    if (billing && billing.plan !== 'pro') {
      if (typeof onRequireUpgrade === 'function') {
        onRequireUpgrade({
          error: 'Upgrade to ShipCheck Pro to use AI Reachability Verifier.',
          code: 'UPGRADE_REQUIRED',
          requiredPlan: 'pro',
          feature: 'reachability_verify',
        });
      }
      return;
    }

    setVerifyingReachability(true);
    setReachabilityError('');
    try {
      const data = await apiRequest(`/api/scans/${activeScan.id}/verify-reachability`, {
        method: 'POST',
      });
      if (data?.reachability) {
        setActiveScan((prev) =>
          prev
            ? {
                ...prev,
                report_json: data.report_json || {
                  ...(prev.report_json || {}),
                  reachability: data.reachability,
                },
              }
            : prev
        );
      }
    } catch (err) {
      if (
        (err?.status === 402 || err?.code === 'UPGRADE_REQUIRED') &&
        typeof onRequireUpgrade === 'function'
      ) {
        onRequireUpgrade(err.data || { error: err.message, code: 'UPGRADE_REQUIRED' });
      }
      setReachabilityError(err.message || 'Could not run AI reachability verification.');
    } finally {
      setVerifyingReachability(false);
    }
  }

  async function handleToggleShare() {
    if (!activeScan?.id || sharingLockRef.current) return;
    const scanId = activeScan.id;
    sharingLockRef.current = true;
    setSharingScan(true);
    setShareError('');

    try {
      const nextPublic = !activeScan.is_public;
      const data = await apiRequest(`/api/scans/${scanId}/share`, {
        method: 'PATCH',
        body: { is_public: nextPublic },
      });

      const updatedShare = data.share;
      setActiveScan((prev) =>
        prev?.id === scanId
          ? {
              ...prev,
              is_public: updatedShare.is_public,
              public_slug: updatedShare.public_slug,
            }
          : prev
      );
      setScans((prev) =>
        prev.map((scan) =>
          scan.id === scanId
            ? {
                ...scan,
                is_public: updatedShare.is_public,
                public_slug: updatedShare.public_slug,
              }
            : scan
        )
      );
    } catch (err) {
      setShareError(err.message || 'Failed to update public share setting.');
    } finally {
      sharingLockRef.current = false;
      setSharingScan(false);
    }
  }

  async function handleOpenCertificateModal() {
    if (!activeScan?.id || openingShareModal) return;
    if (activeScan.is_public && activeScan.public_slug) {
      setShowShareModal(true);
      return;
    }

    const scanId = activeScan.id;
    setShareError('');
    setOpeningShareModal(true);
    try {
      const data = await apiRequest(`/api/scans/${scanId}/share`, {
        method: 'PATCH',
        body: { is_public: true },
      });
      const updatedShare = data?.share;
      if (updatedShare) {
        setActiveScan((prev) =>
          prev?.id === scanId
            ? {
                ...prev,
                is_public: updatedShare.is_public,
                public_slug: updatedShare.public_slug,
              }
            : prev
        );
        setScans((prev) =>
          prev.map((scan) =>
            scan.id === scanId
              ? {
                  ...scan,
                  is_public: updatedShare.is_public,
                  public_slug: updatedShare.public_slug,
                }
              : scan
          )
        );
      }
      setShowShareModal(true);
    } catch (err) {
      setShareError(err.message || 'Could not enable public Readiness Certificate link.');
    } finally {
      setOpeningShareModal(false);
    }
  }

  async function handleCopyShareText(text, type) {
    setShareError('');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedShareType(type);
      setTimeout(() => setCopiedShareType(''), 2000);
    } catch (err) {
      setShareError(err.message || 'Failed to copy share text to clipboard.');
    }
  }

  const selectedProject = projects.find((p) => p.id === selectedProjectId);
  const existingWorkspaceGroups = [
    ...new Set(
      projects
        .map((p) => normalizeWorkspaceGroup(p.workspaceGroup ?? p.workspace_group))
        .filter(Boolean)
    ),
  ];
  const groupedWorkspace = buildWorkspaceGroupSummary({
    projects,
    selectedProject,
    scans,
  });
  const activeProjectDisplayName = deriveProjectName({
    projectLabel: projectName,
    repoUrl,
    liveUrl,
    zipFileName: zipFile?.name || '',
    selectedProjectName: selectedProject?.name || '',
  });
  const activeReportProjectName = deriveProjectName({
    projectLabel:
      activeScan?.project_name && activeScan.project_name !== 'Untitled Project'
        ? activeScan.project_name
        : projectName,
    repoUrl: activeScan?.target_repo || repoUrl,
    liveUrl: activeScan?.target_url || liveUrl,
    zipFileName: zipFile?.name || '',
    selectedProjectName: selectedProject?.name || '',
  });
  const visibleHistoryScans = selectedProjectId
    ? scans.filter((s) => s.project_id === selectedProjectId)
    : scans;
  const latestProjectScan = visibleHistoryScans[0] || null;
  useEffect(() => {
    let active = true;
    if (!latestProjectScan || activeScan?.id === latestProjectScan.id) return undefined;

    apiRequest(`/api/scans/${latestProjectScan.id}`)
      .then(({ scan }) => {
        if (active) {
          setPolishAuditResult({
            projectId: selectedProjectId,
            uiPolish: getSavedPolishAudit(scan),
          });
        }
      })
      .catch((err) => {
        if (active) {
          setPolishAuditError(`Could not load the saved polish audit: ${err.message}`);
        }
      });

    return () => {
      active = false;
    };
  }, [selectedProjectId, scans, latestProjectScan, activeScan]);

  const activeScanPolish =
    activeScan?.id === latestProjectScan?.id ? getSavedPolishAudit(activeScan) : null;
  const activeScanLoadTest =
    activeScan?.id === latestProjectScan?.id ? getSavedLoadTest(activeScan) : null;
  const displayedLoadTest = loadTestResult ?? activeScanLoadTest?.loadTest ?? null;
  const displayedLoadTestFindings = loadTestResult
    ? loadTestFindings
    : activeScanLoadTest?.findings ?? [];
  const polishAudit =
    polishAuditResult?.projectId === selectedProject?.id
      ? polishAuditResult?.uiPolish ?? null
      : activeScanPolish ?? null;
  const polishMetrics = polishAudit?.metrics || {};
  const polishSummaryCards = polishAudit
    ? [
        ['TTFB', `${formatLoadMetric(polishMetrics.ttfbMs)} ms`],
        [
          'HTML Size',
          `${formatLoadMetric(Number(polishMetrics.htmlBytes) / 1024, 1)} KB`,
        ],
        ['Copy Score', `${formatLoadMetric(polishAudit.copyScore)}/100`],
        ['Broken Links', formatLoadMetric(polishAudit.brokenLinks?.length)],
        ...(polishMetrics.performanceScore !== undefined
          ? [['Mobile PageSpeed', `${formatLoadMetric(polishMetrics.performanceScore)}/100`]]
          : []),
        ...(polishMetrics.lcpMs !== undefined
          ? [['Mobile LCP', `${formatLoadMetric(polishMetrics.lcpMs)} ms`]]
          : []),
        ...(polishMetrics.cls !== undefined
          ? [['Mobile CLS', formatLoadMetric(polishMetrics.cls, 3)]]
          : []),
      ]
    : [];
  const polishFindings = Array.isArray(polishAudit?.findings) ? polishAudit.findings : [];
  const polishChecks =
    polishAudit?.checks && typeof polishAudit.checks === 'object' ? polishAudit.checks : {};
  const polishAuditDisabledReason = !selectedProject
    ? 'Select a saved project to run a polish audit.'
    : !selectedProject.live_url
      ? 'Add a live deployment URL to this project before running the audit.'
      : '';
  const isFreePlan = Boolean(billing && billing.plan !== 'pro' && billing.role !== 'admin');
  const loadTestDisabledReason = isFreePlan
    ? ''
    : !selectedProject
      ? 'Select a saved project to run a load test.'
      : !selectedProject.is_verified
        ? 'Verify domain ownership in Saved Projects before running live load tests'
        : !selectedProject.live_url
          ? 'Add a live deployment URL to this project before testing.'
          : '';

  function handleScrollToVerifyTag() {
    verifySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightVerifyBox(true);
    setTimeout(() => setHighlightVerifyBox(false), 2200);
  }
  const report = activeScan?.report_json || {};
  const diff = report.diff || null;
  const hasPreviousDiff = Boolean(
    diff && (diff.has_previous ?? (diff.previous_score !== null && diff.previous_score !== undefined))
  );
  const activeDeltaBadge = hasPreviousDiff ? formatDeltaBadge(diff.score_delta) : null;
  const activeScoreComparison = hasPreviousDiff
    ? formatScoreComparison(diff.previous_score, activeScan?.overall_score, diff.score_delta)
    : null;
  const fixedFindings = diff?.fixed_findings || diff?.resolved_findings || [];
  const newFindings = diff?.new_findings || [];
  const newFindingKeys = new Set(newFindings.map(findingKey));
  const rawFindings = Array.isArray(report.findings) ? report.findings : [];
  const findings = rawFindings
    .map((finding, index) => {
      const rawSeverity = String(finding?.severity || '').toLowerCase();
      const severity = ['critical', 'high', 'medium', 'low', 'info'].includes(rawSeverity)
        ? rawSeverity
        : 'info';
      return {
        ...finding,
        ...mapFindingStandards(finding),
        severity,
        checklistIndex: index,
        status:
          finding.status ||
          (hasPreviousDiff && !newFindingKeys.has(findingKey(finding)) ? 'UNCHANGED' : 'NEW'),
      };
    })
    .filter(
      (finding) => !['resolved', 'fixed', 'dismissed'].includes(String(finding.status).toLowerCase())
    );
  const activeSeverityCounts = findings.reduce(
    (acc, finding) => {
      acc[finding.severity] = (acc[finding.severity] || 0) + 1;
      return acc;
    },
    { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  );
  const criticalHighCount = activeSeverityCounts.critical + activeSeverityCounts.high;
  const unchangedCount =
    diff?.summary?.unchanged_count ??
    diff?.unchanged_findings?.length ??
    findings.filter((finding) => finding.status === 'UNCHANGED').length;
  const fixedCount = diff?.summary?.fixed_count ?? fixedFindings.length;
  const newCount = diff?.summary?.new_count ?? newFindings.length;
  const filteredFindings =
    severityFilter === 'all'
      ? findings
      : findings.filter((f) => f.severity === severityFilter);

  const openVisibleFindings = filteredFindings.filter((item, idx) => {
    const checklistKey = getFindingChecklistKey(item, item.checklistIndex ?? idx);
    return !checkedKeySet.has(checklistKey);
  });

  const masterFixPlan = buildMasterFixPlan({
    projectName: activeReportProjectName,
    repoUrl: activeScan?.target_repo || selectedProject?.repo_url || '',
    liveUrl: activeScan?.target_url || selectedProject?.live_url || '',
    overallScore: activeScan?.overall_score ?? null,
    findings: openVisibleFindings,
    severityFilter,
  });

  const generatedFixFiles = generateFixFiles({
    projectName: activeReportProjectName,
    liveUrl: activeScan?.target_url || selectedProject?.live_url || liveUrl || '',
    findings,
  });
  const fixableOpenFindings = openVisibleFindings.filter((item) => isFindingAutoFixable(item));
  const improvementPlan = buildImprovementSuggestions({
    project: selectedProject,
    activeScan,
    report,
    findings,
  });
  const suggestionPriorityCounts = improvementPlan.suggestions.reduce(
    (acc, item) => {
      acc[item.priority] = (acc[item.priority] || 0) + 1;
      return acc;
    },
    { high: 0, medium: 0, low: 0 }
  );
  const filteredSuggestions =
    suggestionPriorityFilter === 'all'
      ? improvementPlan.suggestions
      : improvementPlan.suggestions.filter((item) => item.priority === suggestionPriorityFilter);
  const attackSurface = report?.attackSurface || report?.meta?.attack_surface || null;
  const hasLiveTargetForScan = Boolean(activeScan?.target_url || selectedProject?.live_url);
  const isApkOnlyScan = Boolean(
    !hasLiveTargetForScan && String(activeScan?.target_repo || '').startsWith('apk:')
  );
  const isVerifiedLiveForScan = Boolean(
    report?.is_domain_verified ||
      (selectedProject?.is_verified &&
        selectedProject?.live_url &&
        (!activeScan?.target_url || activeScan.target_url === selectedProject.live_url))
  );
  const isFreeBillingUser = Boolean(billing && billing.plan !== 'pro');
  const showDeepFuzzerUpgrade = Boolean(
    hasLiveTargetForScan &&
      !isApkOnlyScan &&
      (attackSurface?.leakFuzzer?.deepModeAvailableForUpgrade ||
        (isVerifiedLiveForScan && isFreeBillingUser))
  );

  function handleInspectJwtLocally() {
    setJwtInspectorError('');
    const clean = jwtInspectorInput.trim();
    if (!clean) {
      setJwtInspectorResult(null);
      setJwtInspectorError('Paste a JWT token above to inspect its header and claims locally.');
      return;
    }
    const inspected = inspectJwtInMemory(clean);
    if (!inspected.validFormat) {
      setJwtInspectorResult(null);
      setJwtInspectorError(JWT_FORMAT_ERROR_MESSAGE);
      return;
    }
    setJwtInspectorResult(inspected);
  }

  function renderJwtInspectorBody() {
    return (
      <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3.5 space-y-3">
        <p className="text-[11px] text-zinc-400">
          Runs in your browser — never sent to a server or saved. Inspects{' '}
          <code className="text-zinc-200">alg</code>, expiry/TTL, risky headers, and sensitive claim
          keys (values are never shown or stored). Unsigned <code className="text-zinc-200">alg: none</code>{' '}
          test tokens must keep the trailing dot (<code className="text-zinc-200">header.payload.</code>).
        </p>

        <div className="relative">
          <input
            type={showJwtInspectorInput ? 'text' : 'password'}
            name="jwt_inspector_input"
            autoComplete="off"
            placeholder="Paste eyJhbGciOi... JWT to inspect locally"
            value={jwtInspectorInput}
            onChange={(e) => setJwtInspectorInput(e.target.value)}
            className="w-full rounded-lg bg-zinc-900 border border-zinc-800 pl-3 pr-9 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
          />
          <button
            type="button"
            onClick={() => setShowJwtInspectorInput((prev) => !prev)}
            aria-label={showJwtInspectorInput ? 'Hide JWT input' : 'Show JWT input'}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            {showJwtInspectorInput ? (
              <EyeOff className="w-3.5 h-3.5" />
            ) : (
              <Eye className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleInspectJwtLocally}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-xs font-semibold text-emerald-400 transition cursor-pointer"
          >
            <Shield className="w-3.5 h-3.5" />
            Inspect Locally
          </button>
          {(jwtInspectorInput || jwtInspectorResult) && (
            <button
              type="button"
              onClick={() => {
                setJwtInspectorInput('');
                setJwtInspectorResult(null);
                setJwtInspectorError('');
              }}
              className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {jwtInspectorError && (
          <p role="alert" className="text-xs text-amber-300">
            {jwtInspectorError}
          </p>
        )}

        {jwtInspectorResult?.validFormat && (
          <div className="space-y-2.5 pt-2 border-t border-zinc-800">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200">
                alg: {jwtInspectorResult.header?.alg || 'missing'}
              </span>
              {jwtInspectorResult.header?.typ && (
                <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
                  typ: {jwtInspectorResult.header.typ}
                </span>
              )}
              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 tabular-nums">
                exp:{' '}
                {jwtInspectorResult.claims?.exp
                  ? jwtInspectorResult.claims.isExpired
                    ? 'expired'
                    : 'present'
                  : 'missing'}
              </span>
              {jwtInspectorResult.claims?.lifetimeSeconds !== null && (
                <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 tabular-nums">
                  TTL: ~{Math.round(jwtInspectorResult.claims.lifetimeSeconds / 3600)}h
                </span>
              )}
            </div>

            {jwtInspectorResult.claims?.presentKeys?.length > 0 && (
              <p className="text-[11px] text-zinc-400">
                Claim keys (values hidden):{' '}
                <code className="text-zinc-300">
                  {jwtInspectorResult.claims.presentKeys.join(', ')}
                </code>
              </p>
            )}

            {jwtInspectorResult.findings.length === 0 ? (
              <p className="text-xs text-emerald-300">No structural JWT issues detected.</p>
            ) : (
              <div className="space-y-1.5">
                {jwtInspectorResult.findings.map((jf, jfIdx) => (
                  <div
                    key={jfIdx}
                    className="rounded-lg bg-zinc-900 border border-zinc-800 p-2.5 space-y-1"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border font-semibold ${
                          SEVERITY_STYLES[jf.severity] || SEVERITY_STYLES.info
                        }`}
                      >
                        {jf.severity}
                      </span>
                      <span className="text-xs font-medium text-zinc-100">{jf.title}</span>
                    </div>
                    <p className="text-[11px] text-zinc-400">{jf.description}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  async function handleCopySuggestionPrompt(suggestion) {
    if (!suggestion?.actionPrompt) return;
    setPromptCopyError('');
    try {
      await navigator.clipboard.writeText(suggestion.actionPrompt);
      setCopiedSuggestionId(suggestion.id);
      setTimeout(() => setCopiedSuggestionId(''), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy suggestion prompt.');
    }
  }

  async function handleCopyAllSuggestions() {
    if (filteredSuggestions.length === 0) return;
    setPromptCopyError('');
    const promptText = formatSuggestionsPrompt({
      projectName: activeReportProjectName,
      stackLabel: improvementPlan.stackLabel,
      suggestions: improvementPlan.suggestions,
      filterPriority: suggestionPriorityFilter,
    });
    if (!promptText) return;
    try {
      await navigator.clipboard.writeText(promptText);
      setCopiedAllSuggestions(true);
      setTimeout(() => setCopiedAllSuggestions(false), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy suggestions prompt.');
    }
  }

  async function refreshFixPrHistory() {
    setFixPrHistoryLoading(true);
    try {
      const data = await apiRequest('/api/github/fix-pr/history?limit=15');
      if (Array.isArray(data?.history)) {
        setFixPrHistory(data.history);
      }
    } catch {
      // Non-blocking history reload
    } finally {
      setFixPrHistoryLoading(false);
    }
  }

  function resolveFixTargetRepo() {
    return activeScan?.target_repo || selectedProject?.repo_url || repoUrl || '';
  }

  function handleOpenConsolidatedFixPr() {
    if (!activeScan?.id) return;
    if (billing && billing.plan !== 'pro' && typeof onRequireUpgrade === 'function') {
      onRequireUpgrade({
        error: 'Upgrade to ShipCheck Pro to bundle multiple fixes into a Consolidated GitHub Fix PR.',
        code: 'UPGRADE_REQUIRED',
        requiredPlan: 'pro',
        feature: 'consolidated_fix_pr',
      });
      return;
    }

    const targetRepo = resolveFixTargetRepo();
    setFixPrRequest({
      mode: 'consolidated',
      scanId: activeScan.id,
      repoFullName: targetRepo,
      targetRepo,
      findingIds: fixableOpenFindings.map((item) => item?.id || `finding-${item.checklistIndex}`),
      configKeys: [...new Set(fixableOpenFindings.map((item) => matchFindingToConfigKey(item)).filter(Boolean))],
    });
  }

  function handleOpenSingleFixPr(item, matchedConfigKey) {
    if (!activeScan?.id) return;
    const targetRepo = resolveFixTargetRepo();
    setFixPrRequest({
      mode: 'single',
      scanId: activeScan.id,
      repoFullName: targetRepo,
      targetRepo,
      findingId: item?.id || `finding-${item.checklistIndex}`,
      configKeys: matchedConfigKey ? [matchedConfigKey] : [],
    });
  }

  function handleOpenGeneratedConfig(configKey, shouldScroll = false) {
    if (!configKey) return;
    setActiveConfigKey((prev) => (!shouldScroll && prev === configKey ? '' : configKey));
    if (shouldScroll) {
      requestAnimationFrame(() => {
        configPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }

  async function handleCopyGeneratedConfig(fileSpec) {
    if (!fileSpec?.content) return;
    setPromptCopyError('');
    try {
      await navigator.clipboard.writeText(fileSpec.content);
      setCopiedConfigKey(fileSpec.key);
      setTimeout(() => setCopiedConfigKey(''), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy generated file to clipboard.');
    }
  }

  async function handleCopyMasterFixPrompt() {
    if (!masterFixPlan.issueCount) return;
    setPromptCopyError('');
    try {
      await navigator.clipboard.writeText(masterFixPlan.promptText);
      setCopiedMasterPrompt(true);
      setTimeout(() => setCopiedMasterPrompt(false), 2000);
    } catch (err) {
      setPromptCopyError(err.message || 'Failed to copy master fix prompt to clipboard.');
    }
  }

  function handleDownloadAgentFixPlan() {
    if (!activeScan || !masterFixPlan.issueCount) return;
    const slug = getReportSlug();

    const blob = new Blob([masterFixPlan.markdownFileContent], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-AGENT_FIX_PLAN.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const verdictBadge = {
    ready_to_ship: {
      label: 'READY TO SHIP',
      classes: 'bg-emerald-950 text-emerald-300 border-emerald-700',
      Icon: ShieldCheck,
    },
    needs_fixes: {
      label: 'NEEDS FIXES',
      classes: 'bg-amber-950 text-amber-300 border-amber-700',
      Icon: ShieldAlert,
    },
    blocked: {
      label: 'RELEASE BLOCKED',
      classes: 'bg-red-950 text-red-300 border-red-700',
      Icon: ShieldX,
    },
  }[activeScan?.verdict || 'needs_fixes'];

  const publicReportUrl =
    activeScan?.is_public && activeScan?.public_slug && typeof window !== 'undefined'
      ? `${window.location.origin}/report/${activeScan.public_slug}`
      : '';
  const publicCertificateUrl =
    activeScan?.is_public && activeScan?.public_slug && typeof window !== 'undefined'
      ? `${window.location.origin}/certificate/${activeScan.public_slug}`
      : '';
  const publicBadgeUrl =
    activeScan?.is_public && activeScan?.public_slug && typeof window !== 'undefined'
      ? `${window.location.origin}/api/badge/${activeScan.public_slug}.svg`
      : '';
  const readmeBadgeMarkdown =
    publicCertificateUrl && publicBadgeUrl
      ? `[![ShipCheck Audit](${publicBadgeUrl})](${publicCertificateUrl})`
      : '';

  const rawScanTargetRepo = String(activeScan?.target_repo || '').trim();
  const isApkTargetScan = rawScanTargetRepo.toLowerCase().startsWith('apk:');
  const apkTargetDisplayName = isApkTargetScan ? rawScanTargetRepo.slice(4).trim() : '';

  const scanScopeBadge = (() => {
    if (!activeScan) return null;
    const hasCode =
      !isApkTargetScan &&
      (Boolean(rawScanTargetRepo) ||
        (activeScan.code_score !== null && activeScan.code_score !== undefined));
    const hasLive =
      Boolean(String(activeScan.target_url || '').trim()) ||
      (activeScan.live_score !== null && activeScan.live_score !== undefined);

    if (isApkTargetScan && hasLive) {
      return {
        label: 'Android APK + Live',
        classes: 'bg-purple-500/15 text-teal-200 border-purple-400/40',
      };
    }
    if (isApkTargetScan) {
      return {
        label: 'Android APK Only',
        classes: 'bg-purple-500/10 text-purple-300 border-purple-500/35',
      };
    }
    if (hasCode && hasLive) {
      return {
        label: 'Full Audit (Code + Live)',
        classes: 'bg-teal-500/10 text-teal-300 border-teal-500/35',
      };
    }
    if (hasCode) {
      return {
        label: 'Code Only',
        classes: 'bg-sky-500/10 text-sky-300 border-sky-500/35',
      };
    }
    if (hasLive) {
      return {
        label: 'Live URL Only',
        classes: 'bg-amber-500/10 text-amber-300 border-amber-500/35',
      };
    }
    return null;
  })();

  const hasReportContent = Boolean(activeScan || loadingProjectReport);
  const effectiveMobilePanel = !hasReportContent ? 'setup' : mobilePanel;

  return (
    <>
      {/* Mobile View Switcher (< lg): Keep Launch Readiness Report high on screen */}
      <div className="lg:hidden mb-4 flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-xl p-1">
        <button
          type="button"
          onClick={() => setMobilePanel('report')}
          disabled={!hasReportContent}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            effectiveMobilePanel === 'report'
              ? 'bg-emerald-500 text-zinc-950'
              : 'text-zinc-300 hover:text-zinc-100'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>Report</span>
          {activeScan && (
            <span
              className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded-full ${
                effectiveMobilePanel === 'report'
                  ? 'bg-zinc-950/20 text-zinc-950'
                  : 'bg-zinc-800 text-emerald-400'
              }`}
            >
              {activeScan.overall_score}/100
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('setup')}
          className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
            effectiveMobilePanel === 'setup'
              ? 'bg-emerald-500 text-zinc-950'
              : 'text-zinc-300 hover:text-zinc-100'
          }`}
        >
          <Play className="w-3.5 h-3.5 shrink-0" />
          <span>Setup &amp; Tools</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Project Selector, Domain Verify & Scan Runner */}
        <div
          className={`${
            effectiveMobilePanel === 'setup' ? 'block' : 'hidden'
          } lg:block lg:col-span-5 space-y-6`}
        >
        {/* Saved Project Selector */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Saved Projects</h2>
            <div className="flex items-center gap-2">
              {!showNewProject && !editingProj && selectedProject?.id && (
                <>
                  <button
                    type="button"
                    onClick={openEditProjectForm}
                    title="Edit selected project"
                    className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200 font-medium cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteProj((v) => !v);
                      setProjectFormError('');
                    }}
                    title="Delete selected project"
                    className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-red-400 font-medium cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={editingProj ? () => { setEditingProj(false); setProjectFormError(''); } : openNewProjectForm}
                className="flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {showNewProject || editingProj ? 'Cancel' : 'New Project'}
              </button>
            </div>
          </div>

          {showNewProject || editingProj ? (
            <form
              onSubmit={editingProj ? handleUpdateProject : handleCreateProject}
              className="space-y-2.5 pt-1"
            >
              <input
                type="text"
                required
                minLength={2}
                placeholder="Project Name (e.g., Acme Web App)"
                value={newProjName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewProjName(val);
                  setIsNewProjNameManual(val.trim().length > 0);
                }}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
              />
              <input
                type="url"
                placeholder="GitHub Repo URL (https://github.com/acme/web-app)"
                value={newProjRepo}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewProjRepo(val);
                  syncNewProjectName({ nextRepo: val });
                }}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
              />
              <input
                type="url"
                placeholder="Live Deployment URL (https://app.example.com)"
                value={newProjUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewProjUrl(val);
                  syncNewProjectName({ nextUrl: val });
                }}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
              />
              <div className="space-y-1.5">
                <input
                  type="text"
                  maxLength={80}
                  placeholder="Workspace Group (optional, e.g., acme-platform)"
                  value={newProjGroup}
                  onChange={(e) => setNewProjGroup(e.target.value)}
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
                />
                {existingWorkspaceGroups.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] text-zinc-500">Existing groups:</span>
                    {existingWorkspaceGroups.map((groupName) => (
                      <button
                        key={groupName}
                        type="button"
                        onClick={() => setNewProjGroup(groupName)}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-mono border transition cursor-pointer ${
                          normalizeWorkspaceGroup(newProjGroup) === groupName
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : 'bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200 hover:border-zinc-700'
                        }`}
                      >
                        {groupName}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {projectFormError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 p-2.5 text-xs text-red-300"
                >
                  {projectFormError}
                </div>
              )}
              <button
                type="submit"
                disabled={creatingProj}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-zinc-100 hover:bg-white disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 font-semibold text-xs cursor-pointer"
              >
                {creatingProj && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {creatingProj
                  ? 'Saving...'
                  : editingProj
                    ? 'Update Project'
                    : 'Save Project'}
              </button>
            </form>
          ) : (
            <div className="space-y-2">
              <select
                value={selectedProjectId}
                onChange={(e) => handleSelectProject(e.target.value)}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-emerald-500"
              >
                <option value="">-- Custom / One-Off Scan --</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.is_verified ? '(Verified)' : ''}
                  </option>
                ))}
              </select>

              {confirmDeleteProj && selectedProject?.id && (
                <div className="rounded-lg bg-red-950/30 border border-red-800/70 p-2.5 space-y-2">
                  <p className="text-xs text-red-200">
                    Delete saved project <strong>{selectedProject.name}</strong>? Past scan
                    history will be kept.
                  </p>
                  {projectFormError && (
                    <p role="alert" className="text-xs text-red-300">
                      {projectFormError}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={deletingProj}
                      onClick={() => setConfirmDeleteProj(false)}
                      className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deletingProj}
                      onClick={handleDeleteProject}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 disabled:opacity-60 text-xs font-semibold text-white cursor-pointer"
                    >
                      {deletingProj && <Loader2 className="w-3 h-3 animate-spin" />}
                      Confirm Delete
                    </button>
                  </div>
                </div>
              )}

              {groupedWorkspace && (
                <div className="rounded-lg bg-zinc-950 border border-emerald-500/30 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-zinc-100 truncate">
                          Unified Multi-Target Workspace
                        </p>
                        <p className="text-[10px] font-mono text-zinc-400 truncate">
                          {groupedWorkspace.groupKey}
                        </p>
                      </div>
                    </div>

                    <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                      {groupedWorkspace.combinedScore !== null
                        ? `Group Score: ${groupedWorkspace.combinedScore}/100 across ${groupedWorkspace.targetCount} targets`
                        : `0 scans · ${groupedWorkspace.targetCount} targets`}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {groupedWorkspace.targets.map((target) => {
                      const isCurrentTarget = target.id === selectedProject?.id;
                      return (
                        <button
                          key={target.id}
                          type="button"
                          onClick={() => {
                            handleSelectProject(target.id);
                            if (target.scanId && target.scanId !== activeScan?.id) {
                              handleOpenPastScan(target.scanId);
                            }
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs transition cursor-pointer ${
                            isCurrentTarget
                              ? 'bg-emerald-500/15 border-emerald-500/50 text-zinc-100'
                              : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
                          }`}
                        >
                          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-emerald-400">
                            {target.assetType}
                          </span>
                          <span className="truncate max-w-[130px]">{target.name}</span>
                          <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                            {target.score !== null ? `${target.score}` : '—'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Domain Ownership Verification Box */}
          {selectedProject?.live_url && (
            <div
              ref={verifySectionRef}
              className={`rounded-lg bg-zinc-950 border p-3 space-y-2 transition ${
                highlightVerifyBox
                  ? 'border-emerald-400 ring-1 ring-emerald-400/60'
                  : 'border-zinc-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
                  {selectedProject.is_verified ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      Domain Verified (Deep Probe Enabled)
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                      Domain Unverified (Passive Probe Only)
                    </>
                  )}
                </span>

                <button
                  type="button"
                  onClick={handleVerifyDomain}
                  disabled={verifyingDomain}
                  aria-busy={verifyingDomain}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed text-xs text-zinc-200 cursor-pointer shrink-0"
                >
                  {verifyingDomain && <Loader2 className="w-3 h-3 animate-spin" />}
                  {verifyingDomain ? 'Checking...' : 'Verify Tag'}
                </button>
              </div>

              {!selectedProject.is_verified && selectedProject.verification_token && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-zinc-400">
                      Add inside <code className="text-zinc-300">&lt;head&gt;</code> of{' '}
                      <span className="font-mono text-zinc-300">{selectedProject.live_url}</span>:
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyVerifyTag}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-200 cursor-pointer shrink-0"
                    >
                      {copiedVerifyTag ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" />
                          Copied Tag
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy Tag
                        </>
                      )}
                    </button>
                  </div>
                  <code className="block text-[11px] font-mono bg-zinc-900 text-emerald-300 p-2 rounded border border-zinc-800 overflow-x-auto">
                    {`<meta name="shipcheck-verify" content="${selectedProject.verification_token}" />`}
                  </code>
                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    JSON/plain-text APIs: return header{' '}
                    <code className="text-zinc-300">
                      X-ShipCheck-Verify: {selectedProject.verification_token}
                    </code>{' '}
                    or serve the token at{' '}
                    <code className="text-zinc-300">/.well-known/shipcheck-verify.txt</code>.
                  </p>
                </div>
              )}

              {verifyError && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-950/60 border border-red-800 px-2.5 py-2 text-xs text-red-300"
                >
                  {verifyError}
                </div>
              )}

              {verifyInfo && (
                <div
                  role="status"
                  className={`rounded-lg border px-2.5 py-2 text-xs ${
                    verifyInfo.verified
                      ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                      : 'bg-amber-950/40 border-amber-800 text-amber-200'
                  }`}
                >
                  {verifyInfo.verified ? (
                    'Verified successfully! Deep probe and load testing are now enabled.'
                  ) : (
                    <span>
                      {verifyInfo.status_code ? `HTTP ${verifyInfo.status_code}: ` : ''}
                      {verifyInfo.reason || 'Verification meta tag was not detected.'}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Workspace Sub-Tabs */}
        <div className="relative">
          <div
            role="tablist"
            aria-label="Audit workspace sections"
            className="bg-zinc-950 border border-zinc-800 rounded-xl p-1 pr-6 lg:pr-1 flex flex-nowrap items-center gap-1 overflow-x-auto no-scrollbar"
          >
            {[
              { key: 'audit', label: 'Audit' },
              { key: 'load', label: 'Load Test', isPro: true },
              { key: 'polish', label: 'Copy & SEO' },
              { key: 'cicd', label: 'CI/CD' },
              { key: 'history', label: 'History', badge: visibleHistoryScans.length },
            ].map((tab) => {
              const isActive = activeAuditSubTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveAuditSubTab(tab.key)}
                  className={`shrink-0 whitespace-nowrap lg:flex-1 lg:min-w-fit inline-flex items-center justify-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    isActive
                      ? 'bg-zinc-800 text-zinc-100 font-semibold shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.isPro && (
                    <span className="text-[9px] font-mono uppercase px-1 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Pro
                    </span>
                  )}
                  {tab.badge !== undefined && (
                    <span
                      className={`text-[10px] font-mono tabular-nums px-1.5 rounded-full border ${
                        isActive
                          ? 'bg-zinc-900 text-emerald-400 border-zinc-700'
                          : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-1 right-1 w-6 rounded-r-lg bg-gradient-to-l from-zinc-950 via-zinc-950/80 to-transparent lg:hidden"
          />
        </div>

        {/* Audit Runner Form */}
        {activeAuditSubTab === 'audit' && (
          <>
          <form
            onSubmit={handleRunScan}
            className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4"
          >
          <h2 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Run Pre-Launch Security & Readiness Audit
          </h2>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1">Project Label</label>
            <input
              type="text"
              placeholder="e.g., Acme Web App"
              value={projectName}
              onChange={(e) => {
                const val = e.target.value;
                setProjectName(val);
                setIsLabelManuallyEdited(val.trim().length > 0);
              }}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600"
            />
          </div>

          {/* GitHub Repository Access Bar (OAuth Private Repos) */}
          <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="text-xs font-medium text-zinc-200">
                  GitHub Repository Access
                </span>
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  Pro Private
                </span>
              </div>

              {githubStatus.connected ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-mono text-zinc-200">
                    @{githubStatus.username}
                  </span>
                  <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    Private Repos Enabled
                  </span>
                  <button
                    type="button"
                    onClick={handleDisconnectGithub}
                    disabled={githubDisconnecting}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-[11px] text-zinc-300 transition cursor-pointer"
                  >
                    {githubDisconnecting && <Loader2 className="w-3 h-3 animate-spin" />}
                    Disconnect
                  </button>
                </div>
              ) : githubLoadError ? (
                <div className="inline-flex flex-wrap items-center gap-2 rounded-lg bg-amber-950/40 border border-amber-500/30 px-2.5 py-1 text-[11px] text-amber-200">
                  <span>Unable to check GitHub connection</span>
                  <button
                    type="button"
                    onClick={() => loadGithubStatusAndRepos()}
                    disabled={githubStatusLoading}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-[10px] font-semibold text-amber-100 transition cursor-pointer disabled:opacity-60"
                  >
                    {githubStatusLoading && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                    Retry
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectGithub}
                  disabled={isFreePlan ? false : githubStatusLoading || githubConnecting}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-60 text-[11px] font-medium text-zinc-100 transition cursor-pointer"
                >
                  {!isFreePlan && (githubStatusLoading || githubConnecting) && (
                    <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />
                  )}
                  {!isFreePlan && githubConnecting ? 'Redirecting...' : 'Connect GitHub (Private Repos)'}
                  {isFreePlan && (
                    <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Pro
                    </span>
                  )}
                </button>
              )}
            </div>

            {githubNotice && (
              <div
                role={githubNotice.type === 'error' ? 'alert' : 'status'}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 ${
                  githubNotice.type === 'error'
                    ? 'bg-red-950/60 border-red-800 text-red-200'
                    : 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                }`}
              >
                <span>{githubNotice.text}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {githubNotice.retryable && (
                    <button
                      type="button"
                      onClick={() => {
                        setGithubNotice(null);
                        loadGithubStatusAndRepos();
                      }}
                      className="px-2 py-0.5 rounded bg-red-900/50 hover:bg-red-800/60 border border-red-700 text-[10px] font-semibold text-red-100 cursor-pointer"
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setGithubNotice(null)}
                    aria-label="Dismiss GitHub status notice"
                    className="text-current opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              </div>
            )}

            {githubStatus.connected && (
              <div>
                <select
                  aria-label="Pick a GitHub repository"
                  value={selectedGithubRepoUrl}
                  onChange={(e) => handleSelectGithubRepo(e.target.value)}
                  disabled={githubReposLoading}
                  className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500"
                >
                  <option value="">
                    {githubReposLoading
                      ? 'Loading your GitHub repositories...'
                      : githubRepos.length > 0
                        ? `-- Select a connected repo (${githubRepos.length}) --`
                        : '-- No repositories returned --'}
                  </option>
                  {githubRepos.map((repo) => (
                    <option key={repo.id} value={repo.htmlUrl}>
                      [{repo.private ? 'Private' : 'Public'}] {repo.fullName}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1 flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-zinc-400" />
              GitHub Repository URL
            </label>
            <input
              type="url"
              placeholder="https://github.com/acme/web-app"
              value={repoUrl}
              onChange={(e) => {
                const val = e.target.value;
                setRepoUrl(val);
                syncDerivedProjectLabel({ nextRepoUrl: val });
              }}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-zinc-400" />
              Live Deployment URL
            </label>
            <input
              type="url"
              name="live_deployment_url"
              autoComplete="off"
              placeholder="https://app.example.com"
              value={liveUrl}
              onChange={(e) => {
                const val = e.target.value;
                setLiveUrl(val);
                syncDerivedProjectLabel({ nextLiveUrl: val });
              }}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5 flex items-center gap-1.5">
              <Upload className="w-3.5 h-3.5 text-zinc-400" />
              Or Upload Local Project ZIP or Android APK
            </label>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,.apk"
              onChange={(e) => handleSelectedZipFile(e.target.files?.[0] || null)}
              className="hidden"
            />
            <div
              role="button"
              tabIndex={0}
              onClick={() => !slimmingApk && zipInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (!slimmingApk) zipInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingZip(true);
              }}
              onDragLeave={() => setIsDraggingZip(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingZip(false);
                if (!slimmingApk) {
                  handleSelectedZipFile(e.dataTransfer?.files?.[0] || null);
                }
              }}
              className={`rounded-xl border border-dashed p-3.5 transition cursor-pointer ${
                isDraggingZip
                  ? 'border-emerald-400 bg-emerald-950/20'
                  : 'border-zinc-700 hover:border-emerald-500/60 bg-zinc-950/60'
              }`}
            >
              {slimmingApk ? (
                <div className="flex items-center justify-center gap-2 py-2 text-xs text-emerald-300">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Extracting manifest &amp; DEX bytecode in browser...
                </div>
              ) : zipFile ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileArchive className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-mono text-zinc-200 truncate">
                          {zipSlimMeta?.originalName || zipFile.name}
                        </p>
                        <p className="text-[11px] font-mono tabular-nums text-zinc-400">
                          {(zipFile.size / (1024 * 1024)).toFixed(2)} MB
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setZipFile(null);
                        setZipSlimMeta(null);
                        setZipDropError('');
                        if (zipInputRef.current) zipInputRef.current.value = '';
                        syncDerivedProjectLabel({ nextZipName: '' });
                      }}
                      aria-label="Remove selected ZIP file"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300 transition cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                      Remove
                    </button>
                  </div>
                  {zipSlimMeta?.wasSlimmed && (
                    <p className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/30 px-2 py-1 text-[11px] font-mono tabular-nums text-emerald-300">
                      Slimmed {zipSlimMeta.originalSizeMb} MB APK → {zipSlimMeta.slimmedSizeMb} MB
                      manifest &amp; DEX bundle
                    </p>
                  )}
                </div>
              ) : (
                <div className="text-center space-y-1 py-1">
                  <Upload className="w-4 h-4 text-zinc-400 mx-auto" />
                  <p className="text-xs text-zinc-300">
                    Drag &amp; drop <span className="font-mono text-emerald-400">.zip</span> or{' '}
                    <span className="font-mono text-emerald-400">.apk</span> here, or{' '}
                    <span className="text-emerald-400 underline">browse files</span>
                  </p>
                  <p className="text-[10px] text-zinc-500">
                    Local Project ZIP (up to 15 MB) or Android APK (up to 150 MB — auto-trimmed in
                    browser)
                  </p>
                </div>
              )}
            </div>
            {zipDropError && (
              <p className="mt-1.5 text-[11px] text-red-400">{zipDropError}</p>
            )}
          </div>

          <div className="rounded-xl bg-zinc-950/80 border border-zinc-800 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <Lock className="w-3.5 h-3.5 text-emerald-400" />
                Protected Routes & RBAC Probe (Optional)
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                Max 5 routes
              </span>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                Protected Endpoints (comma or newline separated)
              </label>
              <textarea
                rows={2}
                placeholder="/api/admin/users, /api/profile"
                value={protectedPathsInput}
                onChange={(e) => setProtectedPathsInput(e.target.value)}
                className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                Ephemeral Bearer Token (Verified Domains Only)
              </label>
              <div className="relative">
                <input
                  type={showBearerToken ? 'text' : 'password'}
                  name="ephemeral_bearer_token"
                  autoComplete="new-password"
                  placeholder="eyJhbGciOi... (sent in-memory only, never stored)"
                  value={probeBearerToken}
                  onChange={(e) => setProbeBearerToken(e.target.value)}
                  className="w-full rounded-lg bg-zinc-900 border border-zinc-800 pl-3 pr-9 py-1.5 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setShowBearerToken((prev) => !prev)}
                  aria-label={showBearerToken ? 'Hide bearer token' : 'Show bearer token'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  {showBearerToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <p className="text-[10px] text-zinc-500 mt-1">
                Anonymous access-control checks run on any Live URL. Bearer tokens are only sent
                after domain verification and are wiped immediately after the scan.
              </p>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={scanning}
            aria-busy={scanning}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 disabled:cursor-not-allowed text-zinc-950 font-semibold text-sm py-2.5 px-4 transition cursor-pointer"
          >
            {scanning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Scanning Code, Headers & Generating AI Fixes...
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                Run ShipCheck Audit
              </>
            )}
          </button>
          </form>

          {/* In-Memory Browser JWT Inspector */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2.5">
            <button
              type="button"
              onClick={() => setJwtInspectorOpen((prev) => !prev)}
              aria-expanded={jwtInspectorOpen}
              className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200 group-hover:text-emerald-300 transition">
                <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
                In-Memory JWT Inspector
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-400">
                Browser-only
                {jwtInspectorOpen ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </span>
            </button>

            {jwtInspectorOpen && renderJwtInspectorBody()}
          </div>
          </>
        )}

        {/* Load & Stress Test */}
        {activeAuditSubTab === 'load' && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Load &amp; Stress Test</h2>
          </div>

          <p className="text-xs text-zinc-400">
            Run a bounded HTTP load test against the verified deployment origin.
          </p>

          <div className="grid grid-cols-3 gap-2">
            {LOAD_TEST_PRESETS.map((preset) => {
              const isSelected = loadTestPreset.name === preset.name;
              return (
                <button
                  key={preset.name}
                  type="button"
                  disabled={loadTestRunning}
                  onClick={() => setLoadTestPreset(preset)}
                  className={`rounded-lg border px-2 py-2 text-left transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                    isSelected
                      ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-200'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  <span className="block text-xs font-semibold">{preset.name}</span>
                  <span className="block text-[10px] text-zinc-500">
                    {preset.connections} connections · {preset.duration}s
                  </span>
                </button>
              );
            })}
          </div>

          {loadTestDisabledReason && (
            <div
              role="status"
              className="rounded-lg bg-amber-950/40 border border-amber-800/70 px-3 py-2 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2"
            >
              <p>
                <AlertTriangle className="inline w-3.5 h-3.5 mr-1.5 align-[-2px]" />
                {loadTestDisabledReason}
              </p>
              {selectedProject?.id && !selectedProject.is_verified && selectedProject.live_url && (
                <button
                  type="button"
                  onClick={handleScrollToVerifyTag}
                  className="px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-[11px] font-semibold text-amber-200 transition cursor-pointer shrink-0"
                >
                  Verify Domain
                </button>
              )}
            </div>
          )}

          {loadTestError && (
            <div role="alert" className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-xs text-red-300">
              {loadTestError}
            </div>
          )}

          <button
            type="button"
            onClick={handleRunLoadTest}
            disabled={
              isFreePlan
                ? false
                : !selectedProject?.id ||
                  !selectedProject.is_verified ||
                  !selectedProject.live_url ||
                  loadTestRunning
            }
            aria-busy={!isFreePlan && loadTestRunning}
            className={`w-full flex items-center justify-center gap-2 rounded-lg border font-semibold text-sm py-2.5 px-4 transition cursor-pointer ${
              isFreePlan
                ? 'bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border-emerald-500/30'
                : 'bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border-emerald-500/30 disabled:opacity-50 disabled:cursor-not-allowed'
            }`}
          >
            {loadTestRunning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Running {loadTestPreset.duration}s {loadTestPreset.name} test...
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                Run Load Test
                <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  Pro
                </span>
              </>
            )}
          </button>

          {displayedLoadTest && (
            <div className="space-y-4 border-t border-zinc-800 pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-zinc-200">Load Test Metrics</h3>
                {displayedLoadTest.ranAt && (
                  <span className="text-[10px] text-zinc-500">
                    {new Date(displayedLoadTest.ranAt).toLocaleString()}
                  </span>
                )}
              </div>

              <LoadLatencyChart metrics={displayedLoadTest.metrics} />

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {[
                  ['Cold Start', `${formatLoadMetric(displayedLoadTest.metrics?.coldStartMs)} ms`],
                  ['Avg Latency', `${formatLoadMetric(displayedLoadTest.metrics?.latency?.avg, 1)} ms`],
                  ['p50 Latency', `${formatLoadMetric(displayedLoadTest.metrics?.latency?.p50, 1)} ms`],
                  ['p95 Latency', `${formatLoadMetric(displayedLoadTest.metrics?.latency?.p95, 1)} ms`],
                  ['p99 Latency', `${formatLoadMetric(displayedLoadTest.metrics?.latency?.p99, 1)} ms`],
                  ['Requests/sec', formatLoadMetric(displayedLoadTest.metrics?.throughputRps, 1)],
                  ['2xx Responses', formatLoadMetric(displayedLoadTest.metrics?.status2xx)],
                  ['429 Rate Limited', formatLoadMetric(displayedLoadTest.metrics?.status429)],
                  ['5xx Errors', formatLoadMetric(displayedLoadTest.metrics?.status5xx)],
                  ['Total Requests', formatLoadMetric(displayedLoadTest.metrics?.totalRequests)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg bg-zinc-950 border border-zinc-800 p-2.5">
                    <p className="text-[10px] text-zinc-500">{label}</p>
                    <p className="mt-1 text-sm font-mono tabular-nums font-semibold text-zinc-100">{value}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-zinc-200">Load Test Findings</h3>
                {displayedLoadTestFindings.length === 0 ? (
                  <p className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 text-xs text-zinc-400">
                    No load-related findings detected.
                  </p>
                ) : (
                  displayedLoadTestFindings.map((finding, index) => (
                    <article
                      key={`${finding.title}-${finding.target_location}-${index}`}
                      className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${
                            SEVERITY_STYLES[finding.severity] || SEVERITY_STYLES.info
                          }`}
                        >
                          {finding.severity}
                        </span>
                        <h4 className="text-xs font-semibold text-zinc-100">{finding.title}</h4>
                      </div>
                      <p className="text-xs text-zinc-300">{finding.description}</p>
                      {finding.remediation_hint && (
                        <p className="text-xs text-emerald-400/90">
                          <strong>Fix:</strong> {finding.remediation_hint}
                        </p>
                      )}
                      {finding.ai_fix_prompt && (
                        <div className="rounded-lg bg-zinc-900 border border-zinc-800 p-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-mono text-zinc-400">
                              AI Editor Fix Prompt
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopyLoadPrompt(finding.ai_fix_prompt, index)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-200 cursor-pointer"
                            >
                              {copiedLoadPromptIdx === index ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-400" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Copy Prompt
                                </>
                              )}
                            </button>
                          </div>
                          <p className="text-[11px] font-mono text-zinc-300 whitespace-pre-wrap">
                            {finding.ai_fix_prompt}
                          </p>
                        </div>
                      )}
                    </article>
                  ))
                )}
              </div>
            </div>
          )}
          </section>
        )}

        {/* UI, Performance & Copy Polish */}
        {activeAuditSubTab === 'polish' && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">
                UI, Performance &amp; Copy Polish
              </h2>
            </div>
            {polishAudit?.ranAt && (
              <span className="text-[10px] text-zinc-500">
                {new Date(polishAudit.ranAt).toLocaleString()}
              </span>
            )}
          </div>

          <p className="text-xs text-zinc-400">
            Check launch SEO signals, internal links, mobile performance, and page copy.
          </p>

          {polishAuditDisabledReason && (
            <p
              role="status"
              className="rounded-lg bg-amber-950/40 border border-amber-800/70 px-3 py-2 text-xs text-amber-200"
            >
              <AlertTriangle className="inline w-3.5 h-3.5 mr-1.5 align-[-2px]" />
              {polishAuditDisabledReason}
            </p>
          )}

          {polishAuditError && (
            <div
              role="alert"
              className="rounded-lg bg-red-950/60 border border-red-800 p-3 text-xs text-red-300"
            >
              {polishAuditError}
            </div>
          )}

          <button
            type="button"
            onClick={handleRunPolishAudit}
            disabled={!selectedProject?.id || !selectedProject.live_url || polishAuditRunning}
            aria-busy={polishAuditRunning}
            className="w-full flex items-center justify-center gap-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 disabled:opacity-50 disabled:cursor-not-allowed font-semibold text-sm py-2.5 px-4 transition cursor-pointer"
          >
            {polishAuditRunning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Running Polish &amp; Copy Audit...
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                Run Polish &amp; Copy Audit
              </>
            )}
          </button>

          {polishAudit ? (
            <div className="space-y-4 border-t border-zinc-800 pt-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                {polishSummaryCards.map(([label, value]) => (
                  <div
                    key={label}
                    className="rounded-lg bg-zinc-950 border border-zinc-800 p-2.5"
                  >
                    <p className="text-[10px] text-zinc-500">{label}</p>
                    <p className="mt-1 text-sm font-mono tabular-nums font-semibold text-zinc-100">{value}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-zinc-200">SEO &amp; Accessibility Checks</h3>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(POLISH_CHECK_LABELS).map(([key, label]) => {
                    const checkValue = polishChecks?.[key];
                    if (
                      (key === 'cookieConsent' || key === 'brandAttribution') &&
                      typeof checkValue !== 'boolean'
                    ) {
                      return null;
                    }
                    const passed = Boolean(checkValue);
                    return (
                      <span
                        key={key}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium ${
                          passed
                            ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                            : 'bg-amber-950/40 border-amber-800 text-amber-200'
                        }`}
                      >
                        {passed ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <AlertTriangle className="w-3 h-3" />
                        )}
                        {label}
                      </span>
                    );
                  })}
                </div>
              </div>

              {polishAudit.brokenLinks?.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-zinc-200">Broken Internal Links</h3>
                  <div className="space-y-1.5">
                    {polishAudit.brokenLinks.map((link, index) => (
                      <p
                        key={`${link.url}-${index}`}
                        className="rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-[11px] text-amber-200 break-all"
                      >
                        HTTP {link.statusCode} · {link.url}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {!polishAudit.rewrites?.length && polishFindings.length === 0 ? (
                <div className="flex items-center gap-2 rounded-lg bg-emerald-950/30 border border-emerald-800/60 px-3 py-2.5 text-xs text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                  <span>All copy, SEO &amp; UI polish checks passed.</span>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-zinc-200">
                      Original Copy <span className="text-zinc-500">→</span> Humanized Rewrite
                    </h3>
                    {polishAudit.rewrites?.length ? (
                      <div className="space-y-2">
                        {polishAudit.rewrites.map((rewrite, index) => (
                          <article
                            key={`${rewrite.original}-${index}`}
                            className="grid gap-2 md:grid-cols-2 rounded-lg bg-zinc-950 border border-zinc-800 p-3"
                          >
                            <div className="min-w-0">
                              <p className="text-[10px] font-mono uppercase text-zinc-500">
                                Original Copy
                              </p>
                              <p className="mt-1 text-xs text-zinc-300 whitespace-pre-wrap">
                                {rewrite.original}
                              </p>
                            </div>
                            <div className="min-w-0 rounded-lg bg-emerald-950/20 border border-emerald-900/50 p-2.5">
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-[10px] font-mono uppercase text-emerald-400">
                                    Humanized Rewrite
                                  </p>
                                  <p className="mt-1 text-xs text-zinc-100 whitespace-pre-wrap">
                                    {rewrite.suggested}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyPolishText(rewrite.suggested, `rewrite-${index}`)
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-200 cursor-pointer shrink-0"
                                >
                                  {copiedPolishItem === `rewrite-${index}` ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-400" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                            <p className="text-[11px] text-zinc-500 md:col-span-2">{rewrite.reason}</p>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 text-xs text-zinc-400">
                        No copy rewrites were suggested.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <h3 className="text-xs font-semibold text-zinc-200">Polish Findings</h3>
                    {polishFindings.length === 0 ? (
                      <p className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 text-xs text-zinc-400">
                        No UI polish or copy findings detected.
                      </p>
                    ) : (
                      polishFindings.map((finding, index) => (
                        <article
                          key={`${finding.title}-${finding.target_location}-${index}`}
                          className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border ${
                                SEVERITY_STYLES[finding.severity] || SEVERITY_STYLES.info
                              }`}
                            >
                              {finding.severity}
                            </span>
                            <h4 className="text-xs font-semibold text-zinc-100">{finding.title}</h4>
                          </div>
                          <p className="text-xs text-zinc-300">{finding.description}</p>
                          {finding.remediation_hint && (
                            <p className="text-xs text-emerald-400/90">
                              <strong>Fix:</strong> {finding.remediation_hint}
                            </p>
                          )}
                          {finding.ai_fix_prompt && (
                            <div className="rounded-lg bg-zinc-900 border border-zinc-800 p-2.5 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-mono text-zinc-400">
                                  AI Editor Fix Prompt
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyPolishText(finding.ai_fix_prompt, `prompt-${index}`)
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-medium text-zinc-200 cursor-pointer"
                                >
                                  {copiedPolishItem === `prompt-${index}` ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-400" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      Copy Prompt
                                    </>
                                  )}
                                </button>
                              </div>
                              <p className="text-[11px] font-mono text-zinc-300 whitespace-pre-wrap">
                                {finding.ai_fix_prompt}
                              </p>
                            </div>
                          )}
                        </article>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            <p className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 text-xs text-zinc-500">
              Run the audit to review this project’s saved launch polish results.
            </p>
          )}
          </section>
        )}

        {/* Recent Scans */}
        {activeAuditSubTab === 'history' && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-zinc-200 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-zinc-400" />
            Scan History
          </h3>
          <HistoryScoreChart
            scans={visibleHistoryScans}
            activeScanId={activeScan?.id || ''}
            onSelectScan={handleOpenPastScan}
          />
          {visibleHistoryScans.length === 0 ? (
            <p className="text-xs text-zinc-500">
              {selectedProject
                ? `No audits run yet for ${selectedProject.name}.`
                : 'No audits run yet.'}
            </p>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {visibleHistoryScans.map((s) => {
                const rawDelta =
                  s.score_delta !== null &&
                  s.score_delta !== undefined &&
                  !Number.isNaN(Number(s.score_delta))
                    ? Number(s.score_delta)
                    : 0;
                const deltaBadge = formatDeltaBadge(rawDelta);
                const deltaLabel = `Δ ${rawDelta >= 0 ? `+${rawDelta}` : rawDelta}`;
                const scanTimestamp = formatScanTimestamp(s.created_at);
                const scoreComparison = formatScoreComparison(
                  s.previous_score,
                  s.overall_score,
                  s.score_delta
                );
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleOpenPastScan(s.id)}
                    className={`w-full flex items-center justify-between gap-2 p-2.5 rounded-lg border text-left transition cursor-pointer ${
                      activeScan?.id === s.id
                        ? 'bg-emerald-950/30 border-emerald-500/60'
                        : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-zinc-100 truncate">{s.project_name}</p>
                      <p className="text-[11px] text-zinc-500 truncate">
                        {s.target_url || s.target_repo || 'Project Audit'}
                      </p>
                      {scanTimestamp && (
                        <p className="text-[10px] text-zinc-500 mt-0.5">{scanTimestamp}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right tabular-nums">
                        {scoreComparison && (
                          <p className="text-[10px] font-mono text-zinc-400">{scoreComparison}</p>
                        )}
                        {deltaBadge && (
                          <span
                            className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${deltaBadge.classes}`}
                          >
                            {deltaLabel}
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-mono tabular-nums font-bold px-2 py-0.5 rounded bg-zinc-800 text-zinc-200">
                        {s.overall_score}/100
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          </div>
        )}

        {activeAuditSubTab === 'cicd' && (
          <>
            <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">CI/CD API Keys</h2>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-950 text-zinc-400 border border-zinc-800">
              {apiKeys.filter((key) => !key.revoked_at).length}/5 active
            </span>
          </div>

          <p className="text-xs text-zinc-400">
            Generate scoped <code className="text-zinc-200">sc_live_...</code> keys to trigger
            headless quality-gate audits from GitHub Actions.
          </p>

          <form onSubmit={handleCreateApiKey} className="flex gap-2">
            <input
              type="text"
              maxLength={80}
              placeholder="Key label (e.g. GitHub Actions CI)"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="flex-1 min-w-0 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={creatingKey}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 disabled:opacity-50 font-semibold text-xs transition cursor-pointer shrink-0"
            >
              {creatingKey ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              Generate
            </button>
          </form>

          {keyError && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              {keyError}
            </div>
          )}

          {newlyCreatedKey && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-emerald-300">
                  Copy your new API key now (shown once):
                </span>
                <button
                  type="button"
                  onClick={handleCopyNewApiKey}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                >
                  {copiedNewKey ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy Key
                    </>
                  )}
                </button>
              </div>
              <code className="block w-full overflow-x-auto rounded-lg bg-zinc-950 px-2.5 py-1.5 text-[11px] font-mono text-emerald-300 border border-zinc-800">
                {newlyCreatedKey}
              </code>
            </div>
          )}

          {apiKeys.some((key) => !key.revoked_at) && (
            <div className="space-y-2">
              {apiKeys
                .filter((key) => !key.revoked_at)
                .map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-200 truncate">{item.name}</div>
                      <div className="text-[11px] font-mono text-zinc-500">
                        {item.key_prefix} ·{' '}
                        {item.last_used_at
                          ? `Used ${new Date(item.last_used_at).toLocaleDateString()}`
                          : 'Never used'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRevokeApiKey(item.id)}
                      disabled={revokingKeyId === item.id}
                      title="Revoke API key"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-red-500/15 border border-zinc-800 hover:border-red-500/40 text-[11px] font-medium text-zinc-400 hover:text-red-300 transition cursor-pointer shrink-0"
                    >
                      {revokingKeyId === item.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Trash2 className="w-3 h-3" />
                      )}
                      Revoke
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-zinc-100">
                GitHub Actions Quality Gate
              </h2>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-950 text-zinc-400 border border-zinc-800">
              .github/workflows/shipcheck.yml
            </span>
          </div>

          <p className="text-xs text-zinc-400">
            Add your <code className="text-zinc-200">sc_live_...</code> key as{' '}
            <code className="text-zinc-200">SHIPCHECK_API_KEY</code> in GitHub repository secrets,
            then drop this workflow into your repo.
          </p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                Minimum Score (0–100)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={ciMinScore}
                onChange={(e) => setCiMinScore(e.target.value)}
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex flex-col justify-end">
              <label className="inline-flex items-center gap-2 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={ciFailOnGate}
                  onChange={(e) => setCiFailOnGate(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 accent-emerald-500 focus:ring-emerald-500"
                />
                <span>Block merge on fail</span>
              </label>
            </div>
          </div>

          <pre className="max-h-56 overflow-auto rounded-xl bg-zinc-950 border border-zinc-800 p-3 text-[11px] font-mono text-zinc-300 leading-relaxed">
            <code>{generatedWorkflowYaml}</code>
          </pre>

          {workflowCopyError && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              {workflowCopyError}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyWorkflow}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 font-semibold text-xs transition cursor-pointer"
            >
              {copiedWorkflow ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Copied YAML
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Workflow YAML
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDownloadWorkflow}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              shipcheck.yml
            </button>
          </div>

          <div className="pt-1 border-t border-zinc-800/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={handlePreviewPrComment}
                disabled={prPreviewLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 transition cursor-pointer"
              >
                {prPreviewLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                ) : (
                  <GitBranch className="w-3.5 h-3.5 text-emerald-400" />
                )}
                {prPreviewOpen ? 'Hide PR Bot Comment Preview' : 'Preview PR Bot Comment'}
              </button>

              {prPreviewOpen && prPreviewMarkdown && (
                <button
                  type="button"
                  onClick={handleCopyPrPreview}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                >
                  {copiedPrPreview ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      Copied Markdown
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy PR Comment Markdown
                    </>
                  )}
                </button>
              )}
            </div>

            {prPreviewError && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
                {prPreviewError}
              </div>
            )}

            {prPreviewOpen && prPreviewMarkdown && (
              <pre className="max-h-64 overflow-auto rounded-xl bg-zinc-950 border border-zinc-800 p-3 text-[11px] font-mono text-zinc-300 leading-relaxed whitespace-pre-wrap">
                {prPreviewMarkdown}
              </pre>
            )}
          </div>
        </div>

        {selectedProject?.id ? (
          <div className="space-y-5">
            <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-zinc-100">Release Gate Alerts</h2>
              </div>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                  selectedProject.has_alert_webhook
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-zinc-950 text-zinc-400 border-zinc-800'
                }`}
              >
                {selectedProject.has_alert_webhook ? 'Active' : 'Off'}
              </span>
            </div>

            <p className="text-xs text-zinc-400">
              Notify Discord or Slack automatically whenever{' '}
              <strong className="text-zinc-200">{activeProjectDisplayName}</strong> finishes{' '}
              <code className="text-zinc-200">BLOCKED</code>, fails a CI score gate, or regresses.
            </p>

            {selectedProject.has_alert_webhook && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2">
                <code className="text-[11px] font-mono text-zinc-300 truncate">
                  {selectedProject.alert_webhook_masked}
                </code>
                <button
                  type="button"
                  onClick={() => handleSaveProjectWebhook(true)}
                  disabled={savingWebhook}
                  className="text-[11px] font-medium text-red-300 hover:text-red-200 cursor-pointer shrink-0 disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
            )}

            <div className="space-y-2">
              <div className="relative">
                <input
                  type={showWebhookUrl ? 'text' : 'password'}
                  name="release_gate_webhook_url"
                  autoComplete="new-password"
                  placeholder="https://discord.com/api/webhooks/... or https://hooks.slack.com/services/..."
                  value={webhookUrlInput}
                  onChange={(e) => setWebhookUrlInput(e.target.value)}
                  className="w-full rounded-xl bg-zinc-950 border border-zinc-800 pl-3 pr-9 py-2 text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setShowWebhookUrl((prev) => !prev)}
                  aria-label={showWebhookUrl ? 'Hide webhook URL' : 'Show webhook URL'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  {showWebhookUrl ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <p className="text-[11px] text-zinc-500">
                Supports HTTPS webhooks from Discord, Slack, Zapier, and Make.
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSaveProjectWebhook(false)}
                  disabled={savingWebhook || !webhookUrlInput.trim()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 disabled:opacity-50 font-semibold text-xs transition cursor-pointer"
                >
                  {savingWebhook ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  Save Webhook
                </button>

                <button
                  type="button"
                  onClick={handleVerifyWebhook}
                  disabled={verifyingWebhook || !webhookUrlInput.trim()}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                >
                  {verifyingWebhook ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                      Verifying...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5 text-emerald-400" />
                      Verify Webhook
                    </>
                  )}
                </button>

                {selectedProject.has_alert_webhook && (
                  <button
                    type="button"
                    onClick={handleTestProjectWebhook}
                    disabled={testingWebhook}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                  >
                    {testingWebhook ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    Test
                  </button>
                )}
              </div>
            </div>

            {webhookFeedback && (
              <div
                className={`rounded-xl px-3 py-2 text-xs border ${
                  webhookFeedback.type === 'success'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-300'
                }`}
              >
                {webhookFeedback.text}
              </div>
            )}
            </div>

            {/* Scheduled Post-Launch Drift Monitor */}
            <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-4">
              {(() => {
                const savedFreq = selectedProject.monitorFrequency || 'off';
                const isDrift = selectedProject.monitorLastStatus === 'drift';
                const statusBadge = isDrift
                  ? {
                      label: 'Drift Detected',
                      classes: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                    }
                  : savedFreq === 'daily'
                    ? {
                        label: 'Healthy · Daily',
                        classes: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
                      }
                    : savedFreq === 'weekly'
                      ? {
                          label: 'Healthy · Weekly',
                          classes: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
                        }
                      : {
                          label: 'Monitoring Off',
                          classes: 'bg-zinc-950 text-zinc-400 border-zinc-800',
                        };

                return (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-emerald-400" />
                      <h2 className="text-sm font-semibold text-zinc-100">
                        Scheduled Post-Launch Drift Monitor
                      </h2>
                      <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        Pro
                      </span>
                    </div>
                    <span
                      className={`text-[11px] font-mono px-2 py-0.5 rounded border ${statusBadge.classes}`}
                    >
                      {statusBadge.label}
                    </span>
                  </div>
                );
              })()}

              <p className="text-xs text-zinc-400">
                Automatically re-audit your live deployment for security header drift, SSL/edge
                regressions, or broken trust checks and alert you when readiness drops.
              </p>

              <div className="grid grid-cols-3 gap-2 rounded-xl bg-zinc-950 border border-zinc-800 p-3 text-xs">
                <div>
                  <span className="block text-[10px] font-mono uppercase text-zinc-500">
                    Last Check
                  </span>
                  <span className="font-mono text-zinc-200 tabular-nums">
                    {selectedProject.monitorLastRunAt
                      ? formatScanTimestamp(selectedProject.monitorLastRunAt)
                      : 'Never'}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-mono uppercase text-zinc-500">
                    Next Scheduled Run
                  </span>
                  <span className="font-mono text-zinc-200 tabular-nums">
                    {selectedProject.monitorNextRunAt
                      ? formatScanTimestamp(selectedProject.monitorNextRunAt)
                      : 'Off'}
                  </span>
                </div>
                <div>
                  <span className="block text-[10px] font-mono uppercase text-zinc-500">
                    Last Drift Score
                  </span>
                  <span className="font-mono text-zinc-200 tabular-nums">
                    {selectedProject.monitorLastScore !== null &&
                    selectedProject.monitorLastScore !== undefined
                      ? `${selectedProject.monitorLastScore}/100`
                      : '—'}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <span className="block text-[11px] font-medium text-zinc-400">
                  Monitoring Frequency
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { key: 'off', label: 'Off' },
                    { key: 'daily', label: 'Daily (24h)' },
                    { key: 'weekly', label: 'Weekly (7d)' },
                  ].map((option) => {
                    const activeOpt = monitorFrequency === option.key;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        onClick={() => setMonitorFrequency(option.key)}
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                          activeOpt
                            ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300 font-semibold'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {!selectedProject.live_url && (
                  <p className="text-[11px] text-amber-300">
                    Add a Live Deployment URL to this project before enabling scheduled drift
                    monitoring.
                  </p>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={monitorAlertEmail}
                  onChange={(e) => setMonitorAlertEmail(e.target.checked)}
                  className="rounded border-zinc-700 bg-zinc-950 text-emerald-500 accent-emerald-500 focus:ring-emerald-500"
                />
                <span>Send Brevo email alert on score drop or new regressions</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveMonitorSchedule}
                  disabled={savingMonitor}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-emerald-400 border border-emerald-500/30 disabled:opacity-50 font-semibold text-xs transition cursor-pointer"
                >
                  {savingMonitor ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                  {savingMonitor ? 'Saving...' : 'Save Schedule'}
                </button>

                <button
                  type="button"
                  onClick={handleRunDriftCheckNow}
                  disabled={runningMonitor || !selectedProject.live_url}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                >
                  {runningMonitor ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-emerald-400" />
                  )}
                  {runningMonitor ? 'Checking Live Drift...' : 'Run Drift Check Now'}
                </button>
              </div>

              {monitorFeedback && (
                <div
                  role={monitorFeedback.type === 'error' ? 'alert' : 'status'}
                  className={`rounded-xl px-3 py-2 text-xs border ${
                    monitorFeedback.type === 'success'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : monitorFeedback.type === 'warning'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                        : 'bg-red-500/10 border-red-500/30 text-red-300'
                  }`}
                >
                  {monitorFeedback.text}
                </div>
              )}
            </div>
          </div>
        ) : (
            <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-zinc-500" />
                <h2 className="text-sm font-semibold text-zinc-200">Release Gate Alerts</h2>
              </div>
              <p className="text-xs text-zinc-400">
                Select a saved project above to configure Discord or Slack Release Gate Alerts and
                Scheduled Drift Monitoring.
              </p>
            </div>
          )}

          {/* GitHub Fix PR History */}
          <div className="rounded-2xl bg-zinc-900/80 border border-zinc-800 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequest className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-zinc-100">GitHub Fix PRs</h2>
              </div>
              <button
                type="button"
                onClick={refreshFixPrHistory}
                disabled={fixPrHistoryLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-medium text-zinc-300 transition cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-3 h-3 ${fixPrHistoryLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {fixPrHistory.length === 0 ? (
              <p className="text-xs text-zinc-400">
                No Fix PRs opened yet. Click <span className="text-zinc-200 font-medium">Open Fix PR</span> on an eligible finding card to patch your connected GitHub repository.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {fixPrHistory.map((prItem) => (
                  <div
                    key={prItem.id}
                    className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-zinc-100 truncate">
                          {prItem.repo_full_name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
                          #{prItem.pr_number || 'PR'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] font-mono uppercase text-zinc-400">
                          {prItem.mode === 'consolidated' ? 'Consolidated' : 'Single'}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono text-zinc-400 truncate">
                        {prItem.branch_name}
                      </p>
                      <p className="text-[11px] text-zinc-500 tabular-nums">
                        {Array.isArray(prItem.files_changed) ? prItem.files_changed.length : 0} file
                        {Array.isArray(prItem.files_changed) && prItem.files_changed.length === 1 ? '' : 's'}
                        {prItem.created_at ? ` · ${new Date(prItem.created_at).toLocaleDateString()}` : ''}
                      </p>
                    </div>
                    {prItem.pr_url && (
                      <a
                        href={prItem.pr_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-medium text-emerald-300 transition"
                      >
                        Open
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      </div>

      {/* Right Column: Launch Readiness Report */}
      <div
        className={`${
          effectiveMobilePanel === 'report' ? 'block' : 'hidden'
        } lg:block lg:col-span-7`}
      >
        {loadingProjectReport ? (
          <div className="h-full min-h-[460px] bg-zinc-900/60 border border-zinc-800 rounded-xl flex flex-col items-center justify-center p-8 text-center">
            <Loader2 className="w-8 h-8 text-emerald-400 animate-spin mb-3" />
            <h3 className="text-sm font-medium text-zinc-200">
              Loading {selectedProject?.name || 'project'} audit report...
            </h3>
            <p className="text-xs text-zinc-500 mt-1">
              Syncing findings, scan history, and readiness scores.
            </p>
          </div>
        ) : !activeScan ? (
          <div className="h-full min-h-[460px] bg-zinc-900/60 border border-dashed border-zinc-800 rounded-xl flex flex-col items-center justify-center p-8 text-center">
            <ShieldCheck className="w-10 h-10 text-zinc-600 mb-3" />
            <h3 className="text-base font-medium text-zinc-300">
              {selectedProject ? `No audits yet for ${selectedProject.name}` : 'No Audit Report Loaded'}
            </h3>
            <p className="text-xs text-zinc-500 max-w-md mt-1">
              {selectedProject
                ? `Click Run ShipCheck Audit on the left to scan ${selectedProject.name}.`
                : 'Enter a GitHub repository URL, a live deployment URL, or upload a project ZIP on the left to run your launch readiness audit.'}
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {Number(activeScan.overall_score) >= 80 &&
              !dismissedCertNudgeScanIds.has(activeScan.id) && (
                <div className="rounded-xl bg-emerald-950/35 border border-emerald-500/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Award className="w-4 h-4 text-emerald-400 shrink-0" />
                    <p className="text-xs text-emerald-100">
                      Ready to share your{' '}
                      <span className="font-bold tabular-nums">{activeScan.overall_score}/100</span>{' '}
                      Readiness Certificate on LinkedIn, X, WhatsApp, or GitHub?
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleOpenCertificateModal}
                      disabled={openingShareModal}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
                    >
                      {openingShareModal ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Share2 className="w-3.5 h-3.5" />
                      )}
                      Open Share Kit
                    </button>
                    <button
                      type="button"
                      aria-label="Dismiss readiness certificate prompt"
                      onClick={() =>
                        setDismissedCertNudgeScanIds((prev) => {
                          const next = new Set(prev);
                          next.add(activeScan.id);
                          return next;
                        })
                      }
                      className="p-1 rounded-lg text-emerald-300/70 hover:text-emerald-100 hover:bg-emerald-900/40 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

            {/* Score Summary Card */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="sm:hidden space-y-1.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs text-zinc-400">Launch Readiness Report</p>
                        {scanScopeBadge && (
                          <span
                            className={`inline-flex items-center text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full border ${scanScopeBadge.classes}`}
                          >
                            {scanScopeBadge.label}
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-2xl font-extrabold font-mono tabular-nums text-zinc-100 leading-none">
                          {activeScan.overall_score}
                          <span className="text-xs text-zinc-500">/100</span>
                        </div>
                        {verdictBadge && (
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full border mt-1 ${verdictBadge.classes}`}
                          >
                            <verdictBadge.Icon className="w-2.5 h-2.5" />
                            {verdictBadge.label}
                          </span>
                        )}
                      </div>
                    </div>
                    <h3 className="text-lg font-bold text-zinc-100 break-words leading-snug">
                      {activeScan.project_name}
                    </h3>
                  </div>
                  <p className="hidden sm:block text-xs text-zinc-400">Launch Readiness Report</p>

                  <div className="mt-3 sm:mt-0 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                    <h3 className="hidden sm:block text-xl font-bold text-zinc-100">
                      {activeScan.project_name}
                    </h3>
                    <div
                      ref={exportMenuRef}
                      className="order-3 sm:order-1 relative inline-flex items-stretch w-full sm:w-auto"
                    >
                      <button
                        type="button"
                        onClick={handleDownloadMarkdown}
                        className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 pl-3 pr-2.5 py-1.5 rounded-l-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        Download .md
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowExportMenu((prev) => !prev)}
                        aria-label="More report export formats"
                        aria-expanded={showExportMenu}
                        className="px-2 py-1.5 rounded-r-lg bg-zinc-800 hover:bg-zinc-700 border-y border-r border-zinc-700 text-zinc-300 transition cursor-pointer"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </button>
                      {showExportMenu && (
                        <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-1.5 w-64 rounded-xl bg-zinc-900 border border-zinc-700 shadow-xl py-1 z-20">
                          <button
                            type="button"
                            onClick={() => {
                              setShowExportMenu(false);
                              handleDownloadMarkdown();
                            }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            Download .md
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowExportMenu(false);
                              handleDownloadSarif();
                            }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            <span className="flex-1">Download .sarif (GitHub Code Scanning)</span>
                            <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              Pro
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowExportMenu(false);
                              handleDownloadSbom();
                            }}
                            disabled={downloadingSbom}
                            className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition cursor-pointer disabled:opacity-60"
                          >
                            <Download className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                            <span className="flex-1">Download .cdx.json (SBOM 1.5)</span>
                            <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              Pro
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowExportMenu(false);
                              handleDownloadJsonReport();
                            }}
                            className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            Download .json
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setAskDrawerOpen(true)}
                      className="order-1 sm:order-2 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-xs font-semibold text-emerald-400 transition cursor-pointer whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                      Ask ShipCheck
                    </button>

                    <button
                      type="button"
                      onClick={handleOpenCertificateModal}
                      disabled={openingShareModal}
                      className="order-2 sm:order-3 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 disabled:opacity-60 text-xs font-semibold text-emerald-300 transition cursor-pointer whitespace-nowrap"
                    >
                      {openingShareModal ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Award className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      <span className="sm:hidden">Share</span>
                      <span className="hidden sm:inline">Readiness Certificate &amp; Share</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleVerifyReachability}
                      disabled={verifyingReachability}
                      className="order-4 sm:order-4 inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 disabled:opacity-60 text-xs font-medium text-zinc-200 transition cursor-pointer whitespace-nowrap"
                    >
                      {verifyingReachability ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      )}
                      <span className="sm:hidden">
                        {verifyingReachability
                          ? 'Triaging...'
                          : report?.reachability?.verifiedAt
                            ? 'Re-run AI'
                            : 'Reachability'}
                      </span>
                      <span className="hidden sm:inline">
                        {verifyingReachability
                          ? 'Triaging...'
                          : report?.reachability?.verifiedAt
                            ? 'Re-run AI Reachability'
                            : 'Verify Reachability'}
                      </span>
                      <span className="text-[9px] font-mono uppercase px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0">
                        Pro
                      </span>
                    </button>
                  </div>

                  {reachabilityError && (
                    <div
                      role="alert"
                      className="mt-2.5 rounded-lg bg-red-950/60 border border-red-800/80 px-3 py-2 text-xs text-red-200 flex items-start justify-between gap-2 max-w-xl"
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                        <span className="break-words">{reachabilityError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReachabilityError('')}
                        aria-label="Dismiss AI reachability error"
                        className="p-0.5 rounded text-red-300/70 hover:text-red-100 hover:bg-red-900/50 cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {report?.policy?.found && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[11px]">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono border ${
                          report.policy.passed
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : 'bg-red-950/70 text-red-300 border-red-800'
                        }`}
                      >
                        <FileCheck2 className="w-3 h-3" />
                        .shipcheck.yml: {report.policy.passed ? 'Passed' : 'Failed'}
                      </span>
                      {report.policy.ignoredCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-mono bg-zinc-950 border border-zinc-800 text-zinc-300 tabular-nums">
                          Ignored: {report.policy.ignoredCount}
                        </span>
                      )}
                      {report.policy.expiredIgnoresCount > 0 && (
                        <span className="px-2 py-0.5 rounded font-mono bg-amber-950/60 border border-amber-800 text-amber-300 tabular-nums">
                          Expired ignores: {report.policy.expiredIgnoresCount}
                        </span>
                      )}
                    </div>
                  )}

                  {report?.reachability && (() => {
                    const reachabilityData = report.reachability;
                    const analyzedCount = Number(reachabilityData.totalAnalyzed || 0);
                    const verdictCounts = Object.values(reachabilityData.results || {}).reduce(
                      (acc, entry) => {
                        const v = String(entry?.verdict || 'NEEDS_MANUAL_REVIEW');
                        acc[v] = (acc[v] || 0) + 1;
                        return acc;
                      },
                      {}
                    );
                    const breakdownParts = [
                      verdictCounts.LIKELY_REACHABLE
                        ? `${verdictCounts.LIKELY_REACHABLE} likely reachable`
                        : null,
                      verdictCounts.POSSIBLY_REACHABLE
                        ? `${verdictCounts.POSSIBLY_REACHABLE} possibly reachable`
                        : null,
                      verdictCounts.LIKELY_UNREACHABLE
                        ? `${verdictCounts.LIKELY_UNREACHABLE} likely unreachable`
                        : null,
                      verdictCounts.NEEDS_MANUAL_REVIEW
                        ? `${verdictCounts.NEEDS_MANUAL_REVIEW} manual review`
                        : null,
                    ].filter(Boolean);

                    return (
                      <p className="text-[11px] font-mono text-zinc-300 mt-1.5">
                        <span className="text-emerald-400 font-semibold">
                          AI Reachability (cached):
                        </span>{' '}
                        {analyzedCount === 0
                          ? '0 eligible static/dependency findings — score unchanged'
                          : `${analyzedCount} triaged${
                              breakdownParts.length > 0 ? ` — ${breakdownParts.join(', ')}` : ''
                            } — score unchanged`}
                      </p>
                    );
                  })()}

                  {(activeScan.target_repo || activeScan.target_url) && (
                    <div className="mt-2 sm:mt-1 space-y-0.5 text-xs text-zinc-500">
                      {activeScan.target_repo && (
                        <p className="break-words">
                          <span className="text-zinc-400">
                            {isApkTargetScan ? 'APK:' : 'Repo:'}
                          </span>{' '}
                          <span className="font-mono sm:whitespace-nowrap">
                            {isApkTargetScan
                              ? apkTargetDisplayName || 'Android APK'
                              : activeScan.target_repo}
                          </span>
                        </p>
                      )}
                      {activeScan.target_url && (
                        <p className="break-words">
                          <span className="text-zinc-400">Live:</span>{' '}
                          <span className="font-mono sm:whitespace-nowrap">
                            {activeScan.target_url}
                          </span>
                        </p>
                      )}
                    </div>
                  )}
                  {activeScan.created_at && (
                    <p className="text-[11px] text-zinc-500 mt-0.5">
                      Audited {formatScanTimestamp(activeScan.created_at, { includeYear: true })}
                    </p>
                  )}
                </div>

                <div className="hidden sm:flex items-center gap-4 shrink-0">
                  <div className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {activeDeltaBadge && (
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-mono font-semibold px-2 py-0.5 rounded border ${activeDeltaBadge.classes}`}
                        >
                          <activeDeltaBadge.Icon className="w-3 h-3" />
                          {activeScoreComparison}
                        </span>
                      )}
                      <div className="text-3xl font-extrabold font-mono tabular-nums text-zinc-100">
                        {activeScan.overall_score}
                        <span className="text-sm text-zinc-500">/100</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-1.5 mt-1">
                      {scanScopeBadge && (
                        <span
                          className={`inline-flex items-center text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${scanScopeBadge.classes}`}
                        >
                          {scanScopeBadge.label}
                        </span>
                      )}
                      {verdictBadge && (
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${verdictBadge.classes}`}
                        >
                          <verdictBadge.Icon className="w-3 h-3" />
                          {verdictBadge.label}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Sub-scores & Severity Counts */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-4 border-t border-zinc-800">
                <div className="bg-zinc-950 rounded-lg p-3 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">
                    {isApkTargetScan ? 'APK Security Score' : 'Code Security Score'}
                  </p>
                  <p className="text-lg font-mono tabular-nums font-bold text-zinc-100">
                    {activeScan.code_score !== null && activeScan.code_score !== undefined
                      ? `${activeScan.code_score}/100`
                      : 'N/A'}
                  </p>
                  {(activeScan.code_score === null || activeScan.code_score === undefined) && (
                    <p className="text-[10px] text-zinc-500 mt-0.5">
                      {isApkTargetScan ? 'No APK scanned' : 'No repo/ZIP scanned'}
                    </p>
                  )}
                </div>
                <div className="bg-zinc-950 rounded-lg p-3 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Live Edge & Trust</p>
                  <p className="text-lg font-mono tabular-nums font-bold text-zinc-100">
                    {activeScan.live_score !== null && activeScan.live_score !== undefined
                      ? `${activeScan.live_score}/100`
                      : 'N/A'}
                  </p>
                  {(activeScan.live_score === null || activeScan.live_score === undefined) && (
                    <p className="text-[10px] text-zinc-500 mt-0.5">No live URL scanned</p>
                  )}
                </div>
                <div className="bg-zinc-950 rounded-lg p-3 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Critical / High</p>
                  <p
                    className={`text-lg font-mono tabular-nums font-bold ${
                      criticalHighCount > 0 ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {criticalHighCount}
                  </p>
                </div>
                <div className="bg-zinc-950 rounded-lg p-3 border border-zinc-800/80">
                  <p className="text-[11px] text-zinc-400">Total Findings</p>
                  <p className="text-lg font-mono tabular-nums font-bold text-zinc-100">{findings.length}</p>
                </div>
              </div>

              {hasLiveTargetForScan && !isApkOnlyScan && (
                <div className="mt-3 space-y-2.5">
                  <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 p-3 flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2.5 sm:gap-2 text-[11px]">
                    {attackSurface ? (
                      <>
                        {/* Mobile 2x2 Attack Surface Grid */}
                        <div className="sm:hidden space-y-2 w-full">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 font-semibold text-zinc-200">
                              <Shield className="w-3.5 h-3.5 text-emerald-400" />
                              Attack Surface
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded font-mono border ${
                                attackSurface.leakFuzzer?.mode === 'deep'
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                              }`}
                            >
                              {attackSurface.leakFuzzer?.mode === 'deep'
                                ? 'Verified Deep (PRO)'
                                : 'Passive'}
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="rounded-lg bg-zinc-900/70 border border-zinc-800/80 px-2.5 py-1.5">
                              <p className="text-[10px] text-zinc-500">Leaks/Maps</p>
                              <p className="text-[11px] font-mono tabular-nums text-zinc-300 mt-0.5">
                                {attackSurface.leakFuzzer?.checkedPaths ?? 0} paths ·{' '}
                                {attackSurface.leakFuzzer?.sourceMapsChecked ?? 0} maps
                              </p>
                            </div>
                            <div className="rounded-lg bg-zinc-900/70 border border-zinc-800/80 px-2.5 py-1.5">
                              <p className="text-[10px] text-zinc-500">CORS</p>
                              <p className="text-[11px] font-mono tabular-nums text-zinc-300 mt-0.5">
                                {attackSurface.cors?.issuesCount ?? 0} issues
                              </p>
                            </div>
                            <div className="rounded-lg bg-zinc-900/70 border border-zinc-800/80 px-2.5 py-1.5">
                              <p className="text-[10px] text-zinc-500">Cookies</p>
                              <p className="text-[11px] font-mono tabular-nums text-zinc-300 mt-0.5">
                                {attackSurface.cookies?.inspectedCount ?? 0} ({attackSurface.cookies?.issuesCount ?? 0} issues)
                              </p>
                            </div>
                            <div className="rounded-lg bg-zinc-900/70 border border-zinc-800/80 px-2.5 py-1.5">
                              <p className="text-[10px] text-zinc-500">JWT</p>
                              <p className="text-[11px] font-mono tabular-nums text-zinc-300 mt-0.5">
                                {attackSurface.jwt?.inspected ? 'Inspected' : 'Not tested'}
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Desktop Single-Line / Clean-Wrap Attack Surface Strip */}
                        <div className="hidden sm:flex flex-wrap items-center gap-x-2 gap-y-1.5">
                          <span className="inline-flex items-center gap-1 font-semibold text-zinc-200 mr-0.5">
                            <Shield className="w-3.5 h-3.5 text-emerald-400" />
                            Attack Surface
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded font-mono border ${
                              attackSurface.leakFuzzer?.mode === 'deep'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-zinc-900 text-zinc-300 border-zinc-800'
                            }`}
                          >
                            {attackSurface.leakFuzzer?.mode === 'deep'
                              ? 'Verified Deep (PRO)'
                              : 'Passive'}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-800/90 text-zinc-300 font-mono tabular-nums">
                            Leaks/Maps: {attackSurface.leakFuzzer?.checkedPaths ?? 0} paths ·{' '}
                            {attackSurface.leakFuzzer?.sourceMapsChecked ?? 0} maps
                          </span>
                          <span className="px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-800/90 text-zinc-300 font-mono tabular-nums">
                            CORS: {attackSurface.cors?.issuesCount ?? 0} issues
                          </span>
                          <span className="px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-800/90 text-zinc-300 font-mono tabular-nums">
                            Cookies: {attackSurface.cookies?.inspectedCount ?? 0} inspected (
                            {attackSurface.cookies?.issuesCount ?? 0} issues)
                          </span>
                          <span className="px-2 py-0.5 rounded bg-zinc-900/80 border border-zinc-800/90 text-zinc-300 font-mono tabular-nums">
                            JWT: {attackSurface.jwt?.inspected ? 'Inspected' : 'Not tested'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-2 text-zinc-400">
                        <Shield className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                        <span>
                          Attack Surface: Not captured in this older scan — re-run audit to probe
                          leaks, source maps, CORS &amp; cookies.
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setReportJwtInspectorOpen((prev) => !prev)}
                        aria-expanded={reportJwtInspectorOpen}
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                          reportJwtInspectorOpen
                            ? 'bg-zinc-800 border-emerald-500/40 text-emerald-300'
                            : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
                        }`}
                      >
                        <KeyRound className="w-3 h-3 text-emerald-400" />
                        JWT Inspector
                      </button>

                      {showDeepFuzzerUpgrade && typeof onRequireUpgrade === 'function' && (
                        <button
                          type="button"
                          onClick={() =>
                            onRequireUpgrade({
                              error:
                                'Upgrade to ShipCheck Pro to run extended active leak & .js.map source-map probing on verified domains.',
                              code: 'UPGRADE_REQUIRED',
                              requiredPlan: 'pro',
                              feature: 'active_surface_probe',
                            })
                          }
                          className="px-2.5 py-0.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] font-semibold text-emerald-300 cursor-pointer transition"
                        >
                          Unlock Deep Fuzzer (Pro)
                        </button>
                      )}
                    </div>
                  </div>

                  {reportJwtInspectorOpen && renderJwtInspectorBody()}
                </div>
              )}

              {projectedSummary && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3.5 flex flex-wrap items-center justify-between gap-3 mt-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold tabular-nums text-emerald-300">
                        Projected Readiness Score: {projectedSummary.projectedOverall}/100
                      </span>
                      {projectedSummary.delta > 0 && (
                        <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                          +{projectedSummary.delta} pts
                        </span>
                      )}
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-300">
                        {projectedSummary.projectedVerdict.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      {projectedSummary.checkedCount} of {projectedSummary.totalCount} issues marked
                      fixed locally — run a new audit after pushing fixes to verify.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={hideCheckedFindings}
                        onChange={(e) => setHideCheckedFindings(e.target.checked)}
                        className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 accent-emerald-500 focus:ring-emerald-500"
                      />
                      Hide fixed ({projectedSummary.checkedCount})
                    </label>

                    <button
                      type="button"
                      onClick={resetRemediationChecklist}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-medium text-zinc-300 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Reset
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-4 pt-4 border-t border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-xs font-medium text-zinc-200">
                      Public Report & GitHub README Badge
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleOpenCertificateModal}
                      disabled={openingShareModal}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-emerald-300 border border-emerald-500/30 transition cursor-pointer disabled:opacity-60"
                    >
                      {openingShareModal ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Award className="w-3 h-3" />
                      )}
                      Share Certificate
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleShare}
                      disabled={sharingScan}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer disabled:opacity-60 ${
                        activeScan.is_public
                          ? 'bg-emerald-950/70 text-emerald-300 border-emerald-700 hover:bg-emerald-950'
                          : 'bg-zinc-800 text-zinc-200 border-zinc-700 hover:bg-zinc-700'
                      }`}
                    >
                      {sharingScan ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                      {activeScan.is_public
                        ? 'Public Link Enabled (Click to Disable)'
                        : 'Enable Public Share Link'}
                    </button>
                  </div>
                </div>

                {shareError && (
                  <div
                    role="alert"
                    className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
                  >
                    {shareError}
                  </div>
                )}

                {activeScan.is_public && publicReportUrl && (
                  <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3.5 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-400">
                          Public Report Link
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyShareText(publicReportUrl, 'link')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                          >
                            {copiedShareType === 'link' ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                Copied!
                              </>
                            ) : (
                              <>
                                <Link2 className="w-3 h-3" />
                                Copy Link
                              </>
                            )}
                          </button>
                          <a
                            href={publicReportUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200"
                          >
                            Open Public View
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                      <code className="block w-full whitespace-nowrap overflow-x-auto rounded-lg bg-zinc-900 border border-zinc-800 px-2.5 py-1.5 text-[11px] font-mono text-zinc-300">
                        {publicReportUrl}
                      </code>
                    </div>

                    <div className="pt-2.5 border-t border-zinc-800/80">
                      <BadgeSnippetPanel
                        badgeSvgUrl={publicBadgeUrl}
                        certificateUrl={publicCertificateUrl}
                        readmeMarkdown={readmeBadgeMarkdown}
                        title="GitHub README Badge & Embeds"
                        boxBgClass="bg-zinc-900"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {hasPreviousDiff && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                    Scan Comparison
                  </h4>
                  <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
                    <span className="px-2 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-800">
                      Fixed: {fixedCount}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded border ${
                        newCount > 0
                          ? 'bg-red-950/70 text-red-300 border-red-800'
                          : 'bg-zinc-800 text-zinc-300 border-zinc-700'
                      }`}
                    >
                      New: {newCount}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700">
                      Unchanged: {unchangedCount}
                    </span>
                  </div>
                </div>

                {diff?.scope_notice && (
                  <p className="rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-[11px] text-zinc-400">
                    {diff.scope_notice}
                  </p>
                )}

                {fixedFindings.length > 0 && (
                  <div className="rounded-lg bg-emerald-950/20 border border-emerald-900/60 p-3 space-y-1">
                    <p className="text-[11px] font-semibold text-emerald-300">
                      Resolved Since Last Scan:
                    </p>
                    <ul className="text-xs text-emerald-200/90 space-y-1 list-disc list-inside">
                      {fixedFindings.map((finding, index) => (
                        <li key={`resolved-${index}`}>
                          <span className="mr-1.5 text-[10px] font-mono font-semibold">FIXED</span>
                          {finding.title}{' '}
                          <span className="text-emerald-400/70 font-mono text-[11px]">
                            ({finding.target_location})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {newFindings.length > 0 && (
                  <div className="rounded-lg bg-red-950/20 border border-red-900/60 p-3 space-y-1">
                    <p className="text-[11px] font-semibold text-red-300">
                      New Regressions Detected:
                    </p>
                    <ul className="text-xs text-red-200/90 space-y-1 list-disc list-inside">
                      {newFindings.map((finding, index) => (
                        <li key={`new-${index}`}>
                          <span className="mr-1.5 text-[10px] font-mono font-semibold">NEW</span>
                          {finding.title}{' '}
                          <span className="text-red-400/70 font-mono text-[11px]">
                            ({finding.target_location})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Report Mode Switcher (Findings vs Stack-Aware Suggestions) & Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex items-center rounded-xl bg-zinc-950 border border-zinc-800 p-1 gap-1">
                <button
                  type="button"
                  onClick={() => setReportViewMode('findings')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    reportViewMode === 'findings'
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Findings
                  <span className="font-mono text-[11px] tabular-nums text-emerald-400">
                    ({findings.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setReportViewMode('suggestions')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    reportViewMode === 'suggestions'
                      ? 'bg-zinc-800 text-zinc-100'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Lightbulb className="w-3.5 h-3.5 text-emerald-400" />
                  Suggestions
                  <span className="font-mono text-[11px] tabular-nums text-emerald-400">
                    ({improvementPlan.suggestions.length})
                  </span>
                </button>
              </div>

              {reportViewMode === 'findings' &&
                (masterFixPlan.issueCount > 0 || fixableOpenFindings.length > 0) && (
                <div className="flex flex-wrap items-center gap-2">
                  {fixableOpenFindings.length > 0 && (
                    <button
                      type="button"
                      onClick={handleOpenConsolidatedFixPr}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs font-semibold text-emerald-300 transition cursor-pointer"
                    >
                      <GitPullRequest className="w-3.5 h-3.5" />
                      Create Consolidated Fix PR
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/30 text-[10px] font-mono uppercase text-emerald-200">
                        PRO
                      </span>
                    </button>
                  )}

                  {masterFixPlan.issueCount > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={handleCopyMasterFixPrompt}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-xs font-semibold text-emerald-400 transition cursor-pointer"
                      >
                        {copiedMasterPrompt ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            Copied!
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy Master Fix Prompt
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleDownloadAgentFixPlan}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-400" />
                        Download AGENT_FIX_PLAN.md
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {reportViewMode === 'findings' ? (
              <>
            {/* Severity Filter Pills */}
            <div className="flex flex-wrap items-center gap-2">
              {['all', 'critical', 'high', 'medium', 'low', 'info'].map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`px-3 py-1 rounded-full text-xs font-mono uppercase border transition cursor-pointer ${
                    severityFilter === sev
                      ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                      : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                  }`}
                >
                  {sev}{' '}
                  {sev === 'all' ? `(${findings.length})` : `(${activeSeverityCounts[sev] || 0})`}
                </button>
              ))}
            </div>

            {/* One-Click Config & Header Generators */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileCode2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-semibold text-zinc-200">
                    One-Click Config &amp; Header Generators
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {CONFIG_FILE_KEYS.map((key) => {
                    const isSelected = activeConfigKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleOpenGeneratedConfig(key, false)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border transition cursor-pointer ${
                          isSelected
                            ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                            : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-emerald-500/40 hover:text-emerald-300'
                        }`}
                      >
                        {key}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeConfigKey && generatedFixFiles[activeConfigKey] && (
                <div
                  ref={configPreviewRef}
                  className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden"
                >
                  <div className="px-3.5 py-2.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-mono font-semibold text-emerald-300">
                        {generatedFixFiles[activeConfigKey].filename}
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        {generatedFixFiles[activeConfigKey].targetHint}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyGeneratedConfig(generatedFixFiles[activeConfigKey])
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 transition cursor-pointer"
                      >
                        {copiedConfigKey === activeConfigKey ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            Copied!
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            Copy File
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const spec = generatedFixFiles[activeConfigKey];
                          triggerBlobDownload(spec.content, spec.mimeType, spec.filename);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-[11px] font-semibold text-emerald-400 transition cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        Download {generatedFixFiles[activeConfigKey].filename}
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveConfigKey('')}
                        aria-label="Close config preview"
                        className="p-1 rounded text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <pre className="p-3.5 text-[11px] font-mono text-zinc-200 overflow-x-auto max-h-72 overflow-y-auto leading-relaxed">
                    {generatedFixFiles[activeConfigKey].content}
                  </pre>
                </div>
              )}
            </div>

            {/* Findings List with One-Click AI Fix Prompts */}
            {lastFixPrBanner && (
              <div
                role="status"
                className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <GitPullRequest className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">
                    Opened Fix PR #{lastFixPrBanner.prNumber} on{' '}
                    <span className="font-mono font-semibold">{lastFixPrBanner.repoFullName}</span>{' '}
                    ({lastFixPrBanner.filesCount} file{lastFixPrBanner.filesCount === 1 ? '' : 's'})
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={lastFixPrBanner.prUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-[11px] transition"
                  >
                    Open PR
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setLastFixPrBanner(null)}
                    aria-label="Dismiss PR notice"
                    className="p-1 rounded text-emerald-300/70 hover:text-emerald-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
            {promptCopyError && (
              <div
                role="alert"
                className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300"
              >
                {promptCopyError}
              </div>
            )}
            {filteredFindings.length === 0 ? (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-xs text-zinc-400">
                No findings in this severity filter.
              </div>
            ) : (
              <div className="space-y-3">
                {hideCheckedFindings &&
                  filteredFindings.every((item, idx) =>
                    checkedKeySet.has(
                      getFindingChecklistKey(item, item.checklistIndex ?? idx)
                    )
                  ) && (
                    <p className="rounded-xl bg-zinc-900 border border-zinc-800 p-4 text-xs text-zinc-400">
                      All findings in this filter are marked fixed locally.
                    </p>
                  )}
                {filteredFindings.map((item, idx) => {
                  const checklistKey = getFindingChecklistKey(item, item.checklistIndex ?? idx);
                  const isMarkedFixed = checkedKeySet.has(checklistKey);
                  if (hideCheckedFindings && isMarkedFixed) return null;
                  const matchedConfigKey = matchFindingToConfigKey(item);
                  const aiFindingId =
                    item?.id ||
                    `${item?.module || 'audit'}|${item?.severity || 'info'}|${
                      item?.title || 'untitled'
                    }|${item?.target_location || item.checklistIndex}`;
                  const aiTriage = report?.reachability?.results?.[aiFindingId] || null;
                  const triageTone =
                    aiTriage?.verdict === 'LIKELY_REACHABLE'
                      ? 'bg-red-950/70 text-red-300 border-red-800'
                      : aiTriage?.verdict === 'LIKELY_UNREACHABLE'
                        ? 'bg-emerald-950/70 text-emerald-300 border-emerald-800'
                        : 'bg-amber-950/70 text-amber-300 border-amber-800';

                  return (
                    <div
                      key={`${item.title}-${idx}`}
                      className={`bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2.5 ${
                        isMarkedFixed ? 'opacity-60' : ''
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${
                                SEVERITY_STYLES[item.severity] || SEVERITY_STYLES.info
                              }`}
                            >
                              {item.severity}
                            </span>
                            <span
                              className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${
                                FINDING_STATUS_STYLES[item.status] || FINDING_STATUS_STYLES.NEW
                              }`}
                            >
                              {item.status}
                            </span>
                            {item.cweId && (
                              <span
                                title={item.cweName || item.cweId}
                                className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 text-zinc-300 border-zinc-700"
                              >
                                {item.cweId}
                              </span>
                            )}
                            {item.owaspCategory && (
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 text-emerald-300/90 border-emerald-500/30">
                                {item.owaspCategory}
                              </span>
                            )}
                            {item.policyIgnored && (
                              <span
                                title={item.policyReason || 'Ignored via .shipcheck.yml'}
                                className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 text-zinc-400 border-zinc-700"
                              >
                                Policy Ignored
                              </span>
                            )}
                            {aiTriage && (
                              <span
                                title={`AI Triage (Advisory): ${aiTriage.reasoning} (${aiTriage.evidenceNote})`}
                                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${triageTone}`}
                              >
                                AI Triage: {aiTriage.verdict} ({aiTriage.confidence})
                              </span>
                            )}
                            <h4 className="text-sm font-semibold text-zinc-100">{item.title}</h4>
                          </div>
                          {item.target_location && (
                            <p className="text-[11px] font-mono text-zinc-500 break-all">
                              {item.target_location}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleFindingChecked(checklistKey)}
                          className={`self-start inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition cursor-pointer shrink-0 ${
                            isMarkedFixed
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-zinc-950 hover:bg-zinc-800 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {isMarkedFixed ? (
                            <>
                              <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
                              Fixed Locally
                            </>
                          ) : (
                            <>
                              <Square className="w-3.5 h-3.5" />
                              Mark Fixed
                            </>
                          )}
                        </button>
                      </div>

                      <p className="text-xs text-zinc-300 leading-relaxed">{item.description}</p>
                      {aiTriage && (
                        <div className="rounded-lg bg-zinc-950 border border-zinc-800 px-3 py-2 text-[11px] text-zinc-300 space-y-0.5">
                          <p>
                            <strong className="text-zinc-200">AI-Assisted Triage (Advisory):</strong>{' '}
                            {aiTriage.reasoning}
                          </p>
                          {aiTriage.evidenceNote && (
                            <p className="text-zinc-400">
                              <strong>Verify:</strong> {aiTriage.evidenceNote}
                            </p>
                          )}
                        </div>
                      )}
                      <p className="text-xs text-emerald-400/90">
                        <strong>Fix:</strong> {item.remediation_hint}
                      </p>

                      {(() => {
                        const patchDiffText = generateFindingPatchDiff(item);
                        const isDiffExpanded = Boolean(expandedDiffKeys[checklistKey]);
                        const isPromptExpanded = Boolean(expandedPromptKeys[checklistKey]);
                        const hasAutoFix = isFindingAutoFixable(item);
                        const actionButtonCount = 3 + (hasAutoFix ? 1 : 0) + (matchedConfigKey ? 1 : 0);
                        const isOddActionCount = actionButtonCount % 2 === 1;
                        const diffActionButtons = (
                          <>
                            <button
                              type="button"
                              onClick={() => handleTogglePatchDiff(checklistKey)}
                              className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                            >
                              <FileCode2 className="w-3 h-3 text-emerald-400 shrink-0" />
                              {isDiffExpanded ? 'Hide Patch Diff' : 'View Patch Diff'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyPatchDiff(patchDiffText, checklistKey)}
                              className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer"
                            >
                              {copiedDiffKey === checklistKey ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                                  Copied Diff
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3 shrink-0" />
                                  Copy Patch Diff
                                </>
                              )}
                            </button>
                          </>
                        );

                        return (
                          <div className="space-y-2.5">
                            {item.ai_fix_prompt ? (
                              <div className="rounded-lg bg-zinc-950 border border-zinc-800 p-3 space-y-2.5">
                                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-mono text-zinc-400">
                                      AI Editor Fix Prompt
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleTogglePrompt(checklistKey)}
                                      aria-expanded={isPromptExpanded}
                                      className="md:hidden inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] font-medium text-zinc-300 cursor-pointer"
                                    >
                                      {isPromptExpanded ? (
                                        <>
                                          Hide prompt
                                          <ChevronDown className="w-3 h-3" />
                                        </>
                                      ) : (
                                        <>
                                          Show prompt
                                          <ChevronRight className="w-3 h-3" />
                                        </>
                                      )}
                                    </button>
                                  </div>
                                  <div className="grid grid-cols-2 gap-1.5 w-full sm:w-auto sm:flex sm:flex-wrap sm:items-center">
                                    {hasAutoFix && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenSingleFixPr(item, matchedConfigKey)}
                                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] font-semibold text-emerald-300 cursor-pointer"
                                      >
                                        <GitPullRequest className="w-3 h-3 shrink-0" />
                                        Open Fix PR
                                      </button>
                                    )}
                                    {matchedConfigKey && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenGeneratedConfig(matchedConfigKey, true)}
                                        className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-[11px] font-medium text-emerald-400 cursor-pointer"
                                      >
                                        <FileCode2 className="w-3 h-3 shrink-0" />
                                        Generate {matchedConfigKey}
                                      </button>
                                    )}
                                    {diffActionButtons}
                                    <button
                                      type="button"
                                      onClick={() => handleCopyPrompt(item.ai_fix_prompt, idx)}
                                      className={`${
                                        isOddActionCount ? 'col-span-2 sm:col-span-1' : ''
                                      } inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 cursor-pointer`}
                                    >
                                      {copiedIdx === idx ? (
                                        <>
                                          <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                                          Copied Prompt
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="w-3 h-3 shrink-0" />
                                          Copy Fix Prompt
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>
                                <p
                                  className={`${
                                    isPromptExpanded ? 'block' : 'hidden'
                                  } md:block text-xs font-mono text-zinc-300 whitespace-pre-wrap break-words`}
                                >
                                  {item.ai_fix_prompt}
                                </p>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                {isFindingAutoFixable(item) && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenSingleFixPr(item, matchedConfigKey)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] font-semibold text-emerald-300 cursor-pointer"
                                  >
                                    <GitPullRequest className="w-3 h-3" />
                                    Open Fix PR
                                  </button>
                                )}
                                {matchedConfigKey && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenGeneratedConfig(matchedConfigKey, true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-emerald-500/30 text-[11px] font-medium text-emerald-400 cursor-pointer"
                                  >
                                    <FileCode2 className="w-3 h-3" />
                                    Generate {matchedConfigKey}
                                  </button>
                                )}
                                {diffActionButtons}
                              </div>
                            )}

                            {isDiffExpanded && (
                              <div className="rounded-lg bg-zinc-950 border border-zinc-800 overflow-hidden">
                                <div className="px-3 py-1.5 border-b border-zinc-800 flex items-center justify-between text-[11px] font-mono text-zinc-400">
                                  <span>Unified Patch Diff</span>
                                  <span>Apply with git apply / patch</span>
                                </div>
                                <pre className="p-3 text-[11px] font-mono overflow-x-auto leading-relaxed">
                                  {patchDiffText.split('\n').map((line, lineIdx) => {
                                    const lineClass =
                                      line.startsWith('+++') || line.startsWith('---')
                                        ? 'text-zinc-200 font-semibold'
                                        : line.startsWith('@@')
                                          ? 'text-sky-400'
                                          : line.startsWith('+')
                                            ? 'text-emerald-300 bg-emerald-950/40 block px-1 -mx-1'
                                            : line.startsWith('-')
                                              ? 'text-red-300 bg-red-950/40 block px-1 -mx-1'
                                              : 'text-zinc-400';
                                    return (
                                      <span key={lineIdx} className={`block ${lineClass}`}>
                                        {line || ' '}
                                      </span>
                                    );
                                  })}
                                </pre>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            )}
              </>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                      {improvementPlan.stackLabel}
                    </span>
                    <span className="text-xs text-zinc-400">
                      Stack-aware improvements to strengthen production readiness beyond bug fixes.
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      { key: 'all', label: 'All', count: improvementPlan.suggestions.length },
                      { key: 'high', label: 'High', count: suggestionPriorityCounts.high },
                      { key: 'medium', label: 'Medium', count: suggestionPriorityCounts.medium },
                      { key: 'low', label: 'Low', count: suggestionPriorityCounts.low },
                    ].map((prio) => (
                      <button
                        key={prio.key}
                        type="button"
                        onClick={() => setSuggestionPriorityFilter(prio.key)}
                        className={`px-3 py-1 rounded-full text-xs font-mono uppercase border transition cursor-pointer tabular-nums ${
                          suggestionPriorityFilter === prio.key
                            ? 'bg-emerald-500 text-zinc-950 border-emerald-400 font-semibold'
                            : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200'
                        }`}
                      >
                        {prio.label} ({prio.count})
                      </button>
                    ))}
                  </div>

                  {filteredSuggestions.length > 0 && (
                    <button
                      type="button"
                      onClick={handleCopyAllSuggestions}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-emerald-500/30 text-xs font-semibold text-emerald-400 transition cursor-pointer tabular-nums"
                    >
                      {copiedAllSuggestions ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          Copied!
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          {suggestionPriorityFilter === 'all'
                            ? `Copy All Suggestions (${filteredSuggestions.length})`
                            : `Copy ${
                                suggestionPriorityFilter.charAt(0).toUpperCase() +
                                suggestionPriorityFilter.slice(1)
                              } Suggestions (${filteredSuggestions.length})`}
                        </>
                      )}
                    </button>
                  )}
                </div>

                {filteredSuggestions.length === 0 ? (
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-xs text-zinc-400">
                    No suggestions in this priority filter.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredSuggestions.map((sug) => {
                      const prioStyle =
                        sug.priority === 'high'
                          ? 'bg-red-950/70 text-red-300 border-red-800'
                          : sug.priority === 'medium'
                            ? 'bg-amber-950/70 text-amber-300 border-amber-800'
                            : 'bg-sky-950/70 text-sky-300 border-sky-800';
                      return (
                        <div
                          key={sug.id}
                          className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${prioStyle}`}
                              >
                                {sug.priority}
                              </span>
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded border bg-zinc-950 border-zinc-800 text-zinc-300">
                                {sug.category}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleCopySuggestionPrompt(sug)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-medium text-zinc-200 transition cursor-pointer shrink-0"
                            >
                              {copiedSuggestionId === sug.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-400" />
                                  Copied!
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Copy Prompt
                                </>
                              )}
                            </button>
                          </div>

                          <h4 className="text-sm font-semibold text-zinc-100">{sug.title}</h4>
                          <p className="text-xs text-zinc-300">
                            <strong className="text-zinc-200">Why it matters:</strong>{' '}
                            {sug.whyItMatters}
                          </p>
                          <p className="text-xs text-emerald-300/90">
                            <strong className="text-emerald-300">What to add:</strong>{' '}
                            {sug.whatToAdd}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {fixPrRequest && (
        <FixPrModal
          request={fixPrRequest}
          githubStatus={githubStatus}
          githubRepos={githubRepos}
          onClose={() => setFixPrRequest(null)}
          onConnectGithub={handleConnectGithub}
          onRequireUpgrade={onRequireUpgrade}
          onCreated={(result) => {
            if (result?.prUrl) {
              setLastFixPrBanner({
                prNumber: result.prNumber,
                prUrl: result.prUrl,
                repoFullName: result.repoFullName,
                branchName: result.branchName,
                filesCount: Array.isArray(result.filesChanged) ? result.filesChanged.length : 0,
              });
            }
            refreshFixPrHistory();
            if (typeof onRefreshBilling === 'function') {
              onRefreshBilling();
            }
          }}
        />
      )}

      <AskShipCheckDrawer
        key={`${activeScan?.id || 'none'}-${askDrawerSessionKey}`}
        open={askDrawerOpen}
        scanId={activeScan?.id || ''}
        projectName={activeReportProjectName}
        billing={billing}
        onClose={() => setAskDrawerOpen(false)}
        onRequireUpgrade={onRequireUpgrade}
        onRefreshBilling={onRefreshBilling}
      />

      <ShareCertificateModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        scan={activeScan}
        projectName={activeReportProjectName}
        publicBadgeUrl={publicBadgeUrl}
        readmeBadgeMarkdown={readmeBadgeMarkdown}
      />
      </div>
    </>
  );
}
