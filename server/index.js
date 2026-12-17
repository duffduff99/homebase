import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Zip, ZipPassThrough } from 'fflate';
import { Store, HttpError, ICON_TYPES, ICON_FILE_RE } from './store.js';
import { HOLIDAYS } from '../public/js/looks.js';
import { createAuth, hashPassword, verifyPassword } from './auth.js';
import { createHealth } from './health.js';
import { search } from './search.js';
import { renderMarkdownPage, renderMarkdownFragment } from './markdown.js';

const HEX_RE = /^#[0-9a-f]{6}$/i;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const VERSION = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;

const config = {
  port: Number(process.env.PORT || 3000),
  dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024,
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  trustProxy: process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',
};

// What sandboxed artifacts may do. Deliberately no allow-same-origin and no allow-top-navigation.
export const SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock';

const MAIN_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "frame-src 'self'", "worker-src 'self'", "manifest-src 'self'",
  "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'",
].join('; ');

export async function createApp(opts = {}) {
  const cfg = { ...config, ...opts };
  const store = new Store(cfg.dataDir, { maxUploadBytes: cfg.maxUploadBytes });
  await store.init();

  // First-run (or explicit reset) admin password from the environment.
  const settings = await store.getSettings();
  if (process.env.ADMIN_PASSWORD && (!settings.passwordHash || process.env.RESET_ADMIN_PASSWORD === 'true')) {
    await store.updateSettings({ passwordHash: await hashPassword(process.env.ADMIN_PASSWORD) });
    console.log('[homebase] Admin password set from ADMIN_PASSWORD.');
  } else if (!settings.passwordHash) {
    console.warn('[homebase] No admin password yet. Set ADMIN_PASSWORD and restart to enable editing.');
  }

  const auth = createAuth({ getSecret: async () => (await store.getSettings()).sessionSecret, cookieSecure: cfg.cookieSecure });
  const health = createHealth(store);
  if (!opts.noHealth) health.start();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);

  // ---------- security headers ----------
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    if (!/^\/(raw|icons|item-icons)\//.test(req.path)) {
      res.set('Content-Security-Policy', MAIN_CSP);
      res.set('X-Frame-Options', 'SAMEORIGIN');
    }
    next();
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const json = express.json({ limit: '5mb' });

  // ---------- public API ----------
  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  app.get('/api/site', wrap(async (req, res) => {
    const admin = await auth.isAdmin(req);
    const s = await store.getSettings();
    res.json({
      siteName: s.siteName || 'Homebase',
      admin,
      adminEnabled: !!s.passwordHash,
      version: VERSION,
      theme: publicTheme(s.theme),
      nav: store.root.folders.filter((f) => store.visible(f, false)).map((f) => ({ title: f.meta.title, path: f.path })),
    });
  }));

  function publicTheme(t = {}) {
    return {
      accent: HEX_RE.test(t.accent || '') ? t.accent : null,
      tint: !!t.tint,
      holidays: t.holidays !== false,
      off: Array.isArray(t.off) ? t.off.filter((k) => HOLIDAYS.some((hd) => hd.key === k)) : [],
    };
  }

  async function appsFor(admin) {
    const groupIds = new Set((await store.getGroups()).map((g) => g.id));
    return (await store.getApps()).filter((a) => admin || !a.hidden).map((a) => {
      const st = health.get(a.id);
      const pub = {
        id: a.id, name: a.name, url: a.url, description: a.description || '', icon: a.icon || null,
        newTab: !!a.newTab, hidden: !!a.hidden, group: groupIds.has(a.group) ? a.group : null,
        status: a.check === false ? null : st ? { up: st.up, ms: st.ms ?? null, checkedAt: st.checkedAt } : null,
      };
      if (admin) Object.assign(pub, { checkUrl: a.checkUrl || '', check: a.check !== false, insecureTLS: !!a.insecureTLS });
      return pub;
    });
  }

  /** Apps plus the groups they sit in. Visitors don't see groups whose apps are all hidden. */
  async function appsPayload(admin) {
    const apps = await appsFor(admin);
    const used = new Set(apps.map((a) => a.group));
    const groups = (await store.getGroups())
      .filter((g) => admin || used.has(g.id))
      .map((g) => ({ id: g.id, name: g.name, collapsed: !!g.collapsed }));
    return { groups, apps };
  }

  app.get('/api/apps', wrap(async (req, res) => res.json(await appsPayload(await auth.isAdmin(req)))));

  app.get('/api/home', wrap(async (req, res) => {
    const admin = await auth.isAdmin(req);
    const root = store.node('', admin);
    res.json({ ...(await appsPayload(admin)), folders: root.folders, items: root.items, recent: store.recent(8, admin) });
  }));

  app.get('/api/node', wrap(async (req, res) => res.json(store.node(req.query.path || '', await auth.isAdmin(req)))));
  app.get('/api/tree', wrap(async (req, res) => res.json(store.tree(await auth.isAdmin(req)))));
  app.get('/api/recent', wrap(async (req, res) => {
    res.json(store.recent(Math.min(50, Number(req.query.limit) || 10), await auth.isAdmin(req)));
  }));
  app.get('/api/search', wrap(async (req, res) => {
    const admin = await auth.isAdmin(req);
    res.json(search({ store, apps: await store.getApps(), admin, q: String(req.query.q || '') }));
  }));

  let guideHtml = null;
  app.get('/api/guide', wrap(async (req, res) => {
    guideHtml ??= renderMarkdownFragment(await fs.readFile(path.join(ROOT, 'docs', 'ARTIFACTS.md'), 'utf8'));
    res.json({ html: guideHtml });
  }));

  // ---------- artifacts (sandboxed) ----------
  function rawHeaders(res) {
    // The CSP sandbox gives the document an opaque origin even when opened directly in a tab,
    // so it can never read the portal's cookies or call its admin API.
    res.set('Content-Security-Policy', `sandbox ${SANDBOX}`);
    res.set('Access-Control-Allow-Origin', '*'); // lets module scripts, fonts and fetch() work from the opaque origin
    res.set('Cache-Control', 'no-cache');
    res.set('Referrer-Policy', 'no-referrer');
  }

  const SHIM = '<script src="/sdk/shim.js"></script>';
  function injectShim(html) {
    const m = html.match(/<head\b[^>]*>/i) || html.match(/<html\b[^>]*>/i);
    if (m) return html.slice(0, m.index + m[0].length) + SHIM + html.slice(m.index + m[0].length);
    return SHIM + html;
  }

  // /raw/<id> needs a trailing slash so the artifact's relative paths resolve inside its folder.
  app.get('/raw/:id', (req, res, next) => {
    if (req.path.endsWith('/')) return next();
    res.redirect(301, `/raw/${encodeURIComponent(req.params.id)}/`);
  });
  app.get('/raw/:id/{*rest}', wrap(async (req, res) => {
    const item = store.byId.get(req.params.id);
    rawHeaders(res);
    if (!item || !item.meta.entry) return res.status(404).type('text').send('Not found');
    const rel = (req.params.rest || []).join('/') || item.meta.entry;
    if (item.meta.type === 'markdown') {
      if (rel !== 'page.md') return res.status(404).type('text').send('Not found');
      const md = await store.getMarkdown(item.meta.id);
      return res.type('html').send(injectShim(renderMarkdownPage(item.meta.title, md, req.query.theme)));
    }
    let abs = store.resolveContentFile(item, rel);
    if (!abs) return res.status(404).type('text').send('Not found');
    let stat = await fs.stat(abs).catch(() => null);
    if (stat?.isDirectory()) { abs = path.join(abs, 'index.html'); stat = await fs.stat(abs).catch(() => null); }
    if (!stat?.isFile()) return res.status(404).type('text').send('Not found');
    if (/\.html?$/i.test(abs)) {
      const html = await fs.readFile(abs, 'utf8');
      return res.type('text/html; charset=utf-8').send(injectShim(html));
    }
    res.sendFile(abs, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-cache' } });
  }));

  app.get('/icons/:file', wrap(async (req, res) => {
    if (!/^[a-zA-Z0-9_-]+\.(png|jpe?g|webp|gif|svg|ico)$/.test(req.params.file)) return res.sendStatus(404);
    res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(store.iconsDir, req.params.file), (err) => { if (err && !res.headersSent) res.sendStatus(404); });
  }));

  app.get('/item-icons/:id/:file', (req, res) => {
    const abs = store.itemIconPath(req.params.id, req.params.file);
    if (!abs) return res.sendStatus(404);
    res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(abs, (err) => { if (err && !res.headersSent) res.sendStatus(404); });
  });

  // ---------- auth ----------
  app.post('/api/login', auth.sameOriginOnly, json, wrap(async (req, res) => {
    if (!auth.rateLimit(req)) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes.' });
    const s = await store.getSettings();
    if (!s.passwordHash) return res.status(400).json({ error: 'No admin password is set. Set ADMIN_PASSWORD and restart.' });
    if (!(await verifyPassword(String(req.body?.password || ''), s.passwordHash))) {
      return res.status(401).json({ error: 'Wrong password.' });
    }
    auth.issue(res, s.sessionSecret);
    res.json({ ok: true });
  }));

  app.post('/api/logout', auth.sameOriginOnly, (req, res) => { auth.clear(res); res.json({ ok: true }); });

  // ---------- admin API ----------
  const admin = express.Router();
  admin.use(auth.sameOriginOnly, auth.requireAdmin);
  const raw = express.raw({ type: () => true, limit: cfg.maxUploadBytes });

  // Apps
  function cleanApp(input, existing = {}) {
    const a = { ...existing };
    if (input.name !== undefined) a.name = String(input.name).trim();
    if (input.url !== undefined) a.url = String(input.url).trim();
    if (input.description !== undefined) a.description = String(input.description).trim();
    if (input.checkUrl !== undefined) a.checkUrl = String(input.checkUrl).trim();
    for (const k of ['newTab', 'hidden', 'insecureTLS', 'check']) if (input[k] !== undefined) a[k] = !!input[k];
    if (input.group !== undefined) {
      if (input.group) a.group = String(input.group); else delete a.group;
    }
    if (input.icon && input.icon.type === 'monogram') {
      a.icon = {
        type: 'monogram',
        text: String(input.icon.text || '').trim().slice(0, 3),
        color: /^#[0-9a-f]{6}$/i.test(input.icon.color) ? input.icon.color : '#5ab0ff',
      };
    }
    if (!a.name) throw new HttpError(400, 'A name is required.');
    for (const u of [a.url, a.checkUrl].filter(Boolean)) {
      let parsed;
      try { parsed = new URL(u); } catch { throw new HttpError(400, `Not a valid URL: ${u}`); }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new HttpError(400, 'URLs must start with http:// or https://');
    }
    if (!a.url) throw new HttpError(400, 'A URL is required.');
    return a;
  }

  admin.post('/apps', json, wrap(async (req, res) => {
    const apps = await store.getApps();
    const appRec = cleanApp(req.body, { id: crypto.randomBytes(6).toString('base64url'), check: true });
    await checkGroup(appRec.group);
    appRec.icon ||= { type: 'monogram', text: appRec.name.slice(0, 2), color: '#5ab0ff' };
    apps.push(appRec);
    await store.saveApps(apps);
    health.refresh();
    res.json(appRec);
  }));

  admin.put('/apps/:id', json, wrap(async (req, res) => {
    const apps = await store.getApps();
    const i = apps.findIndex((a) => a.id === req.params.id);
    if (i < 0) throw new HttpError(404, 'App not found.');
    apps[i] = cleanApp(req.body, apps[i]);
    await checkGroup(apps[i].group);
    await store.saveApps(apps);
    health.refresh();
    res.json(apps[i]);
  }));

  admin.delete('/apps/:id', wrap(async (req, res) => {
    const apps = await store.getApps();
    const appRec = apps.find((a) => a.id === req.params.id);
    if (!appRec) throw new HttpError(404, 'App not found.');
    if (appRec.icon?.type === 'image') await fs.rm(path.join(store.iconsDir, appRec.icon.file), { force: true });
    await store.saveApps(apps.filter((a) => a !== appRec));
    res.json({ ok: true });
  }));

  admin.post('/apps-order', json, wrap(async (req, res) => {
    const apps = await store.getApps();
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const rank = new Map(ids.map((id, i) => [id, i]));
    apps.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    await store.saveApps(apps);
    res.json({ ok: true });
  }));

  async function checkGroup(id) {
    if (id && !(await store.getGroups()).some((g) => g.id === id)) throw new HttpError(400, 'That group no longer exists.');
  }

  // App groups
  function cleanGroup(input, existing = {}) {
    const g = { ...existing };
    if (input.name !== undefined) g.name = String(input.name).trim().slice(0, 60);
    if (input.collapsed !== undefined) g.collapsed = !!input.collapsed;
    if (!g.name) throw new HttpError(400, 'A group name is required.');
    return g;
  }

  admin.post('/app-groups', json, wrap(async (req, res) => {
    const groups = await store.getGroups();
    const g = cleanGroup(req.body || {}, { id: crypto.randomBytes(6).toString('base64url'), collapsed: false });
    groups.push(g);
    await store.saveGroups(groups);
    res.json(g);
  }));

  admin.put('/app-groups/:id', json, wrap(async (req, res) => {
    const groups = await store.getGroups();
    const i = groups.findIndex((g) => g.id === req.params.id);
    if (i < 0) throw new HttpError(404, 'Group not found.');
    groups[i] = cleanGroup(req.body || {}, groups[i]);
    await store.saveGroups(groups);
    res.json(groups[i]);
  }));

  // Deleting a group keeps its apps; they move out to the ungrouped list.
  admin.delete('/app-groups/:id', wrap(async (req, res) => {
    const groups = await store.getGroups();
    if (!groups.some((g) => g.id === req.params.id)) throw new HttpError(404, 'Group not found.');
    const apps = await store.getApps();
    for (const a of apps) if (a.group === req.params.id) delete a.group;
    await store.saveApps(apps);
    await store.saveGroups(groups.filter((g) => g.id !== req.params.id));
    res.json({ ok: true });
  }));

  admin.post('/app-groups-order', json, wrap(async (req, res) => {
    const groups = await store.getGroups();
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const rank = new Map(ids.map((id, i) => [id, i]));
    groups.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    await store.saveGroups(groups);
    res.json({ ok: true });
  }));

  const iconBody = express.raw({ type: () => true, limit: 2 * 1024 * 1024 });
  function iconExt(req) {
    const ext = ICON_TYPES[String(req.headers['content-type']).split(';')[0]];
    if (!ext) throw new HttpError(400, 'Icons must be PNG, JPG, WebP, GIF, SVG or ICO.');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No file received.');
    return ext;
  }

  admin.put('/apps/:id/icon', iconBody, wrap(async (req, res) => {
    const ext = iconExt(req);
    const apps = await store.getApps();
    const appRec = apps.find((a) => a.id === req.params.id);
    if (!appRec) throw new HttpError(404, 'App not found.');
    const file = `${appRec.id}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(store.iconsDir, file), req.body);
    if (appRec.icon?.type === 'image' && ICON_FILE_RE.test(appRec.icon.file)) await fs.rm(path.join(store.iconsDir, appRec.icon.file), { force: true });
    appRec.icon = { type: 'image', file };
    await store.saveApps(apps);
    res.json(appRec);
  }));

  // Library
  admin.post('/folders', json, wrap(async (req, res) => res.json(await store.createFolder(req.body || {}))));
  admin.patch('/folders', json, wrap(async (req, res) => {
    const { path: p, ...patch } = req.body || {};
    res.json(await store.updateFolder(p, patch));
  }));
  admin.delete('/folders', wrap(async (req, res) => {
    await store.deleteFolder(String(req.query.path || ''), { recursive: req.query.recursive === '1' });
    res.json({ ok: true });
  }));
  admin.post('/reorder', json, wrap(async (req, res) => {
    await store.reorder(req.body?.parent || '', Array.isArray(req.body?.slugs) ? req.body.slugs : []);
    res.json({ ok: true });
  }));

  admin.post('/items', json, wrap(async (req, res) => res.json(await store.createItem(req.body || {}))));
  admin.patch('/items/:id', json, wrap(async (req, res) => res.json(await store.updateItem(req.params.id, req.body || {}))));
  admin.delete('/items/:id', wrap(async (req, res) => { await store.deleteItem(req.params.id); res.json({ ok: true }); }));
  admin.put('/items/:id/upload', raw, wrap(async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No file received.');
    res.json(await store.setUpload(req.params.id, req.body, String(req.query.filename || '')));
  }));
  admin.put('/items/:id/icon', iconBody, wrap(async (req, res) => {
    res.json(await store.setItemIcon(req.params.id, req.body, iconExt(req)));
  }));
  admin.delete('/items/:id/icon', wrap(async (req, res) => res.json(await store.removeItemIcon(req.params.id))));
  // Renders Markdown for the editor's live preview. The browser shows the result in a sandboxed
  // frame with scripts off, so raw HTML in the Markdown can't do anything there.
  admin.post('/markdown-preview', json, wrap(async (req, res) => {
    const theme = req.body?.theme === 'light' ? 'light' : 'dark';
    res.json({ html: renderMarkdownPage(String(req.body?.title || ''), String(req.body?.markdown ?? ''), theme) });
  }));
  admin.get('/items/:id/markdown', wrap(async (req, res) => res.json({ markdown: await store.getMarkdown(req.params.id) })));
  admin.put('/items/:id/markdown', json, wrap(async (req, res) => {
    res.json(await store.setMarkdown(req.params.id, String(req.body?.markdown ?? '')));
  }));
  admin.get('/items/:id/versions', wrap(async (req, res) => res.json(await store.listVersions(req.params.id))));
  admin.post('/items/:id/versions/:name/restore', wrap(async (req, res) => {
    res.json(await store.restoreVersion(req.params.id, req.params.name));
  }));
  admin.get('/items/:id/files', wrap(async (req, res) => {
    const item = store.getItemById(req.params.id);
    const files = [];
    const walk = async (dir, base) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) await walk(abs, base);
        else files.push({ name: path.relative(base, abs).split(path.sep).join('/'), size: (await fs.stat(abs)).size });
      }
    };
    await walk(path.join(item.dir, 'content'), path.join(item.dir, 'content'));
    res.json(files.sort((a, b) => a.name.localeCompare(b.name)));
  }));

  // Settings
  admin.put('/settings', json, wrap(async (req, res) => {
    const patch = {};
    if (req.body?.siteName !== undefined) {
      patch.siteName = String(req.body.siteName || '').trim().slice(0, 60);
      if (!patch.siteName) throw new HttpError(400, 'A site name is required.');
    }
    if (req.body?.theme !== undefined) {
      const t = req.body.theme || {};
      if (t.accent && !HEX_RE.test(t.accent)) throw new HttpError(400, 'Colors must look like #1a2b3c.');
      patch.theme = publicTheme(t);
    }
    await store.updateSettings(patch);
    res.json({ ok: true, theme: publicTheme((await store.getSettings()).theme) });
  }));

  admin.put('/password', json, wrap(async (req, res) => {
    const { current, next: nextPw } = req.body || {};
    const s = await store.getSettings();
    if (!(await verifyPassword(String(current || ''), s.passwordHash))) throw new HttpError(401, 'Current password is wrong.');
    if (String(nextPw || '').length < 8) throw new HttpError(400, 'Use at least 8 characters.');
    // A new session secret signs everyone else out.
    const sessionSecret = crypto.randomBytes(32).toString('hex');
    await store.updateSettings({ passwordHash: await hashPassword(String(nextPw)), sessionSecret });
    auth.issue(res, sessionSecret);
    res.json({ ok: true });
  }));

  // Export everything as a ZIP (streams; no temp file). This is a plain link download, so it
  // can't carry the X-Homebase header; it still needs the SameSite=Strict admin cookie and a
  // same-origin (or typed-in) navigation.
  const exportGuard = (req, res, next) => {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return res.status(403).json({ error: 'Forbidden.' });
    next();
  };
  app.get('/api/admin/export', exportGuard, auth.requireAdmin, wrap(async (req, res) => {
    const stamp = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', `attachment; filename="homebase-backup-${stamp}.zip"`);
    const files = await store.allDataFiles();
    await new Promise((resolve, reject) => {
      const zip = new Zip((err, chunk, final) => {
        if (err) return reject(err);
        res.write(chunk);
        if (final) resolve();
      });
      (async () => {
        for (const rel of files) {
          if (rel.endsWith('.tmp')) continue;
          const entry = new ZipPassThrough(`homebase/${rel}`);
          zip.add(entry);
          entry.push(new Uint8Array(await fs.readFile(path.join(store.dataDir, rel))), true);
        }
        zip.end();
      })().catch(reject);
    });
    res.end();
  }));

  admin.post('/reindex', wrap(async (req, res) => { await store.reindex(); res.json({ ok: true }); }));

  app.use('/api/admin', admin);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ---------- static front end ----------
  app.use(express.static(PUBLIC_DIR, {
    index: false,
    setHeaders(res, file) {
      res.set('Cache-Control', 'no-cache');
      if (file.endsWith('.webmanifest')) res.type('application/manifest+json');
    },
  }));

  // Single-page app routes.
  const indexFile = path.join(PUBLIC_DIR, 'index.html');
  app.get(['/', '/browse', '/browse/{*p}', '/view/{*p}', '/apps', '/search', '/admin', '/admin/{*p}'], (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });

  // ---------- errors ----------
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too large.' });
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return res.end();
    res.status(status).json({ error: status >= 500 ? 'Something went wrong.' : err.message });
  });

  return { app, store, health };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app } = await createApp();
  app.listen(config.port, () => console.log(`[homebase] Listening on :${config.port} (data: ${path.resolve(config.dataDir)})`));
}
