import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import {
  contactLimiter,
  createContactHandler,
} from '../modules/notifications/emailNotifier.js';

const router = Router();

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]{10,32}$/, 'Invalid public report slug');

let publicColumnsEnsured = false;
async function ensurePublicScanColumns() {
  if (publicColumnsEnsured) return;

  await pool.query(`
    ALTER TABLE scan_runs
      ADD COLUMN IF NOT EXISTS public_slug TEXT UNIQUE,
      ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_scan_runs_public_slug
      ON scan_runs (public_slug)
      WHERE is_public = TRUE;
  `);

  publicColumnsEnsured = true;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeFinding(finding) {
  return {
    module: finding.module,
    severity: finding.severity,
    title: finding.title,
    description: finding.description,
    target_location: finding.target_location,
    remediation_hint: finding.remediation_hint,
    status: finding.status,
  };
}

function buildReadinessBadgeSvg({ score, verdict, unavailable = false }) {
  const leftLabel = 'ShipCheck';
  let rightLabel = 'unavailable';
  let rightColor = '#71717a';

  if (!unavailable) {
    const safeScore = Math.max(0, Math.min(100, Number(score ?? 0)));
    if (verdict === 'ready_to_ship') {
      rightLabel = `${safeScore}/100 READY`;
      rightColor = '#10b981';
    } else if (verdict === 'blocked') {
      rightLabel = `${safeScore}/100 BLOCKED`;
      rightColor = '#ef4444';
    } else {
      rightLabel = `${safeScore}/100 NEEDS FIXES`;
      rightColor = '#f59e0b';
    }
  }

  const leftWidth = 76;
  const rightWidth = Math.max(88, rightLabel.length * 7 + 18);
  const totalWidth = leftWidth + rightWidth;
  const leftTextX = Math.round(leftWidth / 2);
  const rightTextX = leftWidth + Math.round(rightWidth / 2);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${escapeXml(leftLabel)}: ${escapeXml(rightLabel)}">
  <title>${escapeXml(leftLabel)}: ${escapeXml(rightLabel)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="${totalWidth}" height="20" rx="3" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="20" fill="#18181b"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${rightColor}"/>
    <rect width="${totalWidth}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text aria-hidden="true" x="${leftTextX}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(leftLabel)}</text>
    <text x="${leftTextX}" y="14" fill="#fff">${escapeXml(leftLabel)}</text>
    <text aria-hidden="true" x="${rightTextX}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(rightLabel)}</text>
    <text x="${rightTextX}" y="14" fill="#fff" font-weight="bold">${escapeXml(rightLabel)}</text>
  </g>
</svg>`;
}

// GET /api/public/report/:slug
router.get('/report/:slug', async (req, res, next) => {
  const parsed = slugSchema.safeParse(req.params.slug);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid report link' });
  }

  try {
    await ensurePublicScanColumns();

    const { rows } = await pool.query(
      `SELECT project_name, target_repo, target_url,
              overall_score, code_score, live_score, verdict,
              public_slug, report_json, created_at
       FROM scan_runs
       WHERE public_slug = $1 AND is_public = TRUE
       LIMIT 1`,
      [parsed.data]
    );

    const row = rows[0];
    if (!row) {
      return res.status(404).json({ error: 'Public report not found or sharing is disabled' });
    }

    const rawReport = row.report_json || {};
    const sanitizedFindings = Array.isArray(rawReport.findings)
      ? rawReport.findings.map(sanitizeFinding)
      : [];
    const sanitizedDiffFindingList = (field) =>
      Array.isArray(rawReport.diff?.[field])
        ? rawReport.diff[field].map(sanitizeFinding)
        : [];

    return res.status(200).json({
      report: {
        public_slug: row.public_slug,
        project_name: row.project_name,
        target_repo: row.target_repo,
        target_url: row.target_url,
        overall_score: row.overall_score,
        code_score: row.code_score,
        live_score: row.live_score,
        verdict: row.verdict,
        counts: rawReport.counts || { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        is_domain_verified: Boolean(rawReport.is_domain_verified),
        diff: rawReport.diff
          ? {
              has_previous: Boolean(rawReport.diff.has_previous),
              previous_score: rawReport.diff.previous_score ?? null,
              current_score: rawReport.diff.current_score ?? null,
              score_delta: rawReport.diff.score_delta ?? null,
              trend: rawReport.diff.trend || 'baseline',
              summary: rawReport.diff.summary || null,
              fixed_findings: sanitizedDiffFindingList('fixed_findings'),
              new_findings: sanitizedDiffFindingList('new_findings'),
              unchanged_findings: sanitizedDiffFindingList('unchanged_findings'),
            }
          : null,
        meta: rawReport.meta || {},
        findings: sanitizedFindings,
        created_at: row.created_at,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/public/badge/:slug (supports both /badge/abc1234567 and /badge/abc1234567.svg)
router.get('/badge/:slug', async (req, res, next) => {
  const rawSlug = String(req.params.slug || '').replace(/\.svg$/i, '');
  const parsed = slugSchema.safeParse(rawSlug);

  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (!parsed.success) {
    return res.status(404).send(buildReadinessBadgeSvg({ unavailable: true }));
  }

  try {
    await ensurePublicScanColumns();

    const { rows } = await pool.query(
      `SELECT overall_score, verdict
       FROM scan_runs
       WHERE public_slug = $1 AND is_public = TRUE
       LIMIT 1`,
      [parsed.data]
    );

    const row = rows[0];
    if (!row) {
      return res.status(404).send(buildReadinessBadgeSvg({ unavailable: true }));
    }

    return res.status(200).send(
      buildReadinessBadgeSvg({
        score: row.overall_score,
        verdict: row.verdict,
      })
    );
  } catch (err) {
    return next(err);
  }
});

// POST /api/public/contact (unauthenticated, IP rate-limited 5 / 15 min)
router.post('/contact', contactLimiter, createContactHandler());

export default router;
