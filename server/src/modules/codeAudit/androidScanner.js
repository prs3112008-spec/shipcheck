import fs from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

export const MAX_APK_ENTRIES = 500;
export const MAX_APK_UNCOMPRESSED_BYTES = 120 * 1024 * 1024; // 120 MB ceiling for multi-dex APKs

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.gradle',
  '.idea',
  '.cxx',
  'captures',
]);

const MAX_SOURCE_FILE_BYTES = 512 * 1024;
const MAX_SOURCE_FILES = 1500;
const MAX_DEX_SCAN_BYTES = 16 * 1024 * 1024;

const SEVERITY_DEDUCTION = {
  critical: 30,
  high: 18,
  medium: 10,
  low: 4,
  info: 0,
};

function createArchiveError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

/**
 * Extracts printable ASCII/UTF-8 and UTF-16LE string runs from compiled DEX/AXML/cert binaries.
 */
export function extractReadableStrings(buffer, minLength = 4) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
  const parts = [];

  // Pass 1: ASCII / UTF-8 printable runs
  let start = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    const b = buffer[i];
    const printable = (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d;
    if (printable) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      if (i - start >= minLength) {
        parts.push(buffer.subarray(start, i).toString('utf8'));
      }
      start = -1;
    }
  }
  if (start !== -1 && buffer.length - start >= minLength) {
    parts.push(buffer.subarray(start).toString('utf8'));
  }

  // Pass 2: UTF-16LE ASCII-interleaved runs (used inside Android binary AXML string pools)
  let utf16Chars = [];
  for (let i = 0; i + 1 < buffer.length; i += 2) {
    const lo = buffer[i];
    const hi = buffer[i + 1];
    if (hi === 0 && lo >= 0x20 && lo <= 0x7e) {
      utf16Chars.push(String.fromCharCode(lo));
    } else {
      if (utf16Chars.length >= minLength) {
        parts.push(utf16Chars.join(''));
      }
      utf16Chars = [];
    }
  }
  if (utf16Chars.length >= minLength) {
    parts.push(utf16Chars.join(''));
  }

  return parts.join('\n');
}

/**
 * Parses compiled Android binary XML (AXML) chunks into a lightweight pseudo-XML string
 * so debuggable/allowBackup/usesCleartextTraffic/exported flags are inspected accurately.
 */
function decodeBinaryAxmlAttributes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return '';
  // AXML header: RES_XML_TYPE = 0x0003
  if (buffer.readUInt16LE(0) !== 0x0003) return '';

  const headerSize = buffer.readUInt16LE(2);
  let offset = headerSize;
  let strings = [];

  if (offset + 8 > buffer.length || buffer.readUInt16LE(offset) !== 0x0001) {
    return '';
  }

  // Parse RES_STRING_POOL_TYPE (0x0001)
  const poolChunkSize = buffer.readUInt32LE(offset + 4);
  const stringCount = buffer.readUInt32LE(offset + 8);
  const flags = buffer.readUInt32LE(offset + 16);
  const stringsStart = buffer.readUInt32LE(offset + 20);
  const isUtf8 = (flags & (1 << 8)) !== 0;
  const offsetsBase = offset + 28;
  const dataBase = offset + stringsStart;

  for (let i = 0; i < stringCount; i += 1) {
    if (offsetsBase + i * 4 + 4 > buffer.length) break;
    const relOffset = buffer.readUInt32LE(offsetsBase + i * 4);
    let pos = dataBase + relOffset;
    if (pos >= buffer.length) {
      strings.push('');
      continue;
    }

    if (isUtf8) {
      // Skip UTF-16 char length varint, then read UTF-8 byte length varint
      if (pos < buffer.length && (buffer[pos] & 0x80) !== 0) pos += 2;
      else pos += 1;
      let byteLen = 0;
      if (pos < buffer.length) {
        if ((buffer[pos] & 0x80) !== 0 && pos + 1 < buffer.length) {
          byteLen = ((buffer[pos] & 0x7f) << 8) | buffer[pos + 1];
          pos += 2;
        } else {
          byteLen = buffer[pos];
          pos += 1;
        }
      }
      strings.push(buffer.subarray(pos, Math.min(buffer.length, pos + byteLen)).toString('utf8'));
    } else {
      let charLen = 0;
      if (pos + 2 <= buffer.length) {
        const first = buffer.readUInt16LE(pos);
        if ((first & 0x8000) !== 0 && pos + 4 <= buffer.length) {
          charLen = ((first & 0x7fff) << 16) | buffer.readUInt16LE(pos + 2);
          pos += 4;
        } else {
          charLen = first;
          pos += 2;
        }
      }
      strings.push(
        buffer.subarray(pos, Math.min(buffer.length, pos + charLen * 2)).toString('utf16le')
      );
    }
  }

  offset += poolChunkSize;
  const reconstructedLines = [];
  const openElements = [];

  while (offset + 8 <= buffer.length) {
    const chunkType = buffer.readUInt16LE(offset);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkSize < 8 || offset + chunkSize > buffer.length) break;

    if (chunkType === 0x0102 && offset + 36 <= buffer.length) {
      // RES_XML_START_ELEMENT_TYPE
      const nameIdx = buffer.readInt32LE(offset + 20);
      const attrCount = buffer.readUInt16LE(offset + 28);
      const tagName = strings[nameIdx] || 'element';
      const attrs = [];
      const attrBase = offset + 36;

      for (let a = 0; a < attrCount; a += 1) {
        const rec = attrBase + a * 20;
        if (rec + 20 > offset + chunkSize) break;
        const attrNameIdx = buffer.readInt32LE(rec + 4);
        const rawValueIdx = buffer.readInt32LE(rec + 8);
        const valueType = buffer.readUInt8(rec + 15);
        const valueData = buffer.readInt32LE(rec + 16);

        const attrName = strings[attrNameIdx] || '';
        if (!attrName) continue;

        let val = '';
        if (rawValueIdx >= 0 && rawValueIdx < strings.length) {
          val = strings[rawValueIdx];
        } else if (valueType === 0x12) {
          val = valueData !== 0 ? 'true' : 'false';
        } else if (valueType === 0x10 || valueType === 0x11) {
          val = String(valueData);
        }
        attrs.push(`android:${attrName}="${val}"`);
      }

      const opening = `<${tagName}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
      reconstructedLines.push(opening);
      openElements.push(tagName);
    } else if (chunkType === 0x0103 && offset + 24 <= buffer.length) {
      const nameIdx = buffer.readInt32LE(offset + 20);
      const tagName = strings[nameIdx] || openElements.pop() || 'element';
      reconstructedLines.push(`</${tagName}>`);
    }

    offset += chunkSize;
  }

  return reconstructedLines.join('\n');
}

function addFinding(findings, seenKeys, finding) {
  const key = `${finding.title}::${finding.target_location}`;
  if (seenKeys.has(key)) return;
  seenKeys.add(key);
  findings.push({
    module: 'androidAudit',
    ...finding,
  });
}

const SECRET_RULES = [
  {
    name: 'Private Cryptographic Key',
    severity: 'critical',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g,
    remediation: 'Remove private keys from APK assets and source files immediately and rotate the key pair.',
  },
  {
    name: 'AWS Access Key ID',
    severity: 'critical',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    remediation: 'Revoke the AWS key in IAM and use temporary STS credentials from a backend API instead.',
  },
  {
    name: 'Stripe Live Secret Key',
    severity: 'critical',
    regex: /\b(?:sk|rk)_live_[0-9a-zA-Z]{24,}\b/g,
    remediation: 'Revoke this Stripe secret key and move payment intent creation exclusively to your backend server.',
  },
  {
    name: 'OpenAI / Anthropic / GitHub Secret Token',
    severity: 'critical',
    regex: /\b(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    remediation: 'Revoke the leaked token and proxy third-party API calls through an authenticated backend.',
  },
  {
    name: 'Google / Firebase API Key',
    severity: 'high',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    remediation: 'Restrict this Google/Firebase API key by Android package name & SHA-1 certificate fingerprint, and enforce Firebase Security Rules.',
  },
  {
    name: 'Hardcoded JWT / Supabase Service Key or Bearer Token',
    severity: 'high',
    regex: /\beyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g,
    remediation: 'Remove hardcoded JWT or service-role tokens from Android resources/code and obtain short-lived session tokens after login.',
  },
  {
    name: 'Hardcoded API Secret Assignment',
    severity: 'high',
    regex: /\b(?:API_SECRET|SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|BEARER_TOKEN|FIREBASE_SERVER_KEY|AUTHORIZATION_TOKEN)\b\s*[:=]\s*["']([^"'\s]{10,})["']/gi,
    remediation: 'Move sensitive API secrets to a backend server rather than shipping them inside the Android binary or Gradle config.',
  },
];

const PLACEHOLDER_TOKENS = [
  'example',
  'placeholder',
  'your_',
  'replace_',
  'dummy',
  'changeme',
  'xxxxxx',
  'test_token',
];

function scanSecretsInText(text, targetLocation, findings, seenKeys) {
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(text)) !== null) {
      const sample = (match[1] || match[0] || '').toLowerCase();
      if (PLACEHOLDER_TOKENS.some((hint) => sample.includes(hint))) {
        continue;
      }

      addFinding(findings, seenKeys, {
        severity: rule.severity,
        title: `Hardcoded ${rule.name} in Android artifact`,
        description: `Detected ${rule.name} inside ${targetLocation}, which anyone can extract from a decompiled APK or repository.`,
        target_location: targetLocation,
        remediation_hint: rule.remediation,
        ai_fix_prompt: `Remove the hardcoded ${rule.name} from ${targetLocation}. Proxy authenticated requests through your backend API and rotate any exposed credentials.`,
        cweId: 'CWE-798',
        cweName: 'Use of Hard-coded Credentials',
        owaspCategory: 'OWASP A07:2021',
      });
      break;
    }
  }
}

const IGNORED_HTTP_URL_PATTERNS = [
  /^http:\/\/(?:[a-z0-9-]+\.)?android\.com\b/i,
  /^http:\/\/ns\.adobe\.com\b/i,
  /^http:\/\/(?:www\.)?xmlpull\.org\b/i,
  /^http:\/\/(?:www\.)?purl\.org\b/i,
  /^http:\/\/(?:www\.)?xml\.org\b/i,
  /^http:\/\/java\.sun\.com\b/i,
  /^http:\/\/(?:www\.)?javax\.xml(?:\.[a-z0-9-]+)*\b/i,
  /^http:\/\/www\.w3\.org\b/i,
  /^http:\/\/schemas\.xmlsoap\.org\b/i,
  /^http:\/\/(?:localhost|127\.0\.0\.1|10\.0\.2\.2)(?::\d+)?\b/i,
  /^http:\/\/(?:[a-z0-9-]+\.)?apache\.org\b/i,
  /^http:\/\/(?:www\.)?opensource\.org\b/i,
  /^http:\/\/(?:www\.)?github\.com\b/i,
  /^http:\/\/(?:www\.)?kotlinlang\.org\b/i,
  /^http:\/\/(?:[a-z0-9-]+\.)?gradle\.org\b/i,
];

function stripDocCommentsForHttpCheck(text) {
  return String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*');
    })
    .map((line) => line.replace(/(\s)\/\/.*$/, '$1'))
    .join('\n');
}

function scanManifestXmlText(xmlText, targetLocation, findings, seenKeys) {
  if (!xmlText) return;

  // 1. android:debuggable="true"
  if (/android:debuggable\s*=\s*["']true["']/i.test(xmlText)) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Android app has android:debuggable="true" enabled',
      description: `Debuggable builds in ${targetLocation} allow attackers with ADB or physical device access to attach debuggers, dump memory, and bypass runtime protections.`,
      target_location: targetLocation,
      remediation_hint: 'Remove android:debuggable="true" from AndroidManifest.xml and set debuggable false for release builds.',
      ai_fix_prompt: `In ${targetLocation}, remove android:debuggable="true" from the <application> tag and ensure release buildTypes in build.gradle set isDebuggable = false.`,
      cweId: 'CWE-489',
      cweName: 'Active Debug Code',
      owaspCategory: 'OWASP A05:2021',
    });
  }

  // 2. android:allowBackup="true" or missing allowBackup="false"
  const hasApplicationTag = /<application\b/i.test(xmlText);
  const explicitAllowBackupTrue = /android:allowBackup\s*=\s*["']true["']/i.test(xmlText);
  const explicitAllowBackupFalse = /android:allowBackup\s*=\s*["']false["']/i.test(xmlText);

  if (explicitAllowBackupTrue || (hasApplicationTag && !explicitAllowBackupFalse)) {
    addFinding(findings, seenKeys, {
      severity: 'medium',
      title: explicitAllowBackupTrue
        ? 'Android backup enabled (android:allowBackup="true")'
        : 'AndroidManifest missing explicit android:allowBackup="false"',
      description: `${targetLocation} permits ADB/cloud application data backups, which can expose cached tokens or local SQLite data.`,
      target_location: targetLocation,
      remediation_hint: 'Set android:allowBackup="false" and configure android:fullBackupContent / dataExtractionRules in AndroidManifest.xml.',
      ai_fix_prompt: `Update the <application> element in ${targetLocation} to include android:allowBackup="false" and explicit dataExtractionRules.`,
      cweId: 'CWE-921',
      cweName: 'Storage of Sensitive Data in a Mechanism without Access Control',
      owaspCategory: 'OWASP A05:2021',
    });
  }

  // 3. Cleartext traffic flag in Manifest
  if (/android:usesCleartextTraffic\s*=\s*["']true["']/i.test(xmlText)) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Cleartext HTTP traffic allowed in AndroidManifest.xml',
      description: `${targetLocation} sets android:usesCleartextTraffic="true", allowing unencrypted HTTP network requests susceptible to MITM interception.`,
      target_location: targetLocation,
      remediation_hint: 'Set android:usesCleartextTraffic="false" and enforce HTTPS via network_security_config.xml.',
      ai_fix_prompt: `In ${targetLocation}, change android:usesCleartextTraffic="true" to "false" and migrate any remaining http:// endpoints to https://.`,
      cweId: 'CWE-319',
      cweName: 'Cleartext Transmission of Sensitive Information',
      owaspCategory: 'OWASP A02:2021',
    });
  }

  // 4. Exported Android components without android:permission
  const componentRegex = /<(activity|service|receiver|provider)\b([^>]*)>([\s\S]*?)<\/\1>|<(activity|service|receiver|provider)\b([^>]*)\/>/gi;
  let compMatch;
  while ((compMatch = componentRegex.exec(xmlText)) !== null) {
    const tagType = (compMatch[1] || compMatch[4] || '').toLowerCase();
    const attrs = compMatch[2] || compMatch[5] || '';
    const innerBody = compMatch[3] || '';

    const isExportedTrue = /android:exported\s*=\s*["']true["']/i.test(attrs);
    if (!isExportedTrue) continue;

    const hasPermission = /android:permission\s*=/i.test(attrs);
    if (hasPermission) continue;

    // Launcher entry activity must be exported=true on Android 12+
    const isLauncherActivity =
      tagType === 'activity' &&
      /android\.intent\.action\.MAIN/i.test(innerBody) &&
      /android\.intent\.category\.LAUNCHER/i.test(innerBody);
    if (isLauncherActivity) continue;

    const nameMatch = attrs.match(/android:name\s*=\s*["']([^"']+)["']/i);
    const componentName = nameMatch?.[1] || `<${tagType}>`;

    addFinding(findings, seenKeys, {
      severity: 'medium',
      title: `Exported Android ${tagType} (${componentName}) without android:permission`,
      description: `${componentName} in ${targetLocation} sets android:exported="true" without an android:permission restriction, letting third-party apps invoke or read from it.`,
      target_location: targetLocation,
      remediation_hint: `Set android:exported="false" on ${componentName} unless cross-app access is intentional, or guard it with android:permission.`,
      ai_fix_prompt: `In ${targetLocation}, review ${componentName} (<${tagType}>): change android:exported="true" to "false", or add an explicit signature-level android:permission attribute.`,
      cweId: 'CWE-926',
      cweName: 'Improper Export of Android Application Components',
      owaspCategory: 'OWASP A01:2021',
    });
  }
}

function scanCodeAndConfigText(text, targetLocation, findings, seenKeys) {
  if (!text) return;

  // Hardcoded cleartext http:// URLs (excluding comments, XML namespaces & doc domains)
  const uncommentedText = stripDocCommentsForHttpCheck(text);
  const httpUrlRegex = /http:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"'`<>)]*)?/g;
  let httpMatch;
  while ((httpMatch = httpUrlRegex.exec(uncommentedText)) !== null) {
    const candidate = httpMatch[0];
    if (IGNORED_HTTP_URL_PATTERNS.some((pattern) => pattern.test(candidate))) {
      continue;
    }
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Hardcoded cleartext http:// endpoint detected',
      description: `Found unencrypted endpoint (${candidate.slice(0, 80)}) in ${targetLocation}. Plain HTTP traffic can be intercepted or modified in transit.`,
      target_location: targetLocation,
      remediation_hint: 'Upgrade all API and asset URLs to HTTPS and enforce cleartextTrafficPermitted="false".',
      ai_fix_prompt: `Replace the cleartext http:// URL in ${targetLocation} with https:// and verify TLS certificates are validated.`,
      cweId: 'CWE-319',
      cweName: 'Cleartext Transmission of Sensitive Information',
      owaspCategory: 'OWASP A02:2021',
    });
    break;
  }

  // network_security_config.xml cleartextTrafficPermitted="true"
  if (/cleartextTrafficPermitted\s*=\s*["']true["']/i.test(text)) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Cleartext traffic permitted in network_security_config',
      description: `${targetLocation} sets cleartextTrafficPermitted="true", weakening Android TLS transport security.`,
      target_location: targetLocation,
      remediation_hint: 'Set cleartextTrafficPermitted="false" in network_security_config.xml.',
      ai_fix_prompt: `In ${targetLocation}, set cleartextTrafficPermitted="false" on base-config and domain-config elements.`,
      cweId: 'CWE-319',
      cweName: 'Cleartext Transmission of Sensitive Information',
      owaspCategory: 'OWASP A02:2021',
    });
  }

  // 5. Insecure WebView configuration
  const hasJsEnabled = /setJavaScriptEnabled\s*\(\s*true\s*\)|javaScriptEnabled\s*=\s*true/i.test(
    text
  );
  const hasJsBridge = /addJavascriptInterface\s*\(/i.test(text);
  const hasUnsafeFileAccess =
    /setAllowFileAccess\s*\(\s*true\s*\)|allowFileAccess\s*=\s*true|setAllowUniversalAccessFromFileURLs\s*\(\s*true\s*\)|allowUniversalAccessFromFileURLs\s*=\s*true/i.test(
      text
    );

  if ((hasJsEnabled && hasJsBridge) || hasUnsafeFileAccess) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Insecure Android WebView configuration',
      description: `${targetLocation} enables risky WebView capabilities (${hasJsBridge ? 'JavaScript + addJavascriptInterface bridge' : 'file/universal URL access'}), increasing XSS-to-native bridge or local file exfiltration risk.`,
      target_location: targetLocation,
      remediation_hint: 'Disable allowFileAccess and allowUniversalAccessFromFileURLs, avoid addJavascriptInterface on untrusted content, and restrict allowed origins.',
      ai_fix_prompt: `Harden WebView settings in ${targetLocation}: set allowFileAccess = false, allowUniversalAccessFromFileURLs = false, and avoid exposing addJavascriptInterface to non-HTTPS or untrusted pages.`,
      cweId: 'CWE-749',
      cweName: 'Exposed Dangerous Method or Function',
      owaspCategory: 'OWASP A03:2021',
    });
  }

  // 6. Hardcoded API keys / secrets
  scanSecretsInText(text, targetLocation, findings, seenKeys);

  // 7. Weak cryptography or broken TLS verification
  const weakHashOrCipher =
    /MessageDigest\.getInstance\s*\(\s*["'](?:MD5|SHA-?1)["']\s*\)|Cipher\.getInstance\s*\(\s*["'](?:AES(?:\/ECB[^"']*)?|DES(?:ede)?(?:\/[^"']*)?|RC4|ARCFOUR)["']\s*\)/i.test(
      text
    );
  const insecureTrustManager =
    /X509TrustManager[\s\S]{0,400}?checkServerTrusted\s*\([^)]*\)\s*(?:\{\s*\}|->\s*Unit)/i.test(
      text
    ) ||
    /HostnameVerifier[\s\S]{0,250}?(?:return\s+true\b|->\s*true\b)/i.test(text) ||
    /onReceivedSslError[\s\S]{0,180}?\.proceed\s*\(\s*\)/i.test(text);
  const insecureRandomToken =
    /java\.util\.Random\b[\s\S]{0,250}?(?:token|secret|otp|nonce|password|key|session)/i.test(text);

  if (weakHashOrCipher || insecureTrustManager || insecureRandomToken) {
    const issueLabel = insecureTrustManager
      ? 'Broken TLS certificate / HostnameVerifier validation'
      : weakHashOrCipher
        ? 'Weak cryptographic algorithm (MD5 / SHA-1 / AES-ECB)'
        : 'Insecure java.util.Random used for security-sensitive values';

    addFinding(findings, seenKeys, {
      severity: 'high',
      title: issueLabel,
      description: `${targetLocation} contains weak cryptography or bypassed TLS verification (${issueLabel}), exposing data or authentication tokens to forgery and MITM attacks.`,
      target_location: targetLocation,
      remediation_hint:
        'Use SHA-256+, AES/GCM/NoPadding, SecureRandom, and default system X509TrustManager / CertificatePinner.',
      ai_fix_prompt: `Fix ${issueLabel} in ${targetLocation}: replace weak MD5/SHA-1/AES-ECB or java.util.Random with SHA-256 / AES-GCM / java.security.SecureRandom, and remove any empty TrustManager or permissive HostnameVerifier.`,
      cweId: 'CWE-327',
      cweName: 'Use of a Broken or Risky Cryptographic Algorithm',
      owaspCategory: 'OWASP A02:2021',
    });
  }
}

function scanDexSignals(dexText, targetLocation, findings, seenKeys) {
  if (!dexText) return;

  scanSecretsInText(dexText, targetLocation, findings, seenKeys);

  // Check cleartext URLs in compiled DEX strings
  const httpUrlRegex = /http:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?(?:\/[^\s"'`<>)]*)?/g;
  let httpMatch;
  while ((httpMatch = httpUrlRegex.exec(dexText)) !== null) {
    const candidate = httpMatch[0];
    if (IGNORED_HTTP_URL_PATTERNS.some((pattern) => pattern.test(candidate))) {
      continue;
    }
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Hardcoded cleartext http:// endpoint detected',
      description: `Found unencrypted endpoint (${candidate.slice(0, 80)}) inside compiled DEX bytecode (${targetLocation}).`,
      target_location: targetLocation,
      remediation_hint: 'Migrate all HTTP API endpoints to HTTPS.',
      ai_fix_prompt: `Replace the cleartext http:// endpoint found in ${targetLocation} with https:// in your Android source constants or Retrofit base URL.`,
      cweId: 'CWE-319',
      cweName: 'Cleartext Transmission of Sensitive Information',
      owaspCategory: 'OWASP A02:2021',
    });
    break;
  }

  // Check WebView risky methods referenced in DEX
  const hasWebViewBridge =
    dexText.includes('setJavaScriptEnabled') && dexText.includes('addJavascriptInterface');
  const hasUniversalFileAccess = dexText.includes('setAllowUniversalAccessFromFileURLs');
  if (hasWebViewBridge || hasUniversalFileAccess) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Insecure Android WebView configuration',
      description: `Compiled bytecode in ${targetLocation} references ${hasUniversalFileAccess ? 'setAllowUniversalAccessFromFileURLs' : 'JavaScript + addJavascriptInterface'}, which can expose native methods or local files if untrusted content loads.`,
      target_location: targetLocation,
      remediation_hint: 'Disable universal/file access on WebView and avoid addJavascriptInterface on untrusted origins.',
      ai_fix_prompt: `Audit WebView initialization in your Android codebase (compiled into ${targetLocation}) to disable file/universal URL access and restrict addJavascriptInterface.`,
      cweId: 'CWE-749',
      cweName: 'Exposed Dangerous Method or Function',
      owaspCategory: 'OWASP A03:2021',
    });
  }

  // Check high-confidence weak crypto / permissive TLS signals inside DEX
  const hasHighRiskDexCrypto =
    /AES\/ECB/i.test(dexText) ||
    /\bDESede\b/i.test(dexText) ||
    /\b(?:RC4|ARCFOUR)\b/i.test(dexText) ||
    /ALLOW_ALL_HOSTNAME_VERIFIER|AllowAllHostnameVerifier|TrustAllX509TrustManager/i.test(dexText);

  if (hasHighRiskDexCrypto) {
    addFinding(findings, seenKeys, {
      severity: 'high',
      title: 'Weak cryptographic algorithm or permissive TLS verifier in bytecode',
      description: `Compiled DEX (${targetLocation}) references insecure cipher modes or TLS verification bypasses (AES/ECB, DESede, RC4, or ALLOW_ALL_HOSTNAME_VERIFIER).`,
      target_location: targetLocation,
      remediation_hint: 'Use AES/GCM/NoPadding and strict default X509TrustManager / HostnameVerifier.',
      ai_fix_prompt: `Replace AES/ECB, DESede, RC4, or ALLOW_ALL_HOSTNAME_VERIFIER usages (compiled into ${targetLocation}) with AES/GCM/NoPadding and strict TLS hostname verification.`,
      cweId: 'CWE-327',
      cweName: 'Use of a Broken or Risky Cryptographic Algorithm',
      owaspCategory: 'OWASP A02:2021',
    });
  }

  // Bare MD5 / SHA-1 strings in DEX often come from bundled SDKs (OkHttp, AndroidX, ML Kit)
  if (/\b(?:MD5|SHA-?1)\b/.test(dexText)) {
    addFinding(findings, seenKeys, {
      severity: 'info',
      title: 'Third-party SDK or bytecode reference to MD5/SHA-1',
      description: `Compiled DEX (${targetLocation}) contains MD5 or SHA-1 string references, commonly bundled by AndroidX, OkHttp, or cache hashing utilities.`,
      target_location: targetLocation,
      remediation_hint: 'Confirm MD5/SHA-1 is only used for non-security cache keys or third-party SDK compatibility, and use SHA-256+ for passwords or tokens.',
      ai_fix_prompt: `Review MD5/SHA-1 references compiled into ${targetLocation}; migrate any authentication or signature hashing to SHA-256+.`,
      cweId: 'CWE-327',
      cweName: 'Use of a Broken or Risky Cryptographic Algorithm',
      owaspCategory: 'OWASP A02:2021',
    });
  }
}

function finalizeAndroidResult(findings, filesScanned, isAndroidProject) {
  let deduction = 0;
  for (const f of findings) {
    deduction += SEVERITY_DEDUCTION[f.severity] ?? 5;
  }
  return {
    isAndroidProject,
    score: isAndroidProject ? Math.max(0, 100 - deduction) : 100,
    filesScanned,
    findings,
  };
}

/**
 * Audits a compiled Android .apk buffer without writing arbitrary binary payloads to disk.
 * Enforces strict entry-count (500) and uncompressed size (50 MB) ZIP-bomb limits.
 */
export async function scanAndroidApk(apkBuffer, apkFilename = 'app.apk') {
  if (!Buffer.isBuffer(apkBuffer) || apkBuffer.length === 0) {
    throw createArchiveError('Uploaded APK archive is empty');
  }

  let zip;
  try {
    zip = new AdmZip(apkBuffer);
  } catch {
    throw createArchiveError('Uploaded APK is not a valid ZIP-formatted Android package');
  }

  const entries = zip.getEntries();
  if (entries.length === 0) {
    throw createArchiveError('Uploaded APK archive is empty');
  }
  if (entries.length > MAX_APK_ENTRIES) {
    throw createArchiveError(
      `APK archive exceeds maximum allowed entry count (${MAX_APK_ENTRIES})`
    );
  }

  let totalDeclaredBytes = 0;
  for (const entry of entries) {
    const declaredSize = entry?.header?.size ?? 0;
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
      throw createArchiveError('Invalid APK entry size detected');
    }
    totalDeclaredBytes += declaredSize;
    if (totalDeclaredBytes > MAX_APK_UNCOMPRESSED_BYTES) {
      throw createArchiveError('APK archive exceeds 120 MB uncompressed safety limit');
    }
  }

  const findings = [];
  const seenKeys = new Set();
  let filesScanned = 0;
  let totalReadBytes = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const normalizedName = entry.entryName.replace(/\\/g, '/');

    const isManifest = normalizedName === 'AndroidManifest.xml';
    const isDex = /^classes\d*\.dex$/i.test(normalizedName);
    const isCert = /^META-INF\/.+\.(?:RSA|DSA|EC)$/i.test(normalizedName);
    const isXmlConfig =
      /^res\/xml\/.*\.xml$/i.test(normalizedName) ||
      /^res\/values\/strings\.xml$/i.test(normalizedName) ||
      /^assets\/.+\.(?:json|xml)$/i.test(normalizedName);

    if (!isManifest && !isDex && !isCert && !isXmlConfig) {
      continue;
    }

    const data = entry.getData();
    totalReadBytes += data.length;
    if (totalReadBytes > MAX_APK_UNCOMPRESSED_BYTES) {
      throw createArchiveError('APK archive exceeds 120 MB uncompressed safety limit');
    }

    filesScanned += 1;
    const entryLocation = `${apkFilename} -> ${normalizedName}`;

    if (isManifest) {
      const decodedAxml = decodeBinaryAxmlAttributes(data);
      const manifestText = decodedAxml || extractReadableStrings(data, 4);
      scanManifestXmlText(manifestText, entryLocation, findings, seenKeys);
    } else if (isCert) {
      const certStrings = extractReadableStrings(data, 4);
      if (/Android Debug/i.test(certStrings)) {
        addFinding(findings, seenKeys, {
          severity: 'medium',
          title: 'APK signed with Android Debug certificate',
          description: `Signing certificate in ${entryLocation} uses "Android Debug". Debug-signed APKs must not be shipped to production.`,
          target_location: entryLocation,
          remediation_hint: 'Sign release builds with a dedicated production upload/release keystore rather than the debug keystore.',
          ai_fix_prompt: `Configure a release signingConfig in app/build.gradle using an environment-injected keystore rather than the default Android Debug keystore.`,
          cweId: 'CWE-295',
          cweName: 'Improper Certificate Validation',
          owaspCategory: 'OWASP A07:2021',
        });
      }
    } else if (isDex) {
      const bounded = data.length > MAX_DEX_SCAN_BYTES ? data.subarray(0, MAX_DEX_SCAN_BYTES) : data;
      const dexStrings = extractReadableStrings(bounded, 3);
      scanDexSignals(dexStrings, entryLocation, findings, seenKeys);
    } else if (isXmlConfig) {
      const decoded = decodeBinaryAxmlAttributes(data) || extractReadableStrings(data, 4);
      scanCodeAndConfigText(decoded, entryLocation, findings, seenKeys);
    }
  }

  return finalizeAndroidResult(findings, filesScanned, true);
}

/**
 * Walks an extracted GitHub repository or ZIP workspace and runs Android static checks
 * whenever AndroidManifest.xml, Gradle build files, or Android Java/Kotlin sources are detected.
 */
export async function scanAndroidProject(projectRoot) {
  const filePaths = [];

  async function walk(dir) {
    if (filePaths.length >= MAX_SOURCE_FILES) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (filePaths.length >= MAX_SOURCE_FILES) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        filePaths.push(fullPath);
      }
    }
  }

  await walk(projectRoot);

  const relevantFiles = [];
  let hasAndroidMarkers = false;

  for (const filePath of filePaths) {
    const baseName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    if (
      baseName === 'AndroidManifest.xml' ||
      baseName === 'build.gradle' ||
      baseName === 'build.gradle.kts' ||
      baseName === 'network_security_config.xml' ||
      baseName === 'strings.xml'
    ) {
      hasAndroidMarkers = true;
      relevantFiles.push(filePath);
    } else if (ext === '.kt' || ext === '.java') {
      relevantFiles.push(filePath);
    }
  }

  if (!hasAndroidMarkers && relevantFiles.length === 0) {
    return finalizeAndroidResult([], 0, false);
  }

  const findings = [];
  const seenKeys = new Set();
  let filesScanned = 0;

  for (const filePath of relevantFiles) {
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      continue;
    }
    if (stat.size > MAX_SOURCE_FILE_BYTES) continue;

    let content;
    try {
      content = await fs.readFile(filePath, 'utf8');
    } catch {
      continue;
    }

    const baseName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    // Require explicit Android package import if no manifest/gradle markers were present
    if (!hasAndroidMarkers && (ext === '.kt' || ext === '.java')) {
      if (!/\bimport\s+(?:android|androidx)\./.test(content)) {
        continue;
      }
      hasAndroidMarkers = true;
    }

    filesScanned += 1;
    const relPath = path.relative(projectRoot, filePath).replace(/\\/g, '/');

    if (baseName === 'AndroidManifest.xml') {
      scanManifestXmlText(content, relPath, findings, seenKeys);
      scanSecretsInText(content, relPath, findings, seenKeys);
    } else {
      scanCodeAndConfigText(content, relPath, findings, seenKeys);
    }
  }

  if (!hasAndroidMarkers) {
    return finalizeAndroidResult([], 0, false);
  }

  return finalizeAndroidResult(findings, filesScanned, true);
}
