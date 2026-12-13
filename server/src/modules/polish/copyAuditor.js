import { generateStructuredJson } from '../../config/gemini.js';

const COPY_LIMIT = 6000;
const GEMINI_TIMEOUT_MS = 10_000;
const PLACEHOLDER_PATTERNS = [
  /\blorem ipsum\b/gi,
  /\bcoming soon\b/gi,
  /\btodo\b/gi,
  /\bplaceholder\b/gi,
  /\bexample\.com\b/gi,
  /\b123-456-7890\b/gi,
];

function decodeCodePoint(code, radix) {
  const value = Number.parseInt(code, radix);
  return Number.isInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : '';
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => decodeCodePoint(code, 16))
    .replace(/&#(\d+);/g, (_match, code) => decodeCodePoint(code, 10));
}

function plainText(markup) {
  return decodeHtmlEntities(markup.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function collectVisibleCopy(html) {
  const cleanHtml = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const parts = [];
  const isVisible = (attributes) =>
    !/(?:^|\s)hidden(?:\s|=|$)/i.test(attributes) &&
    !/\baria-hidden\s*=\s*["']?true\b/i.test(attributes) &&
    !/\bstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attributes);

  function collect(pattern, label, contentIndex = 1, include = () => true) {
    for (const match of cleanHtml.matchAll(pattern)) {
      const text = plainText(match[contentIndex]);
      if (text && include(match)) parts.push(`${label}: ${text}`);
    }
  }

  collect(
    /<(h[1-6])\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,
    'Heading',
    3,
    (match) => isVisible(match[2])
  );
  collect(
    /<button\b([^>]*)>([\s\S]*?)<\/button\s*>/gi,
    'CTA',
    2,
    (match) => isVisible(match[1])
  );
  collect(
    /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi,
    'CTA',
    2,
    (match) =>
      isVisible(match[1]) &&
      (/\brole\s*=\s*["']button["']/i.test(match[1]) ||
        /\bclass\s*=\s*["'][^"']*(?:btn|button|cta)[^"']*["']/i.test(match[1]))
  );
  collect(
    /<p\b([^>]*)>([\s\S]*?)<\/p\s*>/gi,
    'Paragraph',
    2,
    (match) => isVisible(match[1])
  );

  return parts.join('\n').slice(0, COPY_LIMIT);
}

function findPlaceholders(copy) {
  const matches = [];
  for (const pattern of PLACEHOLDER_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of copy.matchAll(pattern)) {
      matches.push(match[0]);
    }
  }
  return [...new Set(matches.map((match) => match.toLowerCase()))];
}

function buildFinding({ url, title, description, remediation, severity = 'medium' }) {
  return {
    module: 'uiPolish',
    severity,
    title,
    description,
    target_location: url,
    remediation_hint: remediation,
    ai_fix_prompt: `Fix this ${severity} copy issue on ${url}: ${title}. ${remediation}`,
  };
}

async function getGeminiReview(copy) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Gemini copy review timed out')), GEMINI_TIMEOUT_MS);
    });
    const result = await Promise.race([
      generateStructuredJson({
        systemInstruction:
          'Review concise website copy for robotic AI-generated phrasing and unclear calls to action. Return ONLY JSON: {"copyScore": number from 0 to 100, "rewrites": [{"original": string, "suggested": string, "reason": string}]}. Include only specific, useful rewrites; do not invent facts.',
        prompt: `Review this page copy:\n${copy}`,
      }),
      timeout,
    ]);

    const rewrites = Array.isArray(result?.rewrites)
      ? result.rewrites
          .filter(
            (item) =>
              typeof item?.original === 'string' &&
              typeof item?.suggested === 'string' &&
              typeof item?.reason === 'string'
          )
          .map(({ original, suggested, reason }) => ({
            original: original.trim(),
            suggested: suggested.trim(),
            reason: reason.trim(),
          }))
          .filter((item) => item.original && item.suggested && item.reason)
      : [];
    return {
      copyScore: Number.isFinite(result?.copyScore)
        ? Math.max(0, Math.min(100, Math.round(result.copyScore)))
        : 100,
      rewrites,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks visible page copy for placeholders and requests focused Gemini copy improvements.
 */
export async function auditPageCopy({ url, html }) {
  const copy = collectVisibleCopy(html);
  const placeholders = findPlaceholders(copy);
  const findings = placeholders.map((placeholder) =>
    buildFinding({
      url,
      title: 'Placeholder copy remains on the page',
      description: `Found leftover placeholder text matching "${placeholder}".`,
      remediation: 'Replace placeholder content with accurate, audience-specific copy before launch.',
    })
  );

  let aiReview;
  try {
    aiReview = await getGeminiReview(copy);
  } catch {
    aiReview = {
      copyScore: Math.max(0, 100 - findings.length * 20),
      rewrites: [],
    };
  }

  for (const rewrite of aiReview.rewrites) {
    findings.push(
      buildFinding({
        url,
        title: 'Improve unclear or robotic page copy',
        description: rewrite.reason,
        remediation: `Replace "${rewrite.original}" with "${rewrite.suggested}".`,
        severity: 'low',
      })
    );
  }

  return {
    copyScore: placeholders.length > 0
      ? Math.min(aiReview.copyScore, Math.max(0, 100 - placeholders.length * 20))
      : aiReview.copyScore,
    rewrites: aiReview.rewrites,
    findings,
  };
}
