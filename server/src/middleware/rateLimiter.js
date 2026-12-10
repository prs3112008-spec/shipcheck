import rateLimit from 'express-rate-limit';

// 1. Strict brute-force protection for login & registration
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Too many authentication attempts. Please try again in 15 minutes.',
  },
});

// 2. Per-user scan & blueprint quota limiter (protects Gemini free tier & Render CPU)
export const scanLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`),
  validate: { keyGeneratorIpFallback: false },
  message: {
    error: 'Hourly scan/generation limit reached (12/hour). Please try again later.',
  },
});

// 3. General baseline API protection
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Too many requests. Please slow down.',
  },
});
