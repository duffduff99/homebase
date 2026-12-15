import { h, icon, api, toast, encodePath, monogram, fmtDate } from './dom.js';

const COLORS = ['#5ab0ff', '#f5b544', '#4fd1a5', '#b9a3ff', '#ff9db0', '#9be08f', '#ffb38a', '#7dd3fc', '#c4b5fd', '#a3adc2'];

let ctx; // { refreshSite, navigate, state }

export async function renderAdmin(main, sub, q, context) {
  ctx = context;
  if (!ctx.state.site?.admin) return renderLogin(main);
  const tab = sub.split('/')[0] || 'library';
  const tabs = [['library', 'Library'], ['apps', 'Apps'], ['settings', 'Settings'], ['guide', 'Artifact guide']];
  const body = h('div');
  main.replaceChildren(h('div', { class: 'wrap page' },
    h('h1', { class: 'page-title' }, 'Admin'),
    h('nav', { class: 'admin-tabs', 'aria-label': 'Admin sections' },
      tabs.map(([id, label]) => h('a', { href: `/admin/${id}`, 'aria-current': id === tab ? 'page' : null }, label))),
    body));
  if (tab === 'library') await renderLibrary(body, q);
  else if (tab === 'apps') await renderApps(body, q);
  else if (tab === 'settings') await renderSettings(body);
  else if (tab === 'guide') await renderGuide(body);
  else body.append(h('div', { class: 'empty' }, 'Unknown section.'));
  return null;
}

// ---------- shared form bits ----------

function field(label, control, hint) {
  const id = `f-${Math.random().toString(36).slice(2, 9)}`;
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('small', {}, hint) : null);
}
const input = (props = {}) => h('input', { class: 'input', type: 'text', ...props });
const textarea = (props = {}) => h('textarea', { class: 'textarea', ...props });
const checkbox = (label, checked, hint) => {
  const box = h('input', { type: 'checkbox', checked });
  return { box, el: h('label', { class: 'check' }, box, h('span', {}, label, hint ? h('small', { class: 'muted', style: { display: 'block', fontSize: '12px' } }, hint) : null)) };
};
const errorLine = () => h('div', { class: 'error-text', role: 'alert' });

async function guarded(btn, errEl, fn) {
  btn.disabled = true;
  if (errEl) errEl.textContent = '';
  try { await fn(); }
  catch (e) { if (errEl) errEl.textContent = e.message; else toast(e.message, { error: true }); }
  finally { btn.disabled = false; }
}

function dropzone({ accept, label, onFile }) {
  const file = h('input', { type: 'file', accept, class: 'sr-only' });
  const name = h('span', {}, 'or click to choose a file');
  const zone = h('label', { class: 'dropzone' }, icon('upload', 26), h('strong', {}, label), name, file);
  let chosen = null;
  const set = (f) => { chosen = f; name.textContent = f ? `${f.name} (${(f.size / 1024).toFixed(0)} KB)` : 'or click to choose a file'; onFile?.(f); };
  file.addEventListener('change', () => set(file.files[0] || null));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); if (e.dataTransfer.files[0]) set(e.dataTransfer.files[0]); });
  return { el: zone, get file() { return chosen; }, reset: () => { file.value = ''; set(null); } };
}

function uploadFile(id, f) {
  return api(`/api/admin/items/${encodeURIComponent(id)}/upload?filename=${encodeURIComponent(f.name)}`, {
    method: 'PUT', raw: f, headers: { 'Content-Type': f.type || 'application/octet-stream' },
  });
}

// ---------- login ----------

function renderLogin(main) {
  const pw = input({ type: 'password', autocomplete: 'current-password', required: true });
  const err = errorLine();
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'card panel', style: { maxWidth: '420px', margin: '0 auto' } },
    h('h2', {}, 'Admin sign in'),
    h('p', { class: 'muted', style: { marginTop: 0 } }, 'Anyone can browse. Signing in lets you change apps, folders and artifacts.'),
    ctx.state.site?.adminEnabled ? null : h('div', { class: 'callout', style: { marginBottom: '14px' } }, 'No admin password is set yet. Set ADMIN_PASSWORD on the container and restart it.'),
    field('Password', pw), err, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(btn, err, async () => {
      await api('/api/login', { method: 'POST', body: { password: pw.value } });
      await ctx.refreshSite();
      ctx.navigate(location.pathname + location.search, { replace: true });
    });
  });
  main.replaceChildren(h('div', { class: 'wrap page' }, form));
  queueMicrotask(() => pw.focus());
  return null;
}

// ---------- library ----------

function flattenFolders(tree, out = [], depth = 0) {
  out.push({ path: tree.path, title: tree.path ? tree.title : 'Library (top level)', depth });
  for (const f of tree.folders) flattenFolders(f, out, depth + 1);
  return out;
}

function findFolder(tree, path) {
  if (tree.path === path) return tree;
  for (const f of tree.folders) { const r = findFolder(f, path); if (r) return r; }
  return null;
}

function findItem(tree, id) {
  for (const it of tree.items) if (it.id === id) return { item: it, parent: tree };
  for (const f of tree.folders) { const r = findItem(f, id); if (r) return r; }
  return null;
}

function treeView(tree, sel) {
  const node = (f) => h('li', { class: 'folder' },
    h('button', { type: 'button', 'aria-current': sel.path === f.path && !sel.item ? 'true' : null, onclick: () => ctx.navigate(`/admin/library?path=${encodeURIComponent(f.path)}`) },
      icon('folder', 16), h('span', {}, f.path ? f.title : 'Library (top level)'), f.hidden ? h('span', { class: 'hidden-mark' }, 'hidden') : null),
    (f.folders.length || f.items.length) ? h('ul', {},
      f.folders.map(node),
      f.items.map((it) => h('li', {},
        h('button', { type: 'button', 'aria-current': sel.item === it.id ? 'true' : null, onclick: () => ctx.navigate(`/admin/library?item=${encodeURIComponent(it.id)}`) },
          icon(it.type === 'markdown' ? 'page' : 'code', 16), h('span', {}, it.title), it.hidden ? h('span', { class: 'hidden-mark' }, 'hidden') : null)))) : null);
  return h('ul', { class: 'tree' }, node(tree));
}

async function renderLibrary(body, q) {
  const tree = await api('/api/tree');
  const sel = { path: q.get('path') || '', item: q.get('item') || null, mode: q.get('mode') || null };
  let folderPath = sel.path;
  let found = null;
  if (sel.item) {
    found = findItem(tree, sel.item);
    if (found) folderPath = found.parent.path;
  }
  const folder = findFolder(tree, folderPath) || tree;
  const go = (mode) => ctx.navigate(`/admin/library?path=${encodeURIComponent(folder.path)}&mode=${mode}`);

  const left = h('div', { class: 'tree-col' },
    h('div', { class: 'card panel' },
      h('div', { class: 'btn-row', style: { marginBottom: '14px' } },
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => go('new-artifact') }, icon('upload', 16), 'Add artifact'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => go('new-page') }, icon('page', 16), 'New page'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => go('new-folder') }, icon('folder', 16), 'New folder')),
      h('p', { class: 'muted', style: { fontSize: '12px', margin: '0 0 10px' } }, `New things go in: ${folder.path ? folder.title : 'Library (top level)'}`),
      treeView(tree, sel)));

  const right = h('div', { class: 'edit-col' });
  body.replaceChildren(h('div', { class: 'admin-split' }, left, right));

  if (sel.mode === 'new-folder') return newFolderForm(right, folder);
  if (sel.mode === 'new-artifact') return newArtifactForm(right, folder);
  if (sel.mode === 'new-page') return newPageForm(right, folder);
  if (sel.item) {
    if (!found) { right.append(h('div', { class: 'empty' }, 'That item no longer exists.')); return; }
    return itemEditor(right, found.item, tree);
  }
  return folderEditor(right, folder, tree);
}

function parentSelect(tree, current, excludePath) {
  const sel = h('select', { class: 'select' });
  for (const f of flattenFolders(tree)) {
    if (excludePath !== undefined && (f.path === excludePath || f.path.startsWith(excludePath + '/'))) continue;
    sel.append(h('option', { value: f.path, selected: f.path === current ? true : null }, `${'  '.repeat(f.depth)}${f.depth ? '└ ' : ''}${f.title}`));
  }
  return sel;
}

function orderList(folder) {
  const kids = [...folder.folders.map((f) => ({ ...f, kind: 'folder' })), ...folder.items.map((i) => ({ ...i, kind: 'item' }))];
  if (kids.length < 2) return null;
  const list = h('ul', { class: 'order-list' });
  const save = async (slugs) => {
    try { await api('/api/admin/reorder', { method: 'POST', body: { parent: folder.path, slugs } }); await ctx.refreshSite(); ctx.navigate(location.pathname + location.search, { replace: true }); }
    catch (e) { toast(e.message, { error: true }); }
  };
  kids.forEach((k, i) => {
    const move = (d) => { const s = kids.map((x) => x.slug); [s[i], s[i + d]] = [s[i + d], s[i]]; save(s); };
    list.append(h('li', {},
      icon(k.kind === 'folder' ? 'folder' : k.type === 'markdown' ? 'page' : 'code', 16),
      h('span', { class: 'grow' }, k.title),
      h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${k.title} up`, disabled: i === 0, onclick: () => move(-1) }, icon('up', 16)),
      h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${k.title} down`, disabled: i === kids.length - 1, onclick: () => move(1) }, icon('down', 16))));
  });
  return h('div', {}, h('h3', {}, 'Order'), list);
}

function folderEditor(right, folder, tree) {
  if (!folder.path) {
    right.append(h('div', { class: 'card panel' },
      h('h2', {}, 'Library (top level)'),
      h('p', { class: 'muted', style: { marginTop: 0 } }, 'Top-level folders appear as tabs across the top of every page and as cards on the home page. Their order here is their order there.'),
      orderList(folder) || h('p', { class: 'muted' }, 'Add a few folders to start. Pick a folder in the tree to edit it.')));
    return;
  }
  const title = input({ value: folder.title, required: true });
  const slug = input({ value: folder.slug, pattern: '[a-z0-9][a-z0-9-]*' });
  const desc = textarea({ value: folder.description, style: { minHeight: '70px', fontFamily: 'inherit' } });
  const hidden = checkbox('Hidden', folder.hidden, 'Left out of menus, the home page and search. Direct links still work.');
  const parent = parentSelect(tree, folder.path.split('/').slice(0, -1).join('/'), folder.path);
  const err = errorLine();
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
  const del = h('button', { class: 'btn btn-danger', type: 'button' }, 'Delete folder');
  const form = h('form', { class: 'card panel' },
    h('h2', {}, 'Folder'),
    h('div', { class: 'form-grid' }, field('Title', title), field('Web address name', slug, 'Shown in the URL.')),
    field('Description', desc), field('Inside', parent), hidden.el, err,
    h('div', { class: 'btn-row' }, save, h('a', { class: 'btn', href: `/browse/${encodePath(folder.path)}` }, 'View'), h('span', { style: { flex: 1 } }), del),
    orderList(folder));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(save, err, async () => {
      const r = await api('/api/admin/folders', { method: 'PATCH', body: { path: folder.path, title: title.value, slug: slug.value, description: desc.value, hidden: hidden.box.checked, parent: parent.value } });
      toast('Saved');
      await ctx.refreshSite();
      ctx.navigate(`/admin/library?path=${encodeURIComponent(r.path)}`, { replace: true });
    });
  });
  del.addEventListener('click', () => guarded(del, err, async () => {
    const count = folder.folders.length + folder.items.length;
    if (!confirm(count ? `Delete “${folder.title}” and everything in it (${count} direct children)? This can’t be undone.` : `Delete “${folder.title}”?`)) return;
    await api(`/api/admin/folders?path=${encodeURIComponent(folder.path)}&recursive=${count ? 1 : 0}`, { method: 'DELETE' });
    toast('Deleted');
    await ctx.refreshSite();
    ctx.navigate(`/admin/library?path=${encodeURIComponent(folder.path.split('/').slice(0, -1).join('/'))}`, { replace: true });
  }));
  right.append(form);
}

function newFolderForm(right, folder) {
  const title = input({ required: true, placeholder: 'e.g. Games' });
  const desc = textarea({ style: { minHeight: '70px', fontFamily: 'inherit' } });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  const err = errorLine();
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create folder');
  const form = h('form', { class: 'card panel' },
    h('h2', {}, `New folder in ${folder.path ? folder.title : 'Library (top level)'}`),
    field('Title', title), field('Description', desc, 'Optional. Shown on the folder card.'), hidden.el, err, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(btn, err, async () => {
      const r = await api('/api/admin/folders', { method: 'POST', body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked } });
      toast('Folder created');
      await ctx.refreshSite();
      ctx.navigate(`/admin/library?path=${encodeURIComponent(r.path)}`);
    });
  });
  right.append(form);
  queueMicrotask(() => title.focus());
}

function quickGuide() {
  return h('div', { class: 'callout', style: { marginBottom: '16px' } },
    h('strong', {}, 'What works in an artifact'),
    h('ul', {},
      h('li', {}, 'One .html file, or a .zip with index.html plus its CSS, JS, images and fonts. Use relative paths (images/cat.png, not /images/cat.png).'),
      h('li', {}, 'localStorage works and is saved per device. IndexedDB and cookies don’t.'),
      h('li', {}, 'It can’t reach the Homebase admin or other artifacts’ data. It can’t navigate the main window.'),
      h('li', {}, 'Libraries loaded from the internet (CDNs) stop working when the internet is down. Bundle them in a .zip to work offline.')),
    h('a', { href: '/admin/guide', style: { textDecoration: 'underline' } }, 'Read the full artifact guide'));
}

function newArtifactForm(right, folder) {
  const title = input({ required: true, placeholder: 'e.g. Unit converter' });
  const desc = textarea({ style: { minHeight: '70px', fontFamily: 'inherit' } });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  const drop = dropzone({
    accept: '.html,.htm,.zip,text/html,application/zip',
    label: 'Drop an .html or .zip file here',
    onFile: (f) => { if (f && !title.value) title.value = f.name.replace(/\.(html?|zip)$/i, '').replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()); },
  });
  const err = errorLine();
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add artifact');
  const form = h('form', { class: 'card panel' },
    h('h2', {}, `Add an artifact to ${folder.path ? folder.title : 'Library (top level)'}`),
    quickGuide(), h('div', { class: 'field' }, drop.el), field('Title', title), field('Description', desc, 'Optional. Shown on the card and searched.'), hidden.el, err, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(btn, err, async () => {
      if (!drop.file) throw new Error('Choose an .html or .zip file first.');
      const item = await api('/api/admin/items', { method: 'POST', body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked, type: 'html' } });
      try { await uploadFile(item.id, drop.file); }
      catch (upErr) { await api(`/api/admin/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' }).catch(() => {}); throw upErr; }
      toast('Artifact added');
      ctx.navigate(`/view/${encodePath(item.path)}`);
    });
  });
  right.append(form);
}

function newPageForm(right, folder) {
  const title = input({ required: true, placeholder: 'e.g. Guest Wi-Fi' });
  const desc = textarea({ style: { minHeight: '70px', fontFamily: 'inherit' } });
  const md = textarea({ style: { minHeight: '260px' }, placeholder: '# Heading\n\nWrite in Markdown: **bold**, lists, links, tables…' });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  const err = errorLine();
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create page');
  const form = h('form', { class: 'card panel' },
    h('h2', {}, `New page in ${folder.path ? folder.title : 'Library (top level)'}`),
    field('Title', title), field('Description', desc, 'Optional.'), field('Content (Markdown)', md), hidden.el, err, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(btn, err, async () => {
      const item = await api('/api/admin/items', { method: 'POST', body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked, type: 'markdown', markdown: md.value || `# ${title.value}\n` } });
      toast('Page created');
      ctx.navigate(`/view/${encodePath(item.path)}`);
    });
  });
  right.append(form);
}

async function itemEditor(right, item, tree) {
  const title = input({ value: item.title, required: true });
  const slug = input({ value: item.slug });
  const desc = textarea({ value: item.description, style: { minHeight: '70px', fontFamily: 'inherit' } });
  const hidden = checkbox('Hidden', item.hidden, 'Left out of menus, the home page and search. Direct links still work.');
  const parent = parentSelect(tree, item.path.split('/').slice(0, -1).join('/'));
  const err = errorLine();
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save details');
  const del = h('button', { class: 'btn btn-danger', type: 'button' }, 'Delete');
  const reload = () => ctx.navigate(`/admin/library?item=${encodeURIComponent(item.id)}`, { replace: true });

  const form = h('form', { class: 'card panel' },
    h('h2', {}, item.type === 'markdown' ? 'Page' : 'Artifact'),
    h('div', { class: 'form-grid' }, field('Title', title), field('Web address name', slug, 'Shown in the URL.')),
    field('Description', desc), field('Folder', parent), hidden.el, err,
    h('div', { class: 'btn-row' }, save, h('a', { class: 'btn', href: `/view/${encodePath(item.path)}` }, 'View'), h('span', { style: { flex: 1 } }), del),
    h('p', { class: 'muted', style: { fontSize: '12px', marginBottom: 0 } }, `Added ${fmtDate(item.createdAt)} · updated ${fmtDate(item.updatedAt)}`));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(save, err, async () => {
      await api(`/api/admin/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { title: title.value, slug: slug.value, description: desc.value, hidden: hidden.box.checked, parent: parent.value } });
      toast('Saved');
      reload();
    });
  });
  del.addEventListener('click', () => guarded(del, err, async () => {
    if (!confirm(`Delete “${item.title}” and its saved versions? This can’t be undone.`)) return;
    await api(`/api/admin/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    toast('Deleted');
    ctx.navigate(`/admin/library?path=${encodeURIComponent(item.path.split('/').slice(0, -1).join('/'))}`, { replace: true });
  }));
  right.append(form);

  const content = h('div', { class: 'card panel', style: { marginTop: '16px' } }, h('h2', {}, 'Content'));
  right.append(content);

  if (item.type === 'markdown') {
    const md = textarea({ value: await api(`/api/admin/items/${encodeURIComponent(item.id)}/markdown`).then((r) => r.markdown), style: { minHeight: '320px' } });
    const cErr = errorLine();
    const cSave = h('button', { class: 'btn btn-primary', type: 'button' }, 'Save content');
    cSave.addEventListener('click', () => guarded(cSave, cErr, async () => {
      await api(`/api/admin/items/${encodeURIComponent(item.id)}/markdown`, { method: 'PUT', body: { markdown: md.value } });
      toast('Content saved');
      reload();
    }));
    content.append(field('Markdown', md), cErr, cSave);
  } else {
    const files = await api(`/api/admin/items/${encodeURIComponent(item.id)}/files`);
    const total = files.reduce((n, f) => n + f.size, 0);
    content.append(h('p', { class: 'muted', style: { marginTop: 0 } },
      files.length ? `${files.length} file${files.length === 1 ? '' : 's'}, ${(total / 1024).toFixed(0)} KB. Starts at ${item.entry}.` : 'No content yet.'));
    if (files.length > 1) {
      content.append(h('details', { style: { marginBottom: '14px' } }, h('summary', { style: { cursor: 'pointer' } }, 'Show files'),
        h('ul', { style: { fontFamily: 'var(--mono)', fontSize: '12px' } }, files.slice(0, 300).map((f) => h('li', {}, `${f.name} (${(f.size / 1024).toFixed(1)} KB)`)))));
    }
    const cErr = errorLine();
    const drop = dropzone({ accept: '.html,.htm,.zip,text/html,application/zip', label: 'Drop a new .html or .zip to replace it' });
    const up = h('button', { class: 'btn btn-primary', type: 'button' }, icon('upload', 16), 'Upload new version');
    up.addEventListener('click', () => guarded(up, cErr, async () => {
      if (!drop.file) throw new Error('Choose a file first.');
      await uploadFile(item.id, drop.file);
      toast('New version uploaded');
      reload();
    }));
    content.append(h('div', { class: 'field' }, drop.el), cErr, up);
  }

  const versions = await api(`/api/admin/items/${encodeURIComponent(item.id)}/versions`);
  if (versions.length) {
    content.append(h('h3', {}, 'Earlier versions'),
      h('ul', { class: 'order-list' }, versions.map((v) => {
        const b = h('button', { class: 'btn btn-sm', type: 'button' }, 'Restore');
        b.addEventListener('click', () => guarded(b, null, async () => {
          if (!confirm('Restore this version? The current one is kept as an earlier version.')) return;
          await api(`/api/admin/items/${encodeURIComponent(item.id)}/versions/${encodeURIComponent(v.name)}/restore`, { method: 'POST' });
          toast('Restored');
          reload();
        }));
        return h('li', {}, h('span', { class: 'grow' }, `Replaced ${fmtDate(v.savedAt)}`), b);
      })),
      h('p', { class: 'muted', style: { fontSize: '12px' } }, 'The last 5 versions are kept.'));
  }
}

// ---------- apps ----------

async function renderApps(body, q) {
  const apps = await api('/api/apps');
  const editId = q.get('edit');
  const isNew = q.get('new') === '1';
  const list = h('div', { class: 'card', style: { padding: '4px 6px' } });
  if (!apps.length) list.append(h('div', { class: 'empty', style: { border: 0 } }, 'No apps yet.'));
  apps.forEach((a, i) => {
    const move = async (d) => {
      const ids = apps.map((x) => x.id);
      [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
      try { await api('/api/admin/apps-order', { method: 'POST', body: { ids } }); ctx.navigate(location.pathname + location.search, { replace: true }); }
      catch (e) { toast(e.message, { error: true }); }
    };
    list.append(h('div', { class: 'app-admin-row' },
      monogram(a.icon, a.name),
      h('div', { class: 'grow' },
        h('div', { class: 'ellipsis', style: { fontWeight: 600 } }, a.name, a.hidden ? h('span', { class: 'muted', style: { fontWeight: 400 } }, ' · hidden') : null),
        h('div', { class: 'muted ellipsis', style: { fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px' } },
          a.status ? h('span', { class: `status ${a.status.up ? 'up' : 'down'}` }, a.status.up ? 'Online' : 'Offline') : null,
          h('span', { class: 'ellipsis' }, a.url))),
      h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${a.name} up`, disabled: i === 0, onclick: () => move(-1) }, icon('up', 16)),
      h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${a.name} down`, disabled: i === apps.length - 1, onclick: () => move(1) }, icon('down', 16)),
      h('a', { class: 'btn btn-sm', href: `/admin/apps?edit=${encodeURIComponent(a.id)}` }, 'Edit')));
  });
  const right = h('div', { class: 'edit-col' });
  body.replaceChildren(h('div', { class: 'admin-split' },
    h('div', { class: 'tree-col', style: { flex: '1 1 400px', maxWidth: '480px' } },
      h('div', { class: 'btn-row', style: { marginBottom: '12px' } }, h('a', { class: 'btn btn-primary btn-sm', href: '/admin/apps?new=1' }, icon('plus', 16), 'Add app')),
      list),
    right));
  const editing = apps.find((a) => a.id === editId);
  if (isNew || editing) appForm(right, editing);
  else right.append(h('div', { class: 'card panel' }, h('h2', {}, 'Apps'),
    h('p', { class: 'muted', style: { margin: 0 } }, 'Links to your other services. Homebase checks each one from the server every minute and shows a green or red dot. Pick an app to edit it, or add one.')));
}

function appForm(right, app) {
  const a = app || { name: '', url: '', description: '', icon: { type: 'monogram', text: '', color: COLORS[0] }, check: true, newTab: false, hidden: false, insecureTLS: false, checkUrl: '' };
  const name = input({ value: a.name, required: true, placeholder: 'e.g. Home Assistant' });
  const url = input({ value: a.url, required: true, type: 'url', placeholder: 'https://ha.home.lan' });
  const desc = input({ value: a.description, placeholder: 'e.g. Lights, climate, automations' });
  let color = a.icon?.type === 'monogram' ? a.icon.color : COLORS[0];
  const letters = input({ value: a.icon?.type === 'monogram' ? a.icon.text : '', maxlength: 3, placeholder: 'HA', style: { maxWidth: '100px' } });
  const preview = h('span');
  const swatches = h('div', { class: 'color-row' });
  const custom = h('input', { type: 'color', value: color, 'aria-label': 'Custom color', style: { width: '40px', height: '32px', border: 0, background: 'none', padding: 0 } });
  const paint = () => {
    preview.replaceChildren(monogram(a.icon?.type === 'image' ? a.icon : { type: 'monogram', text: letters.value || name.value.slice(0, 2), color }, name.value));
    for (const s of swatches.querySelectorAll('.swatch')) s.setAttribute('aria-pressed', String(s.dataset.c === color));
  };
  COLORS.forEach((c) => swatches.append(h('button', { type: 'button', class: 'swatch', style: { background: c }, dataset: { c }, 'aria-label': `Color ${c}`, onclick: () => { color = c; custom.value = c; if (a.icon?.type === 'image') a.icon = { type: 'monogram' }; paint(); } })));
  swatches.append(custom);
  custom.addEventListener('input', () => { color = custom.value; if (a.icon?.type === 'image') a.icon = { type: 'monogram' }; paint(); });
  letters.addEventListener('input', () => { if (a.icon?.type === 'image') a.icon = { type: 'monogram' }; paint(); });
  name.addEventListener('input', paint);
  const iconFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon' });

  const check = checkbox('Show online / offline status', a.check !== false);
  const checkUrl = input({ value: a.checkUrl || '', type: 'url', placeholder: 'Leave blank to check the main URL' });
  const insecure = checkbox('Skip certificate check for the status check', a.insecureTLS, 'Only for apps with self-signed certificates. Doesn’t affect your browser.');
  const newTab = checkbox('Open in a new tab', a.newTab);
  const hidden = checkbox('Hidden', a.hidden, 'Left out of the home page and search.');
  const err = errorLine();
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, app ? 'Save' : 'Add app');
  const del = app ? h('button', { class: 'btn btn-danger', type: 'button' }, 'Delete') : null;

  const form = h('form', { class: 'card panel' },
    h('h2', {}, app ? `Edit ${app.name}` : 'Add an app'),
    h('div', { class: 'form-grid' }, field('Name', name), field('Address', url)),
    field('Description', desc),
    h('h3', {}, 'Icon'),
    h('div', { style: { display: 'flex', gap: '16px', alignItems: 'flex-start', flexWrap: 'wrap' } },
      preview,
      h('div', { style: { flex: 1, minWidth: '220px' } },
        field('Letters', letters), h('div', { class: 'field' }, h('span', {}, 'Color'), swatches),
        field('Or upload an image', iconFile, 'PNG, SVG, WebP… Square works best. Saved on the server, so it works offline.'))),
    h('h3', {}, 'Options'),
    check.el, field('Status check address', checkUrl, 'Optional. Some apps answer better on a health URL.'), insecure.el, newTab.el, hidden.el,
    err, h('div', { class: 'btn-row' }, save, h('a', { class: 'btn', href: '/admin/apps' }, 'Cancel'), h('span', { style: { flex: 1 } }), del));
  paint();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(save, err, async () => {
      const payload = {
        name: name.value, url: url.value, description: desc.value, check: check.box.checked, checkUrl: checkUrl.value,
        insecureTLS: insecure.box.checked, newTab: newTab.box.checked, hidden: hidden.box.checked,
      };
      if (a.icon?.type !== 'image') payload.icon = { type: 'monogram', text: letters.value || name.value.slice(0, 2), color };
      const saved = app
        ? await api(`/api/admin/apps/${encodeURIComponent(app.id)}`, { method: 'PUT', body: payload })
        : await api('/api/admin/apps', { method: 'POST', body: payload });
      const f = iconFile.files[0];
      if (f) await api(`/api/admin/apps/${encodeURIComponent(saved.id)}/icon`, { method: 'PUT', raw: f, headers: { 'Content-Type': f.type || 'application/octet-stream' } });
      toast(app ? 'Saved' : 'App added');
      ctx.navigate('/admin/apps', { replace: true });
    });
  });
  del?.addEventListener('click', () => guarded(del, err, async () => {
    if (!confirm(`Delete ${app.name}?`)) return;
    await api(`/api/admin/apps/${encodeURIComponent(app.id)}`, { method: 'DELETE' });
    toast('Deleted');
    ctx.navigate('/admin/apps', { replace: true });
  }));
  right.append(form);
}

// ---------- settings ----------

async function renderSettings(body) {
  const site = ctx.state.site;
  const siteName = input({ value: site.siteName, required: true, maxlength: 60 });
  const sErr = errorLine();
  const sBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
  const siteForm = h('form', { class: 'card panel' }, h('h2', {}, 'Site'), field('Site name', siteName), sErr, sBtn);
  siteForm.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(sBtn, sErr, async () => { await api('/api/admin/settings', { method: 'PUT', body: { siteName: siteName.value } }); await ctx.refreshSite(); toast('Saved'); });
  });

  const cur = input({ type: 'password', autocomplete: 'current-password', required: true });
  const next = input({ type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
  const pErr = errorLine();
  const pBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Change password');
  const pwForm = h('form', { class: 'card panel' }, h('h2', {}, 'Admin password'),
    h('p', { class: 'muted', style: { marginTop: 0 } }, 'Changing it signs out every other device.'),
    field('Current password', cur), field('New password', next, 'At least 8 characters.'), pErr, pBtn);
  pwForm.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(pBtn, pErr, async () => { await api('/api/admin/password', { method: 'PUT', body: { current: cur.value, next: next.value } }); cur.value = ''; next.value = ''; toast('Password changed'); });
  });

  const out = h('button', { class: 'btn', type: 'button' }, 'Sign out');
  out.addEventListener('click', () => guarded(out, null, async () => { await api('/api/logout', { method: 'POST' }); await ctx.refreshSite(); ctx.navigate('/'); }));

  body.replaceChildren(h('div', { style: { display: 'grid', gap: '16px', maxWidth: '640px' } },
    siteForm, pwForm,
    h('div', { class: 'card panel' }, h('h2', {}, 'Backup'),
      h('p', { class: 'muted', style: { marginTop: 0 } }, 'Downloads everything (apps, icons, the whole library with earlier versions, and settings) as one ZIP. To restore, unzip the homebase folder over the container’s /data volume.'),
      h('a', { class: 'btn btn-primary', href: '/api/admin/export', download: '' }, 'Download ZIP')),
    h('div', { class: 'card panel' }, h('h2', {}, 'Session'), h('p', { class: 'muted', style: { marginTop: 0 } }, `Homebase ${site.version}`), out)));
}

// ---------- guide ----------

async function renderGuide(body) {
  const { html } = await api('/api/guide');
  const el = h('div', { class: 'card panel guide', style: { maxWidth: '820px' } });
  el.innerHTML = html; // rendered by the server from docs/ARTIFACTS.md in this repository
  body.replaceChildren(el);
}

