// Paying members (2026-12-04): each signs up with an email and a password, pays, and the owner approves
// them in the web admin before they can use the site. The owner keeps the old password login.
//
// Stored in data/members.json: profile, a salted scrypt hash of the password, status and expiry.
// Status: pending (signed up, waiting for payment/approval), active, rejected, blocked.
// Payment (2026-12-04): one monthly plan, paid by bank QR; the member uploads a screenshot of the
// transfer and the owner approves it in the web admin. Images live in data/receipts/.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/;
const MAX_PENDING = 500; // sign-ups waiting at once (stops a flood)
const PAY = { price: 29, days: 30, account: '', exness: '', autoOff: true, qr: null }; // qr: file name in data/
const IMG = { jpg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47], webp: [0x52, 0x49, 0x46, 0x46] };
// The kind of image from its first bytes (never from what the browser claims), or null.
export function imageKind(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  for (const [k, sig] of Object.entries(IMG)) if (sig.every((b, i) => buf[i] === b) && (k !== 'webp' || buf.toString('latin1', 8, 12) === 'WEBP')) return k;
  return null;
}
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

export class Members {
  constructor({ dir = config.dataDir, clock = Date.now } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'members.json');
    this.clock = clock;
    this.s = { users: [], pay: { ...PAY }, seq: 1000 };
    try {
      this.s = { ...this.s, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch { /* first run */ }
    this.s.pay = { ...PAY, ...this.s.pay };
  }

  save() {
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s, null, 2), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  hash(password, salt = crypto.randomBytes(16).toString('hex')) {
    return { salt, hash: crypto.scryptSync(password, salt, 32).toString('hex') };
  }

  get(id) {
    return this.s.users.find((u) => u.id === id) ?? null;
  }

  byEmail(email) {
    const e = String(email ?? '').trim().toLowerCase();
    return this.s.users.find((u) => u.email === e) ?? null;
  }

  // Active and not past its end date.
  active(u) {
    return Boolean(u && u.status === 'active' && (!u.expires || u.expires > this.clock()));
  }

  // A new sign-up. Returns { user } or { error }.
  register(b = {}) {
    const email = clean(b.email, 200).toLowerCase();
    const name = clean(b.name, 80);
    const phone = clean(b.phone, 60);
    const exnessId = clean(b.exnessId, 20);
    const password = typeof b.password === 'string' ? b.password : '';
    if (!name) return { error: 'no_name' };
    if (!EMAIL_RE.test(email)) return { error: 'bad_email' };
    if (password.length < 8 || password.length > 200) return { error: 'weak_password' };
    if (exnessId && !/^\d{3,20}$/.test(exnessId)) return { error: 'bad_exness' };
    if (this.byEmail(email)) return { error: 'email_taken' };
    if (this.s.users.filter((u) => u.status === 'pending').length >= MAX_PENDING) return { error: 'too_many' };
    const user = {
      id: crypto.randomBytes(8).toString('hex'),
      email, name, phone, exnessId,
      pw: this.hash(password),
      status: 'pending',
      created: this.clock(),
      expires: null,
    };
    this.s.users.push(user);
    this.save();
    return { user };
  }

  // The member with this email and password, or null.
  login(email, password) {
    const u = this.byEmail(email);
    if (!u || typeof password !== 'string') {
      this.hash('x'.repeat(8)); // same work either way
      return null;
    }
    const h = this.hash(password, u.pw.salt).hash;
    return h.length === u.pw.hash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(u.pw.hash)) ? u : null;
  }

  // ---- payment
  // The member's payment code (GS-1001…), written in the transfer remark so the owner can match it.
  code(u) {
    if (!u.no) {
      u.no = ++this.s.seq;
      this.save();
    }
    return `GS-${u.no}`;
  }

  lastReceipt(u) {
    return u?.receipts?.at(-1) ?? null;
  }

  receiptPath(r) {
    return r ? path.join(this.dir, 'receipts', r.file) : null;
  }

  // A transfer screenshot from the member. Returns { receipt } or { error }.
  addReceipt(u, buf) {
    const kind = imageKind(buf);
    if (!kind) return { error: 'bad_image' };
    const now = this.clock();
    const recent = (u.receipts ?? []).filter((r) => now - r.t < 86400000).length;
    if (recent >= 10 || (u.receipts ?? []).length >= 60) return { error: 'too_many' };
    const r = { t: now, file: `${u.id}-${now}.${kind}`, amount: this.s.pay.price, days: this.s.pay.days, status: 'sent' };
    fs.mkdirSync(path.join(this.dir, 'receipts'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.receiptPath(r), buf, { mode: 0o600 });
    // A newer photo replaces one still waiting (a wrong picture), but both files are kept.
    const last = this.lastReceipt(u);
    if (last?.status === 'sent') last.status = 'replaced';
    (u.receipts ??= []).push(r);
    this.save();
    return { receipt: r };
  }

  // What the payment page shows. The QR is served separately.
  payInfo(u) {
    const p = this.s.pay;
    const r = this.lastReceipt(u);
    return { price: p.price, days: p.days, account: p.account, exness: p.exness, qr: Boolean(p.qr), code: u ? this.code(u) : null,
      receipt: r && r.status !== 'replaced' ? { t: r.t, status: r.status } : null };
  }

  qrPath() {
    return this.s.pay.qr ? path.join(this.dir, this.s.pay.qr) : null;
  }

  // ---- the web admin (owner only)
  payAdmin() {
    return { ...this.s.pay, qr: Boolean(this.s.pay.qr) };
  }

  setPay(b = {}) {
    const p = { ...this.s.pay };
    if (b.price !== undefined) {
      const v = Number(b.price);
      if (!(v > 0 && v <= 10000)) return { error: 'bad_price' };
      p.price = Math.round(v * 100) / 100;
    }
    if (b.days !== undefined) {
      const v = Math.round(Number(b.days));
      if (!(v >= 1 && v <= 3650)) return { error: 'bad_days' };
      p.days = v;
    }
    if (b.account !== undefined) p.account = clean(b.account, 80);
    if (b.exness !== undefined) {
      const v = clean(b.exness, 300);
      if (v && !/^https:\/\/[^\s"'<>]+$/.test(v)) return { error: 'bad_link' };
      p.exness = v;
    }
    if (b.autoOff !== undefined) p.autoOff = Boolean(b.autoOff);
    this.s.pay = p;
    this.save();
    return { pay: this.payAdmin() };
  }

  setQr(buf) {
    const kind = imageKind(buf);
    if (!kind) return { error: 'bad_image' };
    const file = `pay-qr.${kind}`;
    const old = this.s.pay.qr;
    fs.writeFileSync(path.join(this.dir, file), buf, { mode: 0o600 });
    if (old && old !== file) fs.rmSync(path.join(this.dir, old), { force: true });
    this.s.pay.qr = file;
    this.save();
    return { pay: this.payAdmin() };
  }

  // Money approved since `from` (ms).
  income(from) {
    let n = 0;
    for (const u of this.s.users) for (const r of u.receipts ?? []) if (r.status === 'approved' && (r.ok ?? r.t) >= from) n += r.amount ?? 0;
    return n;
  }

  // Every member for the Users page: profile and status, never the password hash.
  list() {
    return this.s.users.map((u) => {
      const r = this.lastReceipt(u);
      return { id: u.id, ...this.view(u), code: this.code(u), approved: u.approved ?? null, receipt: r ? { t: r.t, status: r.status, amount: r.amount } : null };
    }).sort((a, b) => b.created - a.created);
  }

  // approve / extend (days), reject, block, reopen. Returns { user } or { error }.
  // Days are added to what is left, so renewing early loses nothing.
  act(id, action, days) {
    const u = this.get(id);
    if (!u) return { error: 'not_found' };
    const now = this.clock();
    const d = Math.round(Number(days));
    if (action === 'approve' || action === 'extend') {
      if (!(d >= 1 && d <= 3650)) return { error: 'bad_days' };
      if (action === 'extend' && u.status !== 'active') return { error: 'not_active' };
      u.expires = Math.max(now, u.expires ?? 0) + d * 86400000;
      u.status = 'active';
      u.approved = u.approved ?? now;
      const r = this.lastReceipt(u);
      if (r?.status === 'sent') Object.assign(r, { status: 'approved', ok: now });
    } else if (action === 'reject' || action === 'block') {
      u.status = action === 'reject' ? 'rejected' : 'blocked';
      const r = this.lastReceipt(u);
      if (r?.status === 'sent') r.status = 'rejected';
    } else if (action === 'badphoto') {
      // A wrong or unclear photo: the member stays waiting and is asked for a new one.
      const r = this.lastReceipt(u);
      if (r?.status !== 'sent') return { error: 'no_receipt' };
      r.status = 'rejected';
    } else if (action === 'referral' || action === 'unreferral') {
      // The owner checked (by hand, in Exness Partner) that the member's Exness account is under the referral link.
      if (!u.exnessId) return { error: 'no_exness' };
      u.referral = action === 'referral' ? now : null;
    } else if (action === 'reopen') {
      if (u.status !== 'rejected' && u.status !== 'blocked') return { error: 'bad_action' };
      u.status = u.expires && u.expires > now ? 'active' : 'pending';
    } else {
      return { error: 'bad_action' };
    }
    this.save();
    return { user: u };
  }

  // What the member may see about themself.
  view(u) {
    if (!u) return null;
    return { email: u.email, name: u.name, phone: u.phone, exnessId: u.exnessId, status: this.active(u) ? 'active' : u.status === 'active' ? 'expired' : u.status, created: u.created, expires: u.expires, referral: Boolean(u.referral) };
  }

  // ---- the member's own Settings page (2026-12-08)
  // Profile, plan, payments and the Exness key's public facts (never the key itself).
  account(u) {
    const p = this.s.pay;
    const pays = (u.receipts ?? []).filter((r) => r.status !== 'replaced').slice(-12).reverse().map((r) => ({ t: r.t, ok: r.ok ?? null, amount: r.amount, days: r.days, status: r.status }));
    return { ...this.view(u), code: this.code(u), price: p.price, days: p.days, pays, key: this.keyPublic(u) };
  }

  // Name, phone, Exness account. A new Exness account must be checked again and drops the saved key.
  setProfile(u, b = {}) {
    const name = clean(b.name, 80);
    const phone = clean(b.phone, 60);
    const exnessId = clean(b.exnessId, 20);
    if (!name) return { error: 'no_name' };
    if (exnessId && !/^\d{3,20}$/.test(exnessId)) return { error: 'bad_exness' };
    const moved = exnessId !== (u.exnessId ?? '');
    Object.assign(u, { name, phone, exnessId });
    if (moved) {
      u.referral = null;
      delete u.key;
    }
    this.save();
    return { user: u, moved };
  }

  setPassword(u, current, next) {
    if (!this.login(u.email, current)) return { error: 'wrong_password' };
    if (typeof next !== 'string' || next.length < 8 || next.length > 200) return { error: 'weak_password' };
    u.pw = this.hash(next);
    this.save();
    return { user: u };
  }

  // Keys are kept encrypted (AES-256-GCM) with a secret of its own in data/, never in members.json.
  secret() {
    if (this._secret) return this._secret;
    const f = path.join(this.dir, 'member-keys.secret');
    try {
      this._secret = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
    } catch {
      this._secret = crypto.randomBytes(32);
      fs.writeFileSync(f, this._secret.toString('hex'), { mode: 0o600, flag: 'wx' });
    }
    if (this._secret.length !== 32) throw new Error('member-keys.secret is damaged');
    return this._secret;
  }

  seal(obj) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.secret(), iv);
    const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
  }

  open(text) {
    const [iv, tag, data] = String(text).split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', this.secret(), iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
  }

  // Save a key that was just tested. `info`: { isDemo, type, currency, cent, balance, equity }.
  setKey(u, { apiKey, privateKey }, info) {
    u.key = { enc: this.seal({ apiKey, privateKey }), hint: apiKey.slice(-4), account: u.exnessId, saved: this.clock(), ...this.keyInfo(info) };
    this.save();
  }

  keyInfo(i = {}) {
    return { isDemo: Boolean(i.isDemo), type: clean(i.type, 40), currency: clean(i.currency, 8), cent: Boolean(i.cent), balance: Number.isFinite(i.balance) ? i.balance : null, equity: Number.isFinite(i.equity) ? i.equity : null, checked: this.clock(), ok: true };
  }

  // After a later check: new balance, or the key stopped working.
  keyChecked(u, info, error) {
    if (!u.key) return;
    if (error) Object.assign(u.key, { ok: false, error: clean(error, 40), checked: this.clock() });
    else Object.assign(u.key, this.keyInfo(info), { error: undefined });
    this.save();
  }

  clearKey(u) {
    delete u.key;
    this.save();
  }

  // The key itself, for the server only (the member's own bot, later).
  keyCreds(u) {
    return u?.key ? { ...this.open(u.key.enc), account: u.key.account } : null;
  }

  keyPublic(u) {
    const k = u.key;
    if (!k) return null;
    return { hint: `…${k.hint}`, account: k.account, isDemo: k.isDemo, type: k.type, currency: k.currency, balance: k.balance, equity: k.equity, saved: k.saved, checked: k.checked, ok: k.ok !== false, error: k.error ?? null };
  }
}
