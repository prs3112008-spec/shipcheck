import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateFixFiles, matchFindingToConfigKey } from './configGenerator.js';

describe('configGenerator', () => {
  it('generates valid vercel.json with security headers and SPA rewrite', () => {
    const files = generateFixFiles({
      projectName: 'CloudPulse API',
      liveUrl: 'https://cloudpulse-api.vercel.app/dashboard',
    });

    const parsed = JSON.parse(files['vercel.json'].content);
    assert.ok(Array.isArray(parsed.headers));
    assert.equal(parsed.headers[0].source, '/(.*)');

    const headerMap = Object.fromEntries(
      parsed.headers[0].headers.map((h) => [h.key, h.value])
    );
    assert.match(headerMap['Strict-Transport-Security'], /max-age=63072000/);
    assert.equal(headerMap['X-Content-Type-Options'], 'nosniff');
    assert.equal(headerMap['X-Frame-Options'], 'DENY');
    assert.equal(headerMap['Referrer-Policy'], 'strict-origin-when-cross-origin');
    assert.ok(headerMap['Permissions-Policy']);
    assert.ok(headerMap['Content-Security-Policy']);
    assert.deepEqual(parsed.rewrites, [{ source: '/(.*)', destination: '/index.html' }]);
  });

  it('generates valid robots.txt, sitemap.xml, and RFC 9116 security.txt', () => {
    const files = generateFixFiles({
      projectName: 'CloudPulse API',
      liveUrl: 'https://cloudpulse-api.vercel.app',
    });

    assert.match(files['robots.txt'].content, /User-agent: \*/);
    assert.match(files['robots.txt'].content, /Disallow: \/api\//);
    assert.match(files['robots.txt'].content, /Sitemap: https:\/\/cloudpulse-api\.vercel\.app\/sitemap\.xml/);

    const sitemap = files['sitemap.xml'].content;
    assert.match(sitemap, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.match(sitemap, /<loc>https:\/\/cloudpulse-api\.vercel\.app\/<\/loc>/);
    assert.match(sitemap, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    assert.match(sitemap, /<loc>https:\/\/cloudpulse-api\.vercel\.app\/privacy<\/loc>/);

    const securityTxt = files['security.txt'].content;
    assert.match(securityTxt, /Contact: mailto:security@cloudpulse-api\.vercel\.app/);
    assert.match(securityTxt, /Expires: \d{4}-\d{2}-\d{2}T/);
    assert.match(securityTxt, /Preferred-Languages: en/);
    assert.match(securityTxt, /Canonical: https:\/\/cloudpulse-api\.vercel\.app\/\.well-known\/security\.txt/);
  });

  it('extracts env variable names without real secrets and falls back safely', () => {
    const extracted = generateFixFiles({
      projectName: 'CloudPulse API',
      findings: [
        {
          title: 'Public client env var detected',
          description: 'Found import.meta.env.VITE_PUBLIC_API_URL and process.env.STRIPE_SECRET_KEY in code.',
        },
      ],
    });

    const envText = extracted['.env.example'].content;
    assert.match(envText, /STRIPE_SECRET_KEY=change-me-in-production/);
    assert.match(envText, /VITE_PUBLIC_API_URL=https:\/\/your-service\.example\.com/);

    const fallback = generateFixFiles({ projectName: 'CloudPulse API', findings: [] });
    assert.match(fallback['.env.example'].content, /PORT=5000/);
    assert.match(fallback['.env.example'].content, /DATABASE_URL=postgresql:\/\//);
    assert.match(fallback['.env.example'].content, /JWT_SECRET=change-me-in-production/);
  });

  it('maps relevant audit findings to matching config keys', () => {
    assert.equal(
      matchFindingToConfigKey({ title: 'Missing Content-Security-Policy (CSP) header' }),
      'vercel.json'
    );
    assert.equal(
      matchFindingToConfigKey({ title: 'Missing X-Frame-Options clickjacking defense' }),
      'vercel.json'
    );
    assert.equal(
      matchFindingToConfigKey({ title: 'Unknown routes return HTTP 200 instead of 404' }),
      'vercel.json'
    );
    assert.equal(matchFindingToConfigKey({ title: 'Missing robots.txt' }), 'robots.txt');
    assert.equal(matchFindingToConfigKey({ title: 'Missing sitemap.xml' }), 'sitemap.xml');
    assert.equal(matchFindingToConfigKey({ title: 'Missing security.txt disclosure' }), 'security.txt');
    assert.equal(
      matchFindingToConfigKey({
        title: 'Missing .env.example template',
        description: 'Referenced process.env.JWT_SECRET without template.',
      }),
      '.env.example'
    );
    assert.equal(matchFindingToConfigKey({ title: 'Mobile LCP slow (> 2.5s)' }), null);
  });
});
