import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { buildSecurityTxtContent, registerTrustEndpoints } from './trustEndpoints.js';

function createTestApp() {
  const app = express();
  registerTrustEndpoints(app);
  return app;
}

test('GET /.well-known/security.txt returns RFC 9116 plain-text metadata without auth', async () => {
  const prevSupport = process.env.SUPPORT_EMAIL;
  process.env.SUPPORT_EMAIL = 'security@shipcheck.test';

  const server = http.createServer(createTestApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${baseUrl}/.well-known/security.txt`);
    const body = await response.text();

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /text\/plain/i);
    assert.match(body, /^Contact:\s*mailto:security@shipcheck\.test/m);
    assert.match(body, /^Expires:\s*2027-12-31T23:59:59\.000Z/m);
    assert.match(body, /^Preferred-Languages:\s*en/m);
    assert.match(
      body,
      /^Canonical:\s*https:\/\/shipcheck-sigma\.vercel\.app\/\.well-known\/security\.txt/m
    );
    assert.equal(body, buildSecurityTxtContent());

    delete process.env.SUPPORT_EMAIL;
    const fallbackResp = await fetch(`${baseUrl}/.well-known/security.txt`);
    const fallbackBody = await fallbackResp.text();
    assert.match(fallbackBody, /^Contact:\s*https:\/\/shipcheck-sigma\.vercel\.app\/contact/m);
  } finally {
    if (prevSupport === undefined) {
      delete process.env.SUPPORT_EMAIL;
    } else {
      process.env.SUPPORT_EMAIL = prevSupport;
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /api/health returns HTTP 200 online payload without auth', async () => {
  const server = http.createServer(createTestApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const response = await fetch(`${baseUrl}/api/health`);
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true);
    assert.equal(payload.status, 'online');
    assert.equal(payload.version, '5.2.0');
    assert.equal(typeof payload.uptime, 'number');
    assert.equal(typeof payload.timestamp, 'string');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
