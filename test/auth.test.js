import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Auth, authRoutes, guard } from '../server/auth.js';

// A small site behind the guard, like the real one: a page, a read, a bot control, a key setting.
async function site(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-auth-'));
  const world = { now: Date.parse('2026-11-25T06:00:00Z') };
  const auth = new Auth({ dir, clock: () => world.now });
  const page = path.join(dir, 'login.html');
  fs.writeFileSync(page, '<p>login page</p>');
  const app = express();
  app.use(express.json());
  app.use(guard(auth));
  authRoutes(app, auth, page);
  app.get('/', (req, res) => res.send('the site'));
  app.get('/api/bot', (req, res) => res.json({ ok: true }));
  app.post('/api/bot/stop', (req, res) => res.json({ stopped: true }));
  app.post('/api/exness', (req, res) => res.json({ changed: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = server.address().port;
  // `from` an address: the way a tunnel delivers a visitor. Without it: this computer.
  const call = (method, url, { from = null, body = null, cookie = null } = {}) => new Promise((resolve, reject) => {
    const headers = { host: from ? 'something.trycloudflare.com' : `localhost:${port}` };
    if (from) Object.assign(headers, { 'x-forwarded-for': from, 'cf-connecting-ip': from, 'x-forwarded-proto': 'https' });
    if (cookie) headers.cookie = cookie;
    const data = body ? JSON.stringify(body) : null;
    if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch { /* a page */ }
        resolve({ status: res.statusCode, text, json, location: res.headers.location, cookie: (res.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? null, rawCookie: (res.headers['set-cookie'] ?? [])[0] ?? '' });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
  return { auth, call, world, dir };
}

test('on this computer everything opens without a login', async (t) => {
  const { call } = await site(t);
  assert.equal((await call('GET', '/')).text, 'the site');
  assert.equal((await call('GET', '/api/bot')).status, 200);
  assert.equal((await call('POST', '/api/exness', { body: {} })).status, 200);
  assert.equal((await call('GET', '/login')).status, 302); // nothing to log in to
});

test('from outside, nothing opens without a session', async (t) => {
  const { call } = await site(t);
  const page = await call('GET', '/', { from: '203.0.113.9' });
  assert.equal(page.status, 302);
  assert.equal(page.location, '/login');
  assert.deepEqual((await call('GET', '/api/bot', { from: '203.0.113.9' })).json, { error: 'login_required' });
  assert.equal((await call('POST', '/api/bot/stop', { from: '203.0.113.9', body: {} })).status, 401);
  assert.equal((await call('GET', '/login', { from: '203.0.113.9' })).text, '<p>login page</p>');
  // A made-up cookie is no session.
  assert.equal((await call('GET', '/api/bot', { from: '203.0.113.9', cookie: 'gs_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })).status, 401);
});

test('a forwarded request cannot pass itself off as local', async (t) => {
  const { auth } = await site(t);
  const req = (headers) => ({ headers, socket: { remoteAddress: '127.0.0.1' } });
  assert.equal(auth.isLocal(req({ host: 'localhost:3000' })), true);
  // A tunnel connects from this computer too; its headers and host give it away.
  assert.equal(auth.isLocal(req({ host: 'localhost:3000', 'cf-connecting-ip': '203.0.113.9' })), false);
  assert.equal(auth.isLocal(req({ host: 'localhost:3000', 'x-forwarded-for': '203.0.113.9' })), false);
  assert.equal(auth.isLocal(req({ host: 'abc.trycloudflare.com' })), false);
  assert.equal(auth.isLocal({ headers: { host: 'localhost:3000' }, socket: { remoteAddress: '192.168.1.20' } }), false);
});

test('the owner chooses a password with a one-time code, then signs in with it', async (t) => {
  const { auth, call } = await site(t);
  const from = '203.0.113.9';
  assert.deepEqual((await call('GET', '/api/auth', { from })).json, { local: false, signedIn: false, hasPassword: false });
  assert.equal((await call('POST', '/api/login', { from, body: { password: 'anything' } })).json.error, 'no_password');

  const code = auth.newSetupCode();
  assert.equal((await call('POST', '/api/setup', { from, body: { code: 'wrong', password: 'a-long-password' } })).json.error, 'bad_code');
  assert.equal((await call('POST', '/api/setup', { from, body: { code, password: 'short' } })).json.error, 'weak_password');
  const done = await call('POST', '/api/setup', { from, body: { code, password: 'a-long-password' } });
  assert.equal(done.status, 200);
  assert.match(done.rawCookie, /HttpOnly/);
  assert.match(done.rawCookie, /Secure/);
  assert.match(done.rawCookie, /SameSite=Lax/);
  assert.equal((await call('GET', '/api/bot', { from, cookie: done.cookie })).status, 200);
  // The code is spent.
  assert.equal((await call('POST', '/api/setup', { from, body: { code, password: 'another-password' } })).json.error, 'bad_code');

  assert.equal((await call('POST', '/api/login', { from, body: { password: 'not-the-password' } })).json.error, 'wrong_password');
  const again = await call('POST', '/api/login', { from: '198.51.100.7', body: { password: 'a-long-password' } });
  assert.equal(again.status, 200);
  assert.equal((await call('GET', '/', { from: '198.51.100.7', cookie: again.cookie })).text, 'the site');
  // Nothing readable is stored.
  assert.ok(!fs.readFileSync(auth.file, 'utf8').includes('a-long-password'));
});

test('signed in from outside: the bot and the Exness keys can be changed, price source and Telegram cannot', async (t) => {
  const { auth, call } = await site(t);
  const from = '203.0.113.9';
  const { cookie } = await call('POST', '/api/setup', { from, body: { code: auth.newSetupCode(), password: 'a-long-password' } });
  assert.equal((await call('POST', '/api/bot/stop', { from, cookie, body: {} })).json.stopped, true);
  for (const url of ['/api/exness', '/api/bot/account']) {
    const keys = await call('POST', url, { from, cookie, body: {} });
    assert.notEqual(keys.json?.error, 'local_only', url);
  }
  for (const url of ['/api/source', '/api/telegram']) {
    const r = await call('POST', url, { from, cookie, body: {} });
    assert.equal(r.status, 403, url);
    assert.equal(r.json.error, 'local_only');
  }
  // Still nothing without signing in.
  assert.equal((await call('POST', '/api/exness', { from, body: {} })).status, 401);
});

test('five wrong passwords lock that address out for ten minutes; sessions and codes expire', async (t) => {
  const { auth, call, world } = await site(t);
  const from = '203.0.113.9';
  const { cookie } = await call('POST', '/api/setup', { from: '198.51.100.7', body: { code: auth.newSetupCode(), password: 'a-long-password' } });
  for (let k = 0; k < 5; k++) assert.equal((await call('POST', '/api/login', { from, body: { password: `guess-${k}` } })).status, 401);
  assert.equal((await call('POST', '/api/login', { from, body: { password: 'a-long-password' } })).status, 429);
  assert.equal((await call('POST', '/api/login', { from: '198.51.100.7', body: { password: 'a-long-password' } })).status, 200); // others are not locked
  world.now += 11 * 60000;
  assert.equal((await call('POST', '/api/login', { from, body: { password: 'a-long-password' } })).status, 200);

  const code = auth.newSetupCode();
  world.now += 61 * 60000;
  assert.equal((await call('POST', '/api/setup', { from: '192.0.2.1', body: { code, password: 'another-password' } })).json.error, 'bad_code');
  world.now += 8 * 86400000;
  assert.equal((await call('GET', '/api/bot', { from: '198.51.100.7', cookie })).status, 401);
});

test('logging out ends the session', async (t) => {
  const { auth, call } = await site(t);
  const from = '203.0.113.9';
  const { cookie } = await call('POST', '/api/setup', { from, body: { code: auth.newSetupCode(), password: 'a-long-password' } });
  assert.equal((await call('POST', '/api/logout', { from, cookie, body: {} })).status, 200);
  assert.equal((await call('GET', '/api/bot', { from, cookie })).status, 401);
});
