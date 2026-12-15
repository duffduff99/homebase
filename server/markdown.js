// Markdown pages are rendered to a standalone HTML document and served through the same
// sandbox as uploaded artifacts, so even raw HTML inside Markdown can't reach the portal.

import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: false });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const STYLE = `
:root{color-scheme:light dark;--fg:#1b2130;--muted:#5b6475;--bg:#ffffff;--line:#e3e6ec;--code:#f3f4f7;--link:#1d5fd1}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--fg:#e8ecf4;--muted:#a3adc2;--bg:#0d121d;--line:#263047;--code:#161d2c;--link:#7cb7ff}}
:root[data-theme=dark]{color-scheme:dark;--fg:#e8ecf4;--muted:#a3adc2;--bg:#0d121d;--line:#263047;--code:#161d2c;--link:#7cb7ff}
:root[data-theme=light]{color-scheme:light}
html{background:var(--bg)}
body{margin:0 auto;max-width:760px;padding:32px 24px 64px;font:16px/1.65 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg)}
h1,h2,h3,h4{line-height:1.25;letter-spacing:-.01em;margin:1.6em 0 .5em}h1{font-size:2em;margin-top:0}
a{color:var(--link)}img,video{max-width:100%;height:auto;border-radius:8px}
pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;background:var(--code);border-radius:6px}
code{padding:.15em .35em}pre{padding:14px 16px;overflow:auto}pre code{padding:0;background:none}
blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid var(--line);color:var(--muted)}
table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}th,td{border:1px solid var(--line);padding:6px 10px;text-align:left}
hr{border:0;border-top:1px solid var(--line);margin:2em 0}
input[type=checkbox]{margin-right:.4em}
`;

export function renderMarkdownPage(title, markdown, theme) {
  const body = marked.parse(String(markdown || ''));
  const themeAttr = theme === 'dark' || theme === 'light' ? ` data-theme="${theme}"` : '';
  return `<!doctype html><html lang="en"${themeAttr}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

export function renderMarkdownFragment(markdown) {
  return marked.parse(String(markdown || ''));
}
