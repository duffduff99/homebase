// Single shared admin password, stateless signed session cookie.
//
// Security notes:
// - Passwords are hashed with scrypt.
// - The session cookie is HttpOnly and SameSite=Strict, and Secure unless COOKIE_SECURE=false.
// - Every admin request must carry the X-Homebase header. A page can only add a custom header
//   to a cross-origin request after a CORS preflight, which this server never approves, so
//   artifacts (which run on an opaque "null" origin) and other sites cannot call the admin API.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'hb_session';
const SESSION_DAYS = 30;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const key = await scrypt(password, salt, 64, { N, r: 8, p: 1 });
  return `scrypt$${N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const [algo, n, saltB64, keyB64] = stored.split('$');
  if (algo !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(key, expected);
}

function sign(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAuth({ getSecret, cookieSecure }) {
  const attempts = new Map(); // ip -> { count, resetAt }

  function issue(res, secret) {
    const exp = Date.now() + SESSION_DAYS * 86400_000;
    const value = `${exp}.${sign(secret, `hb1.${exp}`)}`;
    res.cookie(COOKIE, value, {
      httpOnly: true, sameSite: 'strict', secure: cookieSecure, path: '/', maxAge: SESSION_DAYS * 86400_000,
    });
  }

  function clear(res) {
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: cookieSecure, path: '/' });
  }

  async function isAdmin(req) {
    const raw = parseCookies(req.headers.cookie)[COOKIE];
    if (!raw) return false;
    const [exp, sig] = raw.split('.');
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const expected = sign(await getSecret(), `hb1.${exp}`);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** Blocks cross-site and sandboxed-artifact requests. */
  function sameOriginOnly(req, res, next) {
    const site = req.headers['sec-fetch-site'];
    if (req.headers['x-homebase'] !== '1' || (site && site !== 'same-origin')) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    next();
  }

  async function requireAdmin(req, res, next) {
    try {
      if (!(await isAdmin(req))) return res.status(401).json({ error: 'Please sign in.' });
      next();
    } catch (e) { next(e); }
  }

  function rateLimit(req) {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let a = attempts.get(key);
    if (!a || a.resetAt < now) { a = { count: 0, resetAt: now + 10 * 60_000 }; attempts.set(key, a); }
    a.count++;
    if (attempts.size > 10_000) attempts.clear();
    return a.count <= 10;
  }

  return { issue, clear, isAdmin, sameOriginOnly, requireAdmin, rateLimit };
}
