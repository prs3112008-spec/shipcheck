function decodeCodePoint(code, radix) {
  const value = Number.parseInt(code, radix);
  return Number.isInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : '';
}

export function decodeHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => decodeCodePoint(code, 16))
    .replace(/&#(\d+);/g, (_match, code) => decodeCodePoint(code, 10));
}

export function parseAttributes(tag) {
  const attributes = new Map();
  const attributePattern =
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const tagNameEnd = tag.search(/\s|\/?>/);
  const attributeText = tagNameEnd < 0 ? '' : tag.slice(tagNameEnd);

  for (const match of attributeText.matchAll(attributePattern)) {
    attributes.set(
      match[1].toLowerCase(),
      decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
    );
  }

  return attributes;
}

export function collectMetaTags(html) {
  const meta = new Map();
  for (const tag of String(html ?? '').matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = parseAttributes(tag[0]);
    const key = (attributes.get('property') || attributes.get('name') || '').trim().toLowerCase();
    const content = (attributes.get('content') || '').trim();
    if (key && (!meta.has(key) || content)) {
      meta.set(key, content);
    }
  }
  return meta;
}

export function extractPageTitle(html) {
  const titleMatch = String(html ?? '').match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  return titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, '')).trim() : '';
}

export function parseHtmlMetadata(html) {
  const meta = collectMetaTags(html);
  const title = extractPageTitle(html);

  return {
    title,
    description: meta.get('description') || '',
    viewport: meta.get('viewport') || '',
    ogTitle: meta.get('og:title') || '',
    ogDescription: meta.get('og:description') || '',
    ogImage: meta.get('og:image') || '',
    meta,
  };
}
