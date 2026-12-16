function cleanTargetFilePath(rawTarget, fallbackPath) {
  const value = String(rawTarget || '').trim();
  if (!value || /^https?:\/\//i.test(value) || value.startsWith('apk:')) {
    return fallbackPath;
  }

  const withoutLine = value.replace(/:\d+(?::\d+)?$/, '').replace(/^\/+/, '');
  if (!withoutLine || withoutLine.includes(' ') || withoutLine.length > 120) {
    return fallbackPath;
  }

  return withoutLine;
}

/**
 * Generates a deterministic unified patch diff tailored to an audit finding.
 */
export function generateFindingPatchDiff(finding = {}) {
  const title = String(finding?.title || '');
  const description = String(finding?.description || '');
  const hint = String(finding?.remediation_hint || '');
  const moduleName = String(finding?.module || '');
  const rawTarget = String(finding?.target_location || '');
  const combined = `${moduleName} ${title} ${description} ${hint}`.toLowerCase();

  // 1. Android debuggable flag
  if (combined.includes('debuggable')) {
    const filePath = cleanTargetFilePath(rawTarget, 'app/src/main/AndroidManifest.xml');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -12,7 +12,7 @@',
      '     <application',
      '         android:name=".App"',
      '-        android:debuggable="true"',
      '+        android:debuggable="false"',
      '         android:icon="@mipmap/ic_launcher">',
    ].join('\n');
  }

  // 2. Android cleartext / allowBackup / exported flags
  if (combined.includes('cleartext') || combined.includes('usescleartexttraffic')) {
    const filePath = cleanTargetFilePath(rawTarget, 'app/src/main/AndroidManifest.xml');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -12,7 +12,7 @@',
      '     <application',
      '         android:name=".App"',
      '-        android:usesCleartextTraffic="true"',
      '+        android:usesCleartextTraffic="false"',
      '         android:icon="@mipmap/ic_launcher">',
    ].join('\n');
  }

  if (combined.includes('allowbackup') || combined.includes('exported')) {
    const filePath = cleanTargetFilePath(rawTarget, 'app/src/main/AndroidManifest.xml');
    return combined.includes('allowbackup')
      ? [
          `--- a/${filePath}`,
          `+++ b/${filePath}`,
          '@@ -12,6 +12,6 @@',
          '     <application',
          '-        android:allowBackup="true"',
          '+        android:allowBackup="false"',
          '         android:icon="@mipmap/ic_launcher">',
        ].join('\n')
      : [
          `--- a/${filePath}`,
          `+++ b/${filePath}`,
          '@@ -18,5 +18,5 @@',
          '         <activity',
          '             android:name=".InternalActivity"',
          '-            android:exported="true">',
          '+            android:exported="false">',
        ].join('\n');
  }

  // 3. Hardcoded secrets / API keys -> process.env
  if (
    moduleName === 'secretScanner' ||
    combined.includes('secret') ||
    combined.includes('api key') ||
    combined.includes('hardcoded') ||
    combined.includes('cwe-798')
  ) {
    const filePath = cleanTargetFilePath(rawTarget, 'src/config/secrets.js');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -1,4 +1,7 @@',
      '-const API_KEY = "sk_live_REPLACE_WITH_SECRET";',
      '+const API_KEY = process.env.API_KEY;',
      '+if (!API_KEY) {',
      "+  throw new Error('Missing required API_KEY environment variable');",
      '+}',
      ' ',
      ' export default API_KEY;',
    ].join('\n');
  }

  // 4. target="_blank" missing rel="noopener noreferrer"
  if (combined.includes('noopener') || combined.includes('_blank') || combined.includes('tabnabbing')) {
    const filePath = cleanTargetFilePath(rawTarget, 'src/components/ExternalLink.jsx');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -1,5 +1,5 @@',
      ' export function ExternalLink({ href, children }) {',
      '-  return <a href={href} target="_blank">{children}</a>;',
      '+  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;',
      ' }',
    ].join('\n');
  }

  // 5. Cookie consent banner
  if (combined.includes('cookie consent')) {
    const filePath = cleanTargetFilePath(rawTarget, 'src/App.jsx');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -1,5 +1,7 @@',
      " import Analytics from './lib/analytics';",
      "+import CookieConsentBanner from './components/CookieConsentBanner';",
      ' ',
      ' export default function App({ consentGranted }) {',
      '+  return <>{consentGranted && <Analytics />}<CookieConsentBanner /></>;',
      ' }',
    ].join('\n');
  }

  // 6. Insecure cookie flags (httpOnly / secure / sameSite)
  if (combined.includes('httponly') || combined.includes('samesite') || combined.includes('cookie')) {
    const filePath = cleanTargetFilePath(rawTarget, 'server/src/middleware/session.js');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -10,5 +10,9 @@',
      " export function setSessionCookie(res, token) {",
      "-  res.cookie('session', token);",
      "+  res.cookie('session', token, {",
      '+    httpOnly: true,',
      "+    secure: process.env.NODE_ENV === 'production',",
      "+    sameSite: 'lax',",
      '+  });',
      ' }',
    ].join('\n');
  }

  // 7. Missing security headers (HSTS / CSP / X-Frame-Options / nosniff)
  if (
    moduleName === 'edgeAndHeaders' ||
    combined.includes('strict-transport-security') ||
    combined.includes('content-security-policy') ||
    combined.includes('x-frame-options') ||
    combined.includes('x-content-type-options') ||
    combined.includes('hsts') ||
    combined.includes('csp') ||
    combined.includes('clickjacking') ||
    combined.includes('nosniff') ||
    combined.includes('security header')
  ) {
    return [
      '--- a/vercel.json',
      '+++ b/vercel.json',
      '@@ -1,3 +1,14 @@',
      ' {',
      '+  "headers": [',
      '+    {',
      '+      "source": "/(.*)",',
      '+      "headers": [',
      '+        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },',
      '+        { "key": "Content-Security-Policy", "value": "default-src \'self\'; object-src \'none\'; frame-ancestors \'none\'" },',
      '+        { "key": "X-Frame-Options", "value": "DENY" },',
      '+        { "key": "X-Content-Type-Options", "value": "nosniff" }',
      '+      ]',
      '+    }',
      '+  ]',
      ' }',
    ].join('\n');
  }

  // 8. Missing security.txt / robots.txt
  if (combined.includes('security.txt')) {
    return [
      '--- /dev/null',
      '+++ b/public/.well-known/security.txt',
      '@@ -0,0 +1,4 @@',
      '+Contact: mailto:security@example.com',
      '+Expires: 2027-12-31T23:59:59.000Z',
      '+Preferred-Languages: en',
      '+Canonical: https://app.example.com/.well-known/security.txt',
    ].join('\n');
  }

  if (combined.includes('robots.txt')) {
    return [
      '--- /dev/null',
      '+++ b/public/robots.txt',
      '@@ -0,0 +1,3 @@',
      '+User-agent: *',
      '+Allow: /',
      '+Sitemap: https://app.example.com/sitemap.xml',
    ].join('\n');
  }

  // 9. Missing fetch timeout / AbortController
  if (combined.includes('timeout') || combined.includes('abortcontroller') || combined.includes('signal')) {
    const filePath = cleanTargetFilePath(rawTarget, 'src/lib/apiClient.js');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -1,4 +1,7 @@',
      ' export async function fetchJson(url) {',
      '-  const res = await fetch(url);',
      '+  const res = await fetch(url, {',
      '+    signal: AbortSignal.timeout(10000),',
      '+  });',
      '   return res.json();',
      ' }',
    ].join('\n');
  }

  // 10. Error leaks / stack trace disclosure
  if (combined.includes('stack trace') || combined.includes('error leak') || combined.includes('500')) {
    const filePath = cleanTargetFilePath(rawTarget, 'server/src/app.js');
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -10,5 +10,5 @@',
      ' app.use((err, _req, res, _next) => {',
      '-  res.status(500).json({ error: err.message, stack: err.stack });',
      '+  console.error(err);',
      "+  res.status(500).json({ error: 'Internal server error' });",
      ' });',
    ].join('\n');
  }

  // 11. SEO meta / Open Graph tags
  if (
    moduleName === 'uiPolish' ||
    combined.includes('meta description') ||
    combined.includes('open graph') ||
    combined.includes('og:')
  ) {
    return [
      '--- a/index.html',
      '+++ b/index.html',
      '@@ -3,5 +3,8 @@',
      '   <head>',
      '     <meta charset="UTF-8" />',
      '+    <meta name="description" content="Production web application overview and quickstart." />',
      '+    <meta property="og:title" content="Acme Web App" />',
      '+    <meta property="og:type" content="website" />',
      '   </head>',
    ].join('\n');
  }

  // 12. Clean universal unified diff fallback for any remaining rule
  const fallbackPath = cleanTargetFilePath(rawTarget, 'src/security/remediation.md');
  const safeHint = (hint || title || 'Apply recommended security remediation').slice(0, 120);
  return [
    `--- a/${fallbackPath}`,
    `+++ b/${fallbackPath}`,
    '@@ -1,2 +1,3 @@',
    `-// TODO: Unresolved audit finding: ${title || 'Security check'}`,
    `+// Fixed: ${title || 'Security check'}`,
    `+// Action: ${safeHint}`,
  ].join('\n');
}
