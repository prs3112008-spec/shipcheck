import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import AdmZip from 'adm-zip';
import { validatePublicUrl } from '../../middleware/ssrfGuard.js';
import { resolveSafeRedirectUrl } from '../../utils/publicHttp.js';
import {
  WEBHOOK_USER_AGENT,
  buildTestWebhookPingPayload,
  sendReleaseGateWebhook,
  sendTestWebhookPing,
  validateWebhookUrlFormat,
} from '../notifications/webhookNotifier.js';
import { extractZipSafely, MAX_ZIP_ENTRIES } from './gitFetcher.js';

describe('Security Hardening', () => {
  it('blocks SSRF redirect targets pointing to localhost, private RFC1918 IPs, and cloud metadata', async () => {
    const blockedRedirects = [
      'http://127.0.0.1:5000/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/internal',
      'http://192.168.1.10/router',
      'http://localhost:3000/api',
      '/relative-path-check',
    ];

    // Relative redirects on a valid origin stay under validator inspection; private ones reject
    for (const target of blockedRedirects.slice(0, 5)) {
      await assert.rejects(
        resolveSafeRedirectUrl(target, new URL('https://example.com/start'), validatePublicUrl),
        /blocked|private|SSRF|loopback/i
      );
    }

    const safeNext = await resolveSafeRedirectUrl(
      '/v2/docs',
      new URL('https://example.com/start'),
      async (candidate) => ({ url: candidate })
    );
    assert.equal(safeNext.toString(), 'https://example.com/v2/docs');
  });

  it('enforces official HTTPS webhook domain allowlist and blocks non-allowlisted or internal hosts', () => {
    const allowed = [
      'https://discord.com/api/webhooks/123456/abcdef',
      'https://discordapp.com/api/webhooks/123456/abcdef',
      'https://hooks.slack.com/services/T000/B000/XXXX',
      'https://hooks.zapier.com/hooks/catch/123/abc/',
      'https://hook.eu1.make.com/abcdef123456',
      'https://hook.us2.make.com/abcdef123456',
    ];
    for (const url of allowed) {
      assert.equal(validateWebhookUrlFormat(url).valid, true, `Expected allowed: ${url}`);
    }

    const blocked = [
      'http://discord.com/api/webhooks/123/abc',
      'https://evil.example.com/webhook',
      'https://127.0.0.1/webhook',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost:8080/hook',
      'https://user:pass@hooks.slack.com/services/1/2/3',
    ];
    for (const url of blocked) {
      assert.equal(validateWebhookUrlFormat(url).valid, false, `Expected blocked: ${url}`);
    }
  });

  it('formats test webhook ping payloads per provider and blocks unallowed URLs', async () => {
    const discordPing = buildTestWebhookPingPayload(
      'https://discord.com/api/webhooks/123456/abcdef',
      'Local Dukaan Finder'
    );
    assert.deepEqual(discordPing.payload, {
      content: '✅ ShipCheck Release Gate: Webhook verified for Local Dukaan Finder.',
    });

    const slackPing = buildTestWebhookPingPayload(
      'https://hooks.slack.com/services/T000/B000/XXXX',
      'Local Dukaan Finder'
    );
    assert.deepEqual(slackPing.payload, {
      text: '✅ ShipCheck Release Gate: Webhook verified for Local Dukaan Finder.',
      event: 'webhook.test',
      project: 'Local Dukaan Finder',
    });

    const zapierPing = buildTestWebhookPingPayload(
      'https://hooks.zapier.com/hooks/catch/123/abc/',
      'ShipCheck App'
    );
    assert.equal(zapierPing.payload.event, 'webhook.test');
    assert.equal(zapierPing.payload.project, 'ShipCheck App');

    await assert.rejects(
      sendTestWebhookPing('https://untrusted.example.com/hook', 'ShipCheck App'),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Discord, Slack, Zapier, or Make/);
        return true;
      }
    );

    await assert.rejects(
      sendTestWebhookPing('http://127.0.0.1:8080/hook', 'ShipCheck App'),
      (err) => {
        assert.equal(err.statusCode, 400);
        return true;
      }
    );
  });

  it('sends ShipCheck User-Agent header and formats HTTP 429 Retry-After error cleanly', async () => {
    const capturedHeaders = [];
    const okFetch = async (_url, options) => {
      capturedHeaders.push(options.headers);
      return { ok: true, status: 204, headers: new Headers() };
    };

    const okResult = await sendTestWebhookPing(
      'https://discord.com/api/webhooks/123456/abcdef',
      'Local Dukaan Finder',
      {
        fetchFn: okFetch,
        validator: async (url) => ({ valid: true, url }),
      }
    );
    assert.equal(okResult.ok, true);
    assert.equal(capturedHeaders[0]['User-Agent'], WEBHOOK_USER_AGENT);
    assert.equal(capturedHeaders[0]['Content-Type'], 'application/json');

    const rateLimitedWithHeader = async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '12' }),
    });

    await assert.rejects(
      sendTestWebhookPing('https://discord.com/api/webhooks/123456/abcdef', 'Local Dukaan Finder', {
        fetchFn: rateLimitedWithHeader,
        validator: async (url) => ({ valid: true, url }),
      }),
      (err) => {
        assert.equal(err.statusCode, 429);
        assert.match(err.message, /HTTP 429/);
        assert.match(err.message, /Retry in 12s/);
        return true;
      }
    );

    const releaseGateRes = await sendReleaseGateWebhook(
      'https://discord.com/api/webhooks/123456/abcdef',
      { projectName: 'Local Dukaan Finder', overallScore: 65, verdict: 'needs_fixes' },
      {
        fetchFn: async (_url, options) => {
          assert.equal(options.headers['User-Agent'], WEBHOOK_USER_AGENT);
          return { ok: false, status: 429, headers: new Headers() };
        },
        validator: async (url) => ({ valid: true, url }),
      }
    );
    assert.equal(releaseGateRes.sent, false);
    assert.equal(releaseGateRes.status, 429);
    assert.match(releaseGateRes.error, /Retry shortly/);
  });

  it('rejects ZIP archives exceeding 500 entries before extracting files to disk', async () => {
    const zip = new AdmZip();
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i += 1) {
      zip.addFile(`src/file-${i}.js`, Buffer.from('export const x = 1;\n'));
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-zip-cap-'));
    try {
      await assert.rejects(extractZipSafely(zip.toBuffer(), tmpDir), (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /500/);
        return true;
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects ZIP archives exceeding 50 MB total uncompressed size before extracting', async () => {
    const zip = new AdmZip();
    // Repeating zero buffer compresses tiny (~55 KB) while declaring 51 MB uncompressed size
    zip.addFile('huge-bundle.js', Buffer.alloc(51 * 1024 * 1024, 0));

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-zip-bomb-'));
    try {
      await assert.rejects(extractZipSafely(zip.toBuffer(), tmpDir), (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /50 MB/);
        return true;
      });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
