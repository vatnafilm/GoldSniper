// Password login for anyone who reaches the site from outside this computer.
//
// Opened on this computer (http://localhost:3000) the site works as before,
// with no login. Reached through a tunnel or a proxy, every page and every API
// call needs a session, which you get by typing the password.
//
// The password is chosen by the owner, in the browser, with a one-time setup
// code (scripts/auth-setup.js prints one). Only a salted scrypt hash is stored.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const DAY = 86400000;
const SESSION_MS = 7 * DAY;
const SETUP_MS = 60 * 60000;
const WINDOW_MS = 10 * 60000;
const MAX_FAILS = 5; // wrong passwords per address in the window
const MAX_FAILS_ALL = 30; // and from everyone together
const COOKIE = 'gs_session';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class Auth {
  constructor({ dir = config.dataDir, clock = Date.now } = {}) {
    this.file = path.join(dir, 'auth.json');
    this.clock = clock;
    this.s = { password: null, setup: null, sessions: {} }; // sessions: sha256(token) -> expiry (owner) or { exp, uid } (a member)
    this.fails = []; // { t, ip }
    try {
      this.s = { ...this.s, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch { /* first run */ }
  }

  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s, null, 2), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  // Changes made by scripts/auth-setup.js while the server is running.
  reload() {
    try {
      const disk = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.s.setup = disk.setup ?? null;
      if (disk.password && !this.s.password) this.s.password = disk.password;
    } catch { /* nothing saved yet */ }
  }

  hasPassword() {
    return Boolean(this.s.password);
  }

  // A fresh one-time code that lets its holder choose the password. Shown once.
  newSetupCode() {
    const code = crypto.randomBytes(9).toString('base64url');
    this.s.setup = { hash: sha(code), expires: this.clock() + SETUP_MS };
    this.save();
    return code;
  }

  hash(password, salt = crypto.randomBytes(16).toString('hex')) {
    return { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
  }

  // Is this request coming from this computer itself, and not through a tunnel or proxy?
  isLocal(req) {
    const h = req.headers;
    if (h['x-forwarded-for'] || h['cf-connecting-ip'] || h['cf-ray'] || h['x-forwarded-host'] || h.forwarded) return false;
    const host = String(h.host ?? '').replace(/:\d+$/, '');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return false;
    const addr = req.socket?.remoteAddress ?? '';
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  clientIp(req) {
    return String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown');
  }

  blocked(ip) {
    const since = this.clock() - WINDOW_MS;
    this.fails = this.fails.filter((f) => f.t >= since);
    return this.fails.length >= MAX_FAILS_ALL || this.fails.filter((f) => f.ip === ip).length >= MAX_FAILS;
  }

  fail(ip) {
    this.fails.push({ t: this.clock(), ip });
  }

  // ---- sessions
  // A new session: the owner's (no uid) or a member's.
  open(uid = null) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = this.clock();
    for (const [k, v] of Object.entries(this.s.sessions)) if ((typeof v === 'number' ? v : v?.exp ?? 0) < now) delete this.s.sessions[k];
    this.s.sessions[sha(token)] = uid ? { exp: now + SESSION_MS, uid } : now + SESSION_MS;
    this.save();
    return token;
  }

  tokenOf(req) {
    const m = String(req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,})`));
    return m ? m[1] : null;
  }

  // Who is asking: { owner: true }, { uid } for a member, or null. This computer itself is the owner.
  who(req) {
    if (this.isLocal(req)) return { owner: true };
    const token = this.tokenOf(req);
    if (!token) return null;
    const v = this.s.sessions[sha(token)];
    if (typeof v === 'number') return v > this.clock() ? { owner: true } : null;
    return v && v.exp > this.clock() ? { uid: v.uid } : null;
  }

  signedIn(req) {
    return Boolean(this.who(req));
  }

  // Sign a member out everywhere (blocked, rejected or a new password).
  closeMember(uid) {
    let n = 0;
    for (const [k, v] of Object.entries(this.s.sessions)) if (v?.uid === uid) { delete this.s.sessions[k]; n++; }
    if (n) this.save();
  }

  cookie(req, token) {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    return `${COOKIE}=${token}; HttpOnly; Path=/; Max-Age=${SESSION_MS / 1000}; SameSite=Lax${secure}`;
  }

  close(req) {
    const token = this.tokenOf(req);
    if (token && this.s.sessions[sha(token)]) {
      delete this.s.sessions[sha(token)];
      this.save();
    }
  }

  // ---- the two ways in
  login(password) {
    const p = this.s.password;
    if (!p || typeof password !== 'string') return false;
    return same(this.hash(password, p.salt).hash, p.hash);
  }

  // Choose the password with the one-time code. Returns an error code, or null on success.
  setup(code, password) {
    this.reload();
    const s = this.s.setup;
    if (!s || s.expires < this.clock() || typeof code !== 'string' || !same(sha(code), s.hash)) return 'bad_code';
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) return 'weak_password';
    this.s.password = this.hash(password);
    this.s.setup = null;
    // A new owner password signs the owner out everywhere (members stay signed in).
    for (const [k, v] of Object.entries(this.s.sessions)) if (typeof v === 'number') delete this.s.sessions[k];
    this.save();
    return null;
  }
}

// What an outside visitor may reach without a session.
const OPEN = new Set(['/login', '/register', '/css/join.css', '/api/auth', '/api/login', '/api/setup', '/api/instance', '/api/register']);
// What nobody may do from outside, even signed in: change where prices or alerts come from.
// The Exness keys (Chart & Signal, AI Bot) may be changed once signed in: the trader asked
// for it on 27 Nov 2026 (keys are never sent back, only their last 4 characters).
const LOCAL_ONLY = [/^\/api\/telegram(\/|$)/, /^\/api\/source$/];
// A member whose account is not active yet (waiting, rejected, blocked, expired) reaches only this.
const WAITING = new Set(['/pending', '/pay', '/api/me', '/api/logout', '/api/pay', '/api/pay/qr', '/api/pay/receipt']);
// An active member: the market pages and their data, read only. Everything else is the owner's:
// the web admin, the owner's bot and Auto trade, keys, Telegram and paid AI calls.
const MEMBER_GET = new Set(['/api/me', '/api/member', '/api/member/bot', '/api/member/notices', '/api/config', '/api/flow', '/api/flow/live', '/api/footprint', '/api/home', '/api/journal', '/api/klines', '/api/liquidity', '/api/news/page',
  '/api/profile', '/api/setups', '/api/setups/candles', '/api/signals', '/api/state', '/api/stream', '/api/symbols', '/api/tds',
  '/api/pay', '/api/pay/qr', '/api/pay/receipt']);
const MEMBER_POST = new Set(['/api/logout', '/api/pay/receipt', // paying again to renew
  '/api/member/profile', '/api/member/password', '/api/member/key', '/api/member/key/check', '/api/member/key/delete', '/api/member/bot/settings', '/api/member/bot/start', '/api/member/bot/stop', '/api/member/notices/read']); // their own Settings and bell
const isPage = (url) => !url.startsWith('/api/') && url !== '/admin' && !url.startsWith('/admin.') && !url.startsWith('/js/admin') && !url.startsWith('/css/admin');

export function guard(auth, members) {
  return (req, res, next) => {
    const url = req.path;
    const who = auth.who(req);
    if (who?.owner) return next();
    if (OPEN.has(url)) return next();
    if (!who) {
      if (url.startsWith('/api/')) return res.status(401).json({ error: 'login_required' });
      return res.redirect(302, '/login');
    }
    const user = members.get(who.uid);
    if (!user) {
      if (url.startsWith('/api/')) return res.status(401).json({ error: 'login_required' });
      return res.redirect(302, '/login');
    }
    req.member = user;
    if (!members.active(user)) {
      if (WAITING.has(url)) return next();
      if (url.startsWith('/api/')) return res.status(403).json({ error: 'not_active' });
      return res.redirect(302, '/pending');
    }
    if (url === '/pending') return res.redirect(302, '/');
    const ok = req.method === 'GET' ? MEMBER_GET.has(url) || isPage(url) : req.method === 'POST' && MEMBER_POST.has(url);
    if (!ok) {
      if (url.startsWith('/api/')) return res.status(403).json({ error: 'owner_only' });
      return res.redirect(302, '/');
    }
    next();
  };
}

// The login routes. `page` is the path of the login page file.
let regs = []; // recent sign-ups { t, ip }

export function authRoutes(app, auth, page, members) {
  const pageDir = path.dirname(page);
  app.get('/login', (req, res) => {
    if (auth.signedIn(req)) return res.redirect(302, '/');
    res.set('cache-control', 'no-store').sendFile(page);
  });
  app.get('/register', (req, res) => {
    if (auth.signedIn(req)) return res.redirect(302, '/');
    res.set('cache-control', 'no-store').sendFile(path.join(pageDir, 'register.html'));
  });
  app.get('/pending', (req, res) => res.set('cache-control', 'no-store').sendFile(path.join(pageDir, 'pending.html')));
  app.get('/pay', (req, res) => res.set('cache-control', 'no-store').sendFile(path.join(pageDir, 'pay.html')));
  // A new member: saved as waiting, signed in to see the waiting page.
  app.post('/api/register', (req, res) => {
    // Its own limit (not the login one, so sign-ups can never lock the owner out): 3 an hour per address, 60 in all.
    const ip = auth.clientIp(req);
    const now = Date.now();
    regs = regs.filter((x) => now - x.t < 3600000);
    if (regs.length >= 60 || regs.filter((x) => x.ip === ip).length >= 3) return res.status(429).json({ error: 'too_many' });
    regs.push({ t: now, ip });
    const r = members.register(req.body);
    if (r.error) return res.status(400).json({ error: r.error });
    console.log('[members] new sign-up waiting for approval');
    res.set('set-cookie', auth.cookie(req, auth.open(r.user.id))).json({ ok: true });
  });
  app.get('/api/me', (req, res) => {
    const who = auth.who(req);
    if (!who) return res.status(401).json({ error: 'login_required' });
    if (who.owner) return res.json({ role: 'owner' });
    res.json({ role: 'member', ...members.view(members.get(who.uid)) });
  });
  app.get('/api/auth', (req, res) => {
    auth.reload();
    res.json({ local: auth.isLocal(req), signedIn: auth.isLocal(req) || auth.signedIn(req), hasPassword: auth.hasPassword() });
  });
  app.post('/api/login', (req, res) => {
    const ip = auth.clientIp(req);
    if (auth.blocked(ip)) return res.status(429).json({ error: 'too_many' });
    // With an email: a member. Without one: the owner's password, as before.
    const email = String(req.body?.email ?? '').trim();
    if (email) {
      const u = members.login(email, req.body?.password);
      if (!u) {
        auth.fail(ip);
        return res.status(401).json({ error: 'wrong_login' });
      }
      if (u.status === 'blocked') return res.status(403).json({ error: 'blocked' });
      return res.set('set-cookie', auth.cookie(req, auth.open(u.id))).json({ ok: true, active: members.active(u) });
    }
    auth.reload();
    if (!auth.login(req.body?.password)) {
      auth.fail(ip);
      return res.status(401).json({ error: auth.hasPassword() ? 'wrong_password' : 'no_password' });
    }
    res.set('set-cookie', auth.cookie(req, auth.open())).json({ ok: true, active: true });
  });
  app.post('/api/setup', (req, res) => {
    const ip = auth.clientIp(req);
    if (auth.blocked(ip)) return res.status(429).json({ error: 'too_many' });
    const err = auth.setup(req.body?.code, req.body?.password);
    if (err) {
      if (err === 'bad_code') auth.fail(ip);
      return res.status(400).json({ error: err });
    }
    res.set('set-cookie', auth.cookie(req, auth.open())).json({ ok: true });
  });
  app.post('/api/logout', (req, res) => {
    auth.close(req);
    res.set('set-cookie', `${COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`).json({ ok: true });
  });
}
