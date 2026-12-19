import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { githubLimiter } from '../middleware/rateLimiter.js';
import { buildPrAuditCommentMarkdown } from '../modules/github/prCommentBot.js';
import {
  buildGithubAuthorizeUrl,
  buildGithubRedirectUri,
  createGithubConnectProGuard,
  decryptGithubToken,
  encryptGithubToken,
  ensureGithubUserColumns,
  getFrontendRedirectBase,
  getGithubOAuthConfig,
  mapGithubReposResponse,
  signGithubOAuthState,
  verifyGithubOAuthState,
} from '../modules/github/githubOAuth.js';

const router = Router();
const requireProForGithubConnect = createGithubConnectProGuard({ dbPool: pool });

// GET /api/github/status
router.get('/status', authenticate, githubLimiter, async (req, res, next) => {
  try {
    await ensureGithubUserColumns(pool);
    const { configured } = getGithubOAuthConfig();

    const { rows } = await pool.query(
      `SELECT github_username, github_avatar_url
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    const row = rows[0] || {};
    return res.status(200).json({
      configured,
      connected: Boolean(row.github_username),
      username: row.github_username || null,
      avatarUrl: row.github_avatar_url || null,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/github/connect
router.get('/connect', authenticate, githubLimiter, requireProForGithubConnect, async (req, res, next) => {
  try {
    const { configured, clientId } = getGithubOAuthConfig();
    if (!configured) {
      return res.status(503).json({
        error:
          'GitHub OAuth is not configured on the server yet (missing GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET).',
      });
    }

    await ensureGithubUserColumns(pool);
    const state = signGithubOAuthState(req.user.id);
    const redirectUri = buildGithubRedirectUri(req);
    const url = buildGithubAuthorizeUrl({ clientId, redirectUri, state });

    return res.status(200).json({ url });
  } catch (err) {
    return next(err);
  }
});

// GET /api/github/callback (unauthenticated browser redirect from GitHub)
router.get('/callback', async (req, res) => {
  const frontendBase = getFrontendRedirectBase();
  const errorRedirect = `${frontendBase}/audit?github=error`;
  const successRedirect = `${frontendBase}/audit?github=connected`;

  try {
    if (req.query?.error) {
      return res.redirect(302, errorRedirect);
    }

    const code = typeof req.query?.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query?.state === 'string' ? req.query.state.trim() : '';
    if (!code || !state) {
      return res.redirect(302, errorRedirect);
    }

    const { userId } = verifyGithubOAuthState(state);
    const { configured, clientId, clientSecret } = getGithubOAuthConfig();
    if (!configured) {
      return res.redirect(302, errorRedirect);
    }

    const redirectUri = buildGithubRedirectUri(req);
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!tokenRes.ok) {
      return res.redirect(302, errorRedirect);
    }

    const tokenData = await tokenRes.json().catch(() => ({}));
    const accessToken =
      typeof tokenData?.access_token === 'string' ? tokenData.access_token.trim() : '';
    if (!accessToken) {
      return res.redirect(302, errorRedirect);
    }

    const userRes = await fetch('https://api.github.com/user', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ShipCheck-OAuth/5.1',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!userRes.ok) {
      return res.redirect(302, errorRedirect);
    }

    const ghUser = await userRes.json().catch(() => null);
    if (!ghUser?.login) {
      return res.redirect(302, errorRedirect);
    }

    const encryptedToken = encryptGithubToken(accessToken);
    await ensureGithubUserColumns(pool);

    const { rowCount } = await pool.query(
      `UPDATE users
       SET github_id = $1,
           github_username = $2,
           github_avatar_url = $3,
           github_token_enc = $4,
           github_connected_at = NOW()
       WHERE id = $5`,
      [
        ghUser.id ? String(ghUser.id) : null,
        String(ghUser.login),
        ghUser.avatar_url ? String(ghUser.avatar_url) : null,
        encryptedToken,
        userId,
      ]
    );

    if (rowCount === 0) {
      return res.redirect(302, errorRedirect);
    }

    return res.redirect(302, successRedirect);
  } catch (err) {
    console.error('GitHub OAuth callback failed:', err.message);
    return res.redirect(302, errorRedirect);
  }
});

// GET /api/github/repos
router.get('/repos', authenticate, githubLimiter, async (req, res, next) => {
  try {
    await ensureGithubUserColumns(pool);

    const { rows } = await pool.query(
      `SELECT github_token_enc
       FROM users
       WHERE id = $1`,
      [req.user.id]
    );

    const encryptedToken = rows[0]?.github_token_enc;
    if (!encryptedToken) {
      return res.status(401).json({ error: 'GitHub account is not connected.' });
    }

    let accessToken = null;
    try {
      accessToken = decryptGithubToken(encryptedToken);
    } catch {
      accessToken = null;
    }

    if (!accessToken) {
      return res.status(401).json({ error: 'Stored GitHub credentials could not be verified.' });
    }

    const reposRes = await fetch(
      'https://api.github.com/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member',
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'ShipCheck-OAuth/5.1',
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (reposRes.status === 401 || reposRes.status === 403) {
      return res.status(401).json({
        error: 'GitHub authorization expired or was revoked. Reconnect GitHub to refresh access.',
      });
    }

    if (!reposRes.ok) {
      return res.status(502).json({
        error: `Failed to fetch repositories from GitHub (HTTP ${reposRes.status}).`,
      });
    }

    const rawRepos = await reposRes.json().catch(() => []);
    return res.status(200).json({
      repos: mapGithubReposResponse(rawRepos),
    });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/github/disconnect
router.delete('/disconnect', authenticate, githubLimiter, async (req, res, next) => {
  try {
    await ensureGithubUserColumns(pool);

    await pool.query(
      `UPDATE users
       SET github_id = NULL,
           github_username = NULL,
           github_avatar_url = NULL,
           github_token_enc = NULL,
           github_connected_at = NULL
       WHERE id = $1`,
      [req.user.id]
    );

    return res.status(200).json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

const prPreviewUuidSchema = z.string().uuid('Invalid UUID format');

// POST /api/github/pr-preview
router.post('/pr-preview', authenticate, githubLimiter, async (req, res, next) => {
  const rawScanId = typeof req.body?.scanId === 'string' ? req.body.scanId.trim() : '';
  const rawProjectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
  const rawMinScore = req.body?.minScore;
  const threshold =
    rawMinScore !== undefined && rawMinScore !== null && Number.isFinite(Number(rawMinScore))
      ? Math.max(0, Math.min(100, Math.round(Number(rawMinScore))))
      : 80;

  if (rawScanId && !prPreviewUuidSchema.safeParse(rawScanId).success) {
    return res.status(400).json({ error: 'Invalid scanId UUID.' });
  }
  if (rawProjectId && !prPreviewUuidSchema.safeParse(rawProjectId).success) {
    return res.status(400).json({ error: 'Invalid projectId UUID.' });
  }

  try {
    let row = null;
    if (rawScanId) {
      const { rows } = await pool.query(
        `SELECT project_name, overall_score, code_score, live_score, verdict,
                public_slug, is_public, report_json
         FROM scan_runs
         WHERE id = $1 AND user_id = $2
         LIMIT 1`,
        [rawScanId, req.user.id]
      );
      row = rows[0] || null;
    } else if (rawProjectId) {
      const { rows } = await pool.query(
        `SELECT project_name, overall_score, code_score, live_score, verdict,
                public_slug, is_public, report_json
         FROM scan_runs
         WHERE project_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 1`,
        [rawProjectId, req.user.id]
      );
      row = rows[0] || null;
    } else {
      const { rows } = await pool.query(
        `SELECT project_name, overall_score, code_score, live_score, verdict,
                public_slug, is_public, report_json
         FROM scan_runs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [req.user.id]
      );
      row = rows[0] || null;
    }

    if (!row) {
      const sampleMarkdown = buildPrAuditCommentMarkdown({
        projectName: String(req.body?.projectName || 'Acme Web App'),
        score: 86,
        delta: 4,
        threshold,
        passed: 86 >= threshold,
        codeScore: 90,
        liveScore: 82,
        counts: { critical: 0, high: 1, medium: 1, low: 0, info: 0 },
        diffSummary: {
          summary: { fixed_count: 2, new_count: 1, unchanged_count: 1 },
        },
        findings: [
          {
            module: 'edgeAndHeaders',
            severity: 'high',
            title: 'Missing Content-Security-Policy header',
            target_location: 'https://app.example.com',
            remediation_hint: 'Configure CSP and HSTS response headers in vercel.json.',
          },
          {
            module: 'uxResilience',
            severity: 'medium',
            title: 'External target="_blank" link missing rel="noopener noreferrer"',
            target_location: 'src/components/ExternalLink.jsx',
            remediation_hint: 'Add rel="noopener noreferrer" to target="_blank" anchors.',
          },
        ],
      });

      return res.status(200).json({ markdown: sampleMarkdown, fromScan: false });
    }

    const report = row.report_json || {};
    const frontendBase = getFrontendRedirectBase();
    const reportUrl =
      row.is_public && row.public_slug ? `${frontendBase}/report/${row.public_slug}` : '';
    const score = Number(row.overall_score ?? 0);
    const passed = row.verdict !== 'blocked' && score >= threshold;

    const markdown = buildPrAuditCommentMarkdown({
      projectName: row.project_name || 'Project',
      score,
      delta: typeof report.diff?.score_delta === 'number' ? report.diff.score_delta : null,
      threshold,
      passed,
      findings: Array.isArray(report.findings) ? report.findings : [],
      diffSummary: report.diff || null,
      reportUrl,
      codeScore: row.code_score,
      liveScore: row.live_score,
      counts: report.counts || null,
    });

    return res.status(200).json({ markdown, fromScan: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
