import { validatePublicUrl } from '../../middleware/ssrfGuard.js';
import { auditEdgeAndHeaders } from '../liveProbe/edgeAndHeaders.js';
import { auditTrustAndLegal } from '../liveProbe/trustAndLegal.js';
import { auditErrorLeaksAndRateLimit } from '../liveProbe/errorLeak.js';
import { attachAiFixPrompts, calculateReadinessScore } from '../reportGen/scoringAndFixes.js';
import { computeScanDiff } from '../reportGen/diffEngine.js';
import { enrichFindingsWithStandards } from '../reportGen/standardsMapper.js';
import { sendReleaseGateWebhook } from '../notifications/webhookNotifier.js';
import { sendDriftAlertEmail } from '../notifications/emailNotifier.js';
import { processDueWeeklyDigests } from '../drift/weeklyDigest.js';

export const VALID_MONITOR_FREQUENCIES = new Set(['off', 'daily', 'weekly']);
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const BOOT_DELAY_MS = 30 * 1000;
const POLL_INTERVAL_MS = 15 * 60 * 1000;

let monitorColumnsEnsured = false;
let scanRunsTableEnsured = false;
let schedulerStarted = false;
let isSchedulerRunning = false;

/**
 * Ensures scheduled drift monitoring columns exist on the projects table.
 */
export async function ensureProjectMonitorColumns(pool) {
  if (monitorColumnsEnsured || !pool) return;

  await pool.query(`
    ALTER TABLE projects
      ADD COLUMN IF NOT EXISTS monitor_frequency TEXT DEFAULT 'off',
      ADD COLUMN IF NOT EXISTS monitor_last_run_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS monitor_next_run_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS monitor_last_status TEXT,
      ADD COLUMN IF NOT EXISTS monitor_last_score INTEGER,
      ADD COLUMN IF NOT EXISTS monitor_alert_email BOOLEAN DEFAULT TRUE;
  `);

  monitorColumnsEnsured = true;
}

async function ensureScanRunsTable(pool) {
  if (scanRunsTableEnsured || !pool) return;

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
      public_slug TEXT UNIQUE,
      is_public BOOLEAN NOT NULL DEFAULT FALSE,
      report_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  scanRunsTableEnsured = true;
}

/**
 * Computes the next scheduled UTC timestamp from a monitoring frequency.
 */
export function computeNextRunAt(frequency, fromDate = new Date()) {
  const normalized = String(frequency || 'off').trim().toLowerCase();
  const baseMs = fromDate instanceof Date ? fromDate.getTime() : new Date(fromDate).getTime();
  if (!Number.isFinite(baseMs)) return null;

  if (normalized === 'daily') {
    return new Date(baseMs + DAY_MS);
  }
  if (normalized === 'weekly') {
    return new Date(baseMs + WEEK_MS);
  }
  return null;
}

/**
 * Evaluates whether a live monitoring scan exhibits score regression, new findings, or sub-80 health.
 */
export function evaluateDrift({ previousScore = null, currentScore = 0, newFindingsCount = 0 } = {}) {
  const reasons = [];
  const hasPrev = typeof previousScore === 'number' && Number.isFinite(previousScore);
  const safeCurrent = Number(currentScore ?? 0);
  const safeNewCount = Number(newFindingsCount ?? 0);

  if (hasPrev && safeCurrent < previousScore) {
    reasons.push(`Readiness score dropped from ${previousScore}/100 to ${safeCurrent}/100.`);
  }
  if (safeNewCount > 0) {
    reasons.push(
      `${safeNewCount} new regression ${safeNewCount === 1 ? 'finding' : 'findings'} detected.`
    );
  }
  if (Number.isFinite(safeCurrent) && safeCurrent < 80) {
    reasons.push(`Live readiness score (${safeCurrent}/100) dropped below 80/100.`);
  }

  return {
    driftDetected: reasons.length > 0,
    reasons,
  };
}

/**
 * Validates PATCH /api/projects/:id/monitor updates against project live_url presence.
 */
export function validateMonitorConfigInput({ project, frequency = 'off', alertEmail = true } = {}) {
  const normalizedFrequency = String(frequency || '').trim().toLowerCase();
  if (!VALID_MONITOR_FREQUENCIES.has(normalizedFrequency)) {
    return {
      valid: false,
      statusCode: 400,
      error: "frequency must be one of 'off', 'daily', or 'weekly'.",
    };
  }

  if (normalizedFrequency !== 'off' && !String(project?.live_url || '').trim()) {
    return {
      valid: false,
      statusCode: 400,
      error:
        'Add a Live Deployment URL to this project before enabling scheduled drift monitoring.',
    };
  }

  return {
    valid: true,
    frequency: normalizedFrequency,
    alertEmail: typeof alertEmail === 'boolean' ? alertEmail : true,
    nextRunAt: computeNextRunAt(normalizedFrequency),
  };
}

/**
 * Executes a live URL drift probe for a project, records scan history, updates monitor status,
 * and dispatches webhook/email alerts when drift is detected.
 */
export async function runProjectDriftCheck(pool, project, deps = {}) {
  const liveUrl = String(project?.live_url || '').trim();
  if (!liveUrl) {
    const err = new Error('Project does not have a Live Deployment URL configured.');
    err.statusCode = 400;
    throw err;
  }

  const validateUrlFn = deps.validatePublicUrl || validatePublicUrl;
  await validateUrlFn(liveUrl);
  await ensureProjectMonitorColumns(pool);
  await ensureScanRunsTable(pool);

  const isVerified = Boolean(project?.is_verified);
  const [edgeRes, trustRes, errorRes] = await Promise.all([
    (deps.auditEdgeAndHeaders || auditEdgeAndHeaders)(liveUrl),
    (deps.auditTrustAndLegal || auditTrustAndLegal)(liveUrl),
    (deps.auditErrorLeaksAndRateLimit || auditErrorLeaksAndRateLimit)(liveUrl, { isVerified }),
  ]);

  const liveProbe = {
    isVerified,
    edgeRes,
    trustRes,
    errorRes,
  };

  const scored = (deps.calculateReadinessScore || calculateReadinessScore)({
    codeAudit: null,
    liveProbe,
  });

  const projectName = project?.name || 'Untitled Project';
  const findingsWithPrompts = await (deps.attachAiFixPrompts || attachAiFixPrompts)(
    scored.findings,
    `${projectName} (${liveUrl})`
  );
  const enrichedFindings = enrichFindingsWithStandards(findingsWithPrompts);

  const prevRes = await pool.query(
    `SELECT id, overall_score, code_score, live_score, verdict, report_json
     FROM scan_runs
     WHERE user_id = $1 AND project_id = $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [project.user_id, project.id]
  );
  const prevRow = prevRes.rows[0] || null;

  const diffResult = computeScanDiff(
    {
      overall_score: scored.overallScore,
      code_score: scored.codeScore,
      live_score: scored.liveScore,
      verdict: scored.verdict,
      findings: enrichedFindings,
    },
    prevRow
      ? {
          id: prevRow.id,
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
    diff: diffSummary,
    meta: {
      monitor_run: true,
      files_scanned: 0,
      packages_checked: 0,
      headers_summary: liveProbe?.edgeRes?.headersSummary ?? null,
      trust_checks: liveProbe?.trustRes?.checks ?? null,
    },
    findings: taggedFindings,
  };

  const savedScanRes = await pool.query(
    `INSERT INTO scan_runs (
      user_id, project_id, project_name, target_repo, target_url,
      overall_score, code_score, live_score, verdict, report_json
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
    RETURNING id, user_id, project_id, project_name, target_repo, target_url,
              overall_score, code_score, live_score, verdict,
              public_slug, is_public, report_json, created_at`,
    [
      project.user_id,
      project.id,
      projectName,
      project.repo_url || null,
      liveUrl,
      scored.overallScore,
      scored.codeScore,
      scored.liveScore,
      scored.verdict,
      JSON.stringify(reportPayload),
    ]
  );
  const savedScan = savedScanRes.rows[0];

  const newFindingsCount = Number(diffSummary?.summary?.new_count ?? 0);
  const previousScore =
    typeof prevRow?.overall_score === 'number' ? prevRow.overall_score : null;
  const { driftDetected, reasons } = evaluateDrift({
    previousScore,
    currentScore: scored.overallScore,
    newFindingsCount,
  });

  const now = new Date();
  const nextRunAt = computeNextRunAt(project.monitor_frequency || 'off', now);
  const monitorStatus = driftDetected ? 'drift' : 'healthy';

  const updatedProjRes = await pool.query(
    `UPDATE projects
     SET monitor_last_run_at = $1,
         monitor_next_run_at = $2,
         monitor_last_status = $3,
         monitor_last_score = $4
     WHERE id = $5 AND user_id = $6
     RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
               verification_token, is_verified, verified_at, created_at,
               monitor_frequency, monitor_last_run_at, monitor_next_run_at,
               monitor_last_status, monitor_last_score, monitor_alert_email`,
    [
      now.toISOString(),
      nextRunAt ? nextRunAt.toISOString() : null,
      monitorStatus,
      scored.overallScore,
      project.id,
      project.user_id,
    ]
  );
  const updatedProject = updatedProjRes.rows[0] || project;

  if (driftDetected) {
    if (project.alert_webhook_url) {
      try {
        await (deps.sendReleaseGateWebhook || sendReleaseGateWebhook)(project.alert_webhook_url, {
          projectName,
          overallScore: scored.overallScore,
          verdict: scored.verdict,
          previousScore,
          delta: previousScore !== null ? scored.overallScore - previousScore : null,
          criticalCount: scored.counts?.critical ?? 0,
          highCount: scored.counts?.high ?? 0,
          reason: reasons.join(' | '),
          isTest: false,
        });
      } catch (webhookErr) {
        console.error('Drift webhook delivery failed:', webhookErr.message);
      }
    }

    if (project.monitor_alert_email !== false) {
      try {
        let ownerEmail = project.owner_email || null;
        if (!ownerEmail) {
          const userRes = await pool.query('SELECT email FROM users WHERE id = $1 LIMIT 1', [
            project.user_id,
          ]);
          ownerEmail = userRes.rows[0]?.email || null;
        }
        if (ownerEmail) {
          await (deps.sendDriftAlertEmail || sendDriftAlertEmail)({
            toEmail: ownerEmail,
            projectName,
            liveUrl,
            previousScore,
            currentScore: scored.overallScore,
            newFindingsCount,
            reasons,
          });
        }
      } catch (mailErr) {
        console.error('Drift alert email delivery failed:', mailErr.message);
      }
    }
  }

  return {
    ok: true,
    status: monitorStatus,
    score: scored.overallScore,
    previousScore,
    driftDetected,
    reasons,
    newFindingsCount,
    nextRunAt: nextRunAt ? nextRunAt.toISOString() : null,
    project: updatedProject,
    scan: savedScan,
  };
}

/**
 * Starts the background post-launch drift scheduler (30s startup delay, 15-minute cadence).
 */
export function startDriftMonitorScheduler(pool) {
  if (schedulerStarted || !pool) return;
  schedulerStarted = true;

  async function runDueDriftChecks() {
    if (isSchedulerRunning) return;
    isSchedulerRunning = true;

    try {
      await ensureProjectMonitorColumns(pool);
      const { rows } = await pool.query(
        `SELECT p.id, p.user_id, p.name, p.repo_url, p.live_url, p.alert_webhook_url,
                p.is_verified, p.monitor_frequency, p.monitor_alert_email,
                u.email AS owner_email
         FROM projects p
         JOIN users u ON u.id = p.user_id
         WHERE p.monitor_frequency IN ('daily', 'weekly')
           AND p.live_url IS NOT NULL
           AND (p.monitor_next_run_at IS NULL OR p.monitor_next_run_at <= NOW())
         ORDER BY p.monitor_next_run_at ASC NULLS FIRST
         LIMIT 20`
      );

      for (const project of rows) {
        try {
          await runProjectDriftCheck(pool, project);
        } catch (err) {
          console.error(`Scheduled drift check failed for project ${project.id}:`, err.message);
        }
      }

      try {
        await processDueWeeklyDigests(pool);
      } catch (digestErr) {
        console.error('Scheduled weekly digest run failed:', digestErr.message);
      }
    } catch (err) {
      console.error('Drift monitor scheduler tick failed:', err.message);
    } finally {
      isSchedulerRunning = false;
    }
  }

  const startupTimer = setTimeout(runDueDriftChecks, BOOT_DELAY_MS);
  if (typeof startupTimer.unref === 'function') {
    startupTimer.unref();
  }

  const intervalTimer = setInterval(runDueDriftChecks, POLL_INTERVAL_MS);
  if (typeof intervalTimer.unref === 'function') {
    intervalTimer.unref();
  }
}
