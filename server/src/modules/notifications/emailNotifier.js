import { z } from 'zod';
import { createSlidingWindowLimiter } from '../../middleware/rateLimiter.js';

const DEFAULT_SENDER_EMAIL = 'noreply@shipcheck.dev';
const DEFAULT_CLIENT_URL = 'https://shipcheck-sigma.vercel.app';

export const PRO_REASON_CATEGORY_LABELS = {
  beta_tester: 'Beta Tester',
  recruiter_review: 'Recruiter Review',
  open_source: 'Open-Source Project',
  commercial_inquiry: 'Commercial Inquiry',
};

/**
 * Maps internal Pro access request category keys to human-readable labels.
 */
export function formatProReasonCategory(category) {
  const key = String(category || '').trim().toLowerCase();
  if (PRO_REASON_CATEGORY_LABELS[key]) {
    return PRO_REASON_CATEGORY_LABELS[key];
  }
  return key ? key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'General';
}

/**
 * Removes HTML tags from user-submitted strings to prevent markup injection.
 */
export function stripHtmlTags(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strips CR/LF characters from email subjects to prevent header injection.
 */
export function sanitizeEmailSubject(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function getClientBaseUrl() {
  return (
    String(process.env.CLIENT_URL || DEFAULT_CLIENT_URL)
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '') || DEFAULT_CLIENT_URL
  );
}

function formatShortUtcDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatUtcDateTime(iso) {
  if (!iso) return 'Until reviewed by admin';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Until reviewed by admin';
  return (
    d.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }) + ' UTC'
  );
}

function renderShipCheckEmailHtml({
  badge = 'ShipCheck',
  title,
  bodyHtml,
  ctaLabel = '',
  ctaUrl = '',
}) {
  const ctaBlock =
    ctaLabel && ctaUrl
      ? `<p style="margin: 22px 0 6px;">
          <a href="${escapeHtml(ctaUrl)}" style="display: inline-block; background: #10b981; color: #09090b; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 13px;">
            ${escapeHtml(ctaLabel)}
          </a>
        </p>`
      : '';

  return `<div style="background-color: #09090b; padding: 24px 16px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #e4e4e7;">
  <div style="max-width: 560px; margin: 0 auto; background-color: #18181b; border: 1px solid #27272a; border-radius: 14px; padding: 24px; line-height: 1.6;">
    <div style="font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #34d399; font-weight: 700; margin-bottom: 6px;">
      ${escapeHtml(badge)}
    </div>
    <h2 style="margin: 0 0 14px; font-size: 18px; color: #f4f4f5;">
      ${escapeHtml(title)}
    </h2>
    <div style="font-size: 13px; color: #d4d4d8;">
      ${bodyHtml}
    </div>
    ${ctaBlock}
    <hr style="margin: 22px 0 12px; border: 0; border-top: 1px solid #27272a;" />
    <p style="margin: 0; font-size: 11px; color: #71717a;">
      ShipCheck Security &amp; Pre-Launch Readiness Auditor
    </p>
  </div>
</div>`;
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
      'Email delivery service is not configured yet. Please use Open GitHub Issue.'
    );
    err.statusCode = 503;
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }

  const senderEmail = String(process.env.MAIL_FROM_EMAIL || DEFAULT_SENDER_EMAIL).trim();
  const configuredReplyTo = String(
    replyTo || process.env.MAIL_REPLY_TO_EMAIL || process.env.SUPPORT_EMAIL || ''
  ).trim();

  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: toEmail }],
    subject: sanitizeEmailSubject(subject),
    htmlContent,
    textContent,
  };

  if (configuredReplyTo) {
    payload.replyTo = { email: configuredReplyTo };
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
 * Non-blocking wrapper for lifecycle transactional emails. Never throws.
 */
async function safeSendLifecycleEmail(payload, { sendEmailFn = sendBrevoEmail } = {}) {
  const cleanRecipient = String(payload?.toEmail || '').trim();
  if (!cleanRecipient) {
    return { sent: false, reason: 'Recipient email missing.' };
  }

  if (sendEmailFn === sendBrevoEmail && !String(process.env.BREVO_API_KEY || '').trim()) {
    return { sent: false, reason: 'BREVO_API_KEY is not configured.' };
  }

  const cleanSubject = sanitizeEmailSubject(payload.subject);
  try {
    await sendEmailFn({
      ...payload,
      toEmail: cleanRecipient,
      subject: cleanSubject,
    });
    return { sent: true, toEmail: cleanRecipient, subject: cleanSubject };
  } catch (err) {
    console.warn('Non-blocking Brevo notification failed:', err?.message || err);
    return { sent: false, error: err?.message || 'Email send failed' };
  }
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
    htmlContent: renderShipCheckEmailHtml({
      badge: 'Account Security',
      title: 'Reset your ShipCheck password',
      bodyHtml: `<p>We received a request to reset your ShipCheck password. This link expires in 15 minutes.</p>
        <p style="font-size: 12px; color: #a1a1aa; word-break: break-all;">Or copy and paste this URL:<br />${escapeHtml(resetUrl)}</p>
        <p style="font-size: 12px; color: #71717a;">If you did not request a password reset, you can safely ignore this email.</p>`,
      ctaLabel: 'Reset Password',
      ctaUrl: resetUrl,
    }),
    textContent: `Reset your ShipCheck password\n\nOpen this link within 15 minutes to set a new password:\n${resetUrl}\n\nIf you did not request a password reset, you can safely ignore this email.`,
  });
}

/**
 * Formats and delivers a /contact inquiry to the configured SUPPORT_EMAIL via Brevo.
 */
export async function sendContactEmail(
  { name, email, topic, message },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const supportEmail = String(
    process.env.SUPPORT_EMAIL || process.env.ADMIN_NOTIFICATION_EMAIL || ''
  ).trim();
  if (!supportEmail) {
    const err = new Error(
      'Support destination email is not configured on the server. Please open an issue on GitHub.'
    );
    err.statusCode = 503;
    err.code = 'EMAIL_NOT_CONFIGURED';
    throw err;
  }

  const safeName = stripHtmlTags(name);
  const safeTopic = stripHtmlTags(topic) || 'General Support';
  const safeMessage = stripHtmlTags(message);

  await sendEmailFn({
    toEmail: supportEmail,
    replyTo: email,
    senderName: 'ShipCheck Contact',
    subject: sanitizeEmailSubject(`[ShipCheck · ${safeTopic}] Message from ${safeName}`),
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

  const targetDashboard = dashboardUrl || `${getClientBaseUrl()}/audit`;

  await sendEmailFn({
    toEmail: cleanRecipient,
    senderName: 'ShipCheck Drift Monitor',
    subject: sanitizeEmailSubject(`[ShipCheck Drift Alert] ${safeProjectName} readiness ${scoreSummary}`),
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

/**
 * 1. Admin Alert: New Pro Access Request (sent only when ADMIN_NOTIFICATION_EMAIL is set).
 */
export async function sendAdminNewProRequestEmail(
  { requesterEmail, category, message = '', requestId = '' },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const adminTarget = String(process.env.ADMIN_NOTIFICATION_EMAIL || '').trim();
  if (!adminTarget) {
    console.info('Skipping admin Pro request email: ADMIN_NOTIFICATION_EMAIL is not configured.');
    return { sent: false, reason: 'ADMIN_NOTIFICATION_EMAIL is not configured.' };
  }

  const categoryLabel = formatProReasonCategory(category);
  const safeRequester = String(requesterEmail || '').trim();
  const safeNote = String(message || '').trim();
  const adminUrl = `${getClientBaseUrl()}/admin`;

  return safeSendLifecycleEmail(
    {
      toEmail: adminTarget,
      senderName: 'ShipCheck Admin Alerts',
      subject: `[ShipCheck Admin] New Pro Access Request: ${categoryLabel} (${safeRequester})`,
      htmlContent: renderShipCheckEmailHtml({
        badge: 'Admin Alert · Growth',
        title: 'New Pro Access Request Submitted',
        bodyHtml: `
          <p style="margin: 6px 0;"><strong>Requester:</strong> ${escapeHtml(safeRequester)}</p>
          <p style="margin: 6px 0;"><strong>Category:</strong> ${escapeHtml(categoryLabel)}</p>
          ${requestId ? `<p style="margin: 6px 0;"><strong>Request ID:</strong> <code>${escapeHtml(requestId)}</code></p>` : ''}
          ${
            safeNote
              ? `<div style="margin: 12px 0; padding: 12px; border-radius: 8px; background: #09090b; border: 1px solid #27272a; white-space: pre-wrap;">${escapeHtml(safeNote)}</div>`
              : '<p style="margin: 8px 0; color: #a1a1aa;">No additional note provided.</p>'
          }
        `,
        ctaLabel: 'Review in Admin Console',
        ctaUrl: adminUrl,
      }),
      textContent: `New ShipCheck Pro Access Request\n\nRequester: ${safeRequester}\nCategory: ${categoryLabel}\n${requestId ? `Request ID: ${requestId}\n` : ''}${safeNote ? `Note: ${safeNote}\n` : ''}\nReview in Admin Console: ${adminUrl}`,
    },
    { sendEmailFn }
  );
}

/**
 * 2. User Email: Pro Access Request Approved or Rejected.
 */
export async function sendProRequestResolvedEmail(
  { toEmail, decision, daysGranted = 0, proExpiresAt = null, adminNote = '' },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const isApproved = String(decision || '').toLowerCase() === 'approved';
  const baseUrl = getClientBaseUrl();
  const cleanNote = String(adminNote || '').trim();

  if (isApproved) {
    const safeDays = Math.max(1, Number(daysGranted || 30));
    const expiryText = proExpiresAt
      ? `active until ${formatShortUtcDate(proExpiresAt)}`
      : 'Permanent Pro';
    const workspaceUrl = `${baseUrl}/audit`;

    return safeSendLifecycleEmail(
      {
        toEmail,
        senderName: 'ShipCheck',
        subject: `ShipCheck Pro Access Approved (${safeDays} days)`,
        htmlContent: renderShipCheckEmailHtml({
          badge: 'Pro Access Approved',
          title: 'Your ShipCheck Pro Access Is Live',
          bodyHtml: `
            <p>Your request for ShipCheck Pro beta access has been approved.</p>
            <p style="margin: 8px 0;"><strong>Days Granted:</strong> ${safeDays} days</p>
            <p style="margin: 8px 0;"><strong>Plan Status:</strong> Pro (${escapeHtml(expiryText)})</p>
            ${
              cleanNote
                ? `<div style="margin: 12px 0; padding: 12px; border-radius: 8px; background: #09090b; border: 1px solid #27272a;"><strong>Admin Note:</strong> ${escapeHtml(cleanNote)}</div>`
                : ''
            }
          `,
          ctaLabel: 'Open Workspace',
          ctaUrl: workspaceUrl,
        }),
        textContent: `Your ShipCheck Pro access request was approved!\n\nDays Granted: ${safeDays} days\nPlan Status: Pro (${expiryText})\n${cleanNote ? `Admin Note: ${cleanNote}\n` : ''}\nOpen Workspace: ${workspaceUrl}`,
      },
      { sendEmailFn }
    );
  }

  const pricingUrl = `${baseUrl}/pricing`;
  return safeSendLifecycleEmail(
    {
      toEmail,
      senderName: 'ShipCheck',
      subject: 'Update on your ShipCheck Pro Access Request',
      htmlContent: renderShipCheckEmailHtml({
        badge: 'Pro Request Update',
        title: 'Pro Access Request Not Approved',
        bodyHtml: `
          <p>Thanks for requesting ShipCheck Pro beta access. We are unable to approve your request at this time.</p>
          ${
            cleanNote
              ? `<div style="margin: 12px 0; padding: 12px; border-radius: 8px; background: #09090b; border: 1px solid #27272a;"><strong>Reviewer Note:</strong> ${escapeHtml(cleanNote)}</div>`
              : ''
          }
          <p>You can still unlock ShipCheck Pro for free during Beta by referring friends via your referral link on the Pricing page.</p>
        `,
        ctaLabel: 'Explore Referral Unlock',
        ctaUrl: pricingUrl,
      }),
      textContent: `Update on your ShipCheck Pro Access Request\n\nWe are unable to approve your request at this time.\n${cleanNote ? `Note: ${cleanNote}\n` : ''}\nYou can still unlock Pro for free during Beta via referrals: ${pricingUrl}`,
    },
    { sendEmailFn }
  );
}

/**
 * 3. User Email: Referral Reward Unlocked (+M Pro days granted).
 */
export async function sendReferralRewardUnlockedEmail(
  { toEmail, daysEarned = 30, proExpiresAt = null, isPermanentPro = false, qualifiedCount = 3 },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const safeDays = Math.max(1, Number(daysEarned || 30));
  const safeQualified = Math.max(1, Number(qualifiedCount || 3));
  const expirySummary =
    isPermanentPro || !proExpiresAt
      ? 'Your account holds Permanent Pro — no expiration applies.'
      : `Your Pro access is now active until ${formatShortUtcDate(proExpiresAt)}.`;
  const settingsUrl = `${getClientBaseUrl()}/settings`;

  return safeSendLifecycleEmail(
    {
      toEmail,
      senderName: 'ShipCheck',
      subject: `You unlocked +${safeDays} days of ShipCheck Pro!`,
      htmlContent: renderShipCheckEmailHtml({
        badge: 'Referral Milestone Unlocked',
        title: `+${safeDays} Days of ShipCheck Pro Unlocked`,
        bodyHtml: `
          <p>Nice work — ${safeQualified} referred builders completed signup and ran a real ShipCheck audit.</p>
          <p style="margin: 8px 0;"><strong>Reward Earned:</strong> +${safeDays} days of Pro</p>
          <p style="margin: 8px 0;">${escapeHtml(expirySummary)}</p>
        `,
        ctaLabel: 'View Plan & Referrals',
        ctaUrl: settingsUrl,
      }),
      textContent: `You unlocked +${safeDays} days of ShipCheck Pro!\n\n${safeQualified} referred builders completed their first audit.\n${expirySummary}\n\nManage plan & referrals: ${settingsUrl}`,
    },
    { sendEmailFn }
  );
}

/**
 * 4. User Email: Account Suspended or Reactivated.
 */
export async function sendAccountStatusEmail(
  { toEmail, status, reason = '', suspendedUntil = null },
  { sendEmailFn = sendBrevoEmail } = {}
) {
  const baseUrl = getClientBaseUrl();
  const isSuspended = String(status || '').toLowerCase() === 'suspended';

  if (isSuspended) {
    const cleanReason = String(reason || '').trim() || 'Suspended following administrative review.';
    const durationText = suspendedUntil ? formatUtcDateTime(suspendedUntil) : 'Until reviewed by admin';
    const contactUrl = `${baseUrl}/contact`;

    return safeSendLifecycleEmail(
      {
        toEmail,
        senderName: 'ShipCheck',
        subject: 'Your ShipCheck account has been temporarily suspended',
        htmlContent: renderShipCheckEmailHtml({
          badge: 'Account Status Notice',
          title: 'Account Temporarily Suspended',
          bodyHtml: `
            <p>Your ShipCheck account access has been temporarily restricted by an administrator.</p>
            <p style="margin: 8px 0;"><strong>Reason:</strong> ${escapeHtml(cleanReason)}</p>
            <p style="margin: 8px 0;"><strong>Duration:</strong> ${escapeHtml(durationText)}</p>
            <p style="margin: 10px 0; color: #a1a1aa;">If you believe this was a mistake or would like an administrative review, reach out via our Contact page.</p>
          `,
          ctaLabel: 'Contact Support',
          ctaUrl: contactUrl,
        }),
        textContent: `Your ShipCheck account has been temporarily suspended.\n\nReason: ${cleanReason}\nDuration: ${durationText}\n\nRequest a review via Contact Support: ${contactUrl}`,
      },
      { sendEmailFn }
    );
  }

  const workspaceUrl = `${baseUrl}/audit`;
  const cleanNote = String(reason || '').trim();

  return safeSendLifecycleEmail(
    {
      toEmail,
      senderName: 'ShipCheck',
      subject: 'Your ShipCheck account access has been restored',
      htmlContent: renderShipCheckEmailHtml({
        badge: 'Account Status Notice',
        title: 'Account Access Restored',
        bodyHtml: `
          <p>Your ShipCheck account suspension has been lifted and full access is restored.</p>
          ${
            cleanNote
              ? `<p style="margin: 8px 0;"><strong>Note:</strong> ${escapeHtml(cleanNote)}</p>`
              : ''
          }
        `,
        ctaLabel: 'Open ShipCheck Workspace',
        ctaUrl: workspaceUrl,
      }),
      textContent: `Your ShipCheck account access has been restored.\n${cleanNote ? `\nNote: ${cleanNote}\n` : ''}\nOpen ShipCheck Workspace: ${workspaceUrl}`,
    },
    { sendEmailFn }
  );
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
