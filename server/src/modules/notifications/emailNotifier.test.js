import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatProReasonCategory,
  sanitizeEmailSubject,
  sendAccountStatusEmail,
  sendAdminNewProRequestEmail,
  sendProRequestResolvedEmail,
  sendReferralRewardUnlockedEmail,
} from './emailNotifier.js';

test('sanitizeEmailSubject strips CR/LF injection and normalizes whitespace', () => {
  assert.equal(
    sanitizeEmailSubject('Subject\r\nBcc: evil@attacker.com\nNext line'),
    'Subject Bcc: evil@attacker.com Next line'
  );
  assert.equal(formatProReasonCategory('recruiter_review'), 'Recruiter Review');
  assert.equal(formatProReasonCategory('open_source'), 'Open-Source Project');
});

test('sendAdminNewProRequestEmail skips cleanly when ADMIN_NOTIFICATION_EMAIL or BREVO_API_KEY is missing and escapes HTML', async () => {
  const prevAdmin = process.env.ADMIN_NOTIFICATION_EMAIL;
  const prevClient = process.env.CLIENT_URL;
  const prevBrevo = process.env.BREVO_API_KEY;

  try {
    delete process.env.ADMIN_NOTIFICATION_EMAIL;
    const skippedNoAdmin = await sendAdminNewProRequestEmail({
      requesterEmail: 'founder@example.com',
      category: 'recruiter_review',
      message: 'Reviewing candidate repo',
    });
    assert.equal(skippedNoAdmin.sent, false);
    assert.match(skippedNoAdmin.reason, /ADMIN_NOTIFICATION_EMAIL/);

    process.env.ADMIN_NOTIFICATION_EMAIL = 'admin-alerts@shipcheck.test';
    delete process.env.BREVO_API_KEY;
    const skippedNoBrevo = await sendAdminNewProRequestEmail({
      requesterEmail: 'founder@example.com',
      category: 'recruiter_review',
      message: 'Reviewing candidate repo',
    });
    assert.equal(skippedNoBrevo.sent, false);
    assert.match(skippedNoBrevo.reason, /BREVO_API_KEY/);

    process.env.CLIENT_URL = 'https://app.shipcheck.test';
    const captured = [];
    const okRes = await sendAdminNewProRequestEmail(
      {
        requesterEmail: 'xss+<tag>@example.com',
        category: 'beta_tester',
        message: 'Testing <script>alert(1)</script> & "quotes"',
        requestId: 'req-123',
      },
      {
        sendEmailFn: async (payload) => {
          captured.push(payload);
          return true;
        },
      }
    );

    assert.equal(okRes.sent, true);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].toEmail, 'admin-alerts@shipcheck.test');
    assert.match(captured[0].subject, /Beta Tester/);
    assert.equal(captured[0].htmlContent.includes('<script>'), false);
    assert.match(captured[0].htmlContent, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(captured[0].htmlContent, /https:\/\/app\.shipcheck\.test\/admin/);
  } finally {
    if (prevAdmin === undefined) delete process.env.ADMIN_NOTIFICATION_EMAIL;
    else process.env.ADMIN_NOTIFICATION_EMAIL = prevAdmin;
    if (prevClient === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClient;
    if (prevBrevo === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = prevBrevo;
  }
});

test('sendProRequestResolvedEmail formats approved and rejected payloads and swallows send errors', async () => {
  const prevClient = process.env.CLIENT_URL;
  process.env.CLIENT_URL = 'https://app.shipcheck.test';

  try {
    const sent = [];
    const approved = await sendProRequestResolvedEmail(
      {
        toEmail: 'builder@example.com',
        decision: 'approved',
        daysGranted: 30,
        proExpiresAt: '2027-01-18T00:00:00.000Z',
        adminNote: 'Welcome to <b>Beta</b>',
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.equal(approved.sent, true);
    assert.match(sent[0].subject, /30 days/);
    assert.match(sent[0].htmlContent, /18 Jan 2027/);
    assert.equal(sent[0].htmlContent.includes('<b>Beta</b>'), false);
    assert.match(sent[0].htmlContent, /&lt;b&gt;Beta&lt;\/b&gt;/);
    assert.match(sent[0].htmlContent, /https:\/\/app\.shipcheck\.test\/audit/);

    const rejected = await sendProRequestResolvedEmail(
      {
        toEmail: 'builder@example.com',
        decision: 'rejected',
        adminNote: 'Please complete public repo first',
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.equal(rejected.sent, true);
    assert.match(sent[1].htmlContent, /Please complete public repo first/);
    assert.match(sent[1].htmlContent, /https:\/\/app\.shipcheck\.test\/pricing/);
    assert.match(sent[1].textContent, /referrals/i);

    const failed = await sendProRequestResolvedEmail(
      { toEmail: 'builder@example.com', decision: 'approved', daysGranted: 14 },
      {
        sendEmailFn: async () => {
          throw new Error('Brevo 502 upstream timeout');
        },
      }
    );
    assert.equal(failed.sent, false);
    assert.match(failed.error, /Brevo 502/);
  } finally {
    if (prevClient === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClient;
  }
});

test('sendReferralRewardUnlockedEmail formats timed expiry vs permanent Pro and links to /settings', async () => {
  const prevClient = process.env.CLIENT_URL;
  process.env.CLIENT_URL = 'https://app.shipcheck.test';

  try {
    const sent = [];
    const timed = await sendReferralRewardUnlockedEmail(
      {
        toEmail: 'referrer@example.com',
        daysEarned: 30,
        proExpiresAt: '2027-02-10T00:00:00.000Z',
        isPermanentPro: false,
        qualifiedCount: 3,
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.equal(timed.sent, true);
    assert.match(sent[0].subject, /\+30 days/);
    assert.match(sent[0].htmlContent, /10 Feb 2027/);
    assert.match(sent[0].htmlContent, /https:\/\/app\.shipcheck\.test\/settings/);

    const perm = await sendReferralRewardUnlockedEmail(
      {
        toEmail: 'vip@example.com',
        daysEarned: 30,
        proExpiresAt: null,
        isPermanentPro: true,
        qualifiedCount: 3,
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.equal(perm.sent, true);
    assert.match(sent[1].htmlContent, /Permanent Pro/);
  } finally {
    if (prevClient === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClient;
  }
});

test('sendAccountStatusEmail formats suspension reason, until vs admin-review, /contact link, and reactivation', async () => {
  const prevClient = process.env.CLIENT_URL;
  process.env.CLIENT_URL = 'https://app.shipcheck.test';

  try {
    const sent = [];
    await sendAccountStatusEmail(
      {
        toEmail: 'user@example.com',
        status: 'suspended',
        reason: 'Abuse <img src=x onerror=alert(1)>',
        suspendedUntil: null,
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.match(sent[0].htmlContent, /Until reviewed by admin/);
    assert.equal(sent[0].htmlContent.includes('<img'), false);
    assert.match(sent[0].htmlContent, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(sent[0].htmlContent, /https:\/\/app\.shipcheck\.test\/contact/);

    await sendAccountStatusEmail(
      {
        toEmail: 'user@example.com',
        status: 'suspended',
        reason: 'Temporary cooldown',
        suspendedUntil: '2026-12-25T14:30:00.000Z',
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.match(sent[1].htmlContent, /25 Dec 2026, 14:30 UTC/);

    await sendAccountStatusEmail(
      {
        toEmail: 'user@example.com',
        status: 'reactivated',
        reason: 'Reviewed and cleared',
      },
      {
        sendEmailFn: async (p) => {
          sent.push(p);
          return true;
        },
      }
    );
    assert.match(sent[2].subject, /restored/i);
    assert.match(sent[2].htmlContent, /https:\/\/app\.shipcheck\.test\/audit/);
  } finally {
    if (prevClient === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = prevClient;
  }
});
