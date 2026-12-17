# Artifact guide

An **artifact** is a small web page you add to Homebase: a tool, a game, a reference page.
This guide covers what an artifact can and can't do, and how to package one.

## Two ways to add one

| Upload | Use it for |
| --- | --- |
| A single `.html` file | Most tools and games. Put CSS in a `<style>` tag and JavaScript in a `<script>` tag in the same file. |
| A `.zip` | Anything with separate files: images, sounds, fonts, several scripts, or more than one page. |

For a zip:

- Put `index.html` at the top level of the zip. If there's no `index.html`, Homebase opens the first `.html` file it finds.
- If everything is inside one folder in the zip, that's fine. Homebase lifts it up a level.
- Use **relative** paths: `images/cat.png` or `./app.js`. Paths starting with `/` (like `/images/cat.png`) point at Homebase itself and won't find your files.
- Links between your own pages work: `<a href="page2.html">`.

You can also write a **page** in Markdown: open a folder in the Library while signed in and click
**New page**. That's the quickest way to add notes, how-tos and reference info. To change a page later,
open it and click **Edit**.

## Icons

Each artifact can have its own icon, shown on its card, in search and in "Recently added". Upload one
when you add the artifact or later in Admin › Library. Square images work best (PNG, SVG, WebP, JPG,
GIF or ICO, up to 2 MB).

If your zip has one of these files at the top level, Homebase uses it as the icon automatically
(only when the artifact doesn't have an icon yet): `icon.svg`, `icon.png`, `icon.webp`, `icon.jpg`,
`apple-touch-icon.png`, `favicon.svg`, `favicon.png` or `favicon.ico`.

## How artifacts run

Every artifact runs in a **sandbox**: a locked-down frame inside Homebase. The sandbox protects
Homebase and your other artifacts from anything an artifact does, including code you copied
from somewhere and didn't read closely.

### Works

- JavaScript, CSS, canvas, WebGL, audio and video, `<form>`, `alert()` and `confirm()`.
- `localStorage`. Homebase saves it for you, separately for each artifact and each device, so a
  game's high score on the kitchen tablet stays on the kitchen tablet.
- `sessionStorage`, until the page is closed or reloaded.
- `fetch()` to the artifact's own files (for example `fetch('data.json')`) and to public APIs that allow it (CORS).
- Opening links in a new tab (`target="_blank"`) and downloading files.
- Full screen, using the button in the Homebase toolbar or the artifact's own `requestFullscreen()`.
- Copying to the clipboard.
- Libraries from a CDN, such as `<script src="https://cdn.jsdelivr.net/...">`, but see **Offline** below.

### Doesn't work

- **IndexedDB, cookies and service workers.** The sandbox has no real origin, so the browser turns these off. Use `localStorage` instead.
- **Talking to Homebase itself.** An artifact can't sign in, read the admin session, change anything, or read another artifact's saved data.
- **Changing the main window.** It can't navigate the Homebase page away or show a sign-in prompt.
- **Camera, microphone and location.** The browser doesn't offer these to sandboxed frames.

### Saved data limits

Saved `localStorage` data lives in the browser on each device, and browsers allow about
**5 MB per site, shared by all artifacts**. That's plenty for settings, scores and lists, but
don't store images or large files there. If space runs out, Homebase shows a message and the
artifact keeps running, but new changes aren't saved.

If an artifact is opened in its own tab (the "open in new tab" button), `localStorage` still
works while the tab is open but isn't saved.

## Offline

Homebase keeps working when the internet is down, as long as your network is up. Artifacts only
keep working too if everything they need is inside the artifact:

- **Good:** libraries, fonts and images included in the `.zip`.
- **Breaks offline:** `<script src="https://cdn...">`, Google Fonts, images linked from other websites.

To make a CDN-based artifact work offline, download the library file, put it in the zip next to
`index.html`, and change the `<script src>` to the local file name.

## Making artifacts that fit in

These are suggestions, not requirements:

- Add `<meta name="viewport" content="width=device-width, initial-scale=1">` so it works on phones.
- Give it a `<title>`.
- Respect light and dark mode with `@media (prefers-color-scheme: dark) { … }`.
- Use the full frame: `html, body { height: 100%; margin: 0; }`.

## Detecting Homebase (optional)

Homebase adds a small script to every artifact. If you want to know whether you're running inside Homebase:

```js
if (window.homebase?.inPortal) {
  // running inside Homebase
}
```

You don't have to use it. Plain `localStorage` already works.

## Starter template

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tip splitter</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; padding: 24px; }
  </style>
</head>
<body>
  <h1>Tip splitter</h1>
  <label>Bill <input id="bill" type="number" inputmode="decimal"></label>
  <p id="out"></p>
  <script>
    const bill = document.getElementById('bill');
    bill.value = localStorage.getItem('lastBill') || '';
    bill.addEventListener('input', () => {
      localStorage.setItem('lastBill', bill.value);
      document.getElementById('out').textContent = `20% tip: ${(bill.value * 0.2).toFixed(2)}`;
    });
  </script>
</body>
</html>
```

## Versions

Uploading a new file over an artifact keeps the old one. Homebase keeps the last 5 versions, and
you can restore any of them from the artifact's page in Admin › Library. For Markdown pages, saves
less than 10 minutes apart count as one version, so saving often while you write doesn't push older
versions out.
