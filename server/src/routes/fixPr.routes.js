import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { createSlidingWindowLimiter } from '../middleware/rateLimiter.js';
import { verifyUserQuota } from '../middleware/planGuard.js';
import {
  ensureBillingAndAdminTables,
  getEffectivePlan,
  incrementUsage,
} from '../modules/billing/planService.js';
import { getUserGithubAccessToken } from '../modules/github/githubOAuth.js';
import { parseGithubOwnerRepo } from '../modules/github/prCommentBot.js';
import {
  ALLOWED_FIX_FILES,
  buildFixBundle,
  scanContentForSecrets,
} from '../modules/githubFixPr/fixBuilder.js';
import {
  buildFixBranchName,
  ensureFixPrTables,
  inspectTargetRepo,
  openAtomicFixPr,
} from '../modules/githubFixPr/githubPrClient.js';

const router = Router();

const fixPrLimiter = createSlidingWindowLimiter({
  maxRequests: 15,
  windowMs: 15 * 60 * 1000,
  message: 'Too many Fix PR requests. Please wait a few minutes before retrying.',
});

const uuidSchema = z.string().uuid('Invalid UUID format');

const fixPrRequestSchema = z
  .object({
    scanId: uuidSchema,
    repoFullName: z.string().trim().max(200).optional(),
    mode: z.enum(['single', 'consolidated']).default('single'),
    findingId: z.string().trim().max(300).optional(),
    findingIds: z.array(z.string().trim().max(300)).max(50).optional(),
    configKeys: z.array(z.string().trim().max(64)).max(10).optional(),
    prTitle: z.string().trim().min(3).max(120).optional(),
  })
  .strict();

router.use(authenticate);

async function prepareFixPrContext({ req, parsedData, enforceQuota = false }) {
  await Promise.all([ensureBillingAndAdminTables(pool), ensureFixPrTables(pool)]);

  const scanRes = await pool.query(
    `SELECT id, user_id, project_id, project_name, target_repo, target_url, report_json
     FROM scan_runs
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [parsedData.scanId, req.user.id]
  );

  const scan = scanRes.rows[0];
  if (!scan) {
    const err = new Error('Scan report not found.');
    err.statusCode = 404;
    throw err;
  }

  const parsedRepo = parseGithubOwnerRepo(parsedData.repoFullName || scan.target_repo || '');
  if (!parsedRepo) {
    const err = new Error(
      'Select or connect a GitHub repository (owner/repo) to preview or open a Fix PR.'
    );
    err.statusCode = 400;
    err.code = 'MISSING_GITHUB_REPO';
    throw err;
  }
  const ownerRepo = `${parsedRepo.owner}/${parsedRepo.repo}`;

  const userRes = await pool.query(
    `SELECT id, email, role, plan, plan_status, plan_expires_at, hide_promo_attribution
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [req.user.id]
  );
  const user = userRes.rows[0];
  const effectivePlan = getEffectivePlan(user);

  if (parsedData.mode === 'consolidated' && effectivePlan !== 'pro') {
    const err = new Error(
      'Upgrade to ShipCheck Pro to use Consolidated GitHub Fix PRs.'
    );
    err.statusCode = 402;
    err.code = 'UPGRADE_REQUIRED';
    err.body = {
      error: 'Upgrade to ShipCheck Pro to use Consolidated GitHub Fix PRs.',
      code: 'UPGRADE_REQUIRED',
      requiredPlan: 'pro',
      feature: 'consolidated_fix_pr',
    };
    throw err;
  }

  const githubToken = await getUserGithubAccessToken(pool, req.user.id);
  if (!githubToken) {
    const err = new Error(
      'Connect your GitHub account under GitHub Repository Access before creating Fix PRs.'
    );
    err.statusCode = 401;
    err.code = 'GITHUB_NOT_CONNECTED';
    throw err;
  }

  const repoInfo = await inspectTargetRepo(githubToken, ownerRepo, [...ALLOWED_FIX_FILES]);

  if (repoInfo.isPrivate && effectivePlan !== 'pro') {
    const err = new Error(
      'Upgrade to ShipCheck Pro to use Private GitHub Repository Audits.'
    );
    err.statusCode = 402;
    err.code = 'UPGRADE_REQUIRED';
    err.body = {
      error: 'Upgrade to ShipCheck Pro to use Private GitHub Repository Audits.',
      code: 'UPGRADE_REQUIRED',
      requiredPlan: 'pro',
      feature: 'private_repos',
    };
    throw err;
  }

  if (enforceQuota) {
    if (!repoInfo.canPush) {
      const err = new Error(
        'Connected GitHub token needs write (repo) permission on this repository. Reconnect GitHub or choose a writable repo.'
      );
      err.statusCode = 403;
      err.code = 'GITHUB_PERMISSION_DENIED';
      throw err;
    }

    const quotaCheck = await verifyUserQuota({
      pool,
      userId: req.user.id,
      counterField: 'fix_prs_used',
      limitKey: 'fixPrsPerMonth',
      featureName: 'fix_prs',
    });
    if (!quotaCheck.allowed) {
      const err = new Error(quotaCheck.body.error);
      err.statusCode = quotaCheck.statusCode;
      err.body = quotaCheck.body;
      throw err;
    }
  }

  const findings = Array.isArray(scan?.report_json?.findings) ? scan.report_json.findings : [];
  const bundle = buildFixBundle({
    findings,
    mode: parsedData.mode,
    selectedFindingId: parsedData.findingId,
    selectedFindingIds: parsedData.findingIds,
    configKeys: parsedData.configKeys,
    existingFiles: repoInfo.existingFiles,
    repoPaths: repoInfo.repoPaths,
    liveUrl: scan.target_url || '',
    projectName: scan.project_name || 'ShipCheck Project',
    contactEmail: user?.email || '',
    includeFreeAttribution: effectivePlan !== 'pro' || !user?.hide_promo_attribution,
  });

  const branchName = buildFixBranchName({
    mode: parsedData.mode,
    label: bundle.changes[0]?.path || 'security',
  });

  return {
    scan,
    ownerRepo,
    githubToken,
    repoInfo,
    bundle,
    branchName,
  };
}

// POST /api/github/fix-pr/preview
router.post('/preview', fixPrLimiter, async (req, res, next) => {
  const parsed = fixPrRequestSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    const ctx = await prepareFixPrContext({
      req,
      parsedData: parsed.data,
      enforceQuota: false,
    });

    return res.status(200).json({
      repoFullName: ctx.ownerRepo,
      defaultBranch: ctx.repoInfo.defaultBranch,
      isPrivate: ctx.repoInfo.isPrivate,
      canPush: ctx.repoInfo.canPush,
      mode: parsed.data.mode,
      branchPreview: ctx.branchName,
      files: ctx.bundle.changes.map((c) => ({
        path: c.path,
        action: c.action,
        summary: c.summary,
        findingIds: c.findingIds,
        diffPreview: c.diffPreview,
      })),
      skipped: ctx.bundle.skipped,
      coveredFindingIds: ctx.bundle.coveredFindingIds,
      prTitle: parsed.data.prTitle || ctx.bundle.prTitle,
      prBodyMarkdown: ctx.bundle.prBodyMarkdown,
      noChanges: ctx.bundle.changes.length === 0,
    });
  } catch (err) {
    if (err.body) {
      return res.status(err.statusCode || 402).json(err.body);
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return next(err);
  }
});

// POST /api/github/fix-pr
router.post('/', fixPrLimiter, async (req, res, next) => {
  const parsed = fixPrRequestSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  try {
    const ctx = await prepareFixPrContext({
      req,
      parsedData: parsed.data,
      enforceQuota: true,
    });

    if (ctx.bundle.changes.length === 0) {
      return res.status(200).json({
        noChanges: true,
        message: 'All proposed fixes are already applied on the target branch.',
        skipped: ctx.bundle.skipped,
      });
    }

    for (const change of ctx.bundle.changes) {
      const secretCheck = scanContentForSecrets(change.content);
      if (!secretCheck.safe) {
        return res.status(400).json({
          error: `Refused to commit ${change.path}: blocked potential secret (${secretCheck.matches.join(', ')}).`,
          code: 'SECRET_GUARD_BLOCKED',
        });
      }
    }

    const finalTitle = (parsed.data.prTitle || ctx.bundle.prTitle).slice(0, 120);
    const prResult = await openAtomicFixPr({
      token: ctx.githubToken,
      ownerRepo: ctx.ownerRepo,
      defaultBranch: ctx.repoInfo.defaultBranch,
      baseCommitSha: ctx.repoInfo.baseCommitSha,
      baseTreeSha: ctx.repoInfo.baseTreeSha,
      branchName: ctx.branchName,
      commitMessage: finalTitle,
      prTitle: finalTitle,
      prBody: ctx.bundle.prBodyMarkdown,
      changes: ctx.bundle.changes,
    });

    const filesChangedMeta = ctx.bundle.changes.map((c) => ({
      path: c.path,
      action: c.action,
      summary: c.summary,
    }));

    const insertRes = await pool.query(
      `INSERT INTO fix_prs (
         user_id, project_id, scan_id, repo_full_name, mode, branch_name,
         pr_number, pr_url, title, files_changed, finding_ids, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12)
       RETURNING id, project_id, scan_id, repo_full_name, mode, branch_name,
                 pr_number, pr_url, title, files_changed, finding_ids, status, created_at`,
      [
        req.user.id,
        ctx.scan.project_id || null,
        ctx.scan.id,
        ctx.ownerRepo,
        parsed.data.mode,
        prResult.branchName,
        prResult.prNumber,
        prResult.prUrl,
        prResult.title,
        JSON.stringify(filesChangedMeta),
        JSON.stringify(ctx.bundle.coveredFindingIds),
        prResult.status,
      ]
    );

    await incrementUsage(pool, req.user.id, 'fix_prs_used', 1);

    return res.status(201).json({
      pr: insertRes.rows[0],
      skipped: ctx.bundle.skipped,
      coveredFindingIds: ctx.bundle.coveredFindingIds,
    });
  } catch (err) {
    if (err.body) {
      return res.status(err.statusCode || 402).json(err.body);
    }
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    return next(err);
  }
});

// GET /api/github/fix-pr/history?projectId=
router.get('/history', async (req, res, next) => {
  const rawProjectId =
    typeof req.query?.projectId === 'string' ? req.query.projectId.trim() : '';

  if (rawProjectId && !uuidSchema.safeParse(rawProjectId).success) {
    return res.status(400).json({ error: 'Invalid projectId UUID.' });
  }

  try {
    await ensureFixPrTables(pool);

    const { rows } = rawProjectId
      ? await pool.query(
          `SELECT id, project_id, scan_id, repo_full_name, mode, branch_name,
                  pr_number, pr_url, title, files_changed, finding_ids, status, created_at
           FROM fix_prs
           WHERE user_id = $1 AND project_id = $2
           ORDER BY created_at DESC
           LIMIT 25`,
          [req.user.id, rawProjectId]
        )
      : await pool.query(
          `SELECT id, project_id, scan_id, repo_full_name, mode, branch_name,
                  pr_number, pr_url, title, files_changed, finding_ids, status, created_at
           FROM fix_prs
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 25`,
          [req.user.id]
        );

    return res.status(200).json({ history: rows });
  } catch (err) {
    return next(err);
  }
});

export default router;
