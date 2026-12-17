// Editing tools for signed-in admins: form bits shared with admin.js, the "new" dialogs used in
// the Library view, the in-place Markdown editor, and item icons. Only loaded after sign-in.
import { h, icon, api, toast, encodePath, itemIcon } from './dom.js';

export const ICON_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon';

// ---------- form bits ----------

export function field(label, control, hint) {
  const id = `f-${Math.random().toString(36).slice(2, 9)}`;
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('small', {}, hint) : null);
}
export const input = (props = {}) => h('input', { class: 'input', type: 'text', ...props });
export const textarea = (props = {}) => h('textarea', { class: 'textarea', ...props });
export const checkbox = (label, checked, hint) => {
  const box = h('input', { type: 'checkbox', checked });
  return { box, el: h('label', { class: 'check' }, box, h('span', {}, label, hint ? h('small', { class: 'muted', style: { display: 'block', fontSize: '12px' } }, hint) : null)) };
};
export const errorLine = () => h('div', { class: 'error-text', role: 'alert' });

export async function guarded(btn, errEl, fn) {
  btn.disabled = true;
  if (errEl) errEl.textContent = '';
  try { await fn(); }
  catch (e) { if (errEl) errEl.textContent = e.message; else toast(e.message, { error: true }); }
  finally { btn.disabled = false; }
}

export function dropzone({ accept, label, onFile }) {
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

export function uploadFile(id, f) {
  return api(`/api/admin/items/${encodeURIComponent(id)}/upload?filename=${encodeURIComponent(f.name)}`, {
    method: 'PUT', raw: f, headers: { 'Content-Type': f.type || 'application/octet-stream' },
  });
}

export function uploadItemIcon(id, f) {
  return api(`/api/admin/items/${encodeURIComponent(id)}/icon`, {
    method: 'PUT', raw: f, headers: { 'Content-Type': f.type || 'application/octet-stream' },
  });
}

const titleFromFile = (name) => name.replace(/\.(html?|zip)$/i, '').replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const folderName = (folder) => (folder.path ? folder.title : 'the Library');


// ---------- icon picker ----------

/** Shows an item's icon with Upload and Remove buttons. Changes are saved straight away. */
export function iconEditor(item, onChange) {
  let current = item;
  const preview = h('span', { class: 'icon-preview' });
  const file = h('input', { type: 'file', accept: ICON_ACCEPT, class: 'sr-only' });
  const pick = h('label', { class: 'btn btn-sm' }, icon('upload', 16), 'Upload icon', file);
  const remove = h('button', { class: 'btn btn-sm', type: 'button' }, 'Remove');
  const paint = () => { preview.replaceChildren(itemIcon(current, 40)); remove.hidden = !current.iconUrl; };
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (!f) return;
    pick.classList.add('busy');
    uploadItemIcon(current.id, f)
      .then((r) => { current = r; paint(); toast('Icon saved'); onChange?.(r); })
      .catch((e) => toast(e.message, { error: true }))
      .finally(() => { pick.classList.remove('busy'); file.value = ''; });
  });
  remove.addEventListener('click', () => guarded(remove, null, async () => {
    current = await api(`/api/admin/items/${encodeURIComponent(current.id)}/icon`, { method: 'DELETE' });
    paint();
    toast('Icon removed');
    onChange?.(current);
  }));
  paint();
  return h('div', { class: 'icon-editor' }, preview, h('div', {},
    h('div', { class: 'btn-row' }, pick, remove),
    h('small', { class: 'muted' }, 'Square images work best: PNG, SVG, WebP, JPG, GIF or ICO, up to 2 MB.')));
}

// ---------- dialogs ----------

/** A modal form. `onSubmit` runs on submit; the dialog closes when it resolves. */
export function openDialog({ title, content, submitLabel = 'Save', onSubmit, wide = false }) {
  const err = errorLine();
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, submitLabel);
  const dlg = h('dialog', { class: `dialog card${wide ? ' wide' : ''}`, 'aria-label': title });
  const close = () => dlg.close();
  const form = h('form', { class: 'panel' },
    h('div', { class: 'dialog-head' }, h('h2', {}, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close', 20))),
    content, err,
    h('div', { class: 'btn-row', style: { justifyContent: 'flex-end' } },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    guarded(submit, err, async () => { await onSubmit(); close(); });
  });
  dlg.append(form);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); }); // click on the backdrop
  document.body.append(dlg);
  dlg.showModal();
  dlg.querySelector('input:not([type=checkbox]):not([type=file]), textarea')?.focus();
  return dlg;
}

export function newFolderDialog(folder, ctx, { onDone } = {}) {
  const title = input({ required: true, placeholder: 'e.g. Games' });
  const desc = input({ placeholder: 'Optional. Shown on the folder card.' });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  openDialog({
    title: `New folder in ${folderName(folder)}`,
    content: [field('Title', title), field('Description', desc), hidden.el],
    submitLabel: 'Create folder',
    onSubmit: async () => {
      const r = await api('/api/admin/folders', { method: 'POST', body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked } });
      toast('Folder created');
      await ctx.refreshSite();
      if (onDone) onDone({ ...r, kind: 'folder' }); else ctx.navigate(`/browse/${encodePath(r.path)}`);
    },
  });
}

export function newPageDialog(folder, ctx) {
  const title = input({ required: true, placeholder: 'e.g. Guest Wi-Fi' });
  const desc = input({ placeholder: 'Optional. Shown on the card and searched.' });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  openDialog({
    title: `New page in ${folderName(folder)}`,
    content: [field('Title', title), field('Description', desc), hidden.el],
    submitLabel: 'Create and start writing',
    onSubmit: async () => {
      const item = await api('/api/admin/items', {
        method: 'POST',
        body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked, type: 'markdown', markdown: `# ${title.value.trim()}\n\n` },
      });
      ctx.navigate(`/view/${encodePath(item.path)}?edit=1`);
    },
  });
}

/** The short version of docs/ARTIFACTS.md, shown where artifacts are added. */
export function quickGuide() {
  return h('details', { class: 'callout', open: true, style: { marginBottom: '16px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, 'What works in an artifact'),
    h('ul', {},
      h('li', {}, 'One .html file, or a .zip with index.html plus its CSS, JS, images and fonts. Use relative paths (images/cat.png, not /images/cat.png).'),
      h('li', {}, 'localStorage works and is saved per device. IndexedDB and cookies don’t.'),
      h('li', {}, 'It can’t reach the Homebase admin or other artifacts’ data. It can’t navigate the main window.'),
      h('li', {}, 'Libraries loaded from the internet (CDNs) stop working when the internet is down. Bundle them in a .zip to work offline.'),
      h('li', {}, 'For a card icon, upload one below or put icon.png, icon.svg or favicon.* at the top of the zip.')),
    h('a', { href: '/admin/guide', style: { textDecoration: 'underline' } }, 'Read the full artifact guide'));
}

export function newArtifactDialog(folder, ctx, { onDone } = {}) {
  const title = input({ required: true, placeholder: 'e.g. Unit converter' });
  const desc = input({ placeholder: 'Optional. Shown on the card and searched.' });
  const hidden = checkbox('Hidden', false, 'Left out of menus, the home page and search.');
  const iconFile = h('input', { type: 'file', accept: ICON_ACCEPT });
  const drop = dropzone({
    accept: '.html,.htm,.zip,text/html,application/zip',
    label: 'Drop an .html or .zip file here',
    onFile: (f) => { if (f && !title.value) title.value = titleFromFile(f.name); },
  });
  openDialog({
    title: `Add an artifact to ${folderName(folder)}`,
    wide: true,
    content: [
      quickGuide(),
      h('div', { class: 'field' }, drop.el),
      h('div', { class: 'form-grid' }, field('Title', title), field('Description', desc)),
      field('Icon (optional)', iconFile, 'Square images work best. PNG, SVG, WebP, JPG, GIF or ICO, up to 2 MB.'),
      hidden.el,
    ],
    submitLabel: 'Add artifact',
    onSubmit: async () => {
      if (!drop.file) throw new Error('Choose an .html or .zip file first.');
      const item = await api('/api/admin/items', { method: 'POST', body: { parent: folder.path, title: title.value, description: desc.value, hidden: hidden.box.checked, type: 'html' } });
      try { await uploadFile(item.id, drop.file); }
      catch (upErr) { await api(`/api/admin/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' }).catch(() => {}); throw upErr; }
      const f = iconFile.files[0];
      if (f) await uploadItemIcon(item.id, f).catch((e) => toast(`Added, but the icon wasn't saved: ${e.message}`, { error: true }));
      toast('Artifact added');
      if (onDone) onDone({ ...item, kind: 'item' }); else ctx.navigate(`/view/${encodePath(item.path)}`);
    },
  });
}

// ---------- Markdown editor ----------

const TOOLS = [
  { id: 'h', label: 'Heading', text: 'H', run: (ed) => ed.prefixLines('## ', /^#{1,6} /) },
  { id: 'b', label: 'Bold (Ctrl+B)', text: 'B', bold: true, run: (ed) => ed.wrap('**', '**', 'bold text') },
  { id: 'i', label: 'Italic (Ctrl+I)', text: 'I', italic: true, run: (ed) => ed.wrap('_', '_', 'italic text') },
  { id: 'link', label: 'Link (Ctrl+K)', icon: 'link', run: (ed) => ed.link() },
  { id: 'ul', label: 'Bulleted list', icon: 'list', run: (ed) => ed.prefixLines('- ', /^[-*] (?!\[)/) },
  { id: 'ol', label: 'Numbered list', icon: 'olist', run: (ed) => ed.prefixLines((i) => `${i + 1}. `, /^\d+\. /) },
  { id: 'task', label: 'Checklist', icon: 'check', run: (ed) => ed.prefixLines('- [ ] ', /^- \[[ x]\] /) },
  { id: 'code', label: 'Code', icon: 'code', run: (ed) => ed.code() },
  { id: 'table', label: 'Table', icon: 'table', run: (ed) => ed.insertBlock('| Column | Column |\n| --- | --- |\n| Text | Text |', 2, 8) },
];

/** Small helpers that edit a textarea's selection and keep the browser's undo history. */
function textEditor(ta) {
  const replace = (start, end, text, selStart, selEnd) => {
    ta.focus();
    ta.setSelectionRange(start, end);
    // insertText keeps Ctrl+Z working; setRangeText is the fallback where it's unsupported.
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    ta.setSelectionRange(selStart ?? start + text.length, selEnd ?? start + text.length);
  };
  const lineBounds = () => {
    const v = ta.value;
    const start = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let end = v.indexOf('\n', ta.selectionEnd - (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? 1 : 0));
    if (end < 0) end = v.length;
    return [start, end];
  };
  return {
    wrap(before, after, placeholder) {
      const { selectionStart: s, selectionEnd: e, value: v } = ta;
      const sel = v.slice(s, e) || placeholder;
      if (v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after) {
        replace(s - before.length, e + after.length, sel, s - before.length, s - before.length + sel.length);
      } else {
        replace(s, e, before + sel + after, s + before.length, s + before.length + sel.length);
      }
    },
    prefixLines(prefix, existing) {
      const [start, end] = lineBounds();
      const lines = ta.value.slice(start, end).split('\n');
      if (lines.every((l) => !l.trim())) { // an empty line: start a new heading or list here
        const p = typeof prefix === 'function' ? prefix(0) : prefix;
        replace(start, end, p, start + p.length, start + p.length);
        return;
      }
      const allHave = lines.every((l) => existing.test(l) || !l.trim());
      const out = lines.map((l, i) => {
        if (!l.trim()) return l;
        if (allHave) return l.replace(existing, '');
        return (typeof prefix === 'function' ? prefix(i) : prefix) + l.replace(existing, '');
      }).join('\n');
      replace(start, end, out, start, start + out.length);
    },
    link() {
      const { selectionStart: s, selectionEnd: e, value: v } = ta;
      const text = v.slice(s, e) || 'link text';
      const md = `[${text}](https://)`;
      const urlAt = s + text.length + 3;
      replace(s, e, md, urlAt, urlAt + 'https://'.length);
    },
    code() {
      const { selectionStart: s, selectionEnd: e, value: v } = ta;
      const sel = v.slice(s, e);
      if (sel.includes('\n')) replace(s, e, '```\n' + sel.replace(/\n$/, '') + '\n```\n', s + 4, s + 4 + sel.replace(/\n$/, '').length);
      else this.wrap('`', '`', 'code');
    },
    insertBlock(block, selFrom = 0, selTo = 0) {
      const { selectionEnd: e, value: v } = ta;
      const lead = e === 0 || v[e - 1] === '\n' ? (e > 1 && v[e - 2] !== '\n' ? '\n' : '') : '\n\n';
      replace(e, e, `${lead}${block}\n`, e + lead.length + selFrom, e + lead.length + selTo);
    },
  };
}

/**
 * Edit a Markdown page in place: write on the left, live preview on the right (one at a time on
 * phones). Returns a cleanup function for the router.
 */
export function renderPageEditor(main, it, ctx) {
  const viewHref = `/view/${encodePath(it.path)}`;
  const original = { title: it.title, markdown: '' };
  const title = h('input', { class: 'title-input', value: it.title, 'aria-label': 'Page title', required: true, maxlength: 200 });
  const ta = h('textarea', { class: 'md-input', spellcheck: 'true', 'aria-label': 'Page content (Markdown)', placeholder: 'Start writing…', disabled: true });
  const frame = h('iframe', { class: 'md-preview', sandbox: '', title: 'Preview', referrerpolicy: 'no-referrer' });
  const state = h('span', { class: 'edit-state muted' }, 'Loading…');
  const save = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Save');
  const cancel = h('a', { class: 'btn btn-sm', href: viewHref }, 'Cancel');
  const panes = h('div', { class: 'editor-panes', dataset: { show: 'write' } });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' },
    ['write', 'preview'].map((m) => h('button', {
      type: 'button', 'aria-pressed': String(m === 'write'), dataset: { m },
      onclick: () => {
        panes.dataset.show = m;
        for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.m === m));
        if (m === 'preview') refresh();
      },
    }, m === 'write' ? 'Write' : 'Preview')));

  const ed = textEditor(ta);
  const toolbar = h('div', { class: 'md-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
    TOOLS.map((t) => h('button', {
      type: 'button', class: 'tool', title: t.label, 'aria-label': t.label,
      onmousedown: (e) => e.preventDefault(), // keep the textarea's selection
      onclick: () => t.run(ed),
    }, t.icon ? icon(t.icon, 18) : h('span', { style: { fontWeight: t.bold ? 800 : 600, fontStyle: t.italic ? 'italic' : 'normal', fontFamily: t.italic ? 'Georgia, serif' : null } }, t.text))),
    h('span', { style: { flex: 1 } }),
    h('a', { class: 'tool-help', href: 'https://commonmark.org/help/', target: '_blank', rel: 'noopener noreferrer' }, 'Markdown help'));

  panes.append(h('div', { class: 'pane write' }, toolbar, ta), h('div', { class: 'pane preview' }, frame));

  const dirty = () => ta.value !== original.markdown || title.value.trim() !== original.title;
  const paintState = () => { state.textContent = dirty() ? 'Unsaved changes' : 'Saved'; };

  let seq = 0;
  let timer = 0;
  async function refresh() {
    clearTimeout(timer);
    const mine = ++seq;
    try {
      const { html } = await api('/api/admin/markdown-preview', {
        method: 'POST', body: { title: title.value, markdown: ta.value, theme: document.documentElement.dataset.theme },
      });
      if (mine === seq) frame.srcdoc = html;
    } catch { /* keep the last preview */ }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 350); };
  ta.addEventListener('input', () => { paintState(); schedule(); });
  title.addEventListener('input', paintState);

  async function doSave({ close }) {
    if (!title.value.trim()) throw new Error('The page needs a title.');
    if (title.value.trim() !== original.title) {
      await api(`/api/admin/items/${encodeURIComponent(it.id)}`, { method: 'PATCH', body: { title: title.value } });
      original.title = title.value.trim();
    }
    if (ta.value !== original.markdown) {
      await api(`/api/admin/items/${encodeURIComponent(it.id)}/markdown`, { method: 'PUT', body: { markdown: ta.value } });
      original.markdown = ta.value;
    }
    paintState();
    if (close) { ctx.navigate(viewHref); } else toast('Saved');
  }
  save.addEventListener('click', () => guarded(save, null, () => doSave({ close: true })));

  const onKey = (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); guarded(save, null, () => doSave({ close: false })); }
    else if (document.activeElement === ta && k === 'b') { e.preventDefault(); ed.wrap('**', '**', 'bold text'); }
    else if (document.activeElement === ta && k === 'i') { e.preventDefault(); ed.wrap('_', '_', 'italic text'); }
    else if (document.activeElement === ta && k === 'k') { e.preventDefault(); ed.link(); }
  };
  const onBeforeUnload = (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } };
  const onTheme = () => refresh();
  document.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('hb-theme', onTheme);
  ctx.setLeaveGuard(() => !dirty() || confirm('Leave without saving your changes?'));

  document.body.classList.add('viewing');
  document.title = `Editing ${it.title}`;
  main.replaceChildren(h('div', { class: 'viewer editor' },
    h('div', { class: 'viewer-bar' },
      h('a', { class: 'icon-btn', href: viewHref, 'aria-label': 'Back to the page' }, icon('back')),
      h('div', { class: 'crumbs' }, title),
      seg, state, cancel, save),
    panes));

  api(`/api/admin/items/${encodeURIComponent(it.id)}/markdown`).then(({ markdown }) => {
    original.markdown = markdown;
    ta.value = markdown;
    ta.disabled = false;
    paintState();
    refresh();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }).catch((e) => { state.textContent = `Couldn't load the page: ${e.message}`; });

  return () => {
    clearTimeout(timer);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('hb-theme', onTheme);
    ctx.setLeaveGuard(null);
  };
}
