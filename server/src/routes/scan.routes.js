import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { scanLimiter } from '../middleware/rateLimiter.js';
import { requirePlan, verifyUserQuota } from '../middleware/planGuard.js';
import { incrementUsage, logAbuseEvent } from '../modules/billing/planService.js';
import { handleProjectZipUpload } from '../middleware/upload.js';
import { createTempWorkspace, cleanupTempWorkspace } from '../utils/tempCleaner.js';
import { validatePublicUrl } from '../middleware/ssrfGuard.js';
import { clonePublicRepo, extractZipSafely } from '../modules/codeAudit/gitFetcher.js';
import { scanSecrets } from '../modules/codeAudit/secretScanner.js';
import { scanDependencies } from '../modules/codeAudit/depScanner.js';
import { scanSchemaAndHygiene } from '../modules/codeAudit/schemaHygiene.js';
import { scanUxResilience } from '../modules/codeAudit/uxResilience.js';
import { scanAndroidApk, scanAndroidProject } from '../modules/codeAudit/androidScanner.js';
import { verifyDomainOwnership } from '../modules/liveProbe/domainVerify.js';
import { auditEdgeAndHeaders } from '../modules/liveProbe/edgeAndHeaders.js';
import { auditTrustAndLegal } from '../modules/liveProbe/trustAndLegal.js';
import { auditErrorLeaksAndRateLimit } from '../modules/liveProbe/errorLeak.js';
import { auditExposedPathsAndSourceMaps } from '../modules/liveProbe/leakFuzzer.js';
import { auditCorsAndCookies } from '../modules/liveProbe/corsCookieAnalyzer.js';
import { inspectJwtInMemory } from '../modules/liveProbe/jwtInspector.js';
import { runAuthenticatedProbe } from '../modules/liveProbe/authProbe.js';
import { calculateReadinessScore, attachAiFixPrompts } from '../modules/reportGen/scoringAndFixes.js';
import { computeScanDiff } from '../modules/reportGen/diffEngine.js';
import { generateCycloneDxSbom } from '../modules/reportGen/sbomGenerator.js';
import { qualifyReferralOnFirstAudit } from '../modules/growth/growthService.js';
import { verifyReachabilityWithGemini } from '../modules/ai/reachabilityVerifier.js';
import { answerReportQuestion } from '../modules/ai/askShipCheck.js';
import {
  MAX_POLICY_BYTES,
  evaluatePolicy,
  parseShipCheckPolicyYaml,
} from '../modules/policy/policyEngine.js';
import { sendReleaseGateWebhook } from '../modules/notifications/webhookNotifier.js';
import { getUserGithubAccessToken } from '../modules/github/githubOAuth.js';
import {
  buildPrAuditCommentMarkdown,
  parseGithubOwnerRepo,
  postOrUpdatePrComment,
} from '../modules/github/prCommentBot.js';

const router = Router();

const uuidSchema = z.string().uuid('Invalid UUID format');

function parseProtectedPathsInput(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => String(item || '').trim())
            .filter(Boolean)
            .slice(0, 5);
        }
      } catch {
        // Fall through to delimiter split
      }
    }
    return trimmed
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  return [];
}

function redactProbeInputsFromFinding(finding, protectedPaths, bearerToken) {
  const paths = protectedPaths
    .map((path) => (path.startsWith('/') ? path : `/${path}`))
    .sort((a, b) => b.length - a.length);
  const redact = (value) => {
    let sanitized = String(value || '');

    for (const path of paths) {
      sanitized =
        path === '/'
          ? sanitized.replace(/(^|[\s(])\/(?=$|[\s),.;])/g, '$1[protected route]')
          : sanitized.split(path).join('[protected route]');
    }
    if (bearerToken) {
      sanitized = sanitized.split(bearerToken).join('[redacted]');
    }
    return sanitized;
  };

  return {
    ...finding,
    title: redact(finding.title),
    description: redact(finding.description),
    target_location: redact(finding.target_location),
    remediation_hint: redact(finding.remediation_hint),
    ai_fix_prompt: finding.ai_fix_prompt ? redact(finding.ai_fix_prompt) : finding.ai_fix_prompt,
  };
}

const runScanSchema = z.object({
  project_id: z.string().uuid().optional(),
  project_name: z.string().trim().min(1).max(120).optional(),
  repo_url: z.string().trim().url().optional().or(z.literal('')),
  live_url: z.string().trim().url().optional().or(z.literal('')),
});

let tablesEnsured = false;
async function ensureScanTables() {
  if (tablesEnsured) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS scan_runs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
      project_name TEXT NOT NULL DEFAULT 'Untitled Project',
      target_repo TEXT,
      target_url TEXT,
      overall_score INTEGER NOT NULL,
      code_score INTEGER,
      live_score INTEGER,
      verdict TEXT NOT NULL,
      report_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE scan_runs
      ADD COLUMN IF NOT EXISTS project_name TEXT NOT NULL DEFAULT 'Untitled Project',
      ADD COLUMN IF NOT EXISTS target_repo TEXT,
      ADD COLUMN IF NOT EXISTS target_url TEXT,
      ADD COLUMN IF NOT EXISTS overall_score INTEGER,
      ADD COLUMN IF NOT EXISTS code_score INTEGER,
      ADD COLUMN IF NOT EXISTS live_score INTEGER,
      ADD COLUMN IF NOT EXISTS verdict TEXT,
      ADD COLUMN IF NOT EXISTS public_slug TEXT UNIQUE,
      ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS report_json JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  tablesEnsured = true;
}

router.use(authenticate);

// POST /api/scans/verify-domain/:projectId
router.post('/verify-domain/:projectId', async (req, res, next) => {
  const idCheck = uuidSchema.safeParse(req.params.projectId);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, live_url, verification_token, is_verified
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    const project = rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }
    if (!project.live_url) {
      return res.status(400).json({ error: 'Project has no live_url configured' });
    }

    try {
      await validatePublicUrl(project.live_url);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const check = await verifyDomainOwnership(project.live_url, project.verification_token);

    if (check.verified && !project.is_verified) {
      await pool.query(
        `UPDATE projects SET is_verified = true, verified_at = NOW() WHERE id = $1 AND user_id = $2`,
        [project.id, req.user.id]
      );
    }

    return res.status(200).json({
      project_id: project.id,
      verified: check.verified,
      status_code: check.statusCode,
      reason: check.reason,
      expected_meta_tag: `<meta name="shipcheck-verify" content="${project.verification_token}" />`,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/scans/run (supports JSON or multipart/form-data with project_zip)
router.post('/run', scanLimiter, handleProjectZipUpload, async (req, res, next) => {
  const parsed = runScanSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const rawMinScore = req.body?.min_score;
  let minScore = null;
  if (rawMinScore !== undefined && rawMinScore !== null && String(rawMinScore).trim() !== '') {
    const parsedMinScore = Number(rawMinScore);
    if (!Number.isFinite(parsedMinScore) || parsedMinScore < 0 || parsedMinScore > 100) {
      return res.status(400).json({ error: 'min_score must be a number between 0 and 100.' });
    }
    minScore = Math.round(parsedMinScore);
  }

  const failOnGate =
    req.body?.fail_on_gate === true ||
    String(req.body?.fail_on_gate || '').toLowerCase() === 'true';

  const rawPrNumber = req.body?.prNumber ?? req.body?.pr_number;
  const parsedPrNumber =
    rawPrNumber !== undefined && rawPrNumber !== null && String(rawPrNumber).trim() !== ''
      ? Number(rawPrNumber)
      : null;
  const validPrNumber =
    Number.isInteger(parsedPrNumber) && parsedPrNumber > 0 ? parsedPrNumber : null;
  const requestGithubToken =
    typeof (req.body?.githubToken ?? req.body?.github_token) === 'string'
      ? String(req.body?.githubToken ?? req.body?.github_token).trim()
      : '';

  try {
    await ensureScanTables();

    let project = null;
    if (parsed.data.project_id) {
      const { rows } = await pool.query(
        `SELECT id, name, repo_url, live_url, is_verified, alert_webhook_url
         FROM projects
         WHERE id = $1 AND user_id = $2`,
        [parsed.data.project_id, req.user.id]
      );
      if (!rows[0]) {
        return res.status(404).json({ error: 'Project not found' });
      }
      project = rows[0];
    }

    const projectName = parsed.data.project_name || project?.name || 'Untitled Project';
    const repoUrl = (parsed.data.repo_url || project?.repo_url || '').trim() || null;
    const liveUrl = (parsed.data.live_url || project?.live_url || '').trim() || null;
    const protectedPaths = parseProtectedPathsInput(req.body?.protected_paths);
    const ephemeralBearerToken =
      typeof req.body?.probe_bearer_token === 'string'
        ? req.body.probe_bearer_token.trim()
        : '';
    const isVerified = Boolean(project?.is_verified && liveUrl && liveUrl === project.live_url);
    const hasZip = Boolean(req.file?.buffer);
    const isApk = Boolean(
      hasZip && path.extname(req.file?.originalname || '').toLowerCase() === '.apk'
    );

    if (protectedPaths.length > 0 && !liveUrl) {
      return res.status(400).json({
        error: 'A Live Deployment URL is required when probing protected routes.',
      });
    }

    if (!repoUrl && !liveUrl && !hasZip) {
      return res.status(400).json({
        error: 'Provide at least one scan target: repo_url, live_url, or a .zip/.apk file',
      });
    }

    if (liveUrl) {
      try {
        await validatePublicUrl(liveUrl);
      } catch (ssrfErr) {
        void logAbuseEvent(pool, {
          userId: req.user?.id || null,
          ip: req.ip || null,
          category: 'ssrf_block',
          target: liveUrl,
          detail: ssrfErr.message,
        });
        return res.status(400).json({ error: ssrfErr.message });
      }
    }

    const scanQuotaCheck = await verifyUserQuota({
      pool,
      userId: req.user.id,
      counterField: 'scans_used',
      limitKey: 'scansPerMonth',
      featureName: 'scans',
    });
    if (!scanQuotaCheck.allowed) {
      return res.status(scanQuotaCheck.statusCode).json(scanQuotaCheck.body);
    }

    if (isApk) {
      const apkQuotaCheck = await verifyUserQuota({
        pool,
        userId: req.user.id,
        counterField: 'apk_scans_used',
        limitKey: 'apkScansPerMonth',
        featureName: 'apk_audits',
      });
      if (!apkQuotaCheck.allowed) {
        return res.status(apkQuotaCheck.statusCode).json(apkQuotaCheck.body);
      }
    }

    const isProPlan = scanQuotaCheck.effectivePlan === 'pro';
    let resolvedGithubToken = null;
    if (!hasZip && !isApk && repoUrl) {
      const candidateToken = await getUserGithubAccessToken(pool, req.user.id);
      const parsedOwnerRepo = parseGithubOwnerRepo(repoUrl);
      if (parsedOwnerRepo && candidateToken) {
        try {
          const metaRes = await fetch(
            `https://api.github.com/repos/${parsedOwnerRepo.owner}/${parsedOwnerRepo.repo}`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${candidateToken}`,
                Accept: 'application/vnd.github+json',
                'User-Agent': 'ShipCheck-Scanner/5.1',
              },
              signal: AbortSignal.timeout(5000),
            }
          );
          if (metaRes.ok) {
            const repoMeta = await metaRes.json().catch(() => null);
            if (repoMeta?.private === true && !isProPlan) {
              return res.status(402).json({
                error: 'Private GitHub repository audits require ShipCheck Pro.',
                code: 'UPGRADE_REQUIRED',
                requiredPlan: 'pro',
                feature: 'private_repos',
              });
            }
          }
        } catch {
          // Proceed safely without leaking token on metadata probe failure
        }
      }
      resolvedGithubToken = isProPlan ? candidateToken : null;
    }

    // 1. Run Code Audit (APK/ZIP upload takes priority over repo_url if both supplied)
    let codeAudit = null;
    let parsedPolicyResult = null;
    if (isApk) {
      try {
        const androidRes = await scanAndroidApk(req.file.buffer, req.file.originalname);
        codeAudit = {
          sourceType: 'apk',
          androidRes,
        };
      } catch (apkErr) {
        return res.status(apkErr?.statusCode || 400).json({ error: apkErr.message });
      }
    } else if (hasZip || repoUrl) {
      const workspaceDir = await createTempWorkspace();
      try {
        let fetched;
        try {
          fetched = hasZip
            ? await extractZipSafely(req.file.buffer, workspaceDir)
            : await clonePublicRepo(repoUrl, workspaceDir, { githubToken: resolvedGithubToken });
        } catch (fetchErr) {
          if (fetchErr?.statusCode === 400 || hasZip) {
            return res.status(400).json({ error: fetchErr.message });
          }
          throw fetchErr;
        }

        const [secretRes, depRes, hygieneRes, uxRes, androidRes] = await Promise.all([
          scanSecrets(fetched.projectRoot),
          scanDependencies(fetched.projectRoot),
          scanSchemaAndHygiene(fetched.projectRoot),
          scanUxResilience(fetched.projectRoot),
          scanAndroidProject(fetched.projectRoot),
        ]);

        try {
          const ymlPath = path.join(fetched.projectRoot, '.shipcheck.yml');
          const ymlStat = await fs.stat(ymlPath);
          if (ymlStat.isFile()) {
            if (ymlStat.size > MAX_POLICY_BYTES) {
              parsedPolicyResult = {
                valid: false,
                policy: null,
                warnings: ['.shipcheck.yml exceeds the 16 KB file limit and was ignored.'],
              };
            } else {
              const rawYml = await fs.readFile(ymlPath, 'utf8');
              parsedPolicyResult = parseShipCheckPolicyYaml(rawYml);
            }
          }
        } catch {
          // Optional .shipcheck.yml not present
        }

        codeAudit = {
          sourceType: hasZip ? 'zip' : 'github',
          secretRes,
          depRes,
          hygieneRes,
          uxRes,
          androidRes,
        };
      } finally {
        await cleanupTempWorkspace(workspaceDir);
      }
    }

    // 2. Run Live Probe
    let liveProbe = null;
    let attackSurfaceSummary = null;
    if (liveUrl) {
      const [edgeRes, trustRes, errorRes, leakRes, corsCookieRes] = await Promise.all([
        auditEdgeAndHeaders(liveUrl, { skipCors: true }),
        auditTrustAndLegal(liveUrl),
        auditErrorLeaksAndRateLimit(liveUrl, { isVerified }),
        auditExposedPathsAndSourceMaps(liveUrl, { isVerified, isPro: isProPlan }),
        auditCorsAndCookies(liveUrl),
      ]);

      let jwtRes = { validFormat: false, findings: [] };
      if (isVerified && ephemeralBearerToken) {
        const inspectedJwt = inspectJwtInMemory(ephemeralBearerToken, {
          targetLocation: `${liveUrl} (Ephemeral Bearer JWT)`,
        });
        jwtRes = {
          ...inspectedJwt,
          findings: inspectedJwt.findings.map((finding) =>
            redactProbeInputsFromFinding(finding, protectedPaths, ephemeralBearerToken)
          ),
        };
      }

      liveProbe = {
        isVerified,
        edgeRes,
        trustRes,
        errorRes,
        leakRes,
        corsCookieRes,
        jwtRes,
      };

      attackSurfaceSummary = {
        leakFuzzer: leakRes.summary,
        cors: corsCookieRes.corsSummary,
        cookies: {
          inspectedCount: corsCookieRes.cookieSummary.inspectedCount,
          issuesCount: corsCookieRes.cookieSummary.issuesCount,
        },
        jwt: {
          inspected: Boolean(jwtRes.validFormat),
          findingsCount: jwtRes.findings.length,
        },
      };
    }

    let authProbeResult = {
      findings: [],
      meta: { probed_paths_count: 0, authenticated_probe_ran: false },
    };

    if (liveUrl && protectedPaths.length > 0) {
      authProbeResult = await runAuthenticatedProbe({
        baseUrl: liveUrl,
        isDomainVerified: isVerified,
        protectedPaths,
        bearerToken: ephemeralBearerToken,
      });

      const safeAuthProbeFindings = authProbeResult.findings.map((finding) =>
        redactProbeInputsFromFinding(finding, protectedPaths, ephemeralBearerToken)
      );
      let authProbePenalty = 0;
      for (const finding of safeAuthProbeFindings) {
        if (finding.severity === 'critical') authProbePenalty += 35;
        else if (finding.severity === 'high') authProbePenalty += 20;
        else if (finding.severity === 'medium') authProbePenalty += 10;
        else if (finding.severity === 'low') authProbePenalty += 5;
      }

      liveProbe.edgeRes.score = Math.max(0, liveProbe.edgeRes.score - authProbePenalty);
      liveProbe.edgeRes.findings.push(...safeAuthProbeFindings);
    }

    // 3. Calculate Launch Readiness Score & Generate Copy-Paste AI Fix Prompts
    const scored = calculateReadinessScore({ codeAudit, liveProbe });
    const policyEval = evaluatePolicy({
      findings: scored.findings,
      overallScore: scored.overallScore,
      policyParseResult: parsedPolicyResult,
    });
    const findingsWithPrompts = await attachAiFixPrompts(
      policyEval.findings,
      `${projectName} (${[repoUrl, liveUrl].filter(Boolean).join(' | ') || 'ZIP archive'})`
    );

    const resolvedTargetRepo = isApk
      ? `apk:${req.file.originalname}`
      : hasZip
        ? `zip:${req.file.originalname}`
        : repoUrl;

    const prevQuery = project?.id
      ? await pool.query(
          `SELECT id, target_repo, target_url, overall_score, code_score, live_score, report_json
           FROM scan_runs
           WHERE user_id = $1 AND project_id = $2
           ORDER BY created_at DESC
           LIMIT 1`,
          [req.user.id, project.id]
        )
      : await pool.query(
          `SELECT id, target_repo, target_url, overall_score, code_score, live_score, report_json
           FROM scan_runs
           WHERE user_id = $1
             AND (
               ($2::text IS NOT NULL AND target_url = $2)
               OR ($3::text IS NOT NULL AND target_repo = $3)
             )
           ORDER BY created_at DESC
           LIMIT 1`,
          [req.user.id, liveUrl, resolvedTargetRepo]
        );

    const prevRow = prevQuery.rows[0] || null;
    const diffResult = computeScanDiff(
      {
        target_repo: resolvedTargetRepo,
        target_url: liveUrl,
        overall_score: scored.overallScore,
        code_score: scored.codeScore,
        live_score: scored.liveScore,
        verdict: scored.verdict,
        findings: findingsWithPrompts,
      },
      prevRow
        ? {
            id: prevRow.id,
            target_repo: prevRow.target_repo,
            target_url: prevRow.target_url,
            overall_score: prevRow.overall_score,
            code_score: prevRow.code_score,
            live_score: prevRow.live_score,
            verdict: prevRow.report_json?.verdict || prevRow.verdict,
            findings: prevRow.report_json?.findings || [],
          }
        : null
    );
    const { tagged_findings: taggedFindings, ...diffSummary } = diffResult;

    const reportPayload = {
      overall_score: scored.overallScore,
      code_score: scored.codeScore,
      live_score: scored.liveScore,
      verdict: scored.verdict,
      counts: scored.counts,
      is_domain_verified: isVerified,
      auth_probe: authProbeResult.meta,
      attackSurface: attackSurfaceSummary,
      policy: policyEval.policy,
      diff: diffSummary,
      meta: {
        files_scanned:
          (codeAudit?.secretRes?.filesScanned ?? 0) +
          (codeAudit?.androidRes?.filesScanned ?? 0),
        packages_checked: codeAudit?.depRes?.packagesChecked ?? 0,
        dependencies_inventory: codeAudit?.depRes?.dependenciesInventory ?? [],
        headers_summary: liveProbe?.edgeRes?.headersSummary ?? null,
        trust_checks: liveProbe?.trustRes?.checks ?? null,
        attack_surface: attackSurfaceSummary,
      },
      findings: taggedFindings,
    };

    const { rows } = await pool.query(
      `INSERT INTO scan_runs (
        user_id, project_id, project_name, target_repo, target_url,
        overall_score, code_score, live_score, verdict, report_json
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
      RETURNING id, user_id, project_id, project_name, target_repo, target_url,
                overall_score, code_score, live_score, verdict,
                public_slug, is_public, report_json, created_at`,
      [
        req.user.id,
        project?.id || null,
        projectName,
        isApk
          ? `apk:${req.file.originalname}`
          : hasZip
            ? `zip:${req.file.originalname}`
            : repoUrl,
        liveUrl,
        scored.overallScore,
        scored.codeScore,
        scored.liveScore,
        scored.verdict,
        JSON.stringify(reportPayload),
      ]
    );

    const savedScan = rows[0];
    await incrementUsage(pool, req.user.id, 'scans_used', 1);
    if (isApk) {
      await incrementUsage(pool, req.user.id, 'apk_scans_used', 1);
    }
    qualifyReferralOnFirstAudit(req.user.id, { pool }).catch((refErr) => {
      console.error('Non-blocking referral qualification error:', refErr?.message || refErr);
    });
    const overallScore = scored.overallScore;
    const verdict = scored.verdict;
    const effectiveMinScore =
      minScore !== null
        ? minScore
        : policyEval.policy.found && typeof policyEval.policy.minScore === 'number'
          ? policyEval.policy.minScore
          : null;
    const gateEnabled = effectiveMinScore !== null || Boolean(policyEval.policy.found);
    const policyBlocked = Boolean(policyEval.policy.found && !policyEval.policy.passed);
    const gatePassed =
      verdict !== 'blocked' &&
      !policyBlocked &&
      (effectiveMinScore === null || overallScore >= effectiveMinScore);

    let gateReason = 'Ready to ship';
    if (verdict === 'blocked') {
      gateReason = 'Release blocked due to critical security findings.';
    } else if (policyBlocked) {
      gateReason =
        policyEval.policy.violations[0] || 'Failed .shipcheck.yml policy-as-code quality gate.';
    } else if (effectiveMinScore !== null && overallScore < effectiveMinScore) {
      gateReason = `Readiness score ${overallScore}/100 is below required min_score ${effectiveMinScore}/100.`;
    } else if (effectiveMinScore !== null) {
      gateReason = `Passed quality gate (${overallScore}/100 >= ${effectiveMinScore}/100).`;
    } else if (policyEval.policy.found) {
      gateReason = 'Passed .shipcheck.yml policy-as-code checks.';
    }

    const ciGate = {
      enabled: gateEnabled,
      min_score: effectiveMinScore,
      actual_score: overallScore,
      verdict,
      passed: gatePassed,
      reason: gateReason,
      policy: policyEval.policy,
    };

    const clientOrigin = String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
    const publicReportUrl =
      savedScan?.is_public && savedScan?.public_slug
        ? `${clientOrigin}/report/${savedScan.public_slug}`
        : '';

    let webhookAlert = { triggered: false, sent: false };

    if (project?.alert_webhook_url) {
      const prevScore =
        typeof diffSummary?.previous_score === 'number' ? diffSummary.previous_score : null;
      const scoreRegressed = prevScore !== null && overallScore < prevScore;
      const gateFailed = ciGate.enabled && !ciGate.passed;
      const isBlocked = verdict === 'blocked';

      if (isBlocked || gateFailed || scoreRegressed) {
        const reasons = [];
        if (isBlocked) reasons.push('Release blocked by critical findings');
        if (gateFailed) reasons.push(ciGate.reason);
        if (scoreRegressed) reasons.push(`Score regressed (${prevScore} -> ${overallScore})`);

        const delivery = await sendReleaseGateWebhook(project.alert_webhook_url, {
          projectName: project.name || projectName,
          overallScore,
          verdict,
          previousScore: prevScore,
          delta: prevScore !== null ? overallScore - prevScore : null,
          criticalCount: scored.counts?.critical ?? 0,
          highCount: scored.counts?.high ?? 0,
          reason: reasons.join(' | '),
          reportUrl: publicReportUrl,
          isTest: false,
        });

        webhookAlert = {
          triggered: true,
          sent: Boolean(delivery.sent),
        };
      }
    }

    let prComment = null;
    if (validPrNumber) {
      try {
        const parsedOwnerRepo = parseGithubOwnerRepo(repoUrl || project?.repo_url);
        if (!parsedOwnerRepo) {
          prComment = {
            posted: false,
            reason: 'Could not determine GitHub owner/repository from repo_url.',
          };
        } else {
          const effectiveToken =
            requestGithubToken || (await getUserGithubAccessToken(pool, req.user.id));
          if (!effectiveToken) {
            prComment = {
              posted: false,
              reason: 'No GitHub token provided or connected to post PR comment.',
            };
          } else {
            const commentBody = buildPrAuditCommentMarkdown({
              projectName: project?.name || projectName,
              score: overallScore,
              delta:
                typeof diffSummary?.score_delta === 'number'
                  ? diffSummary.score_delta
                  : null,
              threshold: minScore,
              passed: gatePassed,
              findings: taggedFindings,
              diffSummary,
              reportUrl: publicReportUrl,
              codeScore: scored.codeScore,
              liveScore: scored.liveScore,
              counts: scored.counts,
            });

            prComment = await postOrUpdatePrComment({
              owner: parsedOwnerRepo.owner,
              repo: parsedOwnerRepo.repo,
              prNumber: validPrNumber,
              token: effectiveToken,
              body: commentBody,
            });
          }
        }
      } catch (prErr) {
        prComment = {
          posted: false,
          reason: prErr?.message || 'Failed to post PR bot comment.',
        };
      }
    }

    const statusCode = failOnGate && !gatePassed ? 422 : 201;
    return res.status(statusCode).json({
      scan: savedScan,
      ci_gate: ciGate,
      webhook_alert: webhookAlert,
      ...(prComment ? { prComment } : {}),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/scans
router.get('/', async (req, res, next) => {
  try {
    await ensureScanTables();
    const rawProjectId = typeof req.query?.project_id === 'string' ? req.query.project_id.trim() : '';
    const projectIdFilter =
      rawProjectId && uuidSchema.safeParse(rawProjectId).success ? rawProjectId : null;

    const { rows } = projectIdFilter
      ? await pool.query(
          `SELECT id, project_id, project_name, target_repo, target_url,
                  overall_score, code_score, live_score, verdict,
                  public_slug, is_public,
                  (report_json->'diff'->>'score_delta')::int AS score_delta,
                  (report_json->'diff'->>'previous_score')::int AS previous_score,
                  report_json->'diff'->>'trend' AS trend,
                  created_at
           FROM scan_runs
           WHERE user_id = $1 AND project_id = $2
           ORDER BY created_at DESC
           LIMIT 50`,
          [req.user.id, projectIdFilter]
        )
      : await pool.query(
          `SELECT id, project_id, project_name, target_repo, target_url,
                  overall_score, code_score, live_score, verdict,
                  public_slug, is_public,
                  (report_json->'diff'->>'score_delta')::int AS score_delta,
                  (report_json->'diff'->>'previous_score')::int AS previous_score,
                  report_json->'diff'->>'trend' AS trend,
                  created_at
           FROM scan_runs
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 50`,
          [req.user.id]
        );

    return res.status(200).json({ scans: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/scans/:id
router.get('/:id', async (req, res, next) => {
  const idCheck = uuidSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid scan ID' });
  }

  try {
    await ensureScanTables();
    const { rows } = await pool.query(
      `SELECT id, user_id, project_id, project_name, target_repo, target_url,
              overall_score, code_score, live_score, verdict,
              public_slug, is_public, report_json, created_at
       FROM scan_runs
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Scan report not found' });
    }

    return res.status(200).json({ scan: rows[0] });
  } catch (err) {
    return next(err);
  }
});

const shareScanSchema = z.object({
  is_public: z.boolean(),
});

// PATCH /api/scans/:id/share
router.patch('/:id/share', async (req, res, next) => {
  const idCheck = uuidSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid scan ID' });
  }

  const bodyCheck = shareScanSchema.safeParse(req.body || {});
  if (!bodyCheck.success) {
    return res.status(400).json({ error: 'is_public boolean is required' });
  }

  try {
    await ensureScanTables();

    const existing = await pool.query(
      `SELECT id, public_slug, is_public
       FROM scan_runs
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    const scan = existing.rows[0];
    if (!scan) {
      return res.status(404).json({ error: 'Scan report not found' });
    }

    const nextPublic = bodyCheck.data.is_public;
    const slug = nextPublic
      ? scan.public_slug || crypto.randomBytes(16).toString('hex')
      : scan.public_slug;

    const { rows } = await pool.query(
      `UPDATE scan_runs
       SET is_public = $1, public_slug = $2
       WHERE id = $3 AND user_id = $4
       RETURNING id, public_slug, is_public`,
      [nextPublic, slug, scan.id, req.user.id]
    );

    return res.status(200).json({ share: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// POST /api/scans/:id/verify-reachability (Pro on-demand advisory Gemini triage)
router.post(
  '/:id/verify-reachability',
  requirePlan('pro', 'reachability_verify'),
  async (req, res, next) => {
    const idCheck = uuidSchema.safeParse(req.params.id);
    if (!idCheck.success) {
      return res.status(400).json({ error: 'Invalid scan ID' });
    }

    try {
      await ensureScanTables();
      const { rows } = await pool.query(
        `SELECT id, user_id, project_id, project_name, target_repo, target_url,
                overall_score, code_score, live_score, verdict, report_json, created_at
         FROM scan_runs
         WHERE id = $1 AND user_id = $2`,
        [idCheck.data, req.user.id]
      );
      const scan = rows[0];
      if (!scan) {
        return res.status(404).json({ error: 'Scan report not found' });
      }

      const reachability = await verifyReachabilityWithGemini({ scan });
      const updatedRes = await pool.query(
        `UPDATE scan_runs
         SET report_json = jsonb_set(report_json, '{reachability}', $1::jsonb, true)
         WHERE id = $2 AND user_id = $3
         RETURNING id, report_json`,
        [JSON.stringify(reachability), scan.id, req.user.id]
      );

      return res.status(200).json({
        reachability,
        scanId: scan.id,
        report_json: updatedRes.rows[0]?.report_json || null,
      });
    } catch (err) {
      if (err?.statusCode) {
        return res.status(err.statusCode).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
        });
      }
      return next(err);
    }
  }
);

const askSchema = z.object({
  question: z.string().trim().min(1, 'Question is required').max(1000, 'Question must be <= 1000 characters'),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(1000),
      })
    )
    .max(12)
    .optional(),
});

// POST /api/scans/:id/ask (Ask ShipCheck grounded report chat; Free=5/mo, Pro=50/mo)
router.post('/:id/ask', async (req, res, next) => {
  const idCheck = uuidSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid scan ID' });
  }

  const parsed = askSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Invalid Ask ShipCheck question payload.',
    });
  }

  try {
    const quota = await verifyUserQuota({
      pool,
      userId: req.user.id,
      counterField: 'ask_questions_used',
      limitKey: 'askQuestionsPerMonth',
      featureName: 'ask_shipcheck',
    });
    if (!quota.allowed) {
      return res.status(quota.statusCode).json(quota.body);
    }

    await ensureScanTables();
    const { rows } = await pool.query(
      `SELECT id, user_id, project_id, project_name, target_repo, target_url,
              overall_score, code_score, live_score, verdict, report_json, created_at
       FROM scan_runs
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );
    const scan = rows[0];
    if (!scan) {
      return res.status(404).json({ error: 'Scan report not found' });
    }

    const result = await answerReportQuestion({
      scan,
      question: parsed.data.question,
      history: parsed.data.history || [],
    });

    const updatedUsage = await incrementUsage(pool, req.user.id, 'ask_questions_used', 1);
    const usedCount = Number(updatedUsage?.ask_questions_used ?? quota.used + 1);
    const limitCount = Number(quota.limit || 5);

    return res.status(200).json({
      answer: result.answer,
      usage: {
        ask_questions_used: usedCount,
        limit: limitCount,
        remaining: Math.max(0, limitCount - usedCount),
      },
    });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return next(err);
  }
});

// GET /api/scans/:id/sbom.json (Pro CycloneDX 1.5 SBOM export)
router.get('/:id/sbom.json', requirePlan('pro', 'sbom_export'), async (req, res, next) => {
  const idCheck = uuidSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid scan ID' });
  }

  try {
    await ensureScanTables();
    const { rows } = await pool.query(
      `SELECT id, project_name, report_json, created_at
       FROM scan_runs
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );
    const scan = rows[0];
    if (!scan) {
      return res.status(404).json({ error: 'Scan report not found' });
    }

    const sbom = generateCycloneDxSbom(scan);
    const safeSlug = String(scan.project_name || 'shipcheck-project')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'shipcheck-project';

    res.setHeader('Content-Type', 'application/vnd.cyclonedx+json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}-sbom.cdx.json"`);
    return res.status(200).send(JSON.stringify(sbom, null, 2));
  } catch (err) {
    return next(err);
  }
});

export default router;
