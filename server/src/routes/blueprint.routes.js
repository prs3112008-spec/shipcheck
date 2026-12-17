import { Router } from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { scanLimiter } from '../middleware/rateLimiter.js';
import { checkQuota } from '../middleware/planGuard.js';
import { incrementUsage } from '../modules/billing/planService.js';
import { generateBlueprintDocs, buildBlueprintZip } from '../modules/blueprintGen/docGenerator.js';

const router = Router();

const uuidParamSchema = z.string().uuid('Invalid blueprint ID format');

const generateBlueprintSchema = z
  .object({
    app_name: z.string().trim().min(2, 'App name must be 2–120 characters').max(120),
    description: z
      .string()
      .trim()
      .min(10, 'Describe your app idea in at least 10 characters')
      .max(2000),
    stack: z.string().trim().max(300).optional().default(''),
    features: z.array(z.string().trim().min(1).max(200)).max(15).optional().default([]),
  })
  .strict();

// All blueprint routes require authentication
router.use(authenticate);

// POST /api/blueprints/generate
router.post(
  '/generate',
  scanLimiter,
  checkQuota('blueprints_used', 'blueprintsPerMonth', 'blueprints'),
  async (req, res, next) => {
  const parsed = generateBlueprintSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
    });
  }

  const { app_name, description, stack, features } = parsed.data;

  try {
    const docs = await generateBlueprintDocs({
      appName: app_name,
      description,
      stack,
      features,
    });

    const promptSummary = description.slice(0, 300);

    const { rows } = await pool.query(
      `INSERT INTO project_blueprints (user_id, app_name, prompt_summary, docs_json)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id, user_id, app_name, prompt_summary, docs_json, created_at`,
      [req.user.id, app_name, promptSummary, JSON.stringify(docs)]
    );

    await incrementUsage(pool, req.user.id, 'blueprints_used', 1);

    return res.status(201).json({
      blueprint: rows[0],
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/blueprints
router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, app_name, prompt_summary, created_at
       FROM project_blueprints
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    return res.status(200).json({ blueprints: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /api/blueprints/:id
router.get('/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid blueprint ID' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT id, user_id, app_name, prompt_summary, docs_json, created_at
       FROM project_blueprints
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Blueprint not found' });
    }

    return res.status(200).json({ blueprint: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// GET /api/blueprints/:id/zip (Downloads the 6-Markdown-file ZIP)
router.get('/:id/zip', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid blueprint ID' });
  }

  try {
    const { rows } = await pool.query(
      `SELECT app_name, docs_json
       FROM project_blueprints
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Blueprint not found' });
    }

    const { filename, buffer } = buildBlueprintZip(rows[0].app_name, rows[0].docs_json);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);

    return res.status(200).send(buffer);
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/blueprints/:id
router.delete('/:id', async (req, res, next) => {
  const idCheck = uuidParamSchema.safeParse(req.params.id);
  if (!idCheck.success) {
    return res.status(400).json({ error: 'Invalid blueprint ID' });
  }

  try {
    const { rowCount } = await pool.query(
      `DELETE FROM project_blueprints
       WHERE id = $1 AND user_id = $2`,
      [idCheck.data, req.user.id]
    );

    if (rowCount === 0) {
      return res.status(404).json({ error: 'Blueprint not found' });
    }

    return res.status(200).json({ message: 'Blueprint deleted successfully' });
  } catch (err) {
    return next(err);
  }
});

export default router;
