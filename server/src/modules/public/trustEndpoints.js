export const SECURITY_TXT_CONTENT = [
  'Contact: mailto:prs3112008@gmail.com',
  'Expires: 2027-12-31T23:59:59.000Z',
  'Preferred-Languages: en',
  'Canonical: https://shipcheck-sigma.vercel.app/.well-known/security.txt',
].join('\n') + '\n';

export function registerTrustEndpoints(app) {
  app.get('/.well-known/security.txt', (_req, res) => {
    res.status(200).type('text/plain; charset=utf-8').send(SECURITY_TXT_CONTENT);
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
