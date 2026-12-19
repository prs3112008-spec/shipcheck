export function buildSecurityTxtContent() {
  const supportEmail = String(process.env.SUPPORT_EMAIL || '').trim();
  const contactLine = supportEmail
    ? `Contact: mailto:${supportEmail}`
    : 'Contact: https://shipcheck-sigma.vercel.app/contact';

  return (
    [
      contactLine,
      'Expires: 2027-12-31T23:59:59.000Z',
      'Preferred-Languages: en',
      'Canonical: https://shipcheck-sigma.vercel.app/.well-known/security.txt',
    ].join('\n') + '\n'
  );
}

export const SECURITY_TXT_CONTENT = buildSecurityTxtContent();

export function registerTrustEndpoints(app) {
  app.get('/.well-known/security.txt', (_req, res) => {
    res.status(200).type('text/plain; charset=utf-8').send(buildSecurityTxtContent());
  });

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'online',
      version: '5.2.0',
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });
}
