import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  '0.0.0.0',
  'metadata.google.internal',
]);

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b, c] = parts;

  if (a === 0) return true;                          // 0.0.0.0/8 (Current network)
  if (a === 10) return true;                         // 10.0.0.0/8 (Private LAN)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (Carrier-grade NAT)
  if (a === 127) return true;                        // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 (Cloud metadata / Link-local)
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12 (Private LAN)
  if (a === 192 && b === 0 && c === 0) return true;  // 192.0.0.0/24 (IETF Protocol)
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16 (Private LAN)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmarking)
  if (a >= 224) return true;                         // 224.0.0.0/4 (Multicast & Reserved)

  return false;
}

function isPrivateIPv6(ip) {
  const normalized = ip.toLowerCase();

  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe80:')) return true; // Link-local
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // Unique local (fc00::/7)

  // Handle IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1)
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isPrivateIPv4(mappedV4);
    }
  }

  return false;
}

function isBlockedIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIPv4(ip);
  if (version === 6) return isPrivateIPv6(ip);
  return true;
}

export async function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    throw new Error('Invalid live URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS protocols are permitted');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Target hostname is blocked by SSRF security policy');
  }

  // Direct IP literal check
  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) {
      throw new Error('Private or reserved IP addresses are blocked');
    }
    return { url: parsed.toString(), parsed, resolvedIps: [hostname] };
  }

  // DNS resolution check before any downstream probe runs
  let records;
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('Domain DNS lookup failed');
  }

  if (!records || records.length === 0) {
    throw new Error('Unable to resolve target domain');
  }

  for (const record of records) {
    if (isBlockedIp(record.address)) {
      throw new Error('Target domain resolves to a private or restricted IP address');
    }
  }

  return {
    url: parsed.toString(),
    parsed,
    resolvedIps: records.map((r) => r.address),
  };
}

export async function ssrfGuard(req, res, next) {
  const rawUrl = req.body?.live_url ?? req.body?.url;

  // Skip check when live_url is optional and omitted
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
    return next();
  }

  try {
    const target = await validatePublicUrl(rawUrl);
    req.validatedTarget = { url: target.url, resolvedIps: target.resolvedIps };
    return next();
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
}
