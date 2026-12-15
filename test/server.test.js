import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';

let server;
let base;
let dataDir;
let cookie = '';

async function call(p, { method = 'GET', body, raw, headers = {}, auth = true, homebaseHeader = true } = {}) {
  const h = { ...headers };
  if (homebaseHeader) h['X-Homebase'] = '1';
  if (auth && cookie) h.cookie = cookie;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
  const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const type = res.headers.get('content-type') || '';
  return { res, data: type.includes('json') ? await res.json() : await res.text() };
}

before(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'homebase-test-'));
  process.env.ADMIN_PASSWORD = 'correct horse';
  const { createApp } = await import('../server/index.js');
  const { app } = await createApp({ dataDir, cookieSecure: false, noHealth: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server?.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('admin API refuses requests without the X-Homebase header', async () => {
  const r = await call('/api/login', { method: 'POST', body: { password: 'correct horse' }, homebaseHeader: false });
  assert.equal(r.res.status, 403);
});

test('admin API refuses cross-site requests', async () => {
  const r = await call('/api/login', { method: 'POST', body: { password: 'correct horse' }, headers: { 'sec-fetch-site': 'cross-site' } });
  assert.equal(r.res.status, 403);
});

test('wrong password is rejected, right one signs in', async () => {
  assert.equal((await call('/api/login', { method: 'POST', body: { password: 'nope' } })).res.status, 401);
  assert.equal((await call('/api/admin/folders', { method: 'POST', body: { title: 'X' } })).res.status, 401);
  const ok = await call('/api/login', { method: 'POST', body: { password: 'correct horse' } });
  assert.equal(ok.res.status, 200);
  assert.match(cookie, /^hb_session=/);
});

test('folders, items and uploads', async () => {
  const f = await call('/api/admin/folders', { method: 'POST', body: { title: 'Games' } });
  assert.equal(f.data.path, 'games');
  const sub = await call('/api/admin/folders', { method: 'POST', body: { parent: 'games', title: 'Puzzles' } });
  assert.equal(sub.data.path, 'games/puzzles');

  const item = await call('/api/admin/items', { method: 'POST', body: { parent: 'games/puzzles', title: 'Sudoku' } });
  const id = item.data.id;
  const up = await call(`/api/admin/items/${id}/upload?filename=sudoku.html`, {
    method: 'PUT', raw: '<html><head><title>S</title></head><body>Grid of zebra numbers</body></html>', headers: { 'content-type': 'text/html' },
  });
  assert.equal(up.res.status, 200);
  assert.equal(up.data.entry, 'index.html');

  const search = await call('/api/search?q=zebra', { auth: false });
  assert.equal(search.data[0]?.title, 'Sudoku');

  const node = await call('/api/node?path=games/puzzles/sudoku', { auth: false });
  assert.equal(node.data.id, id);
  assert.deepEqual(node.data.breadcrumbs.map((c) => c.title), ['Games', 'Puzzles', 'Sudoku']);
});

test('artifacts are served sandboxed with the storage shim', async () => {
  const node = await call('/api/node?path=games/puzzles/sudoku', { auth: false });
  const r = await call(`/raw/${node.data.id}/`, { auth: false });
  assert.equal(r.res.status, 200);
  assert.match(r.res.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.doesNotMatch(r.res.headers.get('content-security-policy'), /allow-same-origin/);
  assert.match(r.data, /<head><script src="\/sdk\/shim.js"><\/script>/);
  const redirect = await call(`/raw/${node.data.id}`, { auth: false });
  assert.equal(redirect.res.status, 301);
});

test('zip uploads: assets, nested root, and traversal rejected', async () => {
  const item = await call('/api/admin/items', { method: 'POST', body: { parent: 'games', title: 'Zipped' } });
  const id = item.data.id;
  const zip = zipSync({
    'mygame/index.html': strToU8('<html><body><script src="js/app.js"></script></body></html>'),
    'mygame/js/app.js': strToU8('console.log(1)'),
  });
  const up = await call(`/api/admin/items/${id}/upload?filename=g.zip`, { method: 'PUT', raw: zip });
  assert.equal(up.res.status, 200);
  const js = await call(`/raw/${id}/js/app.js`, { auth: false });
  assert.equal(js.data, 'console.log(1)');
  assert.equal(js.res.headers.get('access-control-allow-origin'), '*');

  const evil = zipSync({ '../../../escape.html': strToU8('<p>x</p>') });
  const bad = await call(`/api/admin/items/${id}/upload?filename=e.zip`, { method: 'PUT', raw: evil });
  assert.equal(bad.res.status, 400);

  const outside = await call(`/raw/${id}/..%2F..%2F_item.json`, { auth: false });
  assert.equal(outside.res.status, 404);
});

test('versions are kept and can be restored', async () => {
  const item = await call('/api/admin/items', { method: 'POST', body: { title: 'Versioned' } });
  const id = item.data.id;
  for (const v of ['one', 'two']) {
    await call(`/api/admin/items/${id}/upload?filename=a.html`, { method: 'PUT', raw: `<p>${v}</p>` });
  }
  const versions = await call(`/api/admin/items/${id}/versions`);
  assert.equal(versions.data.length, 1);
  await call(`/api/admin/items/${id}/versions/${versions.data[0].name}/restore`, { method: 'POST' });
  const r = await call(`/raw/${id}/index.html`, { auth: false });
  assert.match(r.data, /one/);
});

test('hidden items are left out of listings and search but open by link', async () => {
  const item = await call('/api/admin/items', { method: 'POST', body: { parent: 'games', title: 'Secret santa', hidden: true } });
  const anon = await call('/api/node?path=games', { auth: false });
  assert.ok(!anon.data.items.some((i) => i.title === 'Secret santa'));
  const s = await call('/api/search?q=santa', { auth: false });
  assert.equal(s.data.length, 0);
  const direct = await call(`/api/node?path=${item.data.path}`, { auth: false });
  assert.equal(direct.res.status, 200);
});

test('markdown pages render, inside the sandbox', async () => {
  const item = await call('/api/admin/items', { method: 'POST', body: { title: 'Wifi', type: 'markdown', markdown: '# Guest\n\n**pw**: hunter2' } });
  const r = await call(`/raw/${item.data.id}/page.md?theme=dark`, { auth: false });
  assert.match(r.data, /<h1>Guest<\/h1>/);
  assert.match(r.data, /data-theme="dark"/);
  assert.match(r.res.headers.get('content-security-policy'), /^sandbox/);
});

test('apps validate URLs and appear publicly', async () => {
  const bad = await call('/api/admin/apps', { method: 'POST', body: { name: 'X', url: 'javascript:alert(1)' } });
  assert.equal(bad.res.status, 400);
  const ok = await call('/api/admin/apps', { method: 'POST', body: { name: 'Plex', url: 'http://plex.lan:32400' } });
  assert.equal(ok.res.status, 200);
  const list = await call('/api/apps', { auth: false });
  assert.equal(list.data[0].name, 'Plex');
  assert.equal(list.data[0].checkUrl, undefined); // admin-only fields stay private
});

test('folder moves and reorder', async () => {
  await call('/api/admin/folders', { method: 'POST', body: { title: 'Tools' } });
  const moved = await call('/api/admin/folders', { method: 'PATCH', body: { path: 'games/puzzles', parent: 'tools' } });
  assert.equal(moved.data.path, 'tools/puzzles');
  const loop = await call('/api/admin/folders', { method: 'PATCH', body: { path: 'tools', parent: 'tools/puzzles' } });
  assert.equal(loop.res.status, 400);
  await call('/api/admin/reorder', { method: 'POST', body: { parent: '', slugs: ['tools', 'games'] } });
  const site = await call('/api/site', { auth: false });
  assert.deepEqual(site.data.nav.map((n) => n.path), ['tools', 'games']);
});

test('export streams a zip', async () => {
  const r = await fetch(`${base}/api/admin/export`, { headers: { cookie } });
  assert.equal(r.status, 200);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const anon = await fetch(`${base}/api/admin/export`);
  assert.equal(anon.status, 401);
});

test('zip names that network shares can’t store are rejected with a clear message', async () => {
  const item = await call('/api/admin/items', { method: 'POST', body: { title: 'Portable' } });
  const id = item.data.id;
  for (const [files, msg] of [
    [{ 'index.html': strToU8('<p>a</p>'), 'notes:v2.txt': strToU8('x') }, /character/],
    [{ 'index.html': strToU8('<p>a</p>'), 'aux.js': strToU8('x') }, /reserved/],
    [{ 'index.html': strToU8('<p>a</p>'), 'img/Cat.png': strToU8('x'), 'img/cat.png': strToU8('y') }, /upper\/lower case/],
  ]) {
    const r = await call(`/api/admin/items/${id}/upload?filename=p.zip`, { method: 'PUT', raw: zipSync(files) });
    assert.equal(r.res.status, 400);
    assert.match(r.data.error, msg);
  }
});

test('health check reports the data folder', async () => {
  const ok = await call('/healthz', { auth: false });
  assert.equal(ok.res.status, 200);
  await fs.rm(path.join(dataDir, '.homebase'));
  const bad = await call('/healthz', { auth: false });
  assert.equal(bad.res.status, 503);
  await fs.writeFile(path.join(dataDir, '.homebase'), 'x');
});

test('startup explains an unwritable data folder', async () => {
  const { Store } = await import('../server/store.js');
  const blocker = path.join(dataDir, 'not-a-dir');
  await fs.writeFile(blocker, 'x');
  const store = new Store(path.join(blocker, 'data'));
  await assert.rejects(store.init(), (e) => e.code === 'DATA_DIR_UNWRITABLE' && /share is mounted/.test(e.message));
});
