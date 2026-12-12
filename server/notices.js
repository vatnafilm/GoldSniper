// Notifications on the member's Home page (approved mockup #5, 2026-12-08): the bell in the top bar
// and the "ដំណឹងថ្មី" card. Nothing goes to Telegram or email.
//
// Ten kinds: approve, badphoto, expiring (3 days and 1 day), referral, open, close, dayloss and
// botstop (the member's own bot), signal (a new gold chart signal), news (a red USD release in
// 30 minutes) and admin (a message the owner writes in the web admin).
//
// Stored in data/notices.json, kept 30 days. An item has uid (one member) or to (a list of members,
// an admin message) or neither (everyone active: signals and news). seen = members who read it.
// The words are made on the page from type + d, so both languages work.

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const KEEP = 30 * 86400000;
const MAX = 4000; // items kept at most
const SHOW = 20; // items the bell sends (more on "older")
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f<>]/g, '').trim().slice(0, n);

export class Notices {
  constructor({ members, dir = config.dataDir, clock = Date.now } = {}) {
    this.members = members;
    this.file = path.join(dir, 'notices.json');
    this.clock = clock;
    this.s = { items: [], seq: 1, sent: {} };
    try {
      this.s = { ...this.s, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch { /* first run */ }
    this.timer = null;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const old = this.clock() - KEEP;
    this.s.items = this.s.items.filter((n) => n.t >= old).slice(-MAX);
    for (const [k, t] of Object.entries(this.s.sent)) if (t < old - KEEP) delete this.s.sent[k];
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  // Adds one. key: once only (a second call with the same key does nothing).
  add(type, d = {}, { uid = null, to = null, key = null, t = this.clock() } = {}) {
    if (key) {
      if (this.s.sent[key]) return null;
      this.s.sent[key] = t;
    }
    const n = { id: String(this.s.seq++), t, type, d, seen: [] };
    if (uid) n.uid = uid;
    if (to) n.to = to;
    this.s.items.push(n);
    this.save();
    return n;
  }

  // Who may see it.
  forUser(n, u) {
    if (n.uid) return n.uid === u.id;
    if (n.to) return n.to.includes(u.id);
    return this.members.active(u) && n.t >= (u.approved ?? u.created ?? 0);
  }

  // The bell: the newest items and how many are not read.
  view(u, limit = SHOW) {
    const mine = this.s.items.filter((n) => this.forUser(n, u));
    const unread = mine.filter((n) => !n.seen.includes(u.id));
    const show = mine.slice(-Math.min(Math.max(1, Number(limit) || SHOW), 200)).reverse();
    // Important admin messages stay on Home until read.
    const pinned = unread.filter((n) => n.type === 'admin' && n.d.imp).map((n) => n.id);
    return {
      unread: unread.length,
      more: mine.length > show.length,
      pinned,
      items: show.map((n) => ({ id: n.id, t: n.t, type: n.type, d: n.d, read: n.seen.includes(u.id) })),
    };
  }

  read(u, ids) {
    const all = ids === 'all';
    const set = new Set(Array.isArray(ids) ? ids.map(String).slice(0, 500) : []);
    let changed = false;
    for (const n of this.s.items) {
      if ((all || set.has(n.id)) && !n.seen.includes(u.id) && this.forUser(n, u)) {
        n.seen.push(u.id);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  // ---- what makes them (the routes and timers in index.js call these)

  // The owner's buttons on the Users page.
  onMemberAction(u, action) {
    if (action === 'approve' || action === 'extend') this.add('approve', { expires: u.expires }, { uid: u.id });
    else if (action === 'badphoto') this.add('badphoto', {}, { uid: u.id });
    else if (action === 'referral') this.add('referral', {}, { uid: u.id, key: `ref:${u.id}` });
  }

  // A new gold signal on the chart.
  onSignal(event) {
    const x = event?.trade;
    if (event?.type !== 'new' || !x) return;
    this.add('signal', { side: x.side, interval: x.interval, entry: x.entry, sl: x.sl, tp1: x.tp1 }, { key: `sig:${x.id ?? `${x.interval}:${x.time}`}` });
  }

  // Every minute: plans ending soon and red USD news in 30 minutes.
  tick(newsEvents = []) {
    const now = this.clock();
    for (const u of this.members.s.users) {
      if (!this.members.active(u) || !u.expires) continue;
      const left = u.expires - now;
      if (left <= 86400000) this.add('expiring', { days: 1, expires: u.expires }, { uid: u.id, key: `exp1:${u.id}:${u.expires}` });
      else if (left <= 3 * 86400000) this.add('expiring', { days: 3, expires: u.expires }, { uid: u.id, key: `exp3:${u.id}:${u.expires}` });
    }
    for (const e of newsEvents) {
      const wait = e.t - now;
      if (wait > 0 && wait <= 30 * 60000) this.add('news', { title: clean(e.title, 120), at: e.t }, { key: `news:${e.t}:${e.title}` });
    }
  }

  // ---- the web admin's "សារទៅសមាជិក" page

  adminView() {
    const users = this.members.s.users;
    return {
      counts: { active: users.filter((u) => this.members.active(u)).length, all: users.filter((u) => u.status !== 'rejected').length },
      sent: this.s.items.filter((n) => n.type === 'admin').reverse().map((n) => ({ id: n.id, t: n.t, text: n.d.text, imp: Boolean(n.d.imp), to: n.to.length, read: n.seen.length, who: n.d.who })),
    };
  }

  adminSend(b = {}) {
    const text = clean(b.text, 500);
    if (!text) return { error: 'no_text' };
    const who = b.to === 'all' ? 'all' : 'active';
    const to = this.members.s.users.filter((u) => (who === 'all' ? u.status !== 'rejected' : this.members.active(u))).map((u) => u.id);
    if (!to.length) return { error: 'no_members' };
    this.add('admin', { text, imp: Boolean(b.imp), who }, { to });
    return { ok: true };
  }

  adminDelete(id) {
    const i = this.s.items.findIndex((n) => n.id === String(id) && n.type === 'admin');
    if (i < 0) return { error: 'not_found' };
    this.s.items.splice(i, 1);
    this.save();
    return { ok: true };
  }
}
