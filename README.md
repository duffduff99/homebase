# Homebase

A small, self-hosted homepage for a home network: links to your apps, plus a folder-based
library of your own HTML tools, games and guides ("artifacts"), with full-text search.

- **Anyone on the network can browse.** Signing in (one shared admin password) is only needed to change things.
- **Apps** show an online/offline dot. The server checks them, not the browser.
- **Library**: folders nest as deep as you like. Top-level folders become the tabs across the top.
  Add artifacts as a single `.html` file or a `.zip`, or write pages in Markdown.
- **Safe artifacts**: each artifact runs in a sandbox and can't touch Homebase, the admin session,
  or other artifacts. `localStorage` still works (saved per artifact, per device).
- **Search** covers app names, folder names, titles, descriptions and the text inside artifacts.
- **Installable** as an app (PWA) on phones and desktops. Works without the internet; everything it
  needs, fonts included, is served locally.
- **Plain files**: everything lives in one `/data` folder. Admin › Settings › Download ZIP backs it all up.

Dark and light themes follow the device setting, with a toggle in the top bar.

## Run it

Requires Docker with Compose.

1. Make the data folder. By default `docker-compose.yml` bind-mounts `/mnt/homebase/data` from the host,
   which is meant to be an SMB automount (see [Storing data on a network share](#storing-data-on-a-network-share)).
   For local storage, use the named-volume lines in `docker-compose.yml` instead.
2. Start it:

```bash
git clone <this repo> homebase
cd homebase
cp .env.example .env        # then edit HOMEBASE_ADMIN_PASSWORD
docker compose up -d --build
```

Homebase listens on port 3000. Put it behind your HTTPS reverse proxy (see below), open it, and click the
lock icon to sign in.

`ADMIN_PASSWORD` is only used on the first start. After that, change the password in Admin › Settings.
If you forget it, set `RESET_ADMIN_PASSWORD: "true"` in `docker-compose.yml`, restart once, then remove the line.

### Updating

```bash
git pull
docker compose up -d --build
```

Your content lives in the data folder (or volume) and isn't touched by rebuilds.

## Behind Nginx

See [`docs/nginx.conf.example`](docs/nginx.conf.example). The two things that matter:

- `client_max_body_size` must be at least the upload limit (default 100 MB).
- Forward `X-Forwarded-Proto`. Sign-in cookies are marked `Secure`, so the site must be reached over HTTPS.
  (If you ever run it on plain HTTP, set `COOKIE_SECURE=false`.)

Installing as an app (PWA) also requires HTTPS with a certificate your devices trust.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADMIN_PASSWORD` | *(none)* | Sets the admin password on first start. Without it, editing is off. |
| `RESET_ADMIN_PASSWORD` | `false` | `true` overwrites the stored password with `ADMIN_PASSWORD` on start. |
| `PORT` | `3000` | Port inside the container. |
| `DATA_DIR` | `/data` | Where everything is stored. |
| `MAX_UPLOAD_MB` | `100` | Largest upload. A zip may unpack to 4× this. |
| `COOKIE_SECURE` | `true` | Set `false` only when browsing over plain HTTP. |
| `TRUST_PROXY` | private networks | Which proxies to trust for client IPs (Express `trust proxy` syntax). |

## Backups and restore

- Admin › Settings › **Download ZIP** gives you everything: settings, apps, icons, the library and earlier versions.
- If `/data` is on a NAS share, the NAS's own snapshots and backups cover Homebase too.
- To restore, stop the container, unzip, and copy the zip's `homebase/` folder contents into the data folder:

  ```bash
  docker compose down
  unzip homebase-backup-YYYY-MM-DD.zip -d /tmp/hb-restore
  cp -a /tmp/hb-restore/homebase/. /mnt/homebase/data/
  docker compose up -d
  ```

  With a named volume instead, copy into it with a throwaway container
  (`docker run --rm -v <volume>:/data -v /tmp/hb-restore:/r alpine cp -a /r/homebase/. /data/`), then `chown -R 1000:1000` the files.

## Storing data on a network share

Homebase works with `/data` on an SMB/CIFS share that the host mounts and the container bind-mounts.
The default `docker-compose.yml` is set up for a share automounted by systemd at `/mnt/homebase/data`:

- **Bind mount with `propagation: rslave`**, so the share shows up inside the running container when the
  host mounts it, including after an automount idle timeout.
- **Runs as uid/gid 1000** (`user: "1000:1000"`). Mount the share with `uid=1000,gid=1000` so files are writable.
- **Uses no symlinks, hard links, file locks, `chmod` or file watching.** Updates are written to a temp file and
  renamed into place, which SMB supports.
- **Rejects uploads that SMB can't store**: names containing `< > : " | ? *`, ending in a dot or space,
  reserved names such as `aux` or `con`, and files that differ only in upper/lower case (many NAS shares are
  case-insensitive). The upload fails with a message saying which file to rename.
- **Fails loudly when the share is missing.** At startup Homebase checks that it can write to `/data`. If it
  can't (for example, the host folder is the empty, immutable mount point because the share isn't mounted),
  it logs `Startup failed: Can't write to the data folder /data (EPERM) …`, waits 15 seconds, and exits, so the
  restart policy retries slowly instead of looping. It never quietly creates a fresh, empty site.
- **Health check covers the share.** `/healthz` checks a marker file (`/data/.homebase`), so Docker marks the
  container unhealthy if the share goes away while it's running. The check runs every 30 seconds, which keeps an
  automounted share from idling out while Homebase is up.
- If the share drops while Homebase is running, pages show an error (after the mount's timeout) until the share
  is back. Then everything works again without a restart.

The share's credentials stay on the host; the container never sees them.

## Writing artifacts

Read [`docs/ARTIFACTS.md`](docs/ARTIFACTS.md). The same guide is in Admin › Artifact guide, and a short
version appears on the upload form. In brief: one `.html` file, or a `.zip` with `index.html` and relative
paths; `localStorage` works, IndexedDB and cookies don't; bundle libraries in the zip if they must work offline.

## Security model

Homebase is meant for a trusted home network. The admin password keeps kids and guests from changing
things; it isn't designed to resist a determined attacker on your network.

What it does to stay out of the way of the rest of your network:

- **Artifacts are sandboxed.** They're served with `Content-Security-Policy: sandbox …` (without
  `allow-same-origin`), shown in an `<iframe sandbox>`, and get an opaque origin. That holds even when one is
  opened directly in its own tab. They can't read the admin cookie, call the admin API, read other artifacts'
  data, or navigate the main window. The test suite checks this.
- **The admin API** requires a custom request header that the browser only lets same-origin pages send,
  rejects cross-site requests, and uses an `HttpOnly`, `SameSite=Strict` cookie. Sign-in attempts are rate-limited.
  Passwords are hashed with scrypt.
- **App status checks** run on the server. Browsers never talk to your apps for them, and only up/down and
  response time are exposed. No credentials for other apps are stored.
- **No outbound calls** except those status checks. No analytics, no CDNs.
- **Uploads**: zip paths are checked so nothing can be written outside the artifact's folder. Uploaded icons
  are served with a restrictive CSP.
- **Container**: runs as uid 1000 with a read-only filesystem, no capabilities, and `no-new-privileges`.

Nothing pulls data from Home Assistant. If you add that later, use a dedicated non-admin Home Assistant user
and read-only calls made from the server.

## Development

```bash
npm install
npm run dev     # http://localhost:3000, data in ./dev-data, password "admin"
npm test
```

No build step: the front end is plain JavaScript modules in `public/`.

```
server/
  index.js      routes, security headers, sandboxed artifact serving
  store.js      the filesystem library (folders, items, versions, zip unpacking)
  auth.js       password hashing, session cookie, request checks
  search.js     in-memory full-text search
  health.js     app up/down checks
  markdown.js   Markdown pages
public/
  index.html, css/app.css
  js/app.js     home, folders, search, artifact viewer
  js/admin.js   admin pages
  sdk/shim.js   added to every artifact: localStorage that works in the sandbox
  sw.js, manifest.webmanifest   PWA
docs/
  ARTIFACTS.md  the artifact guide (also shown in Admin)
```

### Data layout

```
/data/settings.json      site name, password hash, session secret
/data/apps.json          app links
/data/icons/             uploaded app icons
/data/library/<folder>/_folder.json
/data/library/<folder>/<item>/_item.json
/data/library/<folder>/<item>/content/     the artifact's files
/data/library/<folder>/<item>/versions/    the last 5 replaced versions
```

The library's directory tree is the navigation, so it's easy to inspect, back up, or keep in git. A folder
is any directory with a `_folder.json`; an artifact is any directory with an `_item.json`. If you edit files
by hand, restart the container to pick up the changes.
