import jwt from 'jsonwebtoken';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { logAbuseEvent } from '../modules/billing/planService.js';

export function getClientIpKey(req) {
  const rawIp = String(req?.ip || '').trim();
  if (!rawIp) return 'ip:unknown';
  return `ip:${ipKeyGenerator(rawIp, 56)}`;
}

/**
 * Resolves a rate-limit bucket key: uses authenticated `req.user.id` when available,
 * safely peeks verified JWT `sub` for middleware mounted before `authenticate`,
 * and falls back to `ipKeyGenerator(req.ip, 56)` for unauthenticated callers.
 */
export function resolveAuthenticatedRateLimitKey(req) {
  if (req?.user?.id) {
    return `user:${req.user.id}`;
  }

  const authHeader = String(req?.headers?.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token && !token.startsWith('sc_live_') && process.env.JWT_SECRET) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (decoded?.sub) {
          return `user:${decoded.sub}`;
        }
      } catch {
        // Ignore invalid/expired tokens and fall back to IP bucket
      }
    }
  }

  return getClientIpKey(req);
}

function createRateLimitHandler(category, messageBody) {
  return (req, res) => {
    void logAbuseEvent(null, {
      userId: req.user?.id || null,
      ip: req.ip || null,
      category,
      target: req.originalUrl || req.path || null,
      detail: messageBody?.error || 'Rate limit exceeded',
    });
    return res.status(429).json(messageBody);
  };
}

// 1. Strict per-IP brute-force protection for unauthenticated auth/reset endpoints
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: getClientIpKey,
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('auth_rate_limit_429', {
    error: 'Too many authentication attempts. Please try again in 15 minutes.',
  }),
});

// 2. Per-user scan & blueprint quota limiter (protects Gemini free tier & Render CPU)
export const scanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: resolveAuthenticatedRateLimitKey,
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('scan_rate_limit_429', {
    error: 'Hourly scan/generation limit reached (12/hour). Please try again later.',
  }),
});

// 3. Baseline API protection (user-keyed when authenticated; dedicated routes handle /admin & /github)
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 400,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => {
    const url = req.originalUrl || req.path || '';
    return url.startsWith('/api/admin') || url.startsWith('/api/github');
  },
  keyGenerator: resolveAuthenticatedRateLimitKey,
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('api_rate_limit_429', {
    error: 'Too many requests. Please slow down.',
  }),
});

// 4. Dedicated generous user-keyed limiter for Admin Console telemetry/operations
export const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: resolveAuthenticatedRateLimitKey,
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('admin_rate_limit_429', {
    error: 'Too many admin requests. Please wait a moment before retrying.',
  }),
});

// 5. Dedicated user-keyed limiter for GitHub OAuth status & repo list probes
export const githubLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 240,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: resolveAuthenticatedRateLimitKey,
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('github_rate_limit_429', {
    error: 'Too many GitHub API requests. Please wait a moment before retrying.',
  }),
});

/**
 * Sliding-window rate limiter factory for resource-intensive endpoints like load testing.
 */
export function createSlidingWindowLimiter({
  maxRequests = 5,
  windowMs = 15 * 60 * 1000,
  message = 'Load test rate limit reached. Please wait before running another stress test.',
  nowFn = () => Date.now(),
} = {}) {
  const hitsByKey = new Map();

  function middleware(req, res, next) {
    const now = nowFn();
    const cutoff = now - windowMs;
    const key = req.user?.id ? `user:${req.user.id}` : getClientIpKey(req);

    const existing = hitsByKey.get(key) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldestTs = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      hitsByKey.set(key, recent);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      void logAbuseEvent(null, {
        userId: req.user?.id || null,
        ip: req.ip || null,
        category: 'rate_limit_429',
        target: req.originalUrl || req.path || null,
        detail: message,
      });
      return res.status(429).json({ error: message });
    }

    recent.push(now);
    hitsByKey.set(key, recent);

    if (hitsByKey.size > 1000) {
      for (const [entryKey, timestamps] of hitsByKey.entries()) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          hitsByKey.delete(entryKey);
        }
      }
    }

    return next();
  }

  middleware.reset = () => hitsByKey.clear();
  return middleware;
}

export const loadTestLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
});
