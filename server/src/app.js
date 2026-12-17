import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { apiLimiter } from './middleware/rateLimiter.js';
import authRoutes from './routes/auth.routes.js';
import projectRoutes from './routes/project.routes.js';
import blueprintRoutes from './routes/blueprint.routes.js';
import scanRoutes from './routes/scan.routes.js';
import publicRoutes from './routes/public.routes.js';
import apiKeysRoutes from './routes/apiKeys.routes.js';
import githubRoutes from './routes/github.routes.js';
import fixPrRoutes from './routes/fixPr.routes.js';
import billingRoutes, { handleRazorpayWebhook } from './routes/billing.routes.js';
import adminRoutes from './routes/admin.routes.js';
import accountRoutes from './routes/account.routes.js';
import pool from './config/db.js';
import { registerTrustEndpoints, SECURITY_TXT_CONTENT } from './modules/public/trustEndpoints.js';
import { startDriftMonitorScheduler } from './modules/monitoring/driftMonitor.js';
import {
  ensureBillingAndAdminTables,
  setAbuseLoggerPool,
} from './modules/billing/planService.js';
import { ensureFixPrTables } from './modules/githubFixPr/githubPrClient.js';

const app = express();

// Trust Render's reverse proxy X-Forwarded-For headers for accurate rate limiting
app.set('trust proxy', 1);

// Security headers
app.use(helmet());

// Strict CORS configuration
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim());
allowedOrigins.push('http://localhost:5173');

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
  })
);

export { SECURITY_TXT_CONTENT };

registerTrustEndpoints(app);
setAbuseLoggerPool(pool);

if (!process.argv.some((arg) => /\.test\.js$/i.test(arg)) && process.env.DISABLE_DRIFT_SCHEDULER !== 'true') {
  ensureBillingAndAdminTables(pool).catch((err) => {
    console.error('Billing/admin table initialization failed:', err.message);
  });
  ensureFixPrTables(pool).catch((err) => {
    console.error('Fix PR table initialization failed:', err.message);
  });
  startDriftMonitorScheduler(pool);
}

// Mount Razorpay raw-body webhook BEFORE express.json() so HMAC signature verification stays exact
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), handleRazorpayWebhook);

app.use(express.json({ limit: '1mb' }));
app.use('/api', apiLimiter);

// V1 Core Routes
app.use('/api/auth', authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/blueprints', blueprintRoutes);
app.use('/api/scans', scanRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/keys', apiKeysRoutes);
app.use('/api/github/fix-pr', fixPrRoutes);
app.use('/api/github', githubRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/account', accountRoutes);
app.post('/api/ci/audit', (req, res, next) => {
  req.url = '/run';
  return scanRoutes(req, res, next);
});

// 404 Handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Global Error Handler (never leaks stack traces)
app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON payload' });
  }
  if (err.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: 'Origin not allowed by CORS policy' });
  }

  console.error('Unhandled server error:', err);
  return res.status(500).json({ error: 'Internal server error' });
});

export default app;
