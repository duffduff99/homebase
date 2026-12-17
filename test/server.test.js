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
  assert.equal(list.data.apps[0].name, 'Plex');
  assert.equal(list.data.apps[0].checkUrl, undefined); // admin-only fields stay private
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

// ---------- app groups ----------

test('app groups: assign, hide empty ones from visitors, delete keeps the apps', async () => {
  const g = (await call('/api/admin/app-groups', { method: 'POST', body: { name: 'Admin consoles', collapsed: true } })).data;
  assert.equal(g.collapsed, true);
  const g2 = (await call('/api/admin/app-groups', { method: 'POST', body: { name: 'Secret' } })).data;
  assert.equal((await call('/api/admin/app-groups', { method: 'POST', body: { name: '  ' } })).res.status, 400);

  const pve = (await call('/api/admin/apps', { method: 'POST', body: { name: 'Proxmox', url: 'https://pve.lan:8006', group: g.id } })).data;
  assert.equal(pve.group, g.id);
  await call('/api/admin/apps', { method: 'POST', body: { name: 'Router', url: 'https://router.lan', group: g2.id, hidden: true } });
  const bad = await call('/api/admin/apps', { method: 'POST', body: { name: 'X', url: 'https://x.lan', group: 'nope' } });
  assert.equal(bad.res.status, 400);

  // Visitors see the group with a visible app, not the one whose only app is hidden.
  const pub = (await call('/api/apps', { auth: false })).data;
  assert.deepEqual(pub.groups.map((x) => x.name), ['Admin consoles']);
  assert.equal(pub.apps.find((a) => a.name === 'Proxmox').group, g.id);
  const adminView = (await call('/api/apps')).data;
  assert.deepEqual(adminView.groups.map((x) => x.name), ['Admin consoles', 'Secret']);

  await call('/api/admin/app-groups-order', { method: 'POST', body: { ids: [g2.id, g.id] } });
  assert.deepEqual((await call('/api/apps')).data.groups.map((x) => x.name), ['Secret', 'Admin consoles']);

  // Moving an app out of its group.
  const out = await call(`/api/admin/apps/${pve.id}`, { method: 'PUT', body: { group: '' } });
  assert.equal(out.data.group, undefined);
  await call(`/api/admin/apps/${pve.id}`, { method: 'PUT', body: { group: g.id } });

  // Deleting the group keeps its app, now ungrouped.
  assert.equal((await call(`/api/admin/app-groups/${g.id}`, { method: 'DELETE' })).res.status, 200);
  const after = (await call('/api/apps')).data;
  assert.ok(!after.groups.some((x) => x.id === g.id));
  assert.equal(after.apps.find((a) => a.name === 'Proxmox').group, null);
  assert.equal((await call(`/api/admin/app-groups/${g2.id}`, { method: 'PUT', body: { name: 'Network' }, auth: false })).res.status, 401);
});

// ---------- item icons ----------

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cfc0000003010100c9fe92ef0000000049454e44ae426082', 'hex');

test('item icons: upload, serve, replace, remove', async () => {
  const item = (await call('/api/admin/items', { method: 'POST', body: { title: 'Snake', type: 'html' } })).data;
  assert.equal(item.iconUrl, null);
  const anon = await call(`/api/admin/items/${item.id}/icon`, { method: 'PUT', raw: PNG, headers: { 'content-type': 'image/png' }, auth: false });
  assert.equal(anon.res.status, 401);
  const wrongType = await call(`/api/admin/items/${item.id}/icon`, { method: 'PUT', raw: Buffer.from('hi'), headers: { 'content-type': 'text/html' } });
  assert.equal(wrongType.res.status, 400);

  const up = await call(`/api/admin/items/${item.id}/icon`, { method: 'PUT', raw: PNG, headers: { 'content-type': 'image/png' } });
  assert.equal(up.res.status, 200);
  assert.match(up.data.iconUrl, /^\/item-icons\/[^/]+\/icon-[0-9a-f]{8}\.png$/);
  const img = await fetch(base + up.data.iconUrl);
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG);
  assert.equal((await fetch(`${base}/item-icons/${item.id}/icon-00000000.png`)).status, 404);
  assert.equal((await fetch(`${base}/item-icons/${item.id}/..%2F_item.json`)).status, 404);

  // Shows up in listings for visitors.
  const node = (await call(`/api/node?path=${item.path}`, { auth: false })).data;
  assert.equal(node.iconUrl, up.data.iconUrl);

  // Replacing removes the old file.
  const up2 = await call(`/api/admin/items/${item.id}/icon`, { method: 'PUT', raw: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), headers: { 'content-type': 'image/svg+xml' } });
  assert.match(up2.data.iconUrl, /\.svg$/);
  assert.equal((await fetch(base + up.data.iconUrl)).status, 404);
  const files = await fs.readdir(path.join(dataDir, 'library', item.slug));
  assert.equal(files.filter((f) => f.startsWith('icon-')).length, 1);

  const rm = await call(`/api/admin/items/${item.id}/icon`, { method: 'DELETE' });
  assert.equal(rm.data.iconUrl, null);
  assert.equal((await fs.readdir(path.join(dataDir, 'library', item.slug))).filter((f) => f.startsWith('icon-')).length, 0);
  await call(`/api/admin/items/${item.id}`, { method: 'DELETE' });
});

test('a zip with icon.png at the top gets that icon automatically', async () => {
  const item = (await call('/api/admin/items', { method: 'POST', body: { title: 'Tetra', type: 'html' } })).data;
  const zip = Buffer.from(zipSync({ 'tetra/index.html': strToU8('<h1>Tetra</h1>'), 'tetra/icon.png': new Uint8Array(PNG) }));
  const up = await call(`/api/admin/items/${item.id}/upload?filename=tetra.zip`, { method: 'PUT', raw: zip, headers: { 'content-type': 'application/zip' } });
  assert.match(up.data.iconUrl, /\.png$/);
  // A later upload doesn't replace an icon that's already set.
  const zip2 = Buffer.from(zipSync({ 'index.html': strToU8('<h1>v2</h1>'), 'favicon.svg': strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>') }));
  const up2 = await call(`/api/admin/items/${item.id}/upload?filename=tetra.zip`, { method: 'PUT', raw: zip2, headers: { 'content-type': 'application/zip' } });
  assert.equal(up2.data.iconUrl, up.data.iconUrl);
  // The icon travels with the item when it moves.
  await call('/api/admin/folders', { method: 'POST', body: { title: 'Arcade' } });
  const moved = await call(`/api/admin/items/${item.id}`, { method: 'PATCH', body: { parent: 'arcade' } });
  assert.equal((await fetch(base + moved.data.iconUrl)).status, 200);
  const found = (await call('/api/search?q=tetra', { auth: false })).data.find((r) => r.id === item.id);
  assert.equal(found.iconUrl, up.data.iconUrl);
});

// ---------- markdown editing ----------

test('markdown preview is admin-only and escapes the title', async () => {
  const anon = await call('/api/admin/markdown-preview', { method: 'POST', body: { markdown: '# Hi' }, auth: false });
  assert.equal(anon.res.status, 401);
  const r = await call('/api/admin/markdown-preview', { method: 'POST', body: { title: '<b>x</b>', markdown: '# Hi\n\n- [ ] milk', theme: 'light' } });
  assert.equal(r.res.status, 200);
  assert.match(r.data.html, /<h1[^>]*>Hi<\/h1>/);
  assert.match(r.data.html, /<title>&lt;b&gt;x&lt;\/b&gt;<\/title>/);
  assert.match(r.data.html, /data-theme="light"/);
});

test('page saves close together make one version, not several', async () => {
  const page = (await call('/api/admin/items', { method: 'POST', body: { title: 'Wifi', type: 'markdown', markdown: 'v1' } })).data;
  for (const v of ['v2', 'v3', 'v4']) await call(`/api/admin/items/${page.id}/markdown`, { method: 'PUT', body: { markdown: v } });
  const versions = (await call(`/api/admin/items/${page.id}/versions`)).data;
  assert.equal(versions.length, 1);
  assert.equal((await call(`/api/admin/items/${page.id}/markdown`)).data.markdown, 'v4');
  // The one kept version is the page as it was before this editing session.
  await call(`/api/admin/items/${page.id}/versions/${versions[0].name}/restore`, { method: 'POST' });
  assert.equal((await call(`/api/admin/items/${page.id}/markdown`)).data.markdown, 'v1');
});

// ---------- appearance ----------

test('appearance settings are checked and shared with visitors', async () => {
  const bad = await call('/api/admin/settings', { method: 'PUT', body: { theme: { accent: 'red' } } });
  assert.equal(bad.res.status, 400);
  const ok = await call('/api/admin/settings', { method: 'PUT', body: { theme: { accent: '#3366ff', tint: true, holidays: true, off: ['halloween', 'not-a-holiday'] } } });
  assert.equal(ok.res.status, 200);
  const site = (await call('/api/site', { auth: false })).data;
  assert.deepEqual(site.theme, { accent: '#3366ff', tint: true, holidays: true, off: ['halloween'] });
  assert.equal(site.siteName, 'Homebase'); // changing the theme leaves the name alone
  await call('/api/admin/settings', { method: 'PUT', body: { theme: { holidays: false } } });
  assert.equal((await call('/api/site', { auth: false })).data.theme.holidays, false);
});
