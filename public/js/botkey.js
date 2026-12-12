// Settings page, AI Bot column: the AI Bot's own Exness key (its orders and its
// prices). Without one the bot uses the Chart & Signal key for both.

let ctx = null;
const st = { data: null, form: {}, msg: null, busy: false, editing: false };
const $ = (id) => document.getElementById(id);

export function initBotKey(context) {
  ctx = context;
}

export async function enterBotKey() {
  try {
    st.data = await ctx.api('/api/bot/account');
  } catch { /* shown as not connected */ }
  renderBotKey();
}

export function botKeyInput(id, value) {
  if (!id.startsWith('bk-')) return;
  st.form[id.slice(3)] = value;
  st.msg = null;
}

async function send(method) {
  const t = ctx.t();
  const K = t.botKey;
  st.busy = true;
  st.msg = null;
  renderBotKey();
  try {
    const body = method === 'POST' ? JSON.stringify({ apiKey: st.form.apiKey ?? '', privateKey: st.form.privateKey ?? '', account: st.form.account ?? '' }) : undefined;
    const r = await ctx.api('/api/bot/account', { method, headers: { 'content-type': 'application/json' }, body });
    st.data = r.account;
    st.form = {};
    st.editing = false;
    st.msg = { ok: true, text: method === 'POST' ? K.saved : K.removed };
  } catch (err) {
    st.msg = { ok: false, text: K.err[err.code] || t.auto?.err?.[err.code] || err.message || K.err.other };
  }
  st.busy = false;
  renderBotKey();
}

export function botKeyClick(el) {
  if (el.id === 'bk-save') send('POST');
  else if (el.id === 'bk-remove') send('DELETE');
  else if (el.id === 'bk-edit' || el.id === 'bk-edit-cancel') {
    st.editing = el.id === 'bk-edit';
    st.form = {};
    st.msg = null;
    renderBotKey();
  } else return false;
  return true;
}

export function renderBotKey() {
  if (!ctx || !$('set-botkey')) return;
  const t = ctx.t();
  const K = t.botKey;
  const esc = ctx.esc;
  const d = st.data ?? {};
  const own = Boolean(d.own);
  const busy = st.busy ? 'disabled' : '';
  // Browsers fill saved passwords into every form with a password box: these are keys, not logins.
  const field = (id, label, ph, type = 'text') => `<div class="field"><label for="bk-${id}">${esc(label)}</label><input id="bk-${id}" name="aibot-${id}" type="${type}" autocomplete="${type === 'password' ? 'new-password' : 'off'}" data-lpignore="true" data-1p-ignore spellcheck="false" placeholder="${esc(ph)}" value="${esc(st.form[id] ?? '')}"></div>`;
  const status = own ? (d.ready ? ['up', K.connected] : ['gold', K.connecting]) : ['', K.notSet];
  // Keys are set in the web admin only (2026-12-04): status here.
  $('set-botkey').innerHTML = `
    <div class="card-head"><h2>${esc(K.title)}</h2><span class="pill ${status[0]}"><i></i>${esc(status[1])}</span></div>
    ${own ? `<div class="at-acct"><span>${esc(K.summary(d.account, d.keyHint))}</span></div>` : `<p class="hint">${esc(K.fallback)}</p>`}
    <p class="hint">${esc(t.keysInAdmin)}</p>`;
  return; // the old key form below is kept for reference only
  const editing = !own || st.editing;
  $('set-botkey').innerHTML = `
    <div class="card-head"><h2>${esc(K.title)}</h2><span class="pill ${status[0]}"><i></i>${esc(status[1])}</span></div>
    <div class="at-uses">${K.uses.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
    ${own
    ? `<div class="at-acct"><span>${esc(K.summary(d.account, d.keyHint))}</span><span class="pill ${d.prices === 'own' ? 'up' : 'gold'}">${esc(d.prices === 'own' ? K.pricesOwn : K.pricesLoading)}</span></div>`
    : `<p class="hint">${esc(K.fallback)}</p>`}
    ${editing ? `
    <div class="field-grid">${field('apiKey', 'API key', own ? K.savedPh(d.keyHint) : 'exnsk-…')}${field('account', t.exAccount, own ? d.account : t.exAccountPh)}</div>
    ${field('privateKey', 'Private key', K.privatePh, 'password')}
    <span class="hint">${esc(K.busyNote)}</span>
    ${st.msg ? `<p class="msg ${st.msg.ok ? 'ok' : 'err'}" role="status">${esc(st.msg.text)}</p>` : ''}
    <div class="actions"><button type="button" class="btn solid" id="bk-save" ${busy}>${esc(K.save)}</button>${own ? `<button type="button" class="btn plain" id="bk-edit-cancel" ${busy}>${esc(t.keyCancel)}</button><button type="button" class="btn danger" id="bk-remove" ${busy}>${esc(t.remove)}</button>` : ''}</div>` : `
    ${st.msg ? `<p class="msg ${st.msg.ok ? 'ok' : 'err'}" role="status">${esc(st.msg.text)}</p>` : ''}
    <div class="actions"><button type="button" class="btn plain" id="bk-edit" ${busy}>${esc(t.keyChange)}</button><button type="button" class="btn danger" id="bk-remove" ${busy}>${esc(t.remove)}</button></div>`}
    <p class="at-safe">✓ ${esc(K.demoOnly)}</p>`;
}
