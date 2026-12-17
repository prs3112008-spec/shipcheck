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

const SENSITIVE_KEY_REGEX =
  /(password|passwd|secret|ssn|cvv|card|private_key|api_key|otp|pin|token)/i;

const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const SEVEN_DAYS_SEC = 7 * 24 * 60 * 60;

function decodeBase64UrlJson(segment) {
  if (typeof segment !== 'string' || !segment) return null;
  try {
    const json = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Inspects a JWT header and claim structure completely in memory.
 * Never persists, logs, or outputs the raw token or claim values.
 */
export function inspectJwtInMemory(
  rawToken,
  { targetLocation = 'Bearer JWT Token', nowSeconds = Math.floor(Date.now() / 1000) } = {}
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

  const headerObj = decodeBase64UrlJson(parts[0]);
  const payloadObj = decodeBase64UrlJson(parts[1]);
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

  // Header checks
  if (!algRaw) {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: 'JWT missing signing algorithm ("alg") header',
      description: 'The JWT header does not declare an explicit signing algorithm.',
      target_location: targetLocation,
      remediation_hint: 'Enforce an explicit allowlisted signing algorithm such as RS256 or ES256 when verifying tokens.',
    });
  } else if (algUpper === 'NONE') {
    findings.push({
      module: 'liveProbe',
      severity: 'critical',
      title: 'JWT uses unsigned "alg: none" algorithm',
      description:
        'Unsigned "alg: none" JWTs allow attackers to forge arbitrary claims without a signing key.',
      target_location: targetLocation,
      remediation_hint:
        'Reject "alg: none" strictly in your JWT verifier and specify an explicit asymmetric or strong HMAC algorithm.',
    });
  } else if (!KNOWN_ALGS.has(algRaw)) {
    findings.push({
      module: 'liveProbe',
      severity: 'medium',
      title: `JWT uses unrecognized algorithm "${algRaw}"`,
      description: 'Non-standard JWT signing algorithms may indicate custom or misconfigured verification.',
      target_location: targetLocation,
      remediation_hint: 'Restrict JWT signing and verification strictly to standard algorithms (e.g., RS256, ES256, HS256).',
    });
  } else if (algRaw.startsWith('HS')) {
    findings.push({
      module: 'liveProbe',
      severity: 'info',
      title: `JWT uses symmetric ${algRaw} signing`,
      description:
        'Symmetric HMAC JWTs share the same secret key for signing and verification across services.',
      target_location: targetLocation,
      remediation_hint:
        'Ensure your HMAC secret has high entropy (>= 256 bits) and never share it with untrusted consumers; prefer RS256/ES256 for multi-service architectures.',
    });
  }

  if (dangerousHeaders.length > 0) {
    findings.push({
      module: 'liveProbe',
      severity: 'high',
      title: `JWT header contains risky key reference (${dangerousHeaders.join(', ')})`,
      description:
        'Embedded or remote key headers (jwk/jku/x5u) can enable key-injection or SSRF bypasses if trusted by a verifier.',
      target_location: targetLocation,
      remediation_hint:
        'Ignore jwk, jku, and x5u headers during verification and resolve keys strictly from a trusted local/static JWKS keystore.',
    });
  }

  // Claim checks (timestamps & structure only)
  const presentKeys = Object.keys(payloadObj);
  const sensitiveKeys = presentKeys.filter((k) => SENSITIVE_KEY_REGEX.test(k));
  const iat = typeof payloadObj.iat === 'number' && Number.isFinite(payloadObj.iat) ? payloadObj.iat : null;
  const exp = typeof payloadObj.exp === 'number' && Number.isFinite(payloadObj.exp) ? payloadObj.exp : null;
  const nbf = typeof payloadObj.nbf === 'number' && Number.isFinite(payloadObj.nbf) ? payloadObj.nbf : null;
  const lifetimeSeconds = exp !== null && iat !== null && exp >= iat ? exp - iat : null;
  const isExpired = exp !== null ? exp <= nowSeconds : false;

  if (exp === null) {
    findings.push({
      module: 'liveProbe',
      severity: 'high',
      title: 'JWT missing expiration ("exp") claim',
      description:
        'Tokens without an "exp" timestamp remain valid indefinitely unless explicitly revoked server-side.',
      target_location: targetLocation,
      remediation_hint: 'Always issue JWTs with short-lived "exp" timestamps (e.g., 15 minutes to 24 hours).',
    });
  } else {
    if (lifetimeSeconds !== null && lifetimeSeconds > THIRTY_DAYS_SEC) {
      findings.push({
        module: 'liveProbe',
        severity: 'medium',
        title: 'JWT lifetime exceeds 30 days',
        description: `The token validity window spans ~${Math.round(lifetimeSeconds / 86400)} days, enlarging exposure if stolen.`,
        target_location: targetLocation,
        remediation_hint:
          'Reduce access token TTL (e.g., 15–60 minutes) and use rotating HttpOnly refresh tokens for long sessions.',
      });
    } else if (lifetimeSeconds !== null && lifetimeSeconds > SEVEN_DAYS_SEC) {
      findings.push({
        module: 'liveProbe',
        severity: 'low',
        title: 'JWT lifetime exceeds 7 days',
        description: `The token validity window spans ~${Math.round(lifetimeSeconds / 86400)} days.`,
        target_location: targetLocation,
        remediation_hint: 'Consider shorter access token TTLs paired with refresh token rotation.',
      });
    }

    if (isExpired) {
      findings.push({
        module: 'liveProbe',
        severity: 'info',
        title: 'Inspected JWT is already expired',
        description: 'The token "exp" timestamp is in the past.',
        target_location: targetLocation,
        remediation_hint: 'Mint a fresh short-lived token if testing authenticated endpoints.',
      });
    }
  }

  const missingAdvisoryClaims = ['iss', 'aud', 'iat'].filter(
    (claim) => payloadObj[claim] === undefined
  );
  if (missingAdvisoryClaims.length > 0) {
    findings.push({
      module: 'liveProbe',
      severity: 'info',
      title: `JWT missing standard claims (${missingAdvisoryClaims.join(', ')})`,
      description:
        'Declaring issuer (iss), audience (aud), and issued-at (iat) helps prevent cross-service token replay.',
      target_location: targetLocation,
      remediation_hint:
        'Include and verify iss, aud, and iat claims in production authentication middleware.',
    });
  }

  if (sensitiveKeys.length > 0) {
    findings.push({
      module: 'liveProbe',
      severity: 'high',
      title: `JWT payload contains sensitive claim keys (${sensitiveKeys.join(', ')})`,
      description:
        'JWT payloads are base64url-encoded—not encrypted—and readable by anyone holding the token. Detected sensitive key names (values omitted).',
      target_location: targetLocation,
      remediation_hint:
        'Strip secrets, passwords, OTPs, and sensitive PII from JWT payloads; keep only opaque IDs and role scopes.',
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
