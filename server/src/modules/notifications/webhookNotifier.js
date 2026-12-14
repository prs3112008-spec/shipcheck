import dns from 'node:dns/promises';
import net from 'node:net';

const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_USER_AGENT =
  'ShipCheck-ReleaseGate/5.1 (+https://shipcheck-sigma.vercel.app)';
const ALLOWED_WEBHOOK_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
  'hooks.slack.com',
  'hooks.zapier.com',
  'hook.eu1.make.com',
  'hook.eu2.make.com',
  'hook.us1.make.com',
  'hook.us2.make.com',
]);

export function isAllowedWebhookHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  return ALLOWED_WEBHOOK_HOSTS.has(host);
}

function parseIPv6Words(ip) {
  let address = ip;
  if (address.includes('%')) return null;

  if (address.includes('.')) {
    const separator = address.lastIndexOf(':');
    const ipv4 = address.slice(separator + 1);
    if (!net.isIPv4(ipv4)) return null;
    const [a, b, c, d] = ipv4.split('.').map(Number);
    address = `${address.slice(0, separator)}:${((a << 8) | b).toString(16)}:${(
      (c << 8) |
      d
    ).toString(16)}`;
  }

  const sections = address.split('::');
  if (sections.length > 2) return null;
  const left = sections[0] ? sections[0].split(':') : [];
  const right = sections.length === 2 && sections[1] ? sections[1].split(':') : [];
  const zeroCount = 8 - left.length - right.length;
  if ((sections.length === 1 && zeroCount !== 0) || (sections.length === 2 && zeroCount < 1)) {
    return null;
  }

  const words = [
    ...left,
    ...Array(zeroCount).fill('0'),
    ...right,
  ];
  if (words.length !== 8 || words.some((word) => !/^[a-f0-9]{1,4}$/i.test(word))) {
    return null;
  }
  return words.map((word) => Number.parseInt(word, 16));
}

function isPrivateOrReservedIp(ip) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);

  if (version === 4) {
    const [a, b, c] = clean.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
    if (a === 192 && b === 0 && c === 2) return true; // Documentation
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 88 && c === 99) return true; // Deprecated 6to4 relay
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // Documentation
    if (a === 203 && b === 0 && c === 113) return true; // Documentation
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (version === 6) {
    const words = parseIPv6Words(clean);
    if (!words) return true;

    if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
      const [first, second, third, fourth] = [
        words[6] >> 8,
        words[6] & 0xff,
        words[7] >> 8,
        words[7] & 0xff,
      ];
      return isPrivateOrReservedIp(`${first}.${second}.${third}.${fourth}`);
    }

    if (words.slice(0, 6).every((word) => word === 0)) return true;
    if ((words[0] & 0xfe00) === 0xfc00) return true; // Unique local
    if ((words[0] & 0xffc0) === 0xfe80) return true; // Link-local
    if ((words[0] & 0xffc0) === 0xfec0) return true; // Site-local
    if ((words[0] & 0xff00) === 0xff00) return true; // Multicast

    if ((words[0] & 0xe000) !== 0x2000) return true; // Not global unicast
    if (words[0] === 0x2001 && words[1] === 0x0000) return true; // Teredo
    if (words[0] === 0x2001 && words[1] === 0x0002) return true; // Benchmarking
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true; // Documentation
    if (
      words[0] === 0x2001 &&
      ((words[1] & 0xfff0) === 0x0010 || (words[1] & 0xfff0) === 0x0020)
    ) {
      return true; // ORCHID
    }
    if (words[0] === 0x3fff && (words[1] & 0xf000) === 0) return true; // Documentation
    if (words[0] === 0x2002) {
      const embeddedIpv4 = `${words[1] >> 8}.${words[1] & 0xff}.${words[2] >> 8}.${words[2] & 0xff}`;
      if (isPrivateOrReservedIp(embeddedIpv4)) return true;
    }

    return false;
  }

  return true;
}

/**
 * Synchronously validates webhook URL syntax, HTTPS requirement, and domain allowlist.
 */
export function validateWebhookUrlFormat(rawUrl) {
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

  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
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

  if (!isAllowedWebhookHost(host)) {
    return {
      valid: false,
      error:
        'Webhook host must be an official HTTPS Discord, Slack, Zapier, or Make webhook domain.',
    };
  }

  return { valid: true, url: parsed.toString(), host };
}

/**
 * Validates that a webhook URL is a safe official HTTPS destination
 * with no private/loopback DNS resolution.
 */
export async function validateWebhookUrl(rawUrl) {
  const formatCheck = validateWebhookUrlFormat(rawUrl);
  if (!formatCheck.valid) {
    return formatCheck;
  }

  const host = formatCheck.host;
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

  return { valid: true, url: formatCheck.url };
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

export function buildTestWebhookPingPayload(webhookUrl, projectName = 'Project') {
  const formatCheck = validateWebhookUrlFormat(webhookUrl);
  if (!formatCheck.valid) {
    const err = new Error(formatCheck.error);
    err.statusCode = 400;
    throw err;
  }

  const cleanProjectName = String(projectName || '').trim() || 'Project';
  const host = formatCheck.host;
  const isDiscordHost =
    host === 'discord.com' ||
    host === 'discordapp.com' ||
    host === 'ptb.discord.com' ||
    host === 'canary.discord.com';

  const messageText = `✅ ShipCheck Release Gate: Webhook verified for ${cleanProjectName}.`;
  const payload = isDiscordHost
    ? { content: messageText }
    : {
        text: messageText,
        event: 'webhook.test',
        project: cleanProjectName,
      };

  return { url: formatCheck.url, payload };
}

export function buildWebhookHttpError(response) {
  if (response.status === 429) {
    const rawRetry = String(response.headers?.get?.('retry-after') || '').trim();
    const numericRetry = Number(rawRetry);
    const retryWindow =
      rawRetry && Number.isFinite(numericRetry) && numericRetry >= 0
        ? `in ${Math.ceil(numericRetry)}s`
        : 'shortly';
    return {
      statusCode: 429,
      message: `Webhook endpoint rate-limited (HTTP 429). Retry ${retryWindow} — Discord may briefly throttle shared cloud IPs.`,
    };
  }

  return {
    statusCode: 400,
    message: `Webhook endpoint returned HTTP ${response.status}.`,
  };
}

export async function sendTestWebhookPing(
  webhookUrl,
  projectName = 'Project',
  { fetchFn = fetch, validator = validateWebhookUrl } = {}
) {
  const validation = await validator(webhookUrl);
  if (!validation.valid) {
    const err = new Error(validation.error);
    err.statusCode = 400;
    throw err;
  }

  const { url, payload } = buildTestWebhookPingPayload(validation.url, projectName);

  let response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEBHOOK_USER_AGENT,
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
  } catch (err) {
    const networkErr = new Error(err?.message || 'Webhook test ping failed.');
    networkErr.statusCode = 502;
    throw networkErr;
  }

  if (!response.ok) {
    const httpErr = buildWebhookHttpError(response);
    const statusErr = new Error(httpErr.message);
    statusErr.statusCode = httpErr.statusCode;
    throw statusErr;
  }

  return {
    ok: true,
    status: response.status,
  };
}

export async function sendReleaseGateWebhook(
  rawUrl,
  event = {},
  { fetchFn = fetch, validator = validateWebhookUrl } = {}
) {
  let provider;
  try {
    const validation = await validator(rawUrl);
    if (!validation.valid) {
      return { sent: false, error: validation.error };
    }

    const parsed = new URL(validation.url);
    provider = detectWebhookProvider(parsed);
    const payload = buildWebhookPayload(provider, event);
    const response = await fetchFn(validation.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': WEBHOOK_USER_AGENT,
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });

    if (!response.ok) {
      const httpErr = buildWebhookHttpError(response);
      return {
        sent: false,
        provider,
        status: response.status,
        error: httpErr.message,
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
