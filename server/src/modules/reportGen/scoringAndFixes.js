import { generateStructuredJson } from '../../config/gemini.js';
import { enrichFindingsWithStandards } from './standardsMapper.js';

const SEVERITY_RANK = {
  critical: 1,
  high: 2,
  medium: 3,
  low: 4,
  info: 5,
};

/**
 * Computes weighted 0–100 Launch Readiness Score and release gate status
 * across whichever audit modules were executed (Code Audit, Live Probe, or both).
 */
export function calculateReadinessScore({ codeAudit, liveProbe }) {
  let codeScore = null;
  let liveScore = null;

  if (codeAudit) {
    const s = codeAudit.secretRes?.score ?? 100;
    const d = codeAudit.depRes?.score ?? 100;
    const h = codeAudit.hygieneRes?.score ?? 100;
    const u = codeAudit.uxRes?.score ?? 100;
    const a = codeAudit.androidRes?.score ?? 100;

    if (codeAudit.sourceType === 'apk' && codeAudit.androidRes?.isAndroidProject) {
      codeScore = a;
    } else if (codeAudit.androidRes?.isAndroidProject) {
      codeScore = Math.round(s * 0.3 + d * 0.2 + h * 0.1 + u * 0.1 + a * 0.3);
    } else {
      codeScore = Math.round(s * 0.4 + d * 0.3 + h * 0.15 + u * 0.15);
    }
  }

  if (liveProbe) {
    const e = liveProbe.edgeRes?.score ?? 100;
    const t = liveProbe.trustRes?.score ?? 100;
    const err = liveProbe.errorRes?.score ?? 100;
    const baseLiveScore = Math.round(e * 0.45 + t * 0.3 + err * 0.25);

    const leakPenalty = Math.max(0, 100 - (liveProbe.leakRes?.score ?? 100));
    const corsCookiePenalty = Math.max(0, 100 - (liveProbe.corsCookieRes?.score ?? 100));
    let jwtPenalty = 0;
    for (const jf of liveProbe.jwtRes?.findings || []) {
      if (jf.severity === 'critical') jwtPenalty += 30;
      else if (jf.severity === 'high') jwtPenalty += 15;
      else if (jf.severity === 'medium') jwtPenalty += 8;
      else if (jf.severity === 'low') jwtPenalty += 4;
    }

    liveScore = Math.max(
      0,
      baseLiveScore - Math.round(leakPenalty * 0.5 + corsCookiePenalty * 0.4 + jwtPenalty)
    );
  }

  let rawScore = 100;
  if (codeScore !== null && liveScore !== null) {
    rawScore = Math.round(codeScore * 0.55 + liveScore * 0.45);
  } else if (codeScore !== null) {
    rawScore = codeScore;
  } else if (liveScore !== null) {
    rawScore = liveScore;
  }

  const allFindings = [
    ...(codeAudit?.secretRes?.findings || []),
    ...(codeAudit?.depRes?.findings || []),
    ...(codeAudit?.hygieneRes?.findings || []),
    ...(codeAudit?.uxRes?.findings || []),
    ...(codeAudit?.androidRes?.findings || []),
    ...(liveProbe?.edgeRes?.findings || []),
    ...(liveProbe?.trustRes?.findings || []),
    ...(liveProbe?.errorRes?.findings || []),
    ...(liveProbe?.leakRes?.findings || []),
    ...(liveProbe?.corsCookieRes?.findings || []),
    ...(liveProbe?.jwtRes?.findings || []),
  ];

  // Sort highest severity first
  allFindings.sort((a, b) => (SEVERITY_RANK[a.severity] || 9) - (SEVERITY_RANK[b.severity] || 9));

  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of allFindings) {
    if (counts[f.severity] !== undefined) {
      counts[f.severity] += 1;
    }
  }

  // Hard release-gate caps so critical vulnerabilities never score "Ready to Ship"
  let overallScore = rawScore;
  if (counts.critical > 0) {
    overallScore = Math.min(overallScore, 49);
  } else if (counts.high > 0) {
    overallScore = Math.min(overallScore, 74);
  }

  const verdict =
    counts.critical > 0 || overallScore < 50
      ? 'blocked'
      : overallScore < 80
        ? 'needs_fixes'
        : 'ready_to_ship';

  return {
    overallScore,
    codeScore,
    liveScore,
    verdict,
    counts,
    findings: enrichFindingsWithStandards(allFindings),
  };
}

function stripTrailingPeriods(text) {
  return String(text || '').trim().replace(/\.+$/, '');
}

export function buildFallbackPrompt(finding) {
  const severity = String(finding?.severity || 'info').toUpperCase();
  const targetLocation = finding?.target_location || 'application code';
  const title = stripTrailingPeriods(finding?.title || 'Security or readiness issue');
  const description = stripTrailingPeriods(finding?.description);
  const remediation = stripTrailingPeriods(finding?.remediation_hint);

  const descLower = description.toLowerCase();
  const remLower = remediation.toLowerCase();
  const remediationCoversDescription =
    !description ||
    (Boolean(remediation) &&
      (remLower === descLower ||
        (remLower.length >= 20 && descLower.includes(remLower)) ||
        (descLower.length >= 20 && remLower.includes(descLower))));

  const parts = [`Fix this ${severity} issue in ${targetLocation}: "${title}".`];
  if (!remediationCoversDescription) {
    parts.push(`${description}.`);
  }
  if (remediation) {
    parts.push(`Recommended fix: ${remediation}.`);
  }
  parts.push('Preserve existing functionality and verify no secrets or stack traces are exposed.');

  return parts.join(' ');
}

/**
 * Enriches prioritized findings with copy-pasteable AI editor fix prompts via Gemini,
 * falling back cleanly to deterministic prompts if Gemini is unavailable.
 */
export async function attachAiFixPrompts(findings, projectContext = 'Full-stack web application') {
  if (!Array.isArray(findings) || findings.length === 0) {
    return [];
  }

  const actionable = findings.slice(0, 12);
  const remaining = findings.slice(12).map((f) => ({
    ...f,
    ai_fix_prompt: f.ai_fix_prompt || buildFallbackPrompt(f),
  }));

  try {
    const compactIssues = actionable.map((f, idx) => ({
      index: idx,
      severity: f.severity,
      title: f.title,
      location: f.target_location,
      hint: f.remediation_hint,
    }));

    const aiResult = await generateStructuredJson({
      systemInstruction: `You are a Principal DevSecOps Engineer writing concise, copy-pasteable fix prompts that developers paste directly into VS Code Copilot or an AI coding assistant.
Return ONLY valid JSON: { "prompts": [ { "index": 0, "prompt": "..." } ] }.
Each prompt must reference the exact file path or route, specify the exact code/config change needed, and enforce security best practices without breaking existing features.`,
      prompt: `Project: ${projectContext}\nGenerate a concrete AI editor fix prompt for each audit finding:\n${JSON.stringify(compactIssues)}`,
    });

    const promptMap = new Map();
    if (Array.isArray(aiResult?.prompts)) {
      for (const item of aiResult.prompts) {
        if (typeof item?.index === 'number' && typeof item?.prompt === 'string') {
          promptMap.set(item.index, item.prompt.trim());
        }
      }
    }

    const enrichedActionable = actionable.map((f, idx) => ({
      ...f,
      ai_fix_prompt: promptMap.get(idx) || buildFallbackPrompt(f),
    }));

    return [...enrichedActionable, ...remaining];
  } catch {
    // Never fail an audit scan if AI prompt enrichment hits a transient API limit
    return findings.map((f) => ({
      ...f,
      ai_fix_prompt: f.ai_fix_prompt || buildFallbackPrompt(f),
    }));
  }
}
