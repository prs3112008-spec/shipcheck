import crypto from 'node:crypto';
import { getEffectivePlan } from '../billing/planService.js';
import { sanitizeStringForAi } from '../ai/reachabilityVerifier.js';
import { sendBrevoEmail, stripHtmlTags } from '../notifications/emailNotifier.js';

export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function getDigestHmacSecret() {
  return String(
    process.env.DIGEST_TOKEN_SECRET ||
      process.env.JWT_SECRET ||
      'shipcheck-dev-digest-hmac-fallback'
  ).trim();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Derives a signed stateless unsubscribe token via HMAC-SHA256 without storing extra DB secrets.
 */
export function createDigestUnsubscribeToken({ userId, email }) {
  const payload = Buffer.from(
    JSON.stringify({
      uid: String(userId || ''),
      email: String(email || '').trim().toLowerCase(),
      purpose: 'weekly_digest_unsub',
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDigestHmacSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Verifies a signed weekly-digest unsubscribe token using constant-time HMAC comparison.
 */
export function verifyDigestUnsubscribeToken(token) {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) return null;

  const payloadB64 = raw.slice(0, dotIdx);
  const sigB64 = raw.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSigB64 = crypto
    .createHmac('sha256', getDigestHmacSecret())
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (parsed?.purpose !== 'weekly_digest_unsub' || !parsed?.uid) {
      return null;
    }
    return {
      userId: String(parsed.uid),
      email: String(parsed.email || ''),
    };
  } catch {
    return null;
  }
}

/**
 * Checks opt-in state, active Pro entitlement, and the 7-day deduplication window.
 */
export function isEligibleForWeeklyDigest(user, now = new Date()) {
  if (!user || typeof user !== 'object') return false;
  if (!user.weekly_digest_enabled) return false;
  if (getEffectivePlan(user, now) !== 'pro') return false;

  if (!user.last_weekly_digest_at) return true;
  const lastSentMs = new Date(user.last_weekly_digest_at).getTime();
  if (!Number.isFinite(lastSentMs)) return true;

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  return nowMs - lastSentMs >= SEVEN_DAYS_MS;
}

/**
 * Aggregates sanitized weekly posture metrics across a user's projects and recent scans.
 */
export async function buildWeeklyDigestSummary(pool, userId) {
  const handleOptionalTableErr = (err) => {
    if (err?.code === '42P01') return { rows: [] };
    throw err;
  };

  const [projectsRes, scansRes, fixPrsRes] = await Promise.all([
    pool
      .query(
        `SELECT id, name, live_url, repo_url, created_at
         FROM projects
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 20`,
        [userId]
      )
      .catch(handleOptionalTableErr),
    pool
      .query(
        `SELECT id, project_id, project_name, overall_score, verdict, report_json, created_at
         FROM scan_runs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 40`,
        [userId]
      )
      .catch(handleOptionalTableErr),
    pool
      .query(
        `SELECT COUNT(*)::int AS prs_this_week
         FROM fix_prs
         WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '7 days'`,
        [userId]
      )
      .catch(() => ({ rows: [{ prs_this_week: 0 }] })),
  ]);

  const scans = scansRes.rows || [];
  const projects = projectsRes.rows || [];
  const prsOpenedThisWeek = Number(fixPrsRes.rows?.[0]?.prs_this_week || 0);

  const latestByProject = new Map();
  const previousByProject = new Map();
  for (const scan of scans) {
    const key = scan.project_id || scan.project_name || scan.id;
    if (!latestByProject.has(key)) {
      latestByProject.set(key, scan);
    } else if (!previousByProject.has(key)) {
      previousByProject.set(key, scan);
    }
  }

  let totalCriticalHigh = 0;
  const openActionCandidates = [];
  const projectSummaries = [];

  for (const proj of projects) {
    const latest = latestByProject.get(proj.id) || null;
    const prev = previousByProject.get(proj.id) || null;
    const counts = latest?.report_json?.counts || {};
    const critHigh = Number(counts.critical || 0) + Number(counts.high || 0);
    totalCriticalHigh += critHigh;

    const delta =
      latest && prev && typeof prev.overall_score === 'number'
        ? Number(latest.overall_score) - Number(prev.overall_score)
        : null;

    projectSummaries.push({
      name: sanitizeStringForAi(proj.name || 'Project', 80),
      score: latest ? Number(latest.overall_score) : null,
      delta,
      criticalHigh: critHigh,
      verdict: latest?.verdict || 'not_scanned',
    });

    const scanFindings = Array.isArray(latest?.report_json?.findings)
      ? latest.report_json.findings
      : [];
    for (const f of scanFindings) {
      if (f?.policyIgnored) continue;
      const sev = String(f?.severity || '').toLowerCase();
      if (['critical', 'high', 'medium'].includes(sev) && openActionCandidates.length < 15) {
        openActionCandidates.push({
          severity: sev.toUpperCase(),
          projectName: sanitizeStringForAi(proj.name || 'Project', 50),
          title: sanitizeStringForAi(f?.title || 'Issue detected', 110),
        });
      }
    }
  }

  // Fallback for ad-hoc scans when user has no saved projects
  if (projectSummaries.length === 0 && scans.length > 0) {
    const latest = scans[0];
    const counts = latest?.report_json?.counts || {};
    totalCriticalHigh = Number(counts.critical || 0) + Number(counts.high || 0);
    projectSummaries.push({
      name: sanitizeStringForAi(latest.project_name || 'Recent Scan', 80),
      score: Number(latest.overall_score),
      delta: null,
      criticalHigh: totalCriticalHigh,
      verdict: latest.verdict || 'needs_fixes',
    });
  }

  return {
    projectCount: projectSummaries.length,
    totalCriticalHigh,
    prsOpenedThisWeek,
    projects: projectSummaries.slice(0, 8),
    topActions: openActionCandidates.slice(0, 3),
  };
}

/**
 * Renders HTML and plain-text weekly readiness digest bodies with strict HTML escaping.
 */
export function renderWeeklyDigestEmail({
  user = {},
  summary = {},
  unsubscribeUrl = '',
  auditUrl = 'https://shipcheck-sigma.vercel.app/audit',
} = {}) {
  const recipientName = stripHtmlTags(user.full_name || user.email || 'Builder');
  const projects = Array.isArray(summary.projects) ? summary.projects : [];
  const topActions = Array.isArray(summary.topActions) ? summary.topActions : [];

  const projectRowsHtml =
    projects.length === 0
      ? '<p style="color:#52525b;">No projects scanned yet. Run your first audit in ShipCheck.</p>'
      : `<table style="width:100%; border-collapse:collapse; margin:12px 0; font-size:13px;">
          <thead>
            <tr style="border-bottom:1px solid #e4e4e7; text-align:left; color:#52525b;">
              <th style="padding:6px 4px;">Project</th>
              <th style="padding:6px 4px;">Score</th>
              <th style="padding:6px 4px;">Delta</th>
              <th style="padding:6px 4px;">Crit / High</th>
            </tr>
          </thead>
          <tbody>
            ${projects
              .map((p) => {
                const scoreText = p.score !== null ? `${p.score}/100` : 'Unscanned';
                const deltaText =
                  typeof p.delta === 'number'
                    ? p.delta >= 0
                      ? `+${p.delta}`
                      : `${p.delta}`
                    : '—';
                return `<tr style="border-bottom:1px solid #f4f4f5;">
                  <td style="padding:6px 4px; font-weight:600;">${escapeHtml(p.name)}</td>
                  <td style="padding:6px 4px;">${escapeHtml(scoreText)}</td>
                  <td style="padding:6px 4px;">${escapeHtml(deltaText)}</td>
                  <td style="padding:6px 4px;">${Number(p.criticalHigh || 0)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>`;

  const actionsHtml =
    topActions.length === 0
      ? '<p style="font-size:13px; color:#52525b;">No open CRITICAL/HIGH/MEDIUM action items detected across latest scans.</p>'
      : `<ol style="padding-left:18px; margin:8px 0; font-size:13px;">
          ${topActions
            .map(
              (a) =>
                `<li><strong>[${escapeHtml(a.severity)}]</strong> ${escapeHtml(
                  a.projectName
                )}: ${escapeHtml(a.title)}</li>`
            )
            .join('')}
        </ol>`;

  const htmlContent = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; line-height:1.6; color:#18181b; max-width:640px;">
      <h2 style="margin-bottom:6px;">ShipCheck Weekly Launch Readiness Digest</h2>
      <p style="margin-top:0; color:#52525b;">Hi ${escapeHtml(recipientName)}, here is your weekly security &amp; readiness snapshot:</p>
      <p style="font-size:13px;">
        <strong>Tracked Projects:</strong> ${Number(summary.projectCount || 0)} ·
        <strong>Open Critical/High:</strong> ${Number(summary.totalCriticalHigh || 0)} ·
        <strong>Fix PRs This Week:</strong> ${Number(summary.prsOpenedThisWeek || 0)}
      </p>
      ${projectRowsHtml}
      <h3 style="margin:16px 0 6px; font-size:14px;">Top Recommended Next Actions</h3>
      ${actionsHtml}
      <p style="margin:18px 0;">
        <a href="${escapeHtml(auditUrl)}" style="display:inline-block; background:#10b981; color:#09090b; font-weight:600; text-decoration:none; padding:10px 18px; border-radius:8px;">
          Open ShipCheck Workspace
        </a>
      </p>
      ${
        unsubscribeUrl
          ? `<p style="font-size:12px; color:#71717a;">Don't want weekly digests? <a href="${escapeHtml(unsubscribeUrl)}" style="color:#52525b;">Unsubscribe with one click</a>.</p>`
          : ''
      }
    </div>
  `;

  const projectLinesText = projects.map((p) => {
    const delta =
      typeof p.delta === 'number' ? (p.delta >= 0 ? `+${p.delta}` : `${p.delta}`) : 'n/a';
    return `- ${p.name}: ${p.score !== null ? `${p.score}/100` : 'Unscanned'} (delta: ${delta}, Crit/High: ${p.criticalHigh})`;
  });
  const actionLinesText = topActions.map(
    (a, idx) => `${idx + 1}. [${a.severity}] ${a.projectName}: ${a.title}`
  );

  const textContent = [
    `ShipCheck Weekly Launch Readiness Digest`,
    `Tracked Projects: ${Number(summary.projectCount || 0)} | Open Crit/High: ${Number(summary.totalCriticalHigh || 0)} | Fix PRs This Week: ${Number(summary.prsOpenedThisWeek || 0)}`,
    '',
    'Projects:',
    ...(projectLinesText.length ? projectLinesText : ['- No projects scanned yet.']),
    '',
    'Top Recommended Actions:',
    ...(actionLinesText.length ? actionLinesText : ['- No open CRITICAL/HIGH/MEDIUM actions.']),
    '',
    `Workspace: ${auditUrl}`,
    unsubscribeUrl ? `Unsubscribe: ${unsubscribeUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject: `[ShipCheck Digest] ${Number(summary.totalCriticalHigh || 0)} open Crit/High across ${Number(summary.projectCount || 0)} project(s)`,
    htmlContent,
    textContent,
  };
}

/**
 * Sends a weekly readiness digest email for a single user and updates `last_weekly_digest_at`.
 */
export async function sendWeeklyDigestForUser(
  pool,
  user,
  {
    sendEmailFn = sendBrevoEmail,
    now = new Date(),
    isTest = false,
  } = {}
) {
  if (!user?.email) {
    return { sent: false, reason: 'User email missing.' };
  }

  const summary = await buildWeeklyDigestSummary(pool, user.id);
  const apiOrigin = String(
    process.env.BACKEND_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'https://shipcheck-api.onrender.com'
  )
    .trim()
    .replace(/\/+$/, '');
  const clientOrigin = String(process.env.CLIENT_URL || 'https://shipcheck-sigma.vercel.app')
    .split(',')[0]
    .trim()
    .replace(/\/+$/, '');

  const unsubToken = createDigestUnsubscribeToken({ userId: user.id, email: user.email });
  const unsubscribeUrl = `${apiOrigin}/api/billing/digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const auditUrl = `${clientOrigin}/audit`;

  const rendered = renderWeeklyDigestEmail({
    user,
    summary,
    unsubscribeUrl,
    auditUrl,
  });

  await sendEmailFn({
    toEmail: user.email,
    senderName: 'ShipCheck Weekly Digest',
    subject: isTest ? `[Test] ${rendered.subject}` : rendered.subject,
    htmlContent: rendered.htmlContent,
    textContent: rendered.textContent,
  });

  if (!isTest) {
    await pool.query(
      `UPDATE users SET last_weekly_digest_at = $1 WHERE id = $2`,
      [(now instanceof Date ? now : new Date(now)).toISOString(), user.id]
    );
  }

  return { sent: true, summary };
}

/**
 * Processes due weekly Brevo digest emails inside the existing background tick without duplicate timers.
 */
export async function processDueWeeklyDigests(pool, deps = {}) {
  if (!pool || !String(process.env.BREVO_API_KEY || '').trim()) {
    return { processed: 0, sent: 0 };
  }

  const now = deps.now instanceof Date ? deps.now : new Date();
  const { rows } = await pool.query(
    `SELECT id, email, full_name, role, plan, plan_status, plan_expires_at,
            weekly_digest_enabled, last_weekly_digest_at
     FROM users
     WHERE weekly_digest_enabled = TRUE
       AND LOWER(plan) = 'pro'
       AND (last_weekly_digest_at IS NULL OR last_weekly_digest_at <= NOW() - INTERVAL '7 days')
     LIMIT 20`
  );

  let sentCount = 0;
  for (const user of rows) {
    if (!isEligibleForWeeklyDigest(user, now)) continue;
    try {
      const res = await sendWeeklyDigestForUser(pool, user, { ...deps, now, isTest: false });
      if (res.sent) sentCount += 1;
    } catch (err) {
      console.error(`Weekly digest send failed for user ${user.id}:`, err.message);
    }
  }

  return { processed: rows.length, sent: sentCount };
}
