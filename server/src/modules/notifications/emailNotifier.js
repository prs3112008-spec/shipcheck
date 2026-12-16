import { z } from 'zod';
import { createSlidingWindowLimiter } from '../../middleware/rateLimiter.js';

const DEFAULT_SUPPORT_EMAIL = 'prs3112008@gmail.com';
const DEFAULT_SENDER_EMAIL = 'noreply@shipcheck.dev';

/**
 * Removes HTML tags from user-submitted strings to prevent markup injection.
 */
export function stripHtmlTags(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const contactPayloadSchema = z.object({
  name: z
    .string()
    .transform((v) => stripHtmlTags(v))
    .refine((v) => v.length >= 1, 'Name is required')
    .refine((v) => v.length <= 100, 'Name must be 100 characters or fewer'),
  email: z.string().trim().email('A valid email address is required').max(255).toLowerCase(),
  topic: z
    .string()
    .optional()
    .default('General Support')
    .transform((v) => stripHtmlTags(v) || 'General Support')
    .refine((v) => v.length <= 100, 'Topic must be 100 characters or fewer'),
  message: z
    .string()
    .transform((v) => stripHtmlTags(v))
    .refine((v) => v.length >= 10, 'Message must be at least 10 characters')
    .refine((v) => v.length <= 3000, 'Message must be 3,000 characters or fewer'),
});

/**
 * Validates and sanitizes an incoming public /contact submission.
 */
export function validateContactSubmission(body) {
  const safeBody = body && typeof body === 'object' ? body : {};
  const normalizedInput = {
    name: typeof safeBody.name === 'string' ? safeBody.name : '',
    email: typeof safeBody.email === 'string' ? safeBody.email : '',
    topic: typeof safeBody.topic === 'string' ? safeBody.topic : 'General Support',
    message: typeof safeBody.message === 'string' ? safeBody.message : '',
  };

  const parsed = contactPayloadSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return {
      valid: false,
      error: parsed.error.issues[0]?.message || 'Invalid contact submission.',
      details: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  return {
    valid: true,
    data: parsed.data,
  };
}

/**
 * Sends a transactional email via Brevo HTTPS SMTP relay API.
 */
export async function sendBrevoEmail(
  { toEmail, subject, htmlContent, textContent, replyTo, senderName = 'ShipCheck' },
  fetchImpl = fetch
) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error(
      'Email delivery service is not configured yet. Please use Open GitHub Issue or direct email.'
    );
    err.statusCode = 503;
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }

  const senderEmail = String(process.env.MAIL_FROM_EMAIL || DEFAULT_SENDER_EMAIL).trim();
  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: toEmail }],
    subject,
    htmlContent,
    textContent,
  };

  if (replyTo) {
    payload.replyTo = { email: replyTo };
  }

  const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const err = new Error(`Brevo email API failed (${response.status}): ${bodyText.slice(0, 200)}`);
    err.statusCode = 502;
    throw err;
  }

  return true;
}

/**
 * Sends a password reset email when BREVO_API_KEY is configured.
 */
export async function sendPasswordResetEmail({ toEmail, resetUrl }) {
  if (!String(process.env.BREVO_API_KEY || '').trim()) {
    return false;
  }

  return sendBrevoEmail({
    toEmail,
    subject: 'Reset your ShipCheck password',
    htmlContent: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #18181b;">
        <h2 style="margin-bottom: 12px;">Reset your ShipCheck password</h2>
        <p>We received a request to reset your ShipCheck password. Click the button below to choose a new password (this link expires in 15 minutes):</p>
        <p style="margin: 20px 0;">
          <a href="${escapeHtml(resetUrl)}" style="display: inline-block; background: #10b981; color: #09090b; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">
            Reset Password
          </a>
        </p>
        <p style="font-size: 13px; color: #52525b;">Or copy and paste this URL into your browser:<br />${escapeHtml(resetUrl)}</p>
        <p style="font-size: 12px; color: #71717a;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>
    `,
    textContent: `Reset your ShipCheck password\n\nOpen this link within 15 minutes to set a new password:\n${resetUrl}\n\nIf you did not request a password reset, you can safely ignore this email.`,
  });
}

/**
 * Formats and delivers a /contact inquiry to the ShipCheck maintainer via Brevo.
 */
export async function sendContactEmail(
  { name, email, topic, message },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const supportEmail = String(process.env.SUPPORT_EMAIL || DEFAULT_SUPPORT_EMAIL).trim();
  const safeName = stripHtmlTags(name);
  const safeTopic = stripHtmlTags(topic) || 'General Support';
  const safeMessage = stripHtmlTags(message);

  await sendEmailFn({
    toEmail: supportEmail,
    replyTo: email,
    senderName: 'ShipCheck Contact',
    subject: `[ShipCheck · ${safeTopic}] Message from ${safeName}`,
    htmlContent: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #18181b;">
        <h2 style="margin-bottom: 12px;">New ShipCheck Contact Submission</h2>
        <p style="margin: 4px 0;"><strong>Name:</strong> ${escapeHtml(safeName)}</p>
        <p style="margin: 4px 0;"><strong>Reply Email:</strong> ${escapeHtml(email)}</p>
        <p style="margin: 4px 0;"><strong>Topic:</strong> ${escapeHtml(safeTopic)}</p>
        <hr style="margin: 16px 0; border: 0; border-top: 1px solid #e4e4e7;" />
        <p style="white-space: pre-wrap;">${escapeHtml(safeMessage)}</p>
      </div>
    `,
    textContent: `New ShipCheck Contact Submission\n\nName: ${safeName}\nReply Email: ${email}\nTopic: ${safeTopic}\n\n${safeMessage}`,
  });

  return {
    ok: true,
    delivered: true,
    supportEmail,
    message: 'Message sent to the ShipCheck maintainer.',
  };
}

/**
 * Sends a scheduled post-launch drift alert email when readiness regresses or new issues appear.
 */
export async function sendDriftAlertEmail(
  {
    toEmail,
    projectName = 'Project',
    liveUrl = '',
    previousScore = null,
    currentScore = 0,
    newFindingsCount = 0,
    reasons = [],
    dashboardUrl = '',
  },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const cleanRecipient = String(toEmail || '').trim();
  if (!cleanRecipient || !String(process.env.BREVO_API_KEY || '').trim()) {
    return { sent: false, reason: 'Email recipient or BREVO_API_KEY missing.' };
  }

  const safeProjectName = stripHtmlTags(projectName) || 'Project';
  const safeUrl = stripHtmlTags(liveUrl);
  const safeReasons = Array.isArray(reasons) ? reasons.map((r) => stripHtmlTags(r)).filter(Boolean) : [];
  const scoreSummary =
    typeof previousScore === 'number'
      ? `${previousScore}/100 -> ${currentScore}/100`
      : `${currentScore}/100`;

  const reasonsHtml = safeReasons.length
    ? `<ul>${safeReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
    : '<p>Drift threshold triggered during scheduled live audit.</p>';

  const reasonsText = safeReasons.length
    ? safeReasons.map((r) => `- ${r}`).join('\n')
    : '- Drift threshold triggered during scheduled live audit.';

  const targetDashboard =
    dashboardUrl ||
    String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '') + '/audit';

  await sendEmailFn({
    toEmail: cleanRecipient,
    senderName: 'ShipCheck Drift Monitor',
    subject: `[ShipCheck Drift Alert] ${safeProjectName} readiness ${scoreSummary}`,
    htmlContent: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #18181b;">
        <h2 style="margin-bottom: 8px; color: #b45309;">Post-Launch Drift Detected: ${escapeHtml(safeProjectName)}</h2>
        <p style="margin: 4px 0;"><strong>Target URL:</strong> ${escapeHtml(safeUrl)}</p>
        <p style="margin: 4px 0;"><strong>Readiness Score:</strong> ${escapeHtml(scoreSummary)}</p>
        <p style="margin: 4px 0;"><strong>New Regressions:</strong> ${Number(newFindingsCount || 0)}</p>
        <div style="margin: 12px 0;">${reasonsHtml}</div>
        <p style="margin-top: 16px;">
          <a href="${escapeHtml(targetDashboard)}" style="display: inline-block; background: #10b981; color: #09090b; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">
            Inspect Audit Report
          </a>
        </p>
      </div>
    `,
    textContent: `Post-Launch Drift Detected: ${safeProjectName}\nTarget URL: ${safeUrl}\nReadiness Score: ${scoreSummary}\nNew Regressions: ${Number(newFindingsCount || 0)}\n\nReasons:\n${reasonsText}\n\nInspect report: ${targetDashboard}`,
  });

  return { sent: true };
}

export const contactLimiter = createSlidingWindowLimiter({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many contact submissions. Please wait 15 minutes before sending another message.',
});

export function createContactHandler({ sendContactEmailFn = sendContactEmail } = {}) {
  return async (req, res, next) => {
    const validation = validateContactSubmission(req.body);
    if (!validation.valid) {
      return res.status(400).json({
        error: validation.error,
        details: validation.details,
      });
    }

    try {
      const result = await sendContactEmailFn(validation.data);
      return res.status(200).json({
        ok: true,
        delivered: true,
        message: result?.message || 'Message sent to the ShipCheck maintainer.',
      });
    } catch (err) {
      if (err?.statusCode) {
        return res.status(err.statusCode).json({
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
        });
      }
      return next(err);
    }
  };
}
