import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanUxResilience } from './uxResilience.js';

async function createTempProject(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ux-resilience-'));
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content);
  }
  return root;
}

test('flags raster images over 500 KB while skipping ignored directories', async (t) => {
  const projectRoot = await createTempProject({
    'package.json': JSON.stringify({ dependencies: { react: '^18.3.1' } }),
    'public/hero.png': Buffer.alloc(512_001, 1),
    'public/thumb.jpg': Buffer.alloc(1024, 1),
    'node_modules/pkg/ignored.png': Buffer.alloc(600_000, 1),
    '.git/objects/ignored.jpg': Buffer.alloc(600_000, 1),
    'dist/bundle.png': Buffer.alloc(600_000, 1),
    'build/output.bmp': Buffer.alloc(600_000, 1),
  });
  t.after(() => fs.rm(projectRoot, { recursive: true, force: true }));

  const result = await scanUxResilience(projectRoot);
  const imageFindings = result.findings.filter((f) => f.title === 'Heavy image asset exceeds 500 KB');

  assert.equal(imageFindings.length, 1);
  assert.equal(imageFindings[0].module, 'codeAudit');
  assert.equal(imageFindings[0].severity, 'medium');
  assert.equal(imageFindings[0].target_location, 'public/hero.png');
  assert.ok(imageFindings[0].ai_fix_prompt);
});

test('flags frontend fetch/axios calls missing AbortController, signal, or timeout', async (t) => {
  const projectRoot = await createTempProject({
    'package.json': JSON.stringify({ dependencies: { react: '^18.3.1' } }),
    'src/pages/UnboundedApi.jsx': `
      import axios from 'axios';
      export async function loadItems() {
        const res = await fetch('/api/items');
        const users = await axios.get('/api/users');
        return { res, users };
      }
    `,
    'src/pages/BoundedApi.jsx': `
      import axios from 'axios';
      export async function loadSafeItems() {
        const controller = new AbortController();
        const res = await fetch('/api/items', { signal: controller.signal });
        const users = await axios.get('/api/users', { timeout: 4000 });
        return { res, users };
      }
    `,
    'server/worker.js': `
      export async function ping() {
        return fetch('https://example.com/health');
      }
    `,
  });
  t.after(() => fs.rm(projectRoot, { recursive: true, force: true }));

  const result = await scanUxResilience(projectRoot);
  const timeoutFindings = result.findings.filter(
    (f) => f.title === 'Frontend API request has no timeout or abort handling'
  );

  assert.equal(timeoutFindings.length, 2);
  assert.ok(timeoutFindings.every((f) => f.module === 'codeAudit' && f.severity === 'low'));
  assert.ok(timeoutFindings.every((f) => /^src\/pages\/UnboundedApi\.jsx:\d+$/.test(f.target_location)));
});

test('flags useEffect + fetch/axios components missing loading or empty-state UI', async (t) => {
  const projectRoot = await createTempProject({
    'package.json': JSON.stringify({ dependencies: { react: '^18.3.1' } }),
    'src/components/NoLoading.jsx': `
      import { useEffect, useState } from 'react';
      export function NoLoading() {
        const [items, setItems] = useState([]);
        useEffect(() => {
          fetch('/api/items', { signal: AbortSignal.timeout(3000) })
            .then((r) => r.json())
            .then(setItems);
        }, []);
        return <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>;
      }
    `,
    'src/components/WithLoading.jsx': `
      import { useEffect, useState } from 'react';
      import axios from 'axios';
      export function WithLoading() {
        const [items, setItems] = useState([]);
        const [isLoading, setIsLoading] = useState(true);
        useEffect(() => {
          axios.get('/api/items', { timeout: 3000 })
            .then((res) => setItems(res.data))
            .finally(() => setIsLoading(false));
        }, []);
        if (isLoading) return <p>Loading...</p>;
        if (items.length === 0) return <p>No results</p>;
        return <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>;
      }
    `,
  });
  t.after(() => fs.rm(projectRoot, { recursive: true, force: true }));

  const result = await scanUxResilience(projectRoot);
  const stateFindings = result.findings.filter(
    (f) => f.title === 'Frontend request has no loading or empty-state indicator'
  );

  assert.equal(stateFindings.length, 1);
  assert.equal(stateFindings[0].module, 'codeAudit');
  assert.equal(stateFindings[0].severity, 'low');
  assert.equal(stateFindings[0].target_location, 'src/components/NoLoading.jsx');
});
