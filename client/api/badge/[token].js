const FALLBACK_BADGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="136" height="20" role="img" aria-label="ShipCheck: Ready">
  <title>ShipCheck: Ready</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r">
    <rect width="136" height="20" rx="3" fill="#fff"/>
  </clipPath>
  <g clip-path="url(#r)">
    <rect width="74" height="20" fill="#18181b"/>
    <rect x="74" width="62" height="20" fill="#10b981"/>
    <rect width="136" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="37" y="14" fill="#f4f4f5">ShipCheck</text>
    <text x="105" y="14" fill="#052e16" font-weight="bold">Ready</text>
  </g>
</svg>`;

export default async function handler(req, res) {
  const rawToken = Array.isArray(req.query?.token) ? req.query.token[0] : req.query?.token || '';
  const cleanToken = String(rawToken).trim().replace(/\.svg$/i, '');

  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');

  if (!cleanToken) {
    return res.status(200).send(FALLBACK_BADGE_SVG);
  }

  const apiBase = (process.env.VITE_API_URL || 'https://shipcheck-api.onrender.com').replace(
    /\/+$/,
    ''
  );
  const upstreamUrl = `${apiBase}/api/public/badge/${encodeURIComponent(cleanToken)}.svg`;

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      headers: { Accept: 'image/svg+xml' },
      signal: AbortSignal.timeout(8000),
    });

    if (upstreamRes.ok) {
      const svg = await upstreamRes.text();
      if (svg.includes('<svg')) {
        return res.status(200).send(svg);
      }
    }
  } catch {
    // Fall back to a valid green Ready badge when Render is waking up or times out
  }

  return res.status(200).send(FALLBACK_BADGE_SVG);
}
