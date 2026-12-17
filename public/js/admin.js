import { h, icon, api, toast, encodePath, monogram, fmtDate } from './dom.js';
import {
  field, input, textarea, checkbox, errorLine, guarded, dropzone, uploadFile, iconEditor,
  openDialog, newFolderDialog, newPageDialog, newArtifactDialog,
} from './edit.js';
import { HOLIDAYS, DEFAULT_ACCENT } from './looks.js';

const COLORS = ['#5ab0ff', '#f5b544', '#4fd1a5', '#b9a3ff', '#ff9db0', '#9be08f', '#ffb38a', '#7dd3fc', '#c4b5fd', '#a3adc2'];
const ACCENTS = [DEFAULT_ACCENT, '#5ab0ff', '#4fd1a5', '#b9a3ff', '#ff7eb3', '#ff8a5c', '#e5484d', '#36c2c2', '#8bc34a', '#a3adc2'];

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
  else if (tab === 'settings') return renderSettings(body);
  else if (tab === 'guide') await renderGuide(body);
  else body.append(h('div', { class: 'empty' }, 'Unknown section.'));
  return null;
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
  // New things open in a dialog, then come back here to the new folder or item.
  const back = (r) => ctx.navigate(r.kind === 'folder' ? `/admin/library?path=${encodeURIComponent(r.path)}` : `/admin/library?item=${encodeURIComponent(r.id)}`);
  const go = (mode) => {
    if (mode === 'new-folder') newFolderDialog(folder, ctx, { onDone: back });
    else if (mode === 'new-page') newPageDialog(folder, ctx);
    else newArtifactDialog(folder, ctx, { onDone: back });
  };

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

  if (sel.mode) queueMicrotask(() => go(sel.mode));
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

  right.append(h('div', { class: 'card panel', style: { marginTop: '16px' } },
    h('h2', {}, 'Icon'),
    h('p', { class: 'muted', style: { marginTop: 0 } }, 'Shown on the item’s card in the library, in search and in “Recently added”.'),
    iconEditor(item)));

  const content = h('div', { class: 'card panel', style: { marginTop: '16px' } }, h('h2', {}, 'Content'));
  right.append(content);

  if (item.type === 'markdown') {
    content.append(
      h('p', { class: 'muted', style: { marginTop: 0 } }, 'Pages are edited where you read them, with a live preview.'),
      h('a', { class: 'btn btn-primary', href: `/view/${encodePath(item.path)}?edit=1` }, icon('edit', 16), 'Edit page'));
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
      h('p', { class: 'muted', style: { fontSize: '12px' } },
        item.type === 'markdown' ? 'The last 5 versions are kept. Saves less than 10 minutes apart count as one version.' : 'The last 5 versions are kept.'));
  }
}

// ---------- apps ----------

async function renderApps(body, q) {
  const { groups, apps } = await api('/api/apps');
  const editId = q.get('edit');
  const isNew = q.get('new') === '1';
  const refresh = () => ctx.navigate(location.pathname + location.search, { replace: true });
  const post = async (url, payload) => {
    try { await api(url, { method: 'POST', body: payload }); refresh(); } catch (e) { toast(e.message, { error: true }); }
  };

  // Up/down swaps an app with its neighbour in the same group.
  const moveApp = (a, d) => {
    const same = apps.filter((x) => (x.group || null) === (a.group || null));
    const other = same[same.indexOf(a) + d];
    if (!other) return;
    const ids = apps.map((x) => x.id);
    const i = ids.indexOf(a.id), j = ids.indexOf(other.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    post('/api/admin/apps-order', { ids });
  };
  const moveGroup = (i, d) => {
    const ids = groups.map((g) => g.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    post('/api/admin/app-groups-order', { ids });
  };

  const appRow = (a, i, list) => h('div', { class: 'app-admin-row' },
    monogram(a.icon, a.name),
    h('div', { class: 'grow' },
      h('div', { class: 'ellipsis', style: { fontWeight: 600 } }, a.name, a.hidden ? h('span', { class: 'muted', style: { fontWeight: 400 } }, ' · hidden') : null),
      h('div', { class: 'muted ellipsis', style: { fontSize: '12px', display: 'flex', alignItems: 'center', gap: '8px' } },
        a.status ? h('span', { class: `status ${a.status.up ? 'up' : 'down'}` }, a.status.up ? 'Online' : 'Offline') : null,
        h('span', { class: 'ellipsis' }, a.url))),
    h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${a.name} up`, disabled: i === 0, onclick: () => moveApp(a, -1) }, icon('up', 16)),
    h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move ${a.name} down`, disabled: i === list.length - 1, onclick: () => moveApp(a, 1) }, icon('down', 16)),
    h('a', { class: 'btn btn-sm', href: `/admin/apps?edit=${encodeURIComponent(a.id)}` }, 'Edit'));

  const column = h('div', { class: 'tree-col', style: { flex: '1 1 400px', maxWidth: '480px' } },
    h('div', { class: 'btn-row', style: { marginBottom: '12px' } },
      h('a', { class: 'btn btn-primary btn-sm', href: '/admin/apps?new=1' }, icon('plus', 16), 'Add app'),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => groupDialog(null) }, icon('newfolder', 16), 'Add group')));

  const loose = apps.filter((a) => !a.group);
  if (!apps.length && !groups.length) column.append(h('div', { class: 'card empty', style: { border: 0 } }, 'No apps yet.'));
  if (loose.length || !groups.length) {
    const card = h('div', { class: 'card', style: { padding: '4px 6px' } });
    if (groups.length) card.append(h('div', { class: 'group-admin-head' }, h('span', { class: 'grow muted' }, 'Not in a group')));
    loose.forEach((a, i) => card.append(appRow(a, i, loose)));
    if (apps.length || groups.length) column.append(card);
  }
  groups.forEach((g, gi) => {
    const list = apps.filter((a) => a.group === g.id);
    const card = h('div', { class: 'card', style: { padding: '4px 6px', marginTop: '12px' } },
      h('div', { class: 'group-admin-head' },
        icon('folder', 16),
        h('span', { class: 'grow ellipsis', style: { fontWeight: 700 } }, g.name,
          g.collapsed ? h('span', { class: 'muted', style: { fontWeight: 400 } }, ' · starts collapsed') : null),
        h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move group ${g.name} up`, disabled: gi === 0, onclick: () => moveGroup(gi, -1) }, icon('up', 16)),
        h('button', { class: 'btn btn-sm', type: 'button', 'aria-label': `Move group ${g.name} down`, disabled: gi === groups.length - 1, onclick: () => moveGroup(gi, 1) }, icon('down', 16)),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => groupDialog(g, list.length) }, 'Edit')));
    if (!list.length) card.append(h('p', { class: 'muted', style: { fontSize: '13px', margin: '6px 10px 10px' } }, 'Empty. Choose this group when you edit an app.'));
    list.forEach((a, i) => card.append(appRow(a, i, list)));
    column.append(card);
  });

  function groupDialog(g, count = 0) {
    const name = input({ value: g?.name || '', required: true, maxlength: 60, placeholder: 'e.g. Admin consoles' });
    const collapsed = checkbox('Start collapsed', !!g?.collapsed, 'Anyone can still open it. Each device remembers whether it was left open or closed.');
    const del = g ? h('button', { class: 'btn btn-danger btn-sm', type: 'button' }, 'Delete group') : null;
    const dlg = openDialog({
      title: g ? 'Edit group' : 'Add a group',
      content: [field('Name', name), collapsed.el, del ? h('div', { style: { marginBottom: '12px' } }, del) : null],
      submitLabel: g ? 'Save' : 'Add group',
      onSubmit: async () => {
        const payload = { name: name.value, collapsed: collapsed.box.checked };
        if (g) await api(`/api/admin/app-groups/${encodeURIComponent(g.id)}`, { method: 'PUT', body: payload });
        else await api('/api/admin/app-groups', { method: 'POST', body: payload });
        toast(g ? 'Saved' : 'Group added');
        refresh();
      },
    });
    del?.addEventListener('click', () => guarded(del, null, async () => {
      if (!confirm(count ? `Delete “${g.name}”? Its ${count} app${count === 1 ? '' : 's'} will move out of the group, not be deleted.` : `Delete “${g.name}”?`)) return;
      await api(`/api/admin/app-groups/${encodeURIComponent(g.id)}`, { method: 'DELETE' });
      dlg.close();
      toast('Group deleted');
      refresh();
    }));
  }

  const right = h('div', { class: 'edit-col' });
  body.replaceChildren(h('div', { class: 'admin-split' }, column, right));
  const editing = apps.find((a) => a.id === editId);
  if (isNew || editing) appForm(right, editing, groups, q.get('group'));
  else right.append(h('div', { class: 'card panel' }, h('h2', {}, 'Apps'),
    h('p', { class: 'muted', style: { margin: 0 } }, 'Links to your other services. Homebase checks each one from the server every minute and shows a green or red dot.'),
    h('p', { class: 'muted', style: { marginBottom: 0 } }, 'Groups collapse a set of apps under one heading, such as admin consoles. Apps not in a group show first.')));
}

function appForm(right, app, groups = [], presetGroup = null) {
  const a = app || { name: '', url: '', description: '', icon: { type: 'monogram', text: '', color: COLORS[0] }, check: true, newTab: false, hidden: false, insecureTLS: false, checkUrl: '' };
  const name = input({ value: a.name, required: true, placeholder: 'e.g. Home Assistant' });
  const url = input({ value: a.url, required: true, type: 'url', placeholder: 'https://ha.home.lan' });
  const desc = input({ value: a.description, placeholder: 'e.g. Lights, climate, automations' });
  const group = h('select', { class: 'select' },
    h('option', { value: '' }, 'Not in a group'),
    groups.map((g) => h('option', { value: g.id, selected: (app ? a.group : presetGroup) === g.id ? true : null }, g.name)));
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
    h('div', { class: 'form-grid' }, field('Description', desc), groups.length ? field('Group', group) : h('div')),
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
        name: name.value, url: url.value, description: desc.value, group: group.value, check: check.box.checked, checkUrl: checkUrl.value,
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

  const look = appearancePanel();
  body.replaceChildren(h('div', { style: { display: 'grid', gap: '16px', maxWidth: '640px' } },
    siteForm, look.el, pwForm,
    h('div', { class: 'card panel' }, h('h2', {}, 'Backup'),
      h('p', { class: 'muted', style: { marginTop: 0 } }, 'Downloads everything (apps, icons, the whole library with earlier versions, and settings) as one ZIP. To restore, unzip the homebase folder over the container’s /data volume.'),
      h('a', { class: 'btn btn-primary', href: '/api/admin/export', download: '' }, 'Download ZIP')),
    h('div', { class: 'card panel' }, h('h2', {}, 'Session'), h('p', { class: 'muted', style: { marginTop: 0 } }, `Homebase ${site.version}`), out)));
  return look.cleanup;
}

/** Accent color and holiday themes. Changes show straight away in this tab; Save makes them stick. */
function appearancePanel() {
  const saved = structuredClone(ctx.state.site.theme || {});
  const draft = { accent: saved.accent || null, tint: !!saved.tint, holidays: saved.holidays !== false, off: [...(saved.off || [])] };
  const show = () => { ctx.state.site.theme = { ...draft }; ctx.applyLook(); };

  const swatches = h('div', { class: 'color-row' });
  const custom = h('input', { type: 'color', value: draft.accent || DEFAULT_ACCENT, 'aria-label': 'Custom accent color', class: 'color-input' });
  const paintSwatches = () => {
    const cur = draft.accent || DEFAULT_ACCENT;
    for (const b of swatches.querySelectorAll('.swatch')) b.setAttribute('aria-pressed', String(b.dataset.c === cur));
  };
  const setAccent = (c) => { draft.accent = c === DEFAULT_ACCENT ? null : c; custom.value = c; paintSwatches(); show(); };
  ACCENTS.forEach((c, i) => swatches.append(h('button', {
    type: 'button', class: 'swatch', style: { background: c }, dataset: { c },
    'aria-label': i === 0 ? 'Default amber' : `Accent ${c}`, onclick: () => setAccent(c),
  })));
  swatches.append(custom);
  custom.addEventListener('input', () => setAccent(custom.value));
  paintSwatches();

  const tint = checkbox('Tint the background', draft.tint, 'Adds a soft wash of the accent color behind the top of each page.');
  tint.box.addEventListener('change', () => { draft.tint = tint.box.checked; show(); });

  const auto = checkbox('Switch to holiday themes automatically', draft.holidays, 'Each device uses its own date. While a holiday is on, its colors replace the accent color.');
  const list = h('ul', { class: 'order-list holiday-list' });
  const previewBtns = [];
  for (const hd of HOLIDAYS) {
    const on = h('input', { type: 'checkbox', checked: !draft.off.includes(hd.key), 'aria-label': `Use the ${hd.name} theme` });
    on.addEventListener('change', () => {
      draft.off = draft.off.filter((k) => k !== hd.key).concat(on.checked ? [] : [hd.key]);
      show();
    });
    const pv = h('button', { class: 'btn btn-sm', type: 'button', dataset: { key: hd.key } }, 'Preview');
    pv.addEventListener('click', () => {
      const same = ctx.state.previewHoliday === hd.key;
      ctx.previewHoliday(same ? null : hd.key);
      for (const b of previewBtns) b.textContent = !same && b.dataset.key === hd.key ? 'Stop preview' : 'Preview';
    });
    previewBtns.push(pv);
    list.append(h('li', {},
      h('label', { class: 'check', style: { margin: 0, flex: 1, minWidth: 0 } }, on,
        h('span', { class: 'grow' }, h('span', { class: 'swatch-dot', style: { background: hd.accent } }), hd.name,
          h('small', { class: 'muted', style: { display: 'block', fontSize: '12px' } }, hd.when))),
      pv));
  }
  const paintAuto = () => { list.classList.toggle('disabled', !draft.holidays); };
  auto.box.addEventListener('change', () => { draft.holidays = auto.box.checked; paintAuto(); show(); });
  paintAuto();

  const err = errorLine();
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save appearance');
  const form = h('form', { class: 'card panel' },
    h('h2', {}, 'Appearance'),
    h('div', { class: 'field' }, h('span', {}, 'Accent color'), swatches,
      h('small', {}, 'Used for buttons, highlights and the current tab. Light and dark mode adjust it so text stays readable.')),
    tint.el,
    h('h3', {}, 'Holidays'),
    auto.el, list,
    h('p', { class: 'muted', style: { fontSize: '12px' } }, 'Preview shows a theme in this tab only, until you reload or stop it.'),
    err, save);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(save, err, async () => {
      const r = await api('/api/admin/settings', { method: 'PUT', body: { theme: draft } });
      Object.assign(saved, r.theme);
      ctx.state.site.theme = r.theme;
      ctx.applyLook();
      toast('Appearance saved');
    });
  });
  // Leaving without saving puts the saved look back.
  const cleanup = () => {
    if (ctx.state.previewHoliday) ctx.state.previewHoliday = null;
    ctx.state.site.theme = saved;
    ctx.applyLook();
  };
  return { el: form, cleanup };
}

// ---------- guide ----------

async function renderGuide(body) {
  const { html } = await api('/api/guide');
  const el = h('div', { class: 'card panel guide', style: { maxWidth: '820px' } });
  el.innerHTML = html; // rendered by the server from docs/ARTIFACTS.md in this repository
  body.replaceChildren(el);
}

