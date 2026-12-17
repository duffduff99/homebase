// Small in-memory full-text search over apps, folders and items.
// Fine for hundreds or a few thousand artifacts; the index is rebuilt from the store on demand.

function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

function terms(q) {
  return normalize(q).split(/[^a-z0-9]+/).filter((t) => t.length > 0).slice(0, 8);
}

function scoreField(text, term, weight) {
  if (!text) return 0;
  const i = text.indexOf(term);
  if (i < 0) return 0;
  const wordStart = i === 0 || /[^a-z0-9]/.test(text[i - 1]);
  return weight * (wordStart ? 2 : 1);
}

function snippet(text, ts) {
  if (!text) return '';
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of ts) { const i = lower.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return text.slice(0, 140);
  const start = Math.max(0, at - 60);
  const end = Math.min(text.length, at + 100);
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

export function search({ store, apps, admin, q, limit = 40 }) {
  const ts = terms(q);
  if (!ts.length) return [];
  const results = [];

  for (const app of apps) {
    if (app.hidden && !admin) continue;
    const name = normalize(app.name);
    const desc = normalize(app.description);
    let score = 0;
    let all = true;
    for (const t of ts) {
      const s = scoreField(name, t, 12) + scoreField(desc, t, 3) + scoreField(normalize(app.url), t, 1);
      if (!s) { all = false; break; }
      score += s;
    }
    if (all) results.push({ kind: 'app', id: app.id, title: app.name, description: app.description || '', url: app.url, score: score + 5 });
  }

  for (const node of store.byPath.values()) {
    if (!node.path) continue;
    if (!admin && !store.listed(node)) continue;
    const title = normalize(node.meta.title);
    const desc = normalize(node.meta.description);
    const where = normalize(node.path.replace(/[/-]/g, ' '));
    const body = node.kind === 'item' ? normalize(node.text) : '';
    let score = 0;
    let all = true;
    for (const t of ts) {
      const s = scoreField(title, t, 10) + scoreField(desc, t, 4) + scoreField(where, t, 2) + scoreField(body, t, 1);
      if (!s) { all = false; break; }
      score += s;
    }
    if (!all) continue;
    const base = {
      title: node.meta.title,
      path: node.path,
      breadcrumbs: store.breadcrumbs(node.parent),
      score,
    };
    if (node.kind === 'folder') {
      results.push({ kind: 'folder', ...base, description: node.meta.description || '' });
    } else {
      const bodyHit = ts.some((t) => !title.includes(t) && !desc.includes(t));
      results.push({
        kind: 'item', id: node.meta.id, type: node.meta.type, iconUrl: store.iconUrl(node), ...base,
        description: node.meta.description || '',
        snippet: bodyHit ? snippet(node.text, ts) : '',
      });
    }
  }

  return results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit)
    .map(({ score, ...r }) => r);
}
