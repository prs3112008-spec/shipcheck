const KNOWN_ALGS = new Set([
  'HS256',
  'HS384',
  'HS512',
  'RS256',
  'RS384',
  'RS512',
  'ES256',
  'ES384',
  'ES512',
  'PS256',
  'PS384',
  'PS512',
  'EdDSA',
]);

export const JWT_FORMAT_ERROR_MESSAGE =
  "Could not decode a valid 3-segment JWT (header.payload.signature). Signed tokens already include 2 dots; for unsigned 'alg: none' test tokens, keep the trailing dot (header.payload.).";

const SENSITIVE_KEY_REGEX =
  /(password|passwd|secret|ssn|cvv|card|private_key|api_key|otp|pin|token)/i;

const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const SEVEN_DAYS_SEC = 7 * 24 * 60 * 60;

function decodeBase64UrlJsonBrowser(segment) {
  if (typeof segment !== 'string' || !segment) return null;
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    const json = new TextDecoder('utf-8').decode(bytes);
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Inspects a JWT strictly inside browser memory without transmitting or storing it.
 */
export function inspectJwtInMemory(
  rawToken,
  { nowSeconds = Math.floor(Date.now() / 1000) } = {}
) {
  const normalized = String(rawToken || '')
    .trim()
    .replace(/^Bearer\s+/i, '');

  const parts = normalized.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    return {
      validFormat: false,
      header: null,
      claims: null,
      findings: [],
    };
  }

  const headerObj = decodeBase64UrlJsonBrowser(parts[0]);
  const payloadObj = decodeBase64UrlJsonBrowser(parts[1]);
  if (!headerObj || !payloadObj) {
    return {
      validFormat: false,
      header: null,
      claims: null,
      findings: [],
    };
  }

  const findings = [];
  const algRaw = headerObj.alg === undefined ? '' : String(headerObj.alg).trim();
  const algUpper = algRaw.toUpperCase();
  const dangerousHeaders = ['jwk', 'jku', 'x5u'].filter((k) =>
    Object.prototype.hasOwnProperty.call(headerObj, k)
  );

  if (!algRaw) {
    findings.push({
      severity: 'medium',
      title: 'JWT missing signing algorithm ("alg") header',
      description: 'The JWT header does not declare an explicit signing algorithm.',
      remediation_hint: 'Enforce an explicit allowlisted algorithm such as RS256 or ES256.',
    });
  } else if (algUpper === 'NONE') {
    findings.push({
      severity: 'critical',
      title: 'JWT uses unsigned "alg: none" algorithm',
      description:
        'Unsigned "alg: none" tokens allow attackers to forge arbitrary payloads without a key.',
      remediation_hint: 'Reject "alg: none" strictly in your JWT verification middleware.',
    });
  } else if (!KNOWN_ALGS.has(algRaw)) {
    findings.push({
      severity: 'medium',
      title: `JWT uses unrecognized algorithm "${algRaw}"`,
      description: 'Unrecognized signing algorithms may indicate custom or misconfigured verification.',
      remediation_hint: 'Restrict JWT verification to standard algorithms like RS256, ES256, or HS256.',
    });
  } else if (algRaw.startsWith('HS')) {
    findings.push({
      severity: 'info',
      title: `JWT uses symmetric ${algRaw} signing`,
      description:
        'Symmetric HMAC JWTs share one signing secret across verification services.',
      remediation_hint:
        'Use >= 256-bit HMAC secrets, or prefer asymmetric RS256/ES256 keys across services.',
    });
  }

  if (dangerousHeaders.length > 0) {
    findings.push({
      severity: 'high',
      title: `JWT header contains risky key reference (${dangerousHeaders.join(', ')})`,
      description:
        'Embedded or remote key headers (jwk/jku/x5u) can expose verifiers to key injection or SSRF.',
      remediation_hint: 'Ignore jwk/jku/x5u headers and load keys only from a pinned local keystore.',
    });
  }

  const presentKeys = Object.keys(payloadObj);
  const sensitiveKeys = presentKeys.filter((k) => SENSITIVE_KEY_REGEX.test(k));
  const iat = typeof payloadObj.iat === 'number' && Number.isFinite(payloadObj.iat) ? payloadObj.iat : null;
  const exp = typeof payloadObj.exp === 'number' && Number.isFinite(payloadObj.exp) ? payloadObj.exp : null;
  const nbf = typeof payloadObj.nbf === 'number' && Number.isFinite(payloadObj.nbf) ? payloadObj.nbf : null;
  const lifetimeSeconds = exp !== null && iat !== null && exp >= iat ? exp - iat : null;
  const isExpired = exp !== null ? exp <= nowSeconds : false;

  if (exp === null) {
    findings.push({
      severity: 'high',
      title: 'JWT missing expiration ("exp") claim',
      description: 'Tokens without an "exp" claim remain valid forever unless explicitly revoked.',
      remediation_hint: 'Issue short-lived access tokens (15–60 min) with explicit "exp" timestamps.',
    });
  } else {
    if (lifetimeSeconds !== null && lifetimeSeconds > THIRTY_DAYS_SEC) {
      findings.push({
        severity: 'medium',
        title: 'JWT lifetime exceeds 30 days',
        description: `The token TTL spans ~${Math.round(lifetimeSeconds / 86400)} days.`,
        remediation_hint: 'Shorten access token TTL and rotate via HttpOnly refresh cookies.',
      });
    } else if (lifetimeSeconds !== null && lifetimeSeconds > SEVEN_DAYS_SEC) {
      findings.push({
        severity: 'low',
        title: 'JWT lifetime exceeds 7 days',
        description: `The token TTL spans ~${Math.round(lifetimeSeconds / 86400)} days.`,
        remediation_hint: 'Use shorter-lived access tokens where practical.',
      });
    }

    if (isExpired) {
      findings.push({
        severity: 'info',
        title: 'Inspected JWT is already expired',
        description: 'The token "exp" timestamp is in the past.',
        remediation_hint: 'Mint a fresh token before probing authenticated endpoints.',
      });
    }
  }

  const missingAdvisoryClaims = ['iss', 'aud', 'iat'].filter(
    (claim) => payloadObj[claim] === undefined
  );
  if (missingAdvisoryClaims.length > 0) {
    findings.push({
      severity: 'info',
      title: `JWT missing standard claims (${missingAdvisoryClaims.join(', ')})`,
      description: 'Declaring iss, aud, and iat strengthens cross-service token validation.',
      remediation_hint: 'Include iss, aud, and iat claims when signing tokens.',
    });
  }

  if (sensitiveKeys.length > 0) {
    findings.push({
      severity: 'high',
      title: `JWT payload contains sensitive claim keys (${sensitiveKeys.join(', ')})`,
      description:
        'JWT payloads are readable by any holder without the signing key. Sensitive keys were detected (values omitted).',
      remediation_hint: 'Remove passwords, secrets, OTPs, and sensitive PII from JWT payloads.',
    });
  }

  return {
    validFormat: true,
    header: {
      alg: algRaw || null,
      typ: typeof headerObj.typ === 'string' ? headerObj.typ : null,
      hasKid: typeof headerObj.kid === 'string' && headerObj.kid.length > 0,
      dangerousHeaders,
    },
    claims: {
      presentKeys,
      sensitiveKeys,
      iat,
      exp,
      nbf,
      lifetimeSeconds,
      isExpired,
    },
    findings,
  };
}
