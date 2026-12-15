// Server-side up/down checks for app links. The browser never talks to the apps for this,
// and only the result (up/down, response time) is exposed.

import http from 'node:http';
import https from 'node:https';

const TIMEOUT_MS = 5000;
const INTERVAL_MS = 60_000;

export function checkUrl(url, { insecureTLS = false } = {}) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ up: false, error: 'Bad URL' }); }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) return resolve({ up: false, error: 'Unsupported protocol' });
    const started = Date.now();
    const req = lib.request(u, {
      method: 'GET',
      timeout: TIMEOUT_MS,
      rejectUnauthorized: !insecureTLS,
      headers: { 'user-agent': 'Homebase-healthcheck', accept: '*/*' },
    }, (res) => {
      res.resume();
      // Any answer below 500 (including redirects and 401 login walls) means the app is running.
      resolve({ up: res.statusCode < 500, code: res.statusCode, ms: Date.now() - started });
    });
    req.on('timeout', () => { req.destroy(); resolve({ up: false, error: 'Timed out' }); });
    req.on('error', (e) => resolve({ up: false, error: e.code || e.message }));
    req.end();
  });
}

export function createHealth(store) {
  const status = new Map(); // app id -> result
  let timer = null;

  async function runAll() {
    const apps = await store.getApps();
    const ids = new Set(apps.map((a) => a.id));
    for (const id of status.keys()) if (!ids.has(id)) status.delete(id);
    await Promise.all(apps.map(async (app) => {
      if (app.check === false) { status.delete(app.id); return; }
      const target = app.checkUrl || app.url;
      const result = await checkUrl(target, { insecureTLS: !!app.insecureTLS });
      status.set(app.id, { ...result, checkedAt: new Date().toISOString() });
    }));
  }

  return {
    start() {
      runAll().catch(() => {});
      timer = setInterval(() => runAll().catch(() => {}), INTERVAL_MS);
      timer.unref();
    },
    refresh: () => runAll().catch(() => {}),
    get: (id) => status.get(id) || null,
    stop() { clearInterval(timer); },
  };
}
