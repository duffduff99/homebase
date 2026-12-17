import { h, icon, api, toast, debounce, encodePath, monogram, breadcrumbs, itemIcon } from './dom.js';
import { currentLook, lookVars } from './looks.js';
import { startSnow } from './effects.js';

// Must match SANDBOX in server/index.js.
const SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock';

const main = document.getElementById('main');
export const state = { site: null, look: null, previewHoliday: null };
let cleanup = null; // teardown for the current view
let leaveGuard = null; // set by the page editor while it has unsaved changes
let currentUrl = location.pathname + location.search;

export function setLeaveGuard(fn) { leaveGuard = fn; }
const mayLeave = () => !leaveGuard || leaveGuard();
const editTools = () => import('./edit.js');
const editCtx = () => ({ navigate, refreshSite, state, setLeaveGuard });

// ---------- colors, holidays and effects ----------

const LOOK_VARS = ['--accent', '--accent-text', '--on-accent', '--glow', '--bg'];
let effect = { name: '', stop: null };

/** Apply the site's colors, or today's holiday look, for the current light/dark mode. */
export function applyLook() {
  const look = currentLook(state.site?.theme || {}, new Date(), state.previewHoliday);
  const root = document.documentElement;
  const vars = { dark: lookVars(look.colors, 'dark'), light: lookVars(look.colors, 'light') };
  for (const k of LOOK_VARS) root.style.removeProperty(k);
  for (const [k, v] of Object.entries(vars[root.dataset.theme] || {})) root.style.setProperty(k, v);
  if (look.holiday) root.dataset.holiday = look.holiday; else delete root.dataset.holiday;
  state.look = look;
  // Remembered so the next visit paints the right colors before the site settings arrive.
  if (!state.previewHoliday) { try { localStorage.setItem('hb-look', JSON.stringify({ vars, holiday: look.holiday })); } catch { /* ignore */ } }
  const want = look.effect || '';
  if (want !== effect.name) {
    effect.stop?.();
    effect = { name: want, stop: want === 'snow' ? startSnow() : null };
  }
}

/** Show a holiday's look in this tab only (null to stop). Used by Admin › Settings. */
export function previewHoliday(key) {
  state.previewHoliday = key || null;
  applyLook();
}

// ---------- site chrome ----------

export async function refreshSite() {
  try { state.site = await api('/api/site'); } catch { state.site ||= { siteName: 'Homebase', admin: false, nav: [] }; }
  const s = state.site;
  document.getElementById('site-name').textContent = s.siteName;
  const tabs = document.getElementById('tabs');
  tabs.replaceChildren(
    h('a', { href: '/' }, 'Home'),
    ...s.nav.map((n) => h('a', { href: `/browse/${encodePath(n.path)}`, dataset: { path: n.path } }, n.title)),
  );
  const adminLink = document.getElementById('admin-link');
  adminLink.classList.toggle('is-admin', !!s.admin);
  adminLink.setAttribute('aria-label', s.admin ? 'Admin' : 'Admin sign in');
  applyLook();
  markCurrent();
}

function markCurrent() {
  const p = location.pathname;
  for (const a of document.querySelectorAll('#tabs a')) {
    const path = a.dataset.path;
    const on = path === undefined ? p === '/' : (p === `/browse/${encodePath(path)}` || p.startsWith(`/browse/${encodePath(path)}/`) || p.startsWith(`/view/${encodePath(path)}/`));
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const tab = p === '/' ? 'home' : p.startsWith('/browse') || p.startsWith('/view') ? 'browse' : p.startsWith('/apps') ? 'apps' : p.startsWith('/search') ? 'search' : '';
  for (const a of document.querySelectorAll('#bottombar a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

document.getElementById('theme-toggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('hb-theme', next); } catch { /* ignore */ }
  document.querySelector('meta[name=theme-color]').content = next === 'dark' ? '#0d121d' : '#eef1f6';
  applyLook();
  window.dispatchEvent(new CustomEvent('hb-theme', { detail: next }));
});

// ---------- routing ----------

export function navigate(url, { replace = false } = {}) {
  if (!mayLeave()) return;
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  route();
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || a.target || a.hasAttribute('download')) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin) return;
  if (/^\/(raw|api|icons|item-icons|sdk|fonts)\//.test(url.pathname)) return;
  e.preventDefault();
  if (url.pathname + url.search === location.pathname + location.search) return;
  navigate(url.pathname + url.search + url.hash);
});

window.addEventListener('popstate', () => {
  // The address has already changed; put it back if the editor has unsaved work to keep.
  if (!mayLeave()) { history.pushState(null, '', currentUrl); return; }
  route();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
  const input = document.querySelector('[data-search-input]');
  e.preventDefault();
  if (input) input.focus(); else navigate('/search');
});

async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  leaveGuard = null;
  currentUrl = location.pathname + location.search;
  document.body.classList.remove('viewing');
  markCurrent();
  const p = decodeURIComponent(location.pathname);
  const q = new URLSearchParams(location.search);
  try {
    if (p === '/') await viewHome();
    else if (p === '/browse' || p === '/browse/') await viewFolder('');
    else if (p.startsWith('/browse/')) await viewFolder(p.slice(8));
    else if (p.startsWith('/view/')) await viewItem(p.slice(6), q);
    else if (p === '/apps') await viewApps();
    else if (p === '/search') await viewSearch(q.get('q') || '');
    else if (p === '/admin' || p.startsWith('/admin/')) {
      const { renderAdmin } = await import('./admin.js');
      cleanup = await renderAdmin(main, p.slice(7), q, { refreshSite, navigate, state, applyLook, previewHoliday, setLeaveGuard });
    } else viewNotFound();
  } catch (err) {
    if (err.status === 404) viewNotFound();
    else main.replaceChildren(h('div', { class: 'wrap page' }, h('div', { class: 'empty' }, `Couldn't load this page: ${err.message}`)));
  }
  if (!p.startsWith('/view/')) document.title = state.site?.siteName || 'Homebase';
  window.scrollTo(0, 0);
}

function viewNotFound() {
  main.replaceChildren(h('div', { class: 'wrap page' },
    h('h1', { class: 'page-title' }, 'Not found'),
    h('p', { class: 'page-desc' }, 'That page may have been moved or deleted. ', h('a', { href: '/', style: { textDecoration: 'underline' } }, 'Go home'), '.')));
}

// ---------- building blocks ----------

function statusEl(status) {
  if (!status) return null;
  return h('span', { class: `status ${status.up ? 'up' : 'down'}` },
    h('span', { class: 'status-label' }, status.up ? 'Online' : 'Offline'));
}

function appCard(app) {
  const m = monogram(app.icon, app.name);
  const st = statusEl(app.status);
  return h('a', {
    class: 'card app-card', href: app.url, target: app.newTab ? '_blank' : null, rel: 'noopener noreferrer',
    title: app.status ? `${app.name}: ${app.status.up ? 'online' : 'offline'}` : app.name,
  },
  st ? h('span', { style: { position: 'relative', display: 'flex' } }, m, st.cloneNode(true)) : m,
  h('span', { class: 'body' },
    h('div', { class: 'name' }, app.name, app.hidden ? ' (hidden)' : ''),
    app.description ? h('div', { class: 'desc' }, app.description) : null),
  st);
}

function fixAppStatusForLayout(grid) {
  // Desktop shows the status pill on the right; phones show a dot on the icon. Both exist in the
  // markup and CSS picks one, so hide the duplicate per breakpoint.
  const mq = window.matchMedia('(max-width: 720px)');
  const apply = () => {
    for (const card of grid.querySelectorAll('.app-card')) {
      const [onIcon, onRight] = card.querySelectorAll('.status');
      if (onIcon) onIcon.hidden = !mq.matches;
      if (onRight) onRight.hidden = mq.matches;
    }
  };
  apply();
  mq.addEventListener('change', apply);
  return () => mq.removeEventListener('change', apply);
}

function groupOpen(g) {
  let saved = null;
  try { saved = localStorage.getItem(`hb-group:${g.id}`); } catch { /* ignore */ }
  return saved ? saved === 'open' : !g.collapsed;
}

function appGroup(g, apps) {
  const down = apps.filter((a) => a.status && !a.status.up).length;
  const details = h('details', { class: 'app-group', open: groupOpen(g) },
    h('summary', {},
      icon('chevron', 16),
      h('span', { class: 'group-name' }, g.name),
      h('span', { class: 'group-count' }, String(apps.length)),
      down ? h('span', { class: 'status down group-down' }, `${down} offline`) : null),
    apps.length ? h('div', { class: 'grid-apps' }, apps.map(appCard))
      : h('div', { class: 'empty' }, 'No apps in this group yet. Pick it when editing an app.'));
  // Remember a person's own open/closed choice on this device. (Listening for clicks rather than
  // 'toggle' means the initial state never gets saved, so changing the default still applies.)
  details.querySelector('summary').addEventListener('click', () => {
    try { localStorage.setItem(`hb-group:${g.id}`, details.open ? 'closed' : 'open'); } catch { /* ignore */ }
  });
  return details;
}

/** Ungrouped apps first, then each group as a collapsible section. */
function appsBlock({ groups = [], apps }) {
  if (!apps.length && !groups.length) {
    return h('div', { class: 'empty' }, state.site?.admin ? 'No apps yet. Add one in Admin › Apps.' : 'No apps yet.');
  }
  const loose = apps.filter((a) => !a.group);
  const block = h('div', { class: 'apps-block' },
    loose.length ? h('div', { class: 'grid-apps' }, loose.map(appCard)) : null,
    groups.map((g) => appGroup(g, apps.filter((a) => a.group === g.id))));
  const off = fixAppStatusForLayout(block);
  const prev = cleanup;
  cleanup = () => { off(); if (prev) prev(); };
  return block;
}

function folderCard(f) {
  return h('a', { class: 'card folder-card', href: `/browse/${encodePath(f.path)}` },
    icon('folder', 22),
    h('div', { class: 'name' }, f.title, f.hidden ? ' (hidden)' : ''),
    f.description ? h('div', { class: 'desc' }, f.description) : null);
}

function itemCard(it) {
  return h('a', { class: `card folder-card${it.iconUrl ? ' has-icon' : ''}`, href: `/view/${encodePath(it.path)}` },
    itemIcon(it, it.iconUrl ? 40 : 22),
    h('div', { class: 'name' }, it.title, it.hidden ? ' (hidden)' : ''),
    it.description ? h('div', { class: 'desc' }, it.description) : null);
}

function itemRow(it, crumbs) {
  const where = (crumbs || it.breadcrumbs || []).map((c) => c.title).join(' › ') || 'Library';
  return h('a', { class: 'list-row', href: `/view/${encodePath(it.path)}` },
    h('span', { class: `tile${it.iconUrl ? ' has-img' : ''}` }, itemIcon(it, it.iconUrl ? 36 : 18)),
    h('span', { class: 'grow' }, h('div', { class: 't' }, it.title), h('div', { class: 's' }, where)));
}

function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Good night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}

function searchBox({ value = '', placeholder, onInput, autofocus = false }) {
  placeholder ??= window.matchMedia('(max-width: 720px)').matches ? 'Search everything' : 'Search apps, tools, games and guides';
  const input = h('input', {
    type: 'search', placeholder, value, 'aria-label': 'Search', 'data-search-input': '', autocomplete: 'off', enterkeyhint: 'search',
  });
  if (onInput) input.addEventListener('input', () => onInput(input.value));
  if (autofocus) queueMicrotask(() => input.focus());
  return { el: h('label', { class: 'search-box' }, icon('search', 18), input, h('span', { class: 'kbd', 'aria-hidden': 'true' }, '/')), input };
}

function resultRow(r) {
  if (r.kind === 'app') {
    return h('a', { class: 'list-row', href: r.url, rel: 'noopener noreferrer' },
      h('span', { class: 'tile' }, icon('app', 18)),
      h('span', { class: 'grow' }, h('div', { class: 't' }, r.title), h('div', { class: 's' }, r.description || r.url)),
      h('span', { class: 'badge' }, 'App'));
  }
  const where = ['Library', ...(r.breadcrumbs || []).map((c) => c.title)].join(' › ');
  if (r.kind === 'folder') {
    return h('a', { class: 'list-row', href: `/browse/${encodePath(r.path)}` },
      h('span', { class: 'tile' }, icon('folder', 18)),
      h('span', { class: 'grow' }, h('div', { class: 't' }, r.title), h('div', { class: 's' }, where)),
      h('span', { class: 'badge' }, 'Folder'));
  }
  return h('a', { class: 'list-row', href: `/view/${encodePath(r.path)}` },
    h('span', { class: `tile${r.iconUrl ? ' has-img' : ''}` }, itemIcon(r, r.iconUrl ? 36 : 18)),
    h('span', { class: 'grow' },
      h('div', { class: 't' }, r.title),
      h('div', { class: 's' }, where),
      r.snippet ? h('div', { class: 'snip' }, r.snippet) : r.description ? h('div', { class: 'snip' }, r.description) : null));
}

function makeSearcher(container) {
  let seq = 0;
  return async (q) => {
    const mine = ++seq;
    if (!q.trim()) { container.replaceChildren(); return; }
    try {
      const results = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return;
      container.replaceChildren(results.length
        ? h('div', { class: 'card list-card' }, results.map(resultRow))
        : h('div', { class: 'empty' }, `Nothing found for “${q}”.`));
    } catch (e) {
      if (mine === seq) container.replaceChildren(h('div', { class: 'empty' }, e.message));
    }
  };
}

// ---------- views ----------

async function viewHome() {
  const data = await api('/api/home');
  const results = h('div', { class: 'section', hidden: true });
  const sections = h('div');
  const runSearch = makeSearcher(results);
  const doSearch = debounce((q) => {
    const has = !!q.trim();
    results.hidden = !has;
    sections.hidden = has;
    runSearch(q);
    history.replaceState(null, '', has ? `/?q=${encodeURIComponent(q)}` : '/');
  }, 150);
  const initialQ = new URLSearchParams(location.search).get('q') || '';
  const box = searchBox({ value: initialQ, onInput: doSearch });

  const library = [...data.folders.map(folderCard), ...data.items.map(itemCard)];
  sections.append(
    h('section', { class: 'section' },
      h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, 'Apps')),
      appsBlock(data)),
    h('div', { class: 'split section' },
      h('section', { class: 'main-col' },
        h('div', { class: 'section-head' },
          h('h2', { class: 'section-title' }, 'Library'),
          h('a', { class: 'section-link', href: '/browse' }, 'Browse all')),
        library.length ? h('div', { class: 'grid-folders' }, library)
          : h('div', { class: 'empty' }, state.site?.admin ? 'The library is empty. Add folders in Admin › Library.' : 'Nothing here yet.')),
      data.recent.length ? h('section', { class: 'side-col' },
        h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, 'Recently added')),
        h('div', { class: 'card list-card' }, data.recent.map((r) => itemRow(r)))) : null),
  );

  main.replaceChildren(h('div', { class: 'wrap' },
    h('section', { class: 'hero' },
      h('h1', {}, greeting()),
      h('p', {}, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
        state.look?.greeting ? h('span', { class: 'greeting' }, state.look.greeting) : null),
      box.el),
    results,
    sections));
  if (initialQ) doSearch(initialQ);
}

async function viewFolder(path) {
  const node = await api(`/api/node?path=${encodeURIComponent(path)}`);
  if (node.kind === 'item') return navigate(`/view/${encodePath(node.path)}`, { replace: true });
  const isRoot = !node.path;
  const crumbs = isRoot ? null : breadcrumbs(node.breadcrumbs.slice(0, -1));
  const children = [...node.folders.map(folderCard), ...node.items.map(itemCard)];
  const admin = !!state.site?.admin;
  const tool = (ico, label, fn) => h('button', { class: 'btn btn-sm', type: 'button', onclick: () => editTools().then((m) => m[fn](node, editCtx())) }, icon(ico, 16), label);
  main.replaceChildren(h('div', { class: 'wrap page' },
    crumbs,
    h('h1', { class: 'page-title' }, isRoot ? 'Library' : node.title),
    node.description ? h('p', { class: 'page-desc' }, node.description) : null,
    admin ? h('div', { class: 'btn-row admin-actions' },
      tool('newpage', 'New page', 'newPageDialog'),
      tool('upload', 'Add artifact', 'newArtifactDialog'),
      tool('newfolder', 'New folder', 'newFolderDialog'),
      h('a', { class: 'btn btn-sm', href: `/admin/library?path=${encodeURIComponent(node.path)}` }, icon('settings', 16), isRoot ? 'Arrange' : 'Folder settings')) : null,
    h('div', { class: 'section' },
      children.length ? h('div', { class: 'grid-folders' }, children)
        : h('div', { class: 'empty' }, admin ? 'This folder is empty. Add a page, an artifact or a folder above.' : 'This folder is empty.'))));
  if (!isRoot) document.title = `${node.title} · ${state.site?.siteName || 'Homebase'}`;
}

async function viewApps() {
  const data = await api('/api/apps');
  main.replaceChildren(h('div', { class: 'wrap page' },
    h('h1', { class: 'page-title' }, 'Apps'),
    h('div', { class: 'section' }, appsBlock(data))));
}

async function viewSearch(q) {
  const results = h('div', { class: 'section' });
  const run = makeSearcher(results);
  const update = debounce((v) => { history.replaceState(null, '', v ? `/search?q=${encodeURIComponent(v)}` : '/search'); run(v); }, 150);
  const box = searchBox({ value: q, onInput: update, autofocus: true });
  main.replaceChildren(h('div', { class: 'wrap page' }, h('h1', { class: 'page-title', style: { marginBottom: '16px' } }, 'Search'), box.el, results));
  box.el.style.margin = '0';
  box.el.style.maxWidth = 'none';
  if (q) run(q);
}

// ---------- artifact viewer ----------

function loadArtifactStore(id) {
  try { return JSON.parse(localStorage.getItem(`hb-art:${id}`) || '{}') || {}; } catch { return {}; }
}

async function viewItem(path, q) {
  const it = await api(`/api/node?path=${encodeURIComponent(path)}`);
  if (it.kind === 'folder') return navigate(`/browse/${encodePath(it.path)}`, { replace: true });
  if (q.get('edit') === '1' && it.type === 'markdown' && state.site?.admin) {
    const { renderPageEditor } = await editTools();
    cleanup = renderPageEditor(main, it, editCtx());
    return;
  }
  document.body.classList.add('viewing');
  document.title = `${it.title} · ${state.site?.siteName || 'Homebase'}`;
  const parent = it.breadcrumbs.slice(0, -1);
  const backHref = parent.length ? `/browse/${encodePath(parent[parent.length - 1].path)}` : '/browse';

  if (!it.hasContent) {
    document.body.classList.remove('viewing');
    main.replaceChildren(h('div', { class: 'wrap page' }, breadcrumbs(parent), h('h1', { class: 'page-title' }, it.title),
      h('div', { class: 'empty section' }, 'This artifact has no content yet.')));
    return;
  }

  const theme = () => document.documentElement.dataset.theme;
  const srcFor = () => `/raw/${encodeURIComponent(it.id)}/${encodePath(it.entry)}${it.type === 'markdown' ? `?theme=${theme()}` : ''}`;
  let saved = loadArtifactStore(it.id);
  const frame = h('iframe', {
    class: `viewer-frame${it.type === 'markdown' ? ' md' : ''}`,
    title: it.title,
    sandbox: SANDBOX,
    allow: 'fullscreen; clipboard-write; autoplay; gamepad',
    referrerpolicy: 'no-referrer',
  });
  // Saved storage goes in through window.name so the artifact can read it synchronously at startup.
  frame.name = `hb-store:${JSON.stringify(saved)}`;
  frame.src = srcFor();

  let warned = false;
  const onMessage = (e) => {
    if (e.source !== frame.contentWindow) return; // only this artifact's own frame
    const d = e.data;
    if (!d || d.__homebase !== 1 || d.type !== 'storage') return;
    if (d.op === 'set' && typeof d.key === 'string') saved[d.key] = String(d.value);
    else if (d.op === 'remove' && typeof d.key === 'string') delete saved[d.key];
    else if (d.op === 'clear') saved = {};
    else return;
    try { localStorage.setItem(`hb-art:${it.id}`, JSON.stringify(saved)); frame.name = `hb-store:${JSON.stringify(saved)}`; }
    catch { if (!warned) { warned = true; toast('This device is out of space for saved artifact data.', { error: true }); } }
  };
  window.addEventListener('message', onMessage);
  const onTheme = () => { if (it.type === 'markdown') frame.src = srcFor(); };
  window.addEventListener('hb-theme', onTheme);
  cleanup = () => { window.removeEventListener('message', onMessage); window.removeEventListener('hb-theme', onTheme); };

  const viewer = h('div', { class: 'viewer' });
  const bar = h('div', { class: 'viewer-bar' },
    h('a', { class: 'icon-btn', href: backHref, 'aria-label': 'Back to folder' }, icon('back')),
    h('div', { class: 'crumbs' }, breadcrumbs(parent), h('h1', {}, it.title)),
    state.site?.admin && it.type === 'markdown'
      ? h('a', { class: 'btn btn-sm btn-primary', href: `/view/${encodePath(it.path)}?edit=1` }, icon('edit', 16), 'Edit') : null,
    state.site?.admin ? h('a', {
      class: 'icon-btn', href: `/admin/library?item=${encodeURIComponent(it.id)}`,
      'aria-label': it.type === 'markdown' ? 'Details, icon and versions' : 'Edit details, icon and versions',
      title: 'Details, icon and versions',
    }, icon('settings')) : null,
    h('a', { class: 'icon-btn', href: srcFor(), target: '_blank', rel: 'noopener', 'aria-label': 'Open in a new tab' }, icon('external')),
    document.fullscreenEnabled ? h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Full screen',
      onclick: () => viewer.requestFullscreen().catch(() => {}),
    }, icon('expand')) : null);
  viewer.append(bar, frame);
  main.replaceChildren(viewer);
}

// ---------- start ----------

// Service workers (needed to install as an app) only run over HTTPS or on localhost.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

await refreshSite();
route();
