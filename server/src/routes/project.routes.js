import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { createSlidingWindowLimiter, loadTestLimiter } from '../middleware/rateLimiter.js';
import { checkQuota, requirePlan } from '../middleware/planGuard.js';
import { incrementUsage } from '../modules/billing/planService.js';
import { ssrfGuard, validatePublicUrl } from '../middleware/ssrfGuard.js';
import {
  acquireLoadLock,
  releaseLoadLock,
  validateLoadTarget,
} from '../modules/load/loadGuard.js';
import { runLoadTest } from '../modules/load/loadRunner.js';
import { auditPageCopy } from '../modules/polish/copyAuditor.js';
import { runPolishAudit } from '../modules/polish/polishAuditor.js';
import {
  maskWebhookUrl,
  sendReleaseGateWebhook,
  sendTestWebhookPing,
  validateWebhookUrl,
} from '../modules/notifications/webhookNotifier.js';
import { normalizeWorkspaceGroup } from '../modules/projects/workspaceGroup.js';
import {
  ensureProjectMonitorColumns,
  runProjectDriftCheck,
  validateMonitorConfigInput,
} from '../modules/monitoring/driftMonitor.js';

const router = Router();

const driftMonitorRunLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Drift check rate limit reached. Please wait before running another manual drift check.',
});

let projectGroupColumnEnsured = false;
async function ensureProjectColumns() {
  if (!projectGroupColumnEnsured) {
    await pool.query(`
      ALTER TABLE projects
        ADD COLUMN IF NOT EXISTS workspace_group TEXT;
    `);
    projectGroupColumnEnsured = true;
  }
  await ensureProjectMonitorColumns(pool);
}

const githubRepoRegex = /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(\.git)?\/?$/;

const uuidParamSchema = z.string().uuid('Invalid project ID format');

const workspaceGroupFieldSchema = z.string().trim().max(120).optional().nullable();

const createProjectSchema = z
  .object({
    name: z.string().trim().min(2, 'Project name must be 2–120 characters').max(120),
    repo_url: z
      .string()
      .trim()
      .regex(githubRepoRegex, 'Must be a valid public GitHub repository URL (https://github.com/owner/repo)')
      .optional()
      .nullable(),
    live_url: z
      .string()
      .trim()
      .url('Must be a valid http/https URL')
      .max(500)
      .optional()
      .nullable(),
    workspaceGroup: workspaceGroupFieldSchema,
    workspace_group: workspaceGroupFieldSchema,
  })
  .strict();

const updateProjectSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    repo_url: z
      .string()
      .trim()
      .regex(githubRepoRegex, 'Must be a valid GitHub repository URL')
      .optional()
      .nullable(),
    live_url: z
      .string()
      .trim()
      .url('Must be a valid http/https URL')
      .max(500)
      .optional()
      .nullable(),
    workspaceGroup: workspaceGroupFieldSchema,
    workspace_group: workspaceGroupFieldSchema,
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

function formatProjectResponse(project) {
  const {
    alert_webhook_url,
    workspace_group = null,
    monitor_frequency = 'off',
    monitor_last_run_at = null,
    monitor_next_run_at = null,
    monitor_last_status = null,
    monitor_last_score = null,
    monitor_alert_email = true,
    ...rest
  } = project;
  const hasWebhook = Boolean(alert_webhook_url && String(alert_webhook_url).trim());
  const normalizedGroup = workspace_group ?? null;
  return {
    ...rest,
    workspace_group: normalizedGroup,
    workspaceGroup: normalizedGroup,
    monitorFrequency: monitor_frequency || 'off',
    monitorLastRunAt: monitor_last_run_at || null,
    monitorNextRunAt: monitor_next_run_at || null,
    monitorLastStatus: monitor_last_status || null,
    monitorLastScore:
      monitor_last_score !== null && monitor_last_score !== undefined
        ? Number(monitor_last_score)
        : null,
    monitorAlertEmail: monitor_alert_email !== false,
    has_alert_webhook: hasWebhook,
    alert_webhook_masked: hasWebhook ? maskWebhookUrl(alert_webhook_url) : '',
    verification_meta_tag: `<meta name="shipcheck-verify" content="${project.verification_token}" />`,
  };
}

// All project routes require a valid JWT
router.use(authenticate);

// POST /api/projects
router.post('/', ssrfGuard, async (req, res, next) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { name, repo_url = null, live_url = null } = parsed.data;
  const workspaceGroup = normalizeWorkspaceGroup(
    parsed.data.workspaceGroup ?? parsed.data.workspace_group ?? null
  );

  try {
    await ensureProjectColumns();
    const { rows } = await pool.query(
      `INSERT INTO projects (user_id, name, repo_url, live_url, workspace_group)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
                 verification_token, is_verified, verified_at, created_at,
                 monitor_frequency, monitor_last_run_at, monitor_next_run_at,
                 monitor_last_status, monitor_last_score, monitor_alert_email`,
      [req.user.id, name, repo_url, live_url, workspaceGroup]
    );

    return res.status(201).json({
      project: formatProjectResponse(rows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/projects
router.get('/', async (req, res, next) => {
  try {
    await ensureProjectColumns();
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.name,
         p.repo_url,
         p.live_url,
         p.workspace_group,
         p.alert_webhook_url,
         p.verification_token,
         p.is_verified,
         p.verified_at,
         p.monitor_frequency,
         p.monitor_last_run_at,
         p.monitor_next_run_at,
         p.monitor_last_status,
         p.monitor_last_score,
         p.monitor_alert_email,
         p.created_at,
         s.id AS latest_scan_id,
         s.readiness_score AS latest_score,
         s.status AS latest_scan_status,
         s.completed_at AS last_scanned_at
       FROM projects p
       LEFT JOIN LATERAL (
         SELECT id, readiness_score, status, completed_at
         FROM scans
         WHERE project_id = p.id
         ORDER BY created_at DESC
         LIMIT 1
       ) s ON TRUE
       WHERE p.user_id = $1
       ORDER BY p.created_at DESC`,
      [req.user.id]
    );

    return res.status(200).json({
      projects: rows.map(formatProjectResponse),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/projects/webhook/verify
router.post('/webhook/verify', async (req, res, next) => {
  const rawWebhookUrl = req.body?.webhookUrl ?? req.body?.webhook_url;
  const rawProjectName = req.body?.projectName ?? req.body?.project_name ?? 'ShipCheck Project';

  try {
    const result = await sendTestWebhookPing(rawWebhookUrl, rawProjectName);
    return res.status(200).json({
      ok: true,
      status: result.status,
      message: 'Webhook verified — test alert delivered.',
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return next(err);
  }
});

// GET /api/projects/:id
router.get('/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    await ensureProjectColumns();
    const { rows } = await pool.query(
      `SELECT id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
              verification_token, is_verified, verified_at, created_at,
              monitor_frequency, monitor_last_run_at, monitor_next_run_at,
              monitor_last_status, monitor_last_score, monitor_alert_email
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Project not found' });
    }

    return res.status(200).json({
      project: formatProjectResponse(rows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/projects/:id/load-test
router.post(
  '/:id/load-test',
  requirePlan('pro', 'load_testing'),
  checkQuota('load_tests_used', 'loadTestsPerMonth', 'load_testing'),
  loadTestLimiter,
  async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  let loadLockAcquired = false;
  try {
    const projectResult = await pool.query(
      `SELECT id, live_url, is_verified
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );
    const project = projectResult.rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const validatedTarget = await validateLoadTarget({
      project,
      targetUrl: req.body?.targetUrl || project.live_url,
      connections: req.body?.connections,
      duration: req.body?.duration,
    });

    if (!acquireLoadLock()) {
      return res.status(429).json({ error: 'A load test is already running. Try again shortly.' });
    }
    loadLockAcquired = true;

    const runResult = await runLoadTest({
      targetUrl: validatedTarget.targetUrl,
      connections: validatedTarget.connections,
      duration: validatedTarget.duration,
    });
    const { findings, ...metrics } = runResult;
    const loadTest = {
      metrics,
      config: {
        connections: validatedTarget.connections,
        duration: validatedTarget.duration,
      },
      ranAt: new Date().toISOString(),
    };

    const tableCheck = await pool.query(`SELECT to_regclass('scan_runs') AS table_name`);
    if (tableCheck.rows[0]?.table_name) {
      const latestScanResult = await pool.query(
        `SELECT id, report_json
         FROM scan_runs
         WHERE user_id = $1 AND project_id = $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user.id, project.id]
      );
      const latestScan = latestScanResult.rows[0];

      if (latestScan) {
        const report =
          latestScan.report_json && typeof latestScan.report_json === 'object'
            ? latestScan.report_json
            : {};
        const previousFindings = Array.isArray(report.findings) ? report.findings : [];
        const mergedReport = {
          ...report,
          loadTest,
          findings: [
            ...previousFindings.filter((finding) => finding?.module !== 'loadTester'),
            ...findings,
          ],
        };

        await pool.query(
          `UPDATE scan_runs
           SET report_json = $1::jsonb
           WHERE id = $2 AND user_id = $3`,
          [JSON.stringify(mergedReport), latestScan.id, req.user.id]
        );
      }
    }

    await incrementUsage(pool, req.user.id, 'load_tests_used', 1);

    return res.status(200).json({ ok: true, loadTest, findings });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return next(err);
  } finally {
    if (loadLockAcquired) releaseLoadLock();
  }
});

// POST /api/projects/:id/polish-audit
router.post('/:id/polish-audit', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const projectResult = await pool.query(
      `SELECT id, live_url
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );
    const project = projectResult.rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const targetUrl = req.body?.targetUrl || project.live_url;
    if (!targetUrl) {
      return res.status(400).json({ error: 'Add a live deployment URL before running a polish audit.' });
    }

    let validatedTarget;
    try {
      validatedTarget = await validatePublicUrl(targetUrl);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    const polishResult = await runPolishAudit(validatedTarget.url);
    const copyResult = await auditPageCopy({
      url: polishResult.url || validatedTarget.url,
      html: polishResult.html,
    });
    const findings = [...polishResult.findings, ...copyResult.findings];
    const uiPolish = {
      metrics: {
        ttfbMs: polishResult.ttfbMs,
        htmlBytes: polishResult.htmlBytes,
        ...(polishResult.performanceScore !== undefined
          ? { performanceScore: polishResult.performanceScore }
          : {}),
        ...(polishResult.lcpMs !== undefined ? { lcpMs: polishResult.lcpMs } : {}),
        ...(polishResult.cls !== undefined ? { cls: polishResult.cls } : {}),
      },
      checks: polishResult.checks,
      brokenLinks: polishResult.brokenLinks,
      heavyImages: polishResult.heavyImages,
      copyScore: copyResult.copyScore,
      rewrites: copyResult.rewrites,
      ranAt: new Date().toISOString(),
    };

    const tableCheck = await pool.query(`SELECT to_regclass('scan_runs') AS table_name`);
    if (tableCheck.rows[0]?.table_name) {
      const latestScanResult = await pool.query(
        `SELECT id, report_json
         FROM scan_runs
         WHERE user_id = $1 AND project_id = $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user.id, project.id]
      );
      const latestScan = latestScanResult.rows[0];

      if (latestScan) {
        const report =
          latestScan.report_json && typeof latestScan.report_json === 'object'
            ? latestScan.report_json
            : {};
        const previousFindings = Array.isArray(report.findings) ? report.findings : [];
        const mergedReport = {
          ...report,
          uiPolish,
          findings: [
            ...previousFindings.filter((finding) => finding?.module !== 'uiPolish'),
            ...findings,
          ],
        };

        await pool.query(
          `UPDATE scan_runs
           SET report_json = $1::jsonb
           WHERE id = $2 AND user_id = $3`,
          [JSON.stringify(mergedReport), latestScan.id, req.user.id]
        );
      }
    }

    return res.status(200).json({ ok: true, uiPolish, findings });
  } catch (err) {
    return next(err);
  }
});

// Shared handler for PATCH /api/projects/:id and PUT /api/projects/:id
async function handleUpdateProjectRoute(req, res, next) {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  const parsed = updateProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    await ensureProjectColumns();
    const existingRes = await pool.query(
      `SELECT id, name, repo_url, live_url, workspace_group, is_verified, verified_at
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const nextName = parsed.data.name ?? existing.name;
    const nextRepoUrl = parsed.data.repo_url !== undefined ? parsed.data.repo_url : existing.repo_url;
    const nextLiveUrl = parsed.data.live_url !== undefined ? parsed.data.live_url : existing.live_url;
    const hasWorkspaceGroupUpdate =
      parsed.data.workspaceGroup !== undefined || parsed.data.workspace_group !== undefined;
    const nextWorkspaceGroup = hasWorkspaceGroupUpdate
      ? normalizeWorkspaceGroup(parsed.data.workspaceGroup ?? parsed.data.workspace_group)
      : existing.workspace_group;

    // Reset ownership verification if live_url changed
    const liveUrlChanged =
      parsed.data.live_url !== undefined && parsed.data.live_url !== existing.live_url;
    const nextIsVerified = liveUrlChanged ? false : existing.is_verified;
    const nextVerifiedAt = liveUrlChanged ? null : existing.verified_at;

    const { rows } = await pool.query(
      `UPDATE projects
       SET name = $1,
           repo_url = $2,
           live_url = $3,
           workspace_group = $4,
           is_verified = $5,
           verified_at = $6
       WHERE id = $7 AND user_id = $8
       RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
                 verification_token, is_verified, verified_at, created_at,
                 monitor_frequency, monitor_last_run_at, monitor_next_run_at,
                 monitor_last_status, monitor_last_score, monitor_alert_email`,
      [
        nextName,
        nextRepoUrl,
        nextLiveUrl,
        nextWorkspaceGroup,
        nextIsVerified,
        nextVerifiedAt,
        idCheck.data,
        req.user.id,
      ]
    );

    return res.status(200).json({
      project: formatProjectResponse(rows[0]),
    });
  } catch (err) {
    return next(err);
  }
}

router.patch('/:id', ssrfGuard, handleUpdateProjectRoute);
router.put('/:id', ssrfGuard, handleUpdateProjectRoute);

// PATCH /api/projects/:id/webhook
router.patch('/:id/webhook', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const projectId = idCheck.data;
    const userId = req.user.id;
    const requestedUrl = req.body?.webhook_url;
    if (
      requestedUrl !== undefined &&
      requestedUrl !== null &&
      typeof requestedUrl !== 'string'
    ) {
      return res.status(400).json({ error: 'webhook_url must be a string or blank.' });
    }
    const rawUrl = typeof requestedUrl === 'string' ? requestedUrl.trim() : '';

    const existing = await pool.query(
      'SELECT id FROM projects WHERE id = $1 AND user_id = $2',
      [projectId, userId]
    );
    if (existing.rowCount === 0) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    if (!rawUrl) {
      const cleared = await pool.query(
        `UPDATE projects
         SET alert_webhook_url = NULL
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
                   verification_token, is_verified, verified_at, created_at,
                   monitor_frequency, monitor_last_run_at, monitor_next_run_at,
                   monitor_last_status, monitor_last_score, monitor_alert_email`,
        [projectId, userId]
      );
      if (!cleared.rows[0]) {
        return res.status(404).json({ error: 'Project not found.' });
      }
      return res.json({ project: formatProjectResponse(cleared.rows[0]) });
    }

    const validation = await validateWebhookUrl(rawUrl);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    const updated = await pool.query(
      `UPDATE projects
       SET alert_webhook_url = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
                 verification_token, is_verified, verified_at, created_at,
                 monitor_frequency, monitor_last_run_at, monitor_next_run_at,
                 monitor_last_status, monitor_last_score, monitor_alert_email`,
      [validation.url, projectId, userId]
    );
    if (!updated.rows[0]) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    return res.json({ project: formatProjectResponse(updated.rows[0]) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/projects/:id/webhook/test
router.post('/:id/webhook/test', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const projectResult = await pool.query(
      'SELECT id, name, alert_webhook_url FROM projects WHERE id = $1 AND user_id = $2',
      [idCheck.data, req.user.id]
    );
    const project = projectResult.rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    const candidateUrl =
      typeof req.body?.webhook_url === 'string' && req.body.webhook_url.trim()
        ? req.body.webhook_url.trim()
        : project.alert_webhook_url;

    if (!candidateUrl) {
      return res.status(400).json({
        error: 'Enter or save an HTTPS Discord/Slack webhook URL first.',
      });
    }

    const delivery = await sendReleaseGateWebhook(candidateUrl, {
      projectName: project.name,
      overallScore: 88,
      verdict: 'ready',
      criticalCount: 0,
      highCount: 0,
      reason: 'Test alert triggered from ShipCheck V3 workspace',
      isTest: true,
    });

    if (!delivery.sent) {
      return res.status(400).json({
        error: delivery.error || 'Webhook test delivery failed.',
      });
    }

    return res.json({
      delivered: true,
      provider: delivery.provider || 'generic',
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/projects/:id
router.delete('/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    const { rowCount } = await pool.query(
      `DELETE FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (rowCount === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }

    return res.status(200).json({ message: 'Project deleted successfully' });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/projects/:id/monitor
router.patch('/:id/monitor', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    await ensureProjectColumns();
    const projectRes = await pool.query(
      `SELECT id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
              verification_token, is_verified, verified_at, created_at,
              monitor_frequency, monitor_last_run_at, monitor_next_run_at,
              monitor_last_status, monitor_last_score, monitor_alert_email
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    const project = projectRes.rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    const requestedFrequency = String(
      req.body?.frequency ?? project.monitor_frequency ?? 'off'
    )
      .trim()
      .toLowerCase();

    // Allow disabling monitoring ('off') on downgraded Free plans; require Pro to enable schedules
    if (requestedFrequency !== 'off') {
      let planAllowed = false;
      await requirePlan('pro', 'drift_monitoring')(req, res, (err) => {
        if (err) throw err;
        planAllowed = true;
      });
      if (!planAllowed) return undefined;
    }

    const validation = validateMonitorConfigInput({
      project,
      frequency: requestedFrequency,
      alertEmail: req.body?.alertEmail ?? project.monitor_alert_email ?? true,
    });
    if (!validation.valid) {
      return res.status(validation.statusCode).json({ error: validation.error });
    }

    const { rows } = await pool.query(
      `UPDATE projects
       SET monitor_frequency = $1,
           monitor_alert_email = $2,
           monitor_next_run_at = $3
       WHERE id = $4 AND user_id = $5
       RETURNING id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
                 verification_token, is_verified, verified_at, created_at,
                 monitor_frequency, monitor_last_run_at, monitor_next_run_at,
                 monitor_last_status, monitor_last_score, monitor_alert_email`,
      [
        validation.frequency,
        validation.alertEmail,
        validation.nextRunAt ? validation.nextRunAt.toISOString() : null,
        project.id,
        req.user.id,
      ]
    );

    return res.status(200).json({
      project: formatProjectResponse(rows[0]),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/projects/:id/monitor/run
router.post(
  '/:id/monitor/run',
  requirePlan('pro', 'drift_monitoring'),
  driftMonitorRunLimiter,
  async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid project ID' });
  }

  try {
    await ensureProjectColumns();
    const projectRes = await pool.query(
      `SELECT id, user_id, name, repo_url, live_url, workspace_group, alert_webhook_url,
              verification_token, is_verified, verified_at, created_at,
              monitor_frequency, monitor_last_run_at, monitor_next_run_at,
              monitor_last_status, monitor_last_score, monitor_alert_email
       FROM projects
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    const project = projectRes.rows[0];
    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }

    if (!String(project.live_url || '').trim()) {
      return res.status(400).json({
        error: 'Add a Live Deployment URL to this project before running a drift check.',
      });
    }

    const result = await runProjectDriftCheck(pool, project);
    return res.status(200).json({
      ok: true,
      status: result.status,
      score: result.score,
      previousScore: result.previousScore,
      driftDetected: result.driftDetected,
      reasons: result.reasons,
      newFindingsCount: result.newFindingsCount,
      nextRunAt: result.nextRunAt,
      project: formatProjectResponse(result.project),
      scan: result.scan,
    });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    return next(err);
  }
});

export default router;
