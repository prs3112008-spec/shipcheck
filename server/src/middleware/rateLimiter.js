import rateLimit from 'express-rate-limit';
import { logAbuseEvent } from '../modules/billing/planService.js';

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

// 1. Strict brute-force protection for login & registration
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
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
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`),
  validate: { keyGeneratorIpFallback: false },
  handler: createRateLimitHandler('scan_rate_limit_429', {
    error: 'Hourly scan/generation limit reached (12/hour). Please try again later.',
  }),
});

// 3. General baseline API protection
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: createRateLimitHandler('api_rate_limit_429', {
    error: 'Too many requests. Please slow down.',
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
    const key = req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || 'unknown'}`;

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

// 4. Strict sliding-window cap for bounded load tests (5 runs per 15 min per user/IP)
export const loadTestLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Load test rate limit reached. Please wait before running another stress test.',
});
