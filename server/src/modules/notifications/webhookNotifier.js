import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';

const WEBHOOK_TIMEOUT_MS = 5000;

function isPrivateOrReservedIp(ip) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);

  if (version === 4) {
    const [a, b] = clean.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(clean.slice(7));
    }
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) {
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Validates that a webhook URL is a safe external HTTPS destination
 * (Discord, Slack, or external HTTPS endpoint) with no private/loopback DNS resolution.
 */
export async function validateWebhookUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Webhook URL is required.' };
  }
  if (trimmed.length > 512) {
    return { valid: false, error: 'Webhook URL must be 512 characters or fewer.' };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid webhook URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Webhook URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Webhook URL must not contain embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    net.isIP(host) !== 0
  ) {
    return { valid: false, error: 'Webhook host must be a public domain name.' };
  }

  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) {
      return { valid: false, error: 'Unable to resolve webhook hostname.' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { valid: false, error: 'Webhook hostname resolves to a blocked private/internal IP.' };
      }
    }
  } catch {
    return { valid: false, error: 'DNS lookup failed for webhook hostname.' };
  }

  return { valid: true, url: parsed.toString(), resolvedAddresses: records };
}

export function maskWebhookUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return `${parsed.origin}/***`;
    }
    const last = segments[segments.length - 1];
    const maskedLast = last.length > 6 ? `${last.slice(0, 4)}...${last.slice(-4)}` : '****';
    const prefixPath = segments.slice(0, -1).join('/');
    return `${parsed.origin}/${prefixPath ? `${prefixPath}/` : ''}${maskedLast}`;
  } catch {
    return 'https://***';
  }
}

function detectWebhookProvider(parsedUrl) {
  const host = parsedUrl.hostname.toLowerCase();
  if (
    (host === 'discord.com' ||
      host.endsWith('.discord.com') ||
      host === 'discordapp.com' ||
      host.endsWith('.discordapp.com')) &&
    parsedUrl.pathname.startsWith('/api/webhooks/')
  ) {
    return 'discord';
  }
  if (host === 'hooks.slack.com') {
    return 'slack';
  }
  return 'generic';
}

function buildWebhookPayload(provider, event) {
  const {
    projectName = 'Untitled Project',
    overallScore = 0,
    verdict = 'needs_fixes',
    previousScore = null,
    delta = null,
    criticalCount = 0,
    highCount = 0,
    reason = '',
    reportUrl = '',
    isTest = false,
  } = event;

  const verdictLabel = String(verdict || 'needs_fixes').toUpperCase().replace('_', ' ');
  const deltaText =
    typeof previousScore === 'number' && typeof delta === 'number'
      ? ` (${previousScore} → ${overallScore}, ${delta >= 0 ? `+${delta}` : delta})`
      : '';

  const headline = isTest
    ? `ShipCheck Webhook Connected — ${projectName}`
    : `ShipCheck Release Alert: ${projectName} [${verdictLabel}]`;

  const summaryLines = [
    `Score: ${overallScore}/100${deltaText}`,
    `Critical / High Issues: ${criticalCount} critical, ${highCount} high`,
    reason ? `Trigger: ${reason}` : null,
    reportUrl ? `Report: ${reportUrl}` : null,
  ].filter(Boolean);

  if (provider === 'discord') {
    const embedColor = isTest
      ? 0x10b981 // emerald
      : verdict === 'blocked'
        ? 0xef4444 // red
        : 0xf59e0b; // amber

    return {
      username: 'ShipCheck Gate',
      embeds: [
        {
          title: headline,
          description: summaryLines.join('\n'),
          color: embedColor,
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  if (provider === 'slack') {
    return {
      text: `${headline}\n${summaryLines.map((line) => `• ${line}`).join('\n')}`,
    };
  }

  return {
    source: 'shipcheck',
    event: isTest ? 'webhook.test' : 'scan.release_alert',
    project_name: projectName,
    overall_score: overallScore,
    verdict,
    previous_score: previousScore,
    delta,
    critical_count: criticalCount,
    high_count: highCount,
    reason,
    report_url: reportUrl,
    timestamp: new Date().toISOString(),
  };
}

export async function sendReleaseGateWebhook(rawUrl, event = {}) {
  const validation = await validateWebhookUrl(rawUrl);
  if (!validation.valid) {
    return { sent: false, error: validation.error };
  }

  const parsed = new URL(validation.url);
  const provider = detectWebhookProvider(parsed);
  const payload = buildWebhookPayload(provider, event);

  try {
    const response = await new Promise((resolve, reject) => {
      const request = https.request(
        validation.url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'ShipCheck-Webhook/3.0',
          },
          lookup: (_hostname, options, callback) => {
            const addresses = validation.resolvedAddresses.filter(
              (record) => !options.family || record.family === options.family
            );
            if (options.all) {
              return callback(null, addresses);
            }
            if (addresses.length === 0) {
              return callback(new Error('No validated webhook address matches the requested family.'));
            }
            return callback(null, addresses[0].address, addresses[0].family);
          },
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        },
        (incomingResponse) => {
          incomingResponse.resume();
          incomingResponse.on('end', () => resolve({ status: incomingResponse.statusCode || 0 }));
          incomingResponse.on('error', reject);
        }
      );

      request.on('error', reject);
      request.end(JSON.stringify(payload));
    });

    if (response.status < 200 || response.status >= 300) {
      return {
        sent: false,
        provider,
        status: response.status,
        error: `Webhook endpoint returned HTTP ${response.status}.`,
      };
    }

    return {
      sent: true,
      provider,
      status: response.status,
    };
  } catch (err) {
    return {
      sent: false,
      provider,
      error: err?.message || 'Webhook delivery failed.',
    };
  }
}
