// Filesystem-backed content store.
//
// Layout under DATA_DIR:
//   settings.json            site name, admin password hash, session secret
//   apps.json                application links
//   app-groups.json          collapsible groups for the app links
//   icons/                   uploaded app icons
//   library/                 the folder tree; navigation mirrors directories
//     <slug>/_folder.json    a folder
//     <slug>/_item.json      an artifact or page
//     <slug>/content/        the artifact's files (or page.md)
//     <slug>/versions/       previous versions of content/
//     <slug>/icon-<id>.<ext> the item's card icon (optional)
//
// Everything is plain files so a backup, ZIP export or `git add` just works.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { unzipSync } from 'fflate';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FOLDER_META = '_folder.json';
const ITEM_META = '_item.json';
const KEEP_VERSIONS = 5;
// Page saves this close together update the current version instead of adding one, so saving
// often while writing doesn't push older versions out.
const PAGE_VERSION_GAP_MS = 10 * 60 * 1000;
const MAX_TEXT_PER_ITEM = 200_000;
const MAX_ZIP_FILES = 5000;

// Image types accepted for app and item icons.
export const ICON_TYPES = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
};
export const ICON_FILE_RE = /^[a-zA-Z0-9_-]+\.(png|jpe?g|webp|gif|svg|ico)$/;
// Files at the top of an uploaded zip that become the item's icon if it has none yet.
const AUTO_ICON_NAMES = ['icon.svg', 'icon.png', 'icon.webp', 'icon.jpg', 'apple-touch-icon.png', 'favicon.svg', 'favicon.png', 'favicon.ico'];

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function slugify(s) {
  const slug = String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
  return slug || 'untitled';
}

function checkSlug(slug) {
  if (!SLUG_RE.test(slug)) throw new HttpError(400, 'Slug must be lowercase letters, numbers and dashes.');
}

function cleanPath(p) {
  const parts = String(p || '').split('/').filter(Boolean);
  for (const part of parts) checkSlug(part);
  return parts.join('/');
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export async function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n');
  await fs.rename(tmp, file);
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

async function walkFiles(dir, base = dir, out = []) {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await walkFiles(abs, base, out);
    else if (e.isFile()) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

// Serialise all writes so two admin tabs can't interleave a move and a delete.
function makeLock() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

/** Turn an uploaded .html or .zip into a list of {name, data} plus the entry file. */
export function unpackUpload(buffer, filename, maxBytes) {
  const lower = String(filename || '').toLowerCase();
  const isZip = lower.endsWith('.zip') || (buffer[0] === 0x50 && buffer[1] === 0x4b);
  if (!isZip) {
    if (!/\.(html?|htm)$/.test(lower) && lower) throw new HttpError(400, 'Upload an .html file or a .zip.');
    return { files: [{ name: 'index.html', data: buffer }], entry: 'index.html' };
  }
  let total = 0;
  let count = 0;
  let raw;
  try {
    raw = unzipSync(new Uint8Array(buffer), {
      filter(f) {
        if (++count > MAX_ZIP_FILES) throw new HttpError(400, `Zip has more than ${MAX_ZIP_FILES} files.`);
        total += f.originalSize;
        if (total > maxBytes) throw new HttpError(413, 'Zip contents are too large.');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'Could not read that zip file.');
  }
  let files = [];
  for (const [name, data] of Object.entries(raw)) {
    if (name.endsWith('/')) continue; // directory entry
    if (/(^|\/)(__MACOSX|\.DS_Store$)/.test(name)) continue;
    const norm = path.posix.normalize(name.replace(/\\/g, '/'));
    if (norm.startsWith('/') || norm.startsWith('..') || norm.includes('/../') || /^[a-zA-Z]:/.test(norm)) {
      throw new HttpError(400, `Unsafe path in zip: ${name}`);
    }
    files.push({ name: norm, data: Buffer.from(data) });
  }
  if (!files.length) throw new HttpError(400, 'The zip is empty.');
  // If everything sits inside one top-level folder, lift it up a level.
  const roots = new Set(files.map((f) => f.name.split('/')[0]));
  if (roots.size === 1 && files.every((f) => f.name.includes('/'))) {
    const root = [...roots][0] + '/';
    files = files.map((f) => ({ ...f, name: f.name.slice(root.length) }));
  }
  const htmls = files.map((f) => f.name).filter((n) => /\.html?$/i.test(n))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  if (!htmls.length) throw new HttpError(400, 'The zip has no .html file.');
  const entry = htmls.find((n) => /^index\.html?$/i.test(n)) || htmls[0];
  return { files, entry };
}

export class Store {
  constructor(dataDir, { maxUploadBytes = 100 * 1024 * 1024 } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.libDir = path.join(this.dataDir, 'library');
    this.iconsDir = path.join(this.dataDir, 'icons');
    this.appsFile = path.join(this.dataDir, 'apps.json');
    this.groupsFile = path.join(this.dataDir, 'app-groups.json');
    this.settingsFile = path.join(this.dataDir, 'settings.json');
    this.maxUploadBytes = maxUploadBytes;
    this.lock = makeLock();
    this.root = null;      // folder node for the library root
    this.byPath = new Map();
    this.byId = new Map();
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); }

  async init() {
    await fs.mkdir(this.libDir, { recursive: true });
    await fs.mkdir(this.iconsDir, { recursive: true });
    if (!(await exists(this.appsFile))) await writeJson(this.appsFile, []);
    if (!(await exists(this.settingsFile))) {
      await writeJson(this.settingsFile, { siteName: 'Homebase', sessionSecret: crypto.randomBytes(32).toString('hex') });
    }
    await this.reindex();
  }

  // ---------- settings & apps ----------

  async getSettings() { return readJson(this.settingsFile, {}); }

  async updateSettings(patch) {
    return this.lock(async () => {
      const s = { ...(await this.getSettings()), ...patch };
      await writeJson(this.settingsFile, s);
      return s;
    });
  }

  async getApps() { return readJson(this.appsFile, []); }

  async saveApps(apps) {
    return this.lock(async () => { await writeJson(this.appsFile, apps); this.emit(); return apps; });
  }

  async getGroups() { return readJson(this.groupsFile, []); }

  async saveGroups(groups) {
    return this.lock(async () => { await writeJson(this.groupsFile, groups); return groups; });
  }

  // ---------- indexing ----------

  emit() { for (const fn of this.listeners) { try { fn(); } catch { /* ignore */ } } }

  async reindex() {
    const byPath = new Map();
    const byId = new Map();
    const load = async (dir, relPath, parent) => {
      const node = {
        kind: 'folder', slug: path.basename(dir), path: relPath, dir, parent,
        meta: relPath ? await readJson(path.join(dir, FOLDER_META), {}) : { title: 'Library' },
        folders: [], items: [],
      };
      node.meta.title ||= node.slug;
      byPath.set(relPath, node);
      let entries = [];
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { /* empty */ }
      for (const e of entries) {
        if (!e.isDirectory() || !SLUG_RE.test(e.name)) continue;
        const childDir = path.join(dir, e.name);
        const childPath = relPath ? `${relPath}/${e.name}` : e.name;
        if (await exists(path.join(childDir, ITEM_META))) {
          const meta = await readJson(path.join(childDir, ITEM_META), {});
          if (!meta.id) continue;
          const item = { kind: 'item', slug: e.name, path: childPath, dir: childDir, parent: node, meta, text: '' };
          item.text = await this.extractText(item);
          node.items.push(item);
          byPath.set(childPath, item);
          byId.set(meta.id, item);
        } else if (await exists(path.join(childDir, FOLDER_META))) {
          node.folders.push(await load(childDir, childPath, node));
        }
      }
      const ord = (n) => (Number.isFinite(n.meta.order) ? n.meta.order : 1e9);
      const sort = (a, b) => ord(a) - ord(b) || a.meta.title.localeCompare(b.meta.title);
      node.folders.sort(sort);
      node.items.sort(sort);
      return node;
    };
    this.root = await load(this.libDir, '', null);
    this.byPath = byPath;
    this.byId = byId;
    this.emit();
  }

  async extractText(item) {
    const contentDir = path.join(item.dir, 'content');
    if (item.meta.type === 'markdown') {
      try { return (await fs.readFile(path.join(contentDir, 'page.md'), 'utf8')).slice(0, MAX_TEXT_PER_ITEM); }
      catch { return ''; }
    }
    let text = '';
    for (const rel of await walkFiles(contentDir)) {
      if (!/\.(html?|txt|md)$/i.test(rel)) continue;
      try {
        const raw = await fs.readFile(path.join(contentDir, rel), 'utf8');
        text += ' ' + (/\.html?$/i.test(rel) ? stripHtml(raw) : raw);
      } catch { /* skip */ }
      if (text.length > MAX_TEXT_PER_ITEM) break;
    }
    return text.slice(0, MAX_TEXT_PER_ITEM).trim();
  }

  // ---------- read API ----------

  visible(node, admin) { return admin || !node.meta.hidden; }

  publicItem(item) {
    const m = item.meta;
    return {
      kind: 'item', id: m.id, slug: item.slug, path: item.path, title: m.title, description: m.description || '',
      type: m.type, entry: m.entry, hidden: !!m.hidden, createdAt: m.createdAt, updatedAt: m.updatedAt,
      hasContent: !!m.entry, iconUrl: this.iconUrl(item),
    };
  }

  iconUrl(item) {
    const file = item.meta.icon?.file;
    return file ? `/item-icons/${encodeURIComponent(item.meta.id)}/${encodeURIComponent(file)}` : null;
  }

  publicFolder(folder) {
    return {
      kind: 'folder', slug: folder.slug, path: folder.path, title: folder.meta.title,
      description: folder.meta.description || '', hidden: !!folder.meta.hidden,
    };
  }

  breadcrumbs(node) {
    const crumbs = [];
    for (let n = node; n && n.path; n = n.parent) crumbs.unshift({ title: n.meta.title, path: n.path, kind: n.kind });
    return crumbs;
  }

  tree(admin) {
    const walk = (f) => ({
      ...this.publicFolder(f),
      folders: f.folders.filter((c) => this.visible(c, admin)).map(walk),
      items: f.items.filter((c) => this.visible(c, admin)).map((i) => this.publicItem(i)),
    });
    return walk(this.root);
  }

  node(p, admin) {
    const node = this.byPath.get(cleanPath(p));
    if (!node) throw new HttpError(404, 'Not found.');
    // Hidden means "not listed". A direct link still works.
    if (node.kind === 'item') return { ...this.publicItem(node), breadcrumbs: this.breadcrumbs(node) };
    return {
      ...this.publicFolder(node),
      breadcrumbs: this.breadcrumbs(node),
      folders: node.folders.filter((c) => this.visible(c, admin)).map((f) => ({
        ...this.publicFolder(f),
        count: f.folders.filter((c) => this.visible(c, admin)).length + f.items.filter((c) => this.visible(c, admin)).length,
      })),
      items: node.items.filter((c) => this.visible(c, admin)).map((i) => this.publicItem(i)),
    };
  }

  /** True if neither the item nor any of its ancestor folders is hidden. */
  listed(node) {
    for (let n = node; n; n = n.parent) if (n.meta.hidden) return false;
    return true;
  }

  recent(limit, admin) {
    return [...this.byId.values()]
      .filter((i) => admin || this.listed(i))
      .sort((a, b) => String(b.meta.createdAt).localeCompare(String(a.meta.createdAt)))
      .slice(0, limit)
      .map((i) => ({ ...this.publicItem(i), breadcrumbs: this.breadcrumbs(i.parent) }));
  }

  getItemById(id) {
    const item = this.byId.get(id);
    if (!item) throw new HttpError(404, 'Not found.');
    return item;
  }

  /** Absolute path of a file inside an item's content, or null if it escapes. */
  resolveContentFile(item, rel) {
    const contentDir = path.join(item.dir, 'content');
    const abs = path.resolve(contentDir, '.' + path.posix.normalize('/' + rel));
    if (abs !== contentDir && !abs.startsWith(contentDir + path.sep)) return null;
    return abs;
  }

  // ---------- folders ----------

  folderNode(p) {
    const node = this.byPath.get(cleanPath(p));
    if (!node || node.kind !== 'folder') throw new HttpError(404, 'Folder not found.');
    return node;
  }

  async uniqueSlug(parentDir, wanted, except) {
    let slug = wanted;
    for (let i = 2; await exists(path.join(parentDir, slug)) && slug !== except; i++) slug = `${wanted.slice(0, 60)}-${i}`;
    return slug;
  }

  nextOrder(parent) {
    const all = [...parent.folders, ...parent.items].map((n) => n.meta.order).filter(Number.isFinite);
    return all.length ? Math.max(...all) + 1 : 0;
  }

  async createFolder({ parent = '', title, slug, description = '', hidden = false }) {
    return this.lock(async () => {
      const parentNode = this.folderNode(parent);
      if (!title?.trim()) throw new HttpError(400, 'A title is required.');
      const wanted = slug ? slug : slugify(title);
      checkSlug(wanted);
      const finalSlug = await this.uniqueSlug(parentNode.dir, wanted);
      const dir = path.join(parentNode.dir, finalSlug);
      await fs.mkdir(dir);
      await writeJson(path.join(dir, FOLDER_META), {
        title: title.trim(), description, hidden: !!hidden, order: this.nextOrder(parentNode),
      });
      await this.reindex();
      return this.publicFolder(this.byPath.get(parentNode.path ? `${parentNode.path}/${finalSlug}` : finalSlug));
    });
  }

  async moveDir(node, newParentPath, newSlug) {
    const newParent = this.folderNode(newParentPath ?? node.parent.path);
    const slug = newSlug ?? node.slug;
    checkSlug(slug);
    if (node.kind === 'folder' && (newParent.path === node.path || newParent.path.startsWith(node.path + '/'))) {
      throw new HttpError(400, 'A folder cannot be moved inside itself.');
    }
    const target = path.join(newParent.dir, slug);
    if (target === node.dir) return node.path;
    if (await exists(target)) throw new HttpError(409, 'Something with that slug already exists there.');
    await fs.rename(node.dir, target);
    return newParent.path ? `${newParent.path}/${slug}` : slug;
  }

  async updateFolder(p, patch) {
    return this.lock(async () => {
      const node = this.folderNode(p);
      if (!node.path) throw new HttpError(400, 'The library root cannot be changed.');
      const meta = { ...node.meta };
      if (patch.title !== undefined) { if (!patch.title.trim()) throw new HttpError(400, 'A title is required.'); meta.title = patch.title.trim(); }
      if (patch.description !== undefined) meta.description = String(patch.description);
      if (patch.hidden !== undefined) meta.hidden = !!patch.hidden;
      await writeJson(path.join(node.dir, FOLDER_META), meta);
      const newPath = await this.moveDir(node, patch.parent, patch.slug);
      await this.reindex();
      return this.publicFolder(this.byPath.get(newPath));
    });
  }

  async deleteFolder(p, { recursive = false } = {}) {
    return this.lock(async () => {
      const node = this.folderNode(p);
      if (!node.path) throw new HttpError(400, 'The library root cannot be deleted.');
      if (!recursive && (node.folders.length || node.items.length)) {
        throw new HttpError(409, 'That folder is not empty.');
      }
      await fs.rm(node.dir, { recursive: true, force: true });
      await this.reindex();
    });
  }

  /** Set the order of a folder's children. `slugs` lists folders and items together. */
  async reorder(parentPath, slugs) {
    return this.lock(async () => {
      const parent = this.folderNode(parentPath);
      const children = new Map([...parent.folders, ...parent.items].map((n) => [n.slug, n]));
      let i = 0;
      for (const slug of slugs) {
        const n = children.get(slug);
        if (!n) continue;
        const file = path.join(n.dir, n.kind === 'folder' ? FOLDER_META : ITEM_META);
        await writeJson(file, { ...n.meta, order: i++ });
      }
      await this.reindex();
    });
  }

  // ---------- items ----------

  async createItem({ parent = '', title, slug, description = '', hidden = false, type = 'html', markdown }) {
    return this.lock(async () => {
      const parentNode = this.folderNode(parent);
      if (!title?.trim()) throw new HttpError(400, 'A title is required.');
      if (!['html', 'markdown'].includes(type)) throw new HttpError(400, 'Unknown type.');
      const wanted = slug ? slug : slugify(title);
      checkSlug(wanted);
      const finalSlug = await this.uniqueSlug(parentNode.dir, wanted);
      const dir = path.join(parentNode.dir, finalSlug);
      await fs.mkdir(path.join(dir, 'content'), { recursive: true });
      const now = new Date().toISOString();
      const meta = {
        id: crypto.randomBytes(9).toString('base64url'), title: title.trim(), description, type,
        entry: null, hidden: !!hidden, order: this.nextOrder(parentNode), createdAt: now, updatedAt: now,
      };
      if (type === 'markdown') {
        await fs.writeFile(path.join(dir, 'content', 'page.md'), markdown ?? `# ${meta.title}\n`);
        meta.entry = 'page.md';
      }
      await writeJson(path.join(dir, ITEM_META), meta);
      await this.reindex();
      return this.publicItem(this.byId.get(meta.id));
    });
  }

  async updateItem(id, patch) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      const meta = { ...item.meta };
      if (patch.title !== undefined) { if (!patch.title.trim()) throw new HttpError(400, 'A title is required.'); meta.title = patch.title.trim(); }
      if (patch.description !== undefined) meta.description = String(patch.description);
      if (patch.hidden !== undefined) meta.hidden = !!patch.hidden;
      await writeJson(path.join(item.dir, ITEM_META), meta);
      await this.moveDir(item, patch.parent, patch.slug);
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  async deleteItem(id) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      await fs.rm(item.dir, { recursive: true, force: true });
      await this.reindex();
    });
  }

  /** When the most recent earlier version was saved (ms), or 0. */
  async lastVersionTime(item) {
    const versionsDir = path.join(item.dir, 'versions');
    let names = [];
    try { names = (await fs.readdir(versionsDir)).filter((n) => n.endsWith('.json')).sort(); } catch { return 0; }
    if (!names.length) return 0;
    const meta = await readJson(path.join(versionsDir, names[names.length - 1]), {});
    return Date.parse(meta.savedAt) || 0;
  }

  async snapshot(item, { minGapMs = 0 } = {}) {
    const contentDir = path.join(item.dir, 'content');
    const versionsDir = path.join(item.dir, 'versions');
    if (!item.meta.entry || !(await exists(contentDir))) return;
    if (minGapMs && Date.now() - (await this.lastVersionTime(item)) < minGapMs) return;
    await fs.mkdir(versionsDir, { recursive: true });
    const name = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.rename(contentDir, path.join(versionsDir, name));
    await writeJson(path.join(versionsDir, `${name}.json`), {
      entry: item.meta.entry, savedAt: new Date().toISOString(),
    });
    const old = (await fs.readdir(versionsDir)).filter((n) => !n.endsWith('.json')).sort().reverse();
    for (const n of old.slice(KEEP_VERSIONS)) {
      await fs.rm(path.join(versionsDir, n), { recursive: true, force: true });
      await fs.rm(path.join(versionsDir, `${n}.json`), { force: true });
    }
  }

  async writeContent(item, files, entry, { minGapMs = 0 } = {}) {
    const contentDir = path.join(item.dir, 'content');
    await this.snapshot(item, { minGapMs });
    await fs.rm(contentDir, { recursive: true, force: true });
    await fs.mkdir(contentDir, { recursive: true });
    for (const f of files) {
      const abs = this.resolveContentFile(item, f.name);
      if (!abs) throw new HttpError(400, `Unsafe path: ${f.name}`);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, f.data);
    }
    const meta = { ...item.meta, entry, updatedAt: new Date().toISOString() };
    await writeJson(path.join(item.dir, ITEM_META), meta);
  }

  async setUpload(id, buffer, filename) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      if (item.meta.type !== 'html') throw new HttpError(400, 'Only HTML artifacts take uploads.');
      const { files, entry } = unpackUpload(buffer, filename, this.maxUploadBytes * 4);
      await this.writeContent(item, files, entry);
      if (!item.meta.icon) {
        const found = AUTO_ICON_NAMES.map((n) => files.find((f) => f.name.toLowerCase() === n)).find(Boolean);
        if (found && found.data.length <= 2 * 1024 * 1024) {
          await this.writeIcon(item, found.data, path.extname(found.name).slice(1).toLowerCase().replace('jpeg', 'jpg'));
        }
      }
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  /** Store `data` as the item's icon, replacing any earlier one. Caller holds the lock. */
  async writeIcon(item, data, ext) {
    const file = `icon-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(item.dir, file), data);
    const meta = await readJson(path.join(item.dir, ITEM_META), item.meta);
    const old = meta.icon?.file;
    await writeJson(path.join(item.dir, ITEM_META), { ...meta, icon: { file } });
    if (old && ICON_FILE_RE.test(old)) await fs.rm(path.join(item.dir, old), { force: true });
  }

  async setItemIcon(id, data, ext) {
    return this.lock(async () => {
      await this.writeIcon(this.getItemById(id), data, ext);
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  async removeItemIcon(id) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      const { icon, ...meta } = item.meta;
      await writeJson(path.join(item.dir, ITEM_META), meta);
      if (icon?.file && ICON_FILE_RE.test(icon.file)) await fs.rm(path.join(item.dir, icon.file), { force: true });
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  /** Absolute path of an item's icon file, or null. */
  itemIconPath(id, file) {
    const item = this.byId.get(id);
    if (!item || !item.meta.icon?.file || item.meta.icon.file !== file || !ICON_FILE_RE.test(file)) return null;
    return path.join(item.dir, file);
  }

  async getMarkdown(id) {
    const item = this.getItemById(id);
    if (item.meta.type !== 'markdown') throw new HttpError(400, 'Not a page.');
    try { return await fs.readFile(path.join(item.dir, 'content', 'page.md'), 'utf8'); } catch { return ''; }
  }

  async setMarkdown(id, markdown) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      if (item.meta.type !== 'markdown') throw new HttpError(400, 'Not a page.');
      await this.writeContent(item, [{ name: 'page.md', data: Buffer.from(String(markdown)) }], 'page.md', { minGapMs: PAGE_VERSION_GAP_MS });
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  async listVersions(id) {
    const item = this.getItemById(id);
    const versionsDir = path.join(item.dir, 'versions');
    let names = [];
    try { names = (await fs.readdir(versionsDir)).filter((n) => !n.endsWith('.json')); } catch { /* none */ }
    const out = [];
    for (const name of names.sort().reverse()) {
      const meta = await readJson(path.join(versionsDir, `${name}.json`), {});
      out.push({ name, savedAt: meta.savedAt || null });
    }
    return out;
  }

  async restoreVersion(id, name) {
    return this.lock(async () => {
      const item = this.getItemById(id);
      if (!/^[0-9TZ-]+$/.test(name)) throw new HttpError(400, 'Bad version name.');
      const versionsDir = path.join(item.dir, 'versions');
      const src = path.join(versionsDir, name);
      if (!(await exists(src))) throw new HttpError(404, 'Version not found.');
      const vmeta = await readJson(path.join(versionsDir, `${name}.json`), {});
      // Park the restored version aside first so snapshot() can't prune it.
      const parked = path.join(item.dir, `restore-${Date.now()}`);
      await fs.rename(src, parked);
      await fs.rm(path.join(versionsDir, `${name}.json`), { force: true });
      await this.snapshot(item);
      await fs.rm(path.join(item.dir, 'content'), { recursive: true, force: true });
      await fs.rename(parked, path.join(item.dir, 'content'));
      await writeJson(path.join(item.dir, ITEM_META), {
        ...item.meta, entry: vmeta.entry || item.meta.entry, updatedAt: new Date().toISOString(),
      });
      await this.reindex();
      return this.publicItem(this.byId.get(id));
    });
  }

  /** Every file under DATA_DIR, as paths relative to it (for export). */
  async allDataFiles() {
    return walkFiles(this.dataDir);
  }
}

export { stripHtml };
