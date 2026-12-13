const COOKIE_CONSENT_PATTERN =
  /\bcookie consent\b|\baccept cookies\b|\bcookie preferences\b|\bcookie policy\b|\bcookieyes\b|\bonetrust\b|\bcookiebot\b/i;
const COOKIE_TRACKING_PATTERN =
  /\bgtag\b|\bgoogletagmanager\b|\bgoogle-analytics\b|\bfbevents\b|\bfbq\b|\bhotjar\b|\bclarity\b|\bmixpanel\b|\bsegment\b/i;
const THIRD_PARTY_BRAND_PATTERN =
  /(?<![a-z0-9])(?:whatsapp|google|razorpay|stripe|meta|facebook|instagram|apple|github|visa|mastercard)(?![a-z0-9])/i;
const TRADEMARK_DISCLAIMER_PATTERN =
  /\btrademarks?\b|\bproperty of (?:their )?respective owners\b|\bnot affiliated\b/i;

function getAttribute(tag, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = tag.match(
    new RegExp(`\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  );
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
}

export function inspectCookieConsent(html, headers = {}) {
  const scriptMarkup = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<script\b[^>]*\/?>/gi)]
    .map((match) => match[0])
    .join('\n');
  const hasSetCookie = Object.entries(headers).some(([name, value]) => {
    if (name.toLowerCase() !== 'set-cookie') return false;
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });
  const hasTrackingScript = COOKIE_TRACKING_PATTERN.test(scriptMarkup);
  const hasConsentUi = COOKIE_CONSENT_PATTERN.test(html);
  const trackingDetected = hasSetCookie || hasTrackingScript;

  return {
    hasSetCookie,
    hasTrackingScript,
    hasConsentUi,
    passed: !trackingDetected || hasConsentUi,
  };
}

export function inspectBrandAttribution(html) {
  const brandLabels = [];
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    brandLabels.push(getAttribute(match[0], 'src'), getAttribute(match[0], 'alt'));
  }

  for (const match of html.matchAll(/<svg\b([^>]*)>([\s\S]*?)<\/svg\s*>/gi)) {
    brandLabels.push(getAttribute(match[1], 'aria-label'), getAttribute(match[1], 'title'));
    for (const label of match[2].matchAll(/<(?:title|desc)\b[^>]*>([\s\S]*?)<\/(?:title|desc)\s*>/gi)) {
      brandLabels.push(label[1].replace(/<[^>]*>/g, ' '));
    }
  }

  const hasBrandAssets = THIRD_PARTY_BRAND_PATTERN.test(brandLabels.join(' '));
  const visibleText = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  const hasDisclaimer = TRADEMARK_DISCLAIMER_PATTERN.test(visibleText);

  return {
    hasBrandAssets,
    hasDisclaimer,
    passed: !hasBrandAssets || hasDisclaimer,
  };
}
