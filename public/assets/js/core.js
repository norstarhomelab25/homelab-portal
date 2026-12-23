// Shared helpers for every page: DOM, API, routing, icons, busy states, dialogs, code inputs.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const app = () => document.getElementById('app');
export const initials = (n) => String(n).trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
export const firstName = (n) => String(n).trim().split(/\s+/)[0];
export const ROLE = { owner: 'Owner', admin: 'Administrator', user: 'User' };
export const OTP_DELAY = 650;

// ---------- API ----------
export class ApiError extends Error {
  constructor(status, body) { super(body?.message || `Request failed (${status})`); this.status = status; this.code = body?.error; this.body = body || {}; }
}
export async function api(method, path, body, { headers = {} } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { 'x-requested-with': 'portal', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// ---------- routing (real paths, no page reloads) ----------
let cleanups = [];
const routes = {};
export const on = (t, type, fn, opt) => { t.addEventListener(type, fn, opt); cleanups.push(() => t.removeEventListener(type, fn, opt)); };
export const every = (ms, fn) => { const id = setInterval(fn, ms); cleanups.push(() => clearInterval(id)); return id; };
export const later = (ms, fn) => { const id = setTimeout(fn, ms); cleanups.push(() => clearTimeout(id)); return id; };
/** Runs when this page is left (another route is shown). */
export const onLeave = (fn) => { cleanups.push(fn); };
export function registerRoutes(map) { Object.assign(routes, map); }
export function currentRoute() { return location.pathname.replace(/\/+$/, '') || '/'; }
export function go(path, { replace = false } = {}) {
  if (path !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', path);
  render();
}
export function render() {
  cleanups.forEach((f) => f()); cleanups = [];
  $$('.overlay').forEach((o) => o.remove());
  document.body.className = 'sk';
  applyMotion();
  window.scrollTo(0, 0);
  const view = routes[currentRoute()] || routes['*'];
  view(new URLSearchParams(location.search));
}
window.addEventListener('popstate', render);
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href^="/"]');
  if (!a || a.target || a.hasAttribute('download') || a.dataset.reload !== undefined || a.getAttribute('href').startsWith('/api/') || a.getAttribute('href').startsWith('/oidc')) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

// ---------- preferences that apply everywhere ----------
let motionPref = false;
export function setMotionPref(v) { motionPref = !!v; applyMotion(); }
function applyMotion() { document.body.classList.toggle('reduce-motion', motionPref); }

// ---------- icons (original line art) ----------
const I = {
  cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.4 9.7 4.4 4.4 0 0 0 7 18.5z"/>',
  photo: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="9.8" r="1.8"/><path d="m4 18 5.5-5.5 4 4L16 14l4 4"/>',
  play: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.2v5.6l4.6-2.8z"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h2"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M7.5 14h1M11.5 14h1M15.5 14h1M7.5 17h1M11.5 17h1"/>',
  contact: '<rect x="4" y="3" width="16" height="18" rx="2.5"/><circle cx="12" cy="10" r="3"/><path d="M7.5 17.5a5 5 0 0 1 9 0"/>',
  tasks: '<path d="m4 6 1.8 1.8L9 4.5M4 12l1.8 1.8L9 10.5M4 18l1.8 1.8L9 16.5M12 6h8M12 12h8M12 18h8"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.7-8.7M16.2 6.8l2.4 2.4M13.6 9.4l2 2"/>',
  chat: '<path d="M20 12a7.5 7.5 0 0 1-11 6.63L4 20l1.4-4.2A7.5 7.5 0 1 1 20 12z"/><path d="M12 8.4l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"/>',
  message: '<path d="M20 12a7.5 7.5 0 0 1-11 6.63L4 20l1.4-4.2A7.5 7.5 0 1 1 20 12z"/><path d="M8.5 10.5h7M8.5 13.5h4.5"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m7 9.5 3 2.5-3 2.5M12.5 15H17"/>',
  app: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  chevL: '<path d="m14.5 6-6 6 6 6"/>', chevR: '<path d="m9.5 6 6 6-6 6"/>', chevD: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  alert: '<path d="M12 3.5 21.5 20h-19z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.3"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.1 7.5 9.5 4.3-1.4 7.5-4.9 7.5-9.5V6z"/>',
  shieldX: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.1 7.5 9.5 4.3-1.4 7.5-4.9 7.5-9.5V6z"/><path d="m9.5 9.5 5 5M14.5 9.5l-5 5"/>',
  shieldOk: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.1 7.5 9.5 4.3-1.4 7.5-4.9 7.5-9.5V6z"/><path d="m8.8 12.2 2.3 2.3 4.2-4.6"/>',
  passkey: '<path d="M8.5 20.5c.8-1.6 1.2-3.4 1.2-5.3V12a2.3 2.3 0 0 1 4.6 0v1.5"/><path d="M5.8 18c.5-1.4.7-2.9.7-4.4V12a5.5 5.5 0 0 1 11 0v1.8c0 1.8-.2 3.6-.7 5.3"/><path d="M12 12v3.4c0 2.1-.5 4.1-1.4 5.9M14.3 16.8c-.1 1.4-.4 2.8-.9 4M4.6 8.6A8.5 8.5 0 0 1 19.5 8"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  spark: '<path d="M11 3l1.8 5.2L18 10l-5.2 1.8L11 17l-1.8-5.2L4 10l5.2-1.8z"/><path d="M18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  out: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M14 16l4-4-4-4M18 12H9"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2H4.4z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  megaphone: '<path d="M4 10v4a1 1 0 0 0 1 1h2l5 4V5L7 9H5a1 1 0 0 0-1 1z"/><path d="M15.5 9a3.5 3.5 0 0 1 0 6M18 6.5a7 7 0 0 1 0 11"/>',
  home: '<path d="M4 11 12 4l8 7v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5z"/><path d="M9.5 21v-6h5v6"/>',
};

const EMBLEM = `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" aria-hidden="true"><path d="M24 2.5 45.5 24 24 45.5 2.5 24Z" stroke-width="1.6"/><path d="M24 9.5 38.5 24 24 38.5 9.5 24Z" stroke-width="1" opacity=".55"/><path d="M2.5 24h7M38.5 24h7M24 2.5v7M24 38.5v7" stroke-width="1.2" opacity=".8"/><circle cx="24" cy="24" r="6" stroke-width="1.6"/><circle cx="24" cy="24" r="2.3" fill="#ff9d42" stroke="none"/></svg>`;
export const svg = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || I.app}</svg>`;
export { EMBLEM };

// ---------- building blocks ----------
export const alertBox = (kind, msg) => `<div class="alert ${kind}" role="${kind === 'warn' ? 'alert' : 'status'}">${svg(kind === 'warn' ? 'alert' : 'info')}<span>${esc(msg)}</span></div>`;
export const authShell = (inner, foot = '', siteName = document.title) => `<div class="auth"><div class="auth-col"><div class="auth-brand">${EMBLEM}<div class="word">${esc(siteName)}</div></div>${inner}<div class="auth-foot">${foot}</div></div></div>`;

export function setCard(card, html, animate = true) {
  card.classList.remove('entering');
  card.innerHTML = html;
  if (animate) { void card.offsetWidth; card.classList.add('entering'); }
}
export function scrollHint(el) {
  if (!el) return;
  const upd = () => el.classList.toggle('more', el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  el.addEventListener('scroll', upd, { passive: true }); requestAnimationFrame(upd);
}
/** Forms never really submit: buttons and Enter call the handler, which talks to the API. */
export function bindSubmit(form, handler) {
  let running = false;
  const run = async (e) => {
    if (e) e.preventDefault();
    if (running) return;
    running = true;
    try { await handler(); } finally { running = false; }
  };
  form.addEventListener('submit', run);
  $$('button[type="submit"], button:not([type])', form).forEach((b) => b.addEventListener('click', run));
  form.addEventListener('keydown', (e) => {
    const t = e.target;
    if (e.key === 'Enter' && t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(t.type)) run(e);
  });
}
/** Shows a spinner + label on a button for at least `ms`, while `work` runs. Restores the button if still on screen. */
export async function busy(btn, label, ms = 600, work = null) {
  const original = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); btn.innerHTML = `<span class="spin" aria-hidden="true"></span><span>${esc(label)}</span>`; }
  const t = Date.now();
  try { return work ? await work() : undefined; }
  finally {
    const left = ms - (Date.now() - t);
    if (left > 0) await sleep(left);
    if (btn && document.body.contains(btn)) { btn.disabled = false; btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); btn.innerHTML = original; }
  }
}
export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}
/** In-page dialog. Plain style in the admin pages, themed elsewhere. */
export function ask({ title = '', msg = '', msgHTML = '', ok = 'OK', cancel = 'Cancel', input = null, options = null, danger = false } = {}) {
  return new Promise((res) => {
    const adm = document.body.classList.contains('adm');
    const ov = document.createElement('div');
    ov.className = 'overlay ask' + (adm ? ' adm-ov' : '');
    const body = msgHTML || esc(msg);
    let inputHTML = '';
    if (options) inputHTML = `<select id="askin" ${adm ? '' : 'class="input"'}>${options.map((o) => `<option value="${esc(o.value)}" ${o.value === input ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    else if (input !== null) inputHTML = adm ? `<input id="askin" size="16" value="${esc(input)}">` : `<input class="input" id="askin" value="${esc(input)}">`;
    ov.innerHTML = adm
      ? `<div class="adm-dialog" role="dialog" aria-modal="true" aria-label="${esc(title || 'Confirm')}"><div class="t">${esc(title || 'Confirm')}</div><div class="b"><p>${body}</p>${inputHTML}</div><div class="btns"><button type="button" id="askok" class="${danger ? 'danger' : ''}">${esc(ok)}</button>${cancel ? `<button type="button" id="askno">${esc(cancel)}</button>` : ''}</div></div>`
      : `<div class="card frame askcard" role="dialog" aria-modal="true">${title ? `<h2>${esc(title)}</h2>` : ''}<p class="muted">${body}</p>${inputHTML}<div class="ask-row">${cancel ? `<button class="btn ghost" id="askno" type="button">${esc(cancel)}</button>` : ''}<button class="btn ${danger ? 'warnbtn' : 'primary'}" id="askok" type="button">${esc(ok)}</button></div></div>`;
    document.body.appendChild(ov);
    const inp = $('#askin', ov);
    const hasValue = options || input !== null;
    const yes = () => (hasValue ? inp.value : true);
    const no = () => (hasValue ? null : false);
    const finish = (v) => { ov.remove(); document.removeEventListener('keydown', key, true); res(v); };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(no()); }
      else if (e.key === 'Enter' && !(document.activeElement && document.activeElement.id === 'askno')) { e.preventDefault(); e.stopPropagation(); finish(yes()); }
    };
    document.addEventListener('keydown', key, true);
    $('#askok', ov).onclick = () => finish(yes());
    const nb = $('#askno', ov); if (nb) nb.onclick = () => finish(no());
    if (inp) { inp.focus(); if (inp.select) inp.select(); } else $('#askok', ov).focus();
  });
}
export function overlay(html, fromEl, onClose) {
  const ov = document.createElement('div');
  ov.className = 'overlay'; ov.innerHTML = html;
  document.body.appendChild(ov);
  const keyFn = (e) => { if (e.key === 'Escape') close(); };
  const close = () => { ov.remove(); document.removeEventListener('keydown', keyFn); onClose?.(); if (fromEl && document.body.contains(fromEl)) fromEl.focus(); };
  document.addEventListener('keydown', keyFn);
  cleanups.push(() => document.removeEventListener('keydown', keyFn));
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  return { ov, close };
}

// ---------- passkeys ----------
// The phone apps show the portal in a built-in web view, which can't reach the phone's passkeys, so the
// apps keep to the password and code.
const IN_PORTAL_APP = /HomelabPortalApp\//.test(navigator.userAgent);
export const passkeysWork = () => !IN_PORTAL_APP && window.isSecureContext && !!window.PublicKeyCredential && !!navigator.credentials;
/** A device that can unlock passkeys itself (Face ID, Touch ID, Windows Hello, an Android screen lock). */
export async function hasPasskeyUnlock() {
  try { return passkeysWork() && !!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}
/** Offers saved passkeys in the username box's autofill list. */
export async function canAutofillPasskeys() {
  try { return passkeysWork() && !!(await PublicKeyCredential.isConditionalMediationAvailable?.()); } catch { return false; }
}
const toBuf = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
const toB64u = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const credList = (list) => (list || []).map((c) => ({ ...c, id: toBuf(c.id) }));
const common = (c) => ({ id: c.id, rawId: toB64u(c.rawId), type: c.type, authenticatorAttachment: c.authenticatorAttachment || undefined, clientExtensionResults: c.getClientExtensionResults?.() || {} });
/** Makes a passkey from the server's options (navigator.credentials.create), in the JSON form the server reads. */
export async function passkeyCreate(o) {
  const c = await navigator.credentials.create({ publicKey: { ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) }, excludeCredentials: credList(o.excludeCredentials) } });
  const r = c.response;
  return { ...common(c), response: { clientDataJSON: toB64u(r.clientDataJSON), attestationObject: toB64u(r.attestationObject), transports: r.getTransports?.() || [] } };
}
/** Uses a passkey (navigator.credentials.get). mediation 'conditional' waits for a pick from the autofill list. */
export async function passkeyGet(o, { mediation, signal } = {}) {
  const c = await navigator.credentials.get({ publicKey: { ...o, challenge: toBuf(o.challenge), allowCredentials: credList(o.allowCredentials) }, ...(mediation ? { mediation } : {}), ...(signal ? { signal } : {}) });
  const r = c.response;
  return { ...common(c), response: { clientDataJSON: toB64u(r.clientDataJSON), authenticatorData: toB64u(r.authenticatorData), signature: toB64u(r.signature), userHandle: r.userHandle ? toB64u(r.userHandle) : undefined } };
}
/** What to say when a passkey step didn't finish. '' means nothing: the person closed the prompt, or it timed out. */
export function passkeyProblem(e) {
  if (e instanceof ApiError) return e.message;
  switch (e?.name) {
    case 'NotAllowedError': case 'AbortError': return '';
    case 'InvalidStateError': return 'This device or password manager already has a passkey for your account.';
    case 'SecurityError': return 'Passkeys only work at this portal’s own https:// address. Open it from there and try again.';
    case 'NotSupportedError': return 'This browser can’t use passkeys. Try an up-to-date Safari, Chrome, Edge or Firefox.';
    default: return 'The passkey didn’t work. Try again.';
  }
}
// Tell the password manager about passkeys the portal no longer accepts, so it stops offering them.
// Newer browsers only; elsewhere these do nothing.
export function passkeyForget(rpId, credentialId) {
  if (!rpId || !credentialId) return;
  Promise.resolve().then(() => window.PublicKeyCredential?.signalUnknownCredential?.({ rpId, credentialId })).catch(() => {});
}
export function passkeysAccepted({ rpId, userHandle, credentialIds }) {
  if (!rpId || !userHandle || !Array.isArray(credentialIds)) return;
  Promise.resolve().then(() => window.PublicKeyCredential?.signalAllAcceptedCredentials?.({ rpId, userId: userHandle, allAcceptedCredentialIds: credentialIds })).catch(() => {});
}

// ---------- 6-digit code input: one real input drawn as six boxes ----------
export const otpHTML = () => `<div class="otp"><input class="otp-in" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" spellcheck="false" aria-label="6-digit code"><div class="otp-boxes" aria-hidden="true">${'<span></span>'.repeat(6)}</div></div>`;
export function bindOtp(root, done) {
  const inp = $('.otp-in', root), boxes = $$('.otp-boxes span', root);
  const paint = () => { const v = inp.value; boxes.forEach((b, i) => { b.textContent = v[i] || ''; b.classList.toggle('filled', !!v[i]); b.classList.toggle('cur', i === Math.min(v.length, 5)); }); };
  const toEnd = () => { const n = inp.value.length; try { inp.setSelectionRange(n, n); } catch { /* ignore */ } };
  let checking = false;
  const fire = async () => {
    if (checking || inp.value.length !== 6) return;
    checking = true;
    const code = inp.value;
    root.classList.add('checking'); inp.readOnly = true;
    const note = document.createElement('div');
    note.className = 'otp-status'; note.setAttribute('role', 'status');
    note.innerHTML = '<span class="spin" aria-hidden="true"></span>Checking code…';
    root.after(note);
    const t = Date.now();
    try { await done(code); } finally {
      const left = OTP_DELAY - (Date.now() - t);
      if (left > 0) await sleep(left);
      if (document.body.contains(root)) { root.classList.remove('checking'); inp.readOnly = false; note.remove(); }
      checking = false;
    }
  };
  inp.addEventListener('input', () => {
    const d = inp.value.replace(/\D/g, '').slice(0, 6);
    if (d !== inp.value) inp.value = d;
    root.classList.remove('bad'); paint(); fire();
  });
  inp.addEventListener('focus', () => { root.classList.add('focus'); setTimeout(toEnd, 0); });
  inp.addEventListener('blur', () => root.classList.remove('focus'));
  inp.addEventListener('click', toEnd);
  inp.addEventListener('keydown', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.preventDefault(); });
  paint();
  return {
    focus: () => { try { inp.focus(); } catch { /* ignore */ } },
    bad: () => { root.classList.remove('bad'); void root.offsetWidth; root.classList.add('bad'); inp.value = ''; paint(); inp.focus(); },
  };
}
