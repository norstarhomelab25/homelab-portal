// Admin console + News Sender. Deliberately plain: grey, Verdana, tables, default buttons.
import { $, $$, esc, api, ApiError, go, on, every, ask, bindSubmit, copyText, ROLE, app, passkeysWork, passkeyGet, passkeyProblem } from '../core.js';
import { site } from '../site.js';
import { endedSession, heartbeat } from './launcher.js';

let TAB = 'actions', USER_Q = '', LOG_Q = '', NEWCODE = null, NEWSTARTER = null;   // NEWSTARTER: a temporary password, shown once
let SSO_OPEN = null;   // the app whose single sign-on panel is open in Applications
let UPLOADS = {};       // tour videos on their way up, by step: { xhr, pct }
let UPDATING = null;    // an update in progress: { from, at, note }
// A random token to offer while the updater isn't set up (made here, in the browser; the portal never stores it).
const NEW_TOKEN = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
const utc = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// Phone-app web views can't print, so the print button is left out there.
const IN_APP = /HomelabPortalApp\//.test(navigator.userAgent);

/** Time left on a code: 4:59 under an hour, then "5 h 20 min", then "6 days 23 h". */
const timeLeft = (ms) => {
  if (ms < 3600e3) return mmss(ms);
  const h = Math.floor(ms / 3600e3), d = Math.floor(h / 24);
  return d >= 1 ? `${d} ${d === 1 ? 'day' : 'days'} ${h % 24} h` : `${h} h ${Math.floor((ms % 3600e3) / 60e3)} min`;
};
/** "10 minutes", "1 hour", "1 day", "30 days". */
const duration = (min) => {
  const [n, u] = min % 1440 === 0 ? [min / 1440, 'day'] : min % 60 === 0 ? [min / 60, 'hour'] : [min, 'minute'];
  return `${n} ${u}${n === 1 ? '' : 's'}`;
};
const localDate = (t) => new Date(t).toLocaleString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

/** A printable invitation with a sign-up code, to post or hand to someone. */
function codeSlip(nc) {
  return `<div class="slip">
    <p class="slip-site">${esc(site.name)}</p>
    <h1>You’re invited</h1>
    <p>Here’s a code to make your ${esc(site.name)} account. It signs you in to every app here.</p>
    <table class="slip-creds">
      <tr><th>Sign up at</th><td><code>${esc(nc.signUpUrl || location.origin + '/signup')}</code></td></tr>
      <tr><th>Sign-up code</th><td><code class="slip-pw">${esc(nc.code)}</code></td></tr>
    </table>
    <p class="slip-until">Use it before <b>${esc(localDate(nc.expiresAt))}</b>. It works once. After that, ask for a new one.</p>
    <h2>What happens next</h2>
    <ol>
      <li>Go to the address above and enter the code.</li>
      <li>Add your name, email address and mobile number, and choose a username and password.</li>
      <li>Wait for an administrator to approve your account. You can close the page and come back to the same address on the same device later.</li>
      <li>Set up an authenticator app on your phone (Nextcloud Authenticator, iCloud Passwords, Aegis or similar). You’ll use its 6-digit code each time you sign in.</li>
      ${nc.confirmEmail ? '<li>Open the email we send you and confirm your address.</li>' : ''}
    </ol>
    <p class="slip-keep">Keep this private until you’ve signed up: the code works only once, for whoever uses it first.</p>
  </div>`;
}

/** A printable slip to hand to someone whose account an admin started. Times are in the reader's local time. */
function starterSlip(ns) {
  const until = localDate(ns.expiresAt);
  const url = ns.signInUrl || location.origin;
  return `<div class="slip">
    <p class="slip-site">${esc(site.name)}</p>
    <h1>Your new account</h1>
    <p>An administrator made an account for you. Sign in with the details below to finish setting it up.</p>
    <table class="slip-creds">
      <tr><th>Sign in at</th><td><code>${esc(url)}</code></td></tr>
      <tr><th>Username</th><td><code>${esc(ns.username)}</code></td></tr>
      <tr><th>Temporary password</th><td><code class="slip-pw">${esc(ns.password)}</code></td></tr>
    </table>
    <p class="slip-until">Use it before <b>${esc(until)}</b>. After that, ask for a new one.</p>
    <h2>What happens next</h2>
    <ol>
      <li>Go to the address above and sign in with your username and temporary password.</li>
      <li>Add your name, email address and mobile number.</li>
      <li>Choose your own password. The temporary one stops working once you’re done.</li>
      <li>Set up an authenticator app on your phone (Nextcloud Authenticator, iCloud Passwords, Aegis or similar). You’ll use its 6-digit code each time you sign in.</li>
      ${ns.confirmEmail ? '<li>Open the email we send you and confirm your address.</li>' : ''}
    </ol>
    <p class="slip-keep">Keep this private until you’ve signed in. After that the temporary password is useless, so you can throw this away.</p>
  </div>`;
}
/** Prints just `html`: it goes in a body-level element that print CSS shows on its own, and is taken out afterwards. */
function printSlip(html) {
  document.getElementById('printslip')?.remove();
  const el = document.createElement('div');
  el.id = 'printslip'; el.innerHTML = html;
  document.body.appendChild(el);
  document.body.classList.add('printing');
  const done = () => { window.removeEventListener('afterprint', done); setTimeout(() => { document.body.classList.remove('printing'); el.remove(); }, 500); };
  window.addEventListener('afterprint', done);
  window.print();
}
const hms = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
const cap1 = (t) => { t = String(t).replace(/\b(sms|totp|sso|ai|csv|url|utc|ok)\b/gi, (m) => m.toUpperCase()); return t.charAt(0).toUpperCase() + t.slice(1); };
const v = (x) => `<span class="v">${esc(x)}</span>`;
const storage = (gb) => (gb == null ? 'unlimited' : `${gb} GB`);

export async function viewAdmin(_q, mode = 'portal') {
  const HOST = new URL(location.href).host;
  let status;
  try { status = await api('GET', '/api/admin/status'); } catch (e) { if (e instanceof ApiError && e.status === 403) return go('/blocked?reason=forbidden', { replace: true }); return endedSession(e); }
  document.body.className = 'adm';
  heartbeat();
  let elevatedUntil = status.elevatedUntil;
  const me = { username: status.username, role: status.role };
  const owner = me.role === 'owner';

  const hdr = (elevated) => `<div class="adm-hdr">
      <span><b>${esc(site.name)}</b> &middot; ${mode === 'news' ? 'News Sender' : 'Administration'} &middot; ${v(HOST)}</span>
      <span>Signed in as ${v(me.username)} (${ROLE[me.role].toLowerCase()})${elevated ? ` | Elevated access <span id="elev">${mmss(elevatedUntil - Date.now())}</span>` : ''} | ${mode === 'news' ? '<a href="/admin">Administration</a>' : '<a href="/news-sender">News Sender</a>'} | <a href="/launch">Launcher</a> | <a href="#" data-act="logout">Log out</a></span>
    </div>`;
  const foot = `<div class="adm-foot"><span>${esc(site.name)} administration &middot; ${v(HOST)}</span><span>All times UTC</span></div>`;

  on(app(), 'click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { e.preventDefault(); TAB = t.dataset.tab; render(); return; }
    const b = e.target.closest('[data-act]'); if (!b) return;
    e.preventDefault(); if (b.disabled) return;
    act(b.dataset.act, { ...b.dataset }, b);
  });
  on(app(), 'change', (e) => {
    const sel = e.target.closest('select[data-uact]'); if (!sel || !sel.value) return;
    const name = sel.value; sel.value = '';
    act(name, { id: sel.dataset.uact, u: sel.dataset.uname }, sel);
  });
  every(1000, () => {
    $$('[data-exp]').forEach((el) => { const ms = +el.dataset.exp - Date.now(); el.textContent = ms > 0 ? timeLeft(ms) : 'Expired'; });
    $$('[data-idle]').forEach((el) => { el.textContent = hms(+el.dataset.idle - Date.now()); });
    const el = $('#elev');
    if (el) { const ms = elevatedUntil - Date.now(); if (ms <= 0) gate('Elevated access expired. Enter a new code to continue.'); else el.textContent = mmss(ms); }
  });

  const render = () => (mode === 'news' ? newsPage() : portal());
  if (!status.elevated) gate(); else render();

  function gate(err) {
    const pk = status.passkeys > 0 && passkeysWork();
    app().innerHTML = `${hdr(false)}<div class="adm-wrap"><div class="gate">
      <fieldset><legend>Administrator verification</legend>
        <p>${pk ? 'Use your passkey, or enter the 6-digit code from your authenticator app,' : 'Enter the 6-digit code from your authenticator app'} to continue. Elevated access lasts 15 minutes.</p>
        ${pk ? '<p><button type="button" id="pkv">Verify with a passkey</button></p>' : ''}
        <form id="g" novalidate><table class="form"><tr><td><label for="t">Authenticator code</label></td><td><input id="t" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="000000"></td></tr>
        <tr><td></td><td><button type="submit">Verify</button> &nbsp;<a href="/launch">Cancel</a></td></tr></table></form>
        ${err ? `<p class="err">${esc(err)}</p>` : ''}
        <p class="small">Accounts lock after a few failed attempts. Failed verification codes count toward the limit.</p>
      </fieldset></div>${foot}</div>`;
    const pkv = $('#pkv');
    if (pkv) pkv.onclick = async () => {
      pkv.disabled = true; pkv.textContent = 'Waiting for your passkey…';
      try {
        const o = await api('POST', '/api/auth/verify/options', {});
        const r = await api('POST', '/api/auth/elevate', { passkey: await passkeyGet(o) });
        elevatedUntil = Date.now() + r.minutes * 60e3;
        render();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'locked') return go('/blocked?reason=locked');
        if (e instanceof ApiError && e.status === 401 && e.code === 'signed_out') return endedSession(e);
        const msg = passkeyProblem(e);
        if (msg) return gate(msg);
        if (document.body.contains(pkv)) { pkv.disabled = false; pkv.textContent = 'Verify with a passkey'; }
      }
    };
    $('#t').focus();
    bindSubmit($('#g'), async () => {
      const code = $('#t').value.trim();
      if (!/^\d{6}$/.test(code)) return gate('Enter the 6-digit code shown in your authenticator app.');
      const b = $('#g button'); b.disabled = true; b.textContent = 'Verifying…';
      try {
        const r = await api('POST', '/api/auth/elevate', { code, clientTime: Date.now() });
        elevatedUntil = Date.now() + r.minutes * 60e3;
        render();
      } catch (e) {
        if (e.code === 'locked') return go('/blocked?reason=locked');
        if (e.status === 401 && e.code === 'signed_out') return endedSession(e);
        gate(e.message);
      }
    });
  }

  async function load(path) {
    try { return await api('GET', path); } catch (e) {
      if (e.code === 'elevation_required') { gate('Elevated access expired. Enter a new code to continue.'); throw e; }
      if (e.status === 401) { endedSession(e); throw e; }
      throw e;
    }
  }

  async function portal() {
    let ov, data;
    try {
      ov = await load('/api/admin/overview');
      data = await load({ actions: '/api/admin/actions', users: '/api/admin/users', pending: '/api/admin/signups', codes: '/api/admin/invites', apps: '/api/admin/apps', sessions: '/api/admin/sessions', audit: '/api/admin/audit', settings: '/api/admin/settings' }[TAB] || '/api/admin/users');
    } catch { return; }
    const c = ov.counts;
    const TABS = [['actions', 'Pending actions', c.actions, c.urgent > 0], ['users', 'Users', c.users], ['pending', 'Pending sign-ups', c.pending, c.pending > 0], ['codes', 'Sign-up codes', c.codes], ['apps', 'Applications', c.apps], ['sessions', 'Sessions', c.sessions], ['audit', 'Audit log', null]].concat(owner ? [['settings', 'Settings', null]] : []);
    const body = { actions: actionsTab, users: usersTab, pending: pendingTab, codes: codesTab, apps: appsTab, sessions: sessionsTab, audit: auditTab, settings: settingsTab }[TAB] || usersTab;
    const y = window.scrollY;
    app().innerHTML = `${hdr(true)}<div class="adm-wrap">
      <div class="adm-title"><h1>${esc(site.name)} administration</h1><span class="meta">Updated ${utc(Date.now())} UTC &middot; <a href="#" data-act="refresh">Refresh</a></span></div>
      <table class="adm-stats"><tr>
        <td>Users<b>${c.users}</b></td><td>Online<b>${c.online}</b></td><td class="${c.locked ? 'alarm' : ''}">Locked<b>${c.locked}</b></td>
        <td class="${c.pending ? 'alarm' : ''}">Pending sign-ups<b>${c.pending}</b></td><td>Active sign-up codes<b>${c.codes}</b></td><td>Active sessions<b>${c.sessions}</b></td><td>Applications<b>${c.apps}</b></td>
      </tr></table>
      <div class="adm-tabs" role="tablist">${TABS.map(([id, label, n, hot]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${TAB === id}">${label}${n != null ? `<span class="n ${hot ? 'hot' : ''}">${n}</span>` : ''}</button>`).join('')}</div>
      <div class="adm-panel" role="tabpanel">${body(data)}</div>${foot}</div>`;
    window.scrollTo(0, y);
    bindFilter('uq', 'ut', 'ucount', (q) => { USER_Q = q; });
    bindFilter('lq', 'lt', 'lcount', (q) => { LOG_Q = q; });
    if (TAB === 'apps') bindAddApp();
    if (TAB === 'actions') bindActions(data);
    if (TAB === 'settings') bindSettings(data);
  }

  function bindFilter(inputId, tableId, countId, keep) {
    const inp = document.getElementById(inputId); if (!inp) return;
    const apply = () => {
      const q = inp.value.trim().toLowerCase(); keep(inp.value);
      let shown = 0, total = 0;
      $$(`#${tableId} tbody tr`).forEach((r) => { total++; const ok = !q || r.dataset.q.includes(q); r.style.display = ok ? '' : 'none'; if (ok) shown++; });
      document.getElementById(countId).textContent = `Showing ${shown} of ${total}`;
    };
    inp.addEventListener('input', apply); apply();
  }

  // ---------- tabs ----------
  // ---------- Pending actions ----------
  const MB = (n) => (n >= 1024 ** 3 ? `${+(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0.1, n / 1024 ** 2).toFixed(1)} MB`);
  const LEVEL = { now: ['Now', 'st-bad'], soon: ['Soon', 'st-warn'], later: ['When you can', 'st-mute'] };
  const short = (rev) => (rev ? String(rev).slice(0, 7) : '');
  function actionsTab({ items, putAside = 0, tour, update }) {
    const btn = (b, item) => b.tab ? `<button type="button" data-tab="${esc(b.tab)}">${esc(b.label)}</button>`
      : b.post ? `<button type="button" data-act="actpost" data-url="${esc(b.post)}" data-confirm="${esc(b.confirm || '')}">${esc(b.label)}</button>`
      : b.scroll ? `<button type="button" data-act="actscroll" data-to="${esc(b.scroll)}">${esc(b.label)}</button>` : '';
    return `<p class="small" style="margin-top:0">Things that need someone to do something, most pressing first. Items go away by themselves once they’re dealt with.</p>
      ${items.length ? `<table class="tbl" id="actlist"><thead><tr><th>When</th><th>What needs doing</th><th>Actions</th></tr></thead><tbody>
        ${items.map((i) => `<tr><td class="nowrap"><span class="${LEVEL[i.level][1]}">${LEVEL[i.level][0]}</span></td>
          <td><b>${esc(i.title)}</b><br><span class="sub">${esc(i.detail)}</span></td>
          <td class="nowrap">${i.buttons.map((b) => btn(b, i)).join(' ')}${i.dismissable ? ` <button type="button" data-act="actdismiss" data-id="${esc(i.id)}" title="Hide this until you bring it back">Put aside</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : `<p class="st-ok" id="actlist">Nothing needs doing right now.</p>`}
      ${putAside ? `<p class="small">${putAside} item${putAside === 1 ? '' : 's'} put aside. <a href="#" data-act="actrestore">Show ${putAside === 1 ? 'it' : 'them'} again</a></p>` : ''}
      ${tourVideos(tour)}
      ${update ? updatesBox(update) : ''}`;
  }
  function tourVideos({ steps, types, maxBytes }) {
    return `<fieldset id="tourvids"><legend>Tour videos</legend>
      <p class="small" style="margin-top:0">The launcher’s <b>Take a tour</b> (bottom left) walks people through these steps, with a video for each one you upload. Record your screen doing each step, a minute or less. <b>MP4 plays in every browser</b>; WebM and .mov work in most. Up to ${MB(maxBytes)} each. Everyone who signs in can watch them, so record with a test account rather than your own.</p>
      <table class="tbl"><thead><tr><th>Step</th><th>Video</th><th>Actions</th></tr></thead><tbody>
      ${steps.map((st) => { const up = UPLOADS[st.id]; const vid = st.video; return `<tr><td class="nowrap">${esc(st.title)}</td>
        <td>${up ? `<progress max="100" value="${up.pct}"></progress> <span class="sub" data-pct="${esc(st.id)}">Uploading… ${up.pct}%</span>`
          : vid ? `<a href="${esc(vid.url)}" target="_blank" rel="noopener">${esc(vid.name)}</a> <span class="sub">${MB(vid.size)} · ${utc(vid.uploadedAt)} by ${esc(vid.by)}</span>`
          : '<span class="st-mute">None yet</span>'}</td>
        <td class="nowrap">${up ? `<button type="button" data-act="vidcancel" data-id="${esc(st.id)}">Cancel</button>`
          : `<button type="button" data-act="vidpick" data-id="${esc(st.id)}">${vid ? 'Replace…' : 'Upload…'}</button>${vid ? ` <button type="button" class="danger" data-act="viddel" data-id="${esc(st.id)}">Remove…</button>` : ''}`}</td></tr>`; }).join('')}
      </tbody></table>
      <input type="file" id="vidfile" accept="${esc(types.join(','))},.mp4,.webm,.mov" hidden>
    </fieldset>`;
  }
  function updatesBox({ current, updater, check, started }) {
    const repo = current.repository;
    const commit = (rev) => (repo && rev ? `<a href="https://github.com/${esc(repo)}/commit/${esc(rev)}" target="_blank" rel="noopener"><code>${esc(short(rev))}</code></a>` : `<code>${esc(short(rev))}</code>`);
    let status;
    if (UPDATING) status = `<p class="st-warn" id="upstatus">${esc(UPDATING.note)}</p>`;
    else if (!check) status = '<p class="st-mute" id="upstatus">Not checked yet.</p>';
    else if (check.status === 'current') status = `<p class="st-ok" id="upstatus">Up to date. <span class="sub">Checked ${utc(check.checkedAt)} UTC.</span></p>`;
    else if (check.status === 'available') {
      status = `<p class="st-warn" id="upstatus">An update is available${check.behindBy ? `: ${check.behindBy} change${check.behindBy === 1 ? '' : 's'}` : ''}. <span class="sub">Latest ${commit(check.latest.revision)}, checked ${utc(check.checkedAt)} UTC.</span></p>
        ${check.changes?.length ? `<ul class="changes">${check.changes.map((c) => `<li>${esc(c.message)} <span class="sub">${c.date ? utc(Date.parse(c.date)).slice(0, 10) : ''}</span></li>`).join('')}</ul>` : ''}`;
    } else status = `<p class="${check.status === 'error' ? 'st-bad' : 'st-mute'}" id="upstatus">${esc(check.message)}</p>`;
    const recent = started && Date.now() - started.at < 15 * 60e3 && started.from === current.revision && !UPDATING;
    return `<fieldset id="updates"><legend>Updates</legend>
      <table class="form">
        <tr><td>Running</td><td>Version ${esc(current.version || '?')}${current.revision ? `, build ${commit(current.revision)}` : ' <span class="sub">(build unknown)</span>'}${repo ? ` <span class="sub">from ${esc(repo)}</span>` : ''}</td></tr>
        <tr><td>Status</td><td>${status}${recent ? `<p class="small">An update was started at ${utc(started.at)} UTC but this is still the same build. If it’s been more than a few minutes, check the updater’s log in Portainer.</p>` : ''}</td></tr>
        <tr><td></td><td><button type="button" data-act="upcheck" ${UPDATING ? 'disabled' : ''}>Check for updates</button>
          <button type="button" data-act="upgo" ${updater.configured && !UPDATING ? '' : 'disabled'}>Update now…</button></td></tr>
      </table>
      ${updater.configured ? '<p class="small">Update now asks the updater container to download the newest version and restart the portal with it. It takes a minute or two; people stay signed in.</p>'
        : `<p class="small">To update from here, add the small updater container to the portal’s stack: <b>docs/updating.md</b> in the portal’s source walks you through it. Until then, update in Portainer: open the stack, choose <b>Update the stack</b> and turn on <b>Re-pull image</b>.</p>
           <p class="small">It needs a token, the same one for the portal and the updater (<code>UPDATE_TOKEN</code>). Here’s a random one you can use: <code>${NEW_TOKEN}</code> <button type="button" data-act="copycode" data-code="${NEW_TOKEN}">Copy</button></p>`}
    </fieldset>`;
  }
  function bindActions(data) {
    const file = $('#vidfile');
    if (file) file.onchange = () => { const f = file.files[0]; const step = file.dataset.step; file.value = ''; if (f && step) uploadVideo(step, f, data.tour.maxBytes); };
    // Look for updates in the background when the last look is old (the server keeps it for half an hour).
    if (data.update && !UPDATING && (!data.update.check || Date.now() - data.update.check.checkedAt > 30 * 60e3) && data.update.current.repository) {
      api('GET', '/api/admin/update?check=1').then((u) => { if (TAB === 'actions' && (u.check?.status !== data.update.check?.status)) render(); }).catch(() => {});
    }
  }
  function uploadVideo(step, f, maxBytes) {
    if (f.size > maxBytes) { ask({ title: 'Video too big', msg: `That video is ${MB(f.size)}. The most is ${MB(maxBytes)}. Export it at 1080p or 720p to make it smaller.`, ok: 'OK', cancel: null }); return; }
    const type = f.type || ({ mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }[f.name.split('.').pop().toLowerCase()] || '');
    const xhr = new XMLHttpRequest();
    UPLOADS[step] = { xhr, pct: 0 };
    xhr.open('PUT', `/api/admin/tour/videos/${encodeURIComponent(step)}`);
    xhr.setRequestHeader('x-requested-with', 'portal');
    xhr.setRequestHeader('content-type', type);
    xhr.setRequestHeader('x-file-name', encodeURIComponent(f.name));
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable || !UPLOADS[step]) return;
      UPLOADS[step].pct = Math.floor((e.loaded / e.total) * 100);
      const el = $(`[data-pct="${step}"]`);
      if (el) { el.textContent = `Uploading… ${UPLOADS[step].pct}%`; el.previousElementSibling.value = UPLOADS[step].pct; }
    };
    xhr.onloadend = async () => {
      const cancelled = !UPLOADS[step];
      delete UPLOADS[step];
      if (cancelled) return render();
      let body = {}; try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 200) return render();
      if (body.error === 'elevation_required') return gate('Elevated access expired. Enter a new code to continue.');
      await ask({ title: 'Video not uploaded', msg: body.message || (xhr.status ? `The server answered ${xhr.status}.` : 'The connection dropped. Try again.'), ok: 'OK', cancel: null });
      render();
    };
    xhr.send(f);
    render();
  }
  /** After "Update now": wait for the portal to come back as a different build, then reload. */
  async function waitForUpdate(from) {
    const until = Date.now() + 10 * 60e3;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 3000));
      let u = null;
      try { u = await api('GET', '/api/admin/update'); } catch (e) {
        if (e.code === 'elevation_required' || e.status === 401) { UPDATING = null; return location.reload(); }
        UPDATING.note = 'The portal is restarting with the new version…'; setNote(); continue;   // down while it restarts
      }
      if (u.current.revision !== from) { UPDATING.note = `Updated to build ${short(u.current.revision) || 'new'}. Reloading…`; setNote(); await new Promise((r) => setTimeout(r, 1200)); return location.reload(); }
      UPDATING.note = 'Downloading the new version… The portal restarts when it’s ready.'; setNote();
    }
    UPDATING = null;
    await ask({ title: 'Still the same version', msg: 'The portal didn’t restart within 10 minutes. The updater may not have found a newer image yet (a new version takes a few minutes to build after a change), or it couldn’t download it. Its log in Portainer says why.', ok: 'OK', cancel: null });
    render();
  }
  const setNote = () => { const el = $('#upstatus'); if (el && UPDATING) el.textContent = UPDATING.note; };

  function usersTab({ users, starters = [] }) {
    const rows = users.map((u) => {
      const o = [];
      const canEdit = u.role !== 'owner' || owner;
      if (canEdit) {
        if (u.locked || u.failedAttempts > 0) o.push(['unlock', 'Unlock account']);
        if (u.status === 'unconfirmed') o.push(['confirm', 'Mark email confirmed']);
        if (owner && u.role !== 'owner') o.push(['role', 'Change role…']);
        if (u.quotas.nextcloudGb != null) o.push(['quota', 'Set storage quotas…']);
        if (u.credits.limit != null) o.push(['credits', 'Set AI credit limit…']);
        o.push(u.messagesOn ? ['messages-off', 'Turn off Messages'] : ['messages-on', 'Turn on Messages']);
        o.push(['reset-totp', 'Reset TOTP…'], ['forget-devices', 'Forget trusted devices']);
        if (u.passkeys > 0) o.push(['remove-passkeys', 'Remove passkeys…']);
        if (u.online) o.push(['end-sessions', 'End all sessions…']);
        if (u.role !== 'owner' && u.username !== me.username) o.push(['delete', 'Delete user…']);
      }
      const st = u.locked ? '<span class="st-bad">Locked</span>' : u.status === 'unconfirmed' ? '<span class="st-warn">Email unconfirmed</span>' : `<span class="st-ok">Active</span>${u.failedAttempts ? ` <span class="st-warn">(${u.failedAttempts} failed)</span>` : ''}`;
      return `<tr class="${u.locked ? 'bad' : ''}" data-q="${esc(`${u.username} ${u.name} ${u.email}`.toLowerCase())}">
        <td class="nowrap">${u.online ? '<span class="on" title="Online">&#9679;</span> ' : ''}${v(u.username)}</td>
        <td>${v(u.name)}<br><span class="v sub">${esc(u.email)}</span></td><td class="nowrap">${ROLE[u.role]}</td><td class="nowrap">${st}</td>
        <td class="num">${storage(u.quotas.nextcloudGb)}</td><td class="num">${storage(u.quotas.immichGb)}</td>
        <td class="num">${u.credits.limit == null ? `${u.credits.used.toLocaleString()} / unlimited` : `${u.credits.used.toLocaleString()} / ${u.credits.limit.toLocaleString()}`}</td>
        <td class="num">${u.devices}</td><td class="num">${u.passkeys || 0}</td><td class="nowrap">${u.messagesOn ? 'On' : '<span class="st-mute">Off</span>'}</td><td class="nowrap">${u.lastLoginAt ? utc(u.lastLoginAt) : 'Never'}</td>
        <td>${o.length ? `<select data-uact="${u.id}" data-uname="${esc(u.username)}" aria-label="Actions for ${esc(u.username)}"><option value="">Select action…</option>${o.map(([val, l]) => `<option value="${val}">${l}</option>`).join('')}</select>` : '<span class="st-mute">Owner only</span>'}</td></tr>`;
    }).join('');
    const ns = NEWSTARTER && starters.find((s) => s.id === NEWSTARTER.id && !s.expired);
    const waiting = starters.map((s) => `<tr class="${s.expired ? 'dim' : ''}"><td class="nowrap">${v(s.username)}</td><td class="nowrap">${ROLE[s.role]}</td><td>${v(s.createdBy)}</td><td class="nowrap">${utc(s.createdAt)}</td>
        <td class="nowrap">${s.expired ? 'Expired' : utc(s.expiresAt)}</td>
        <td>${s.expired ? '<span class="st-mute">Temporary password expired</span>' : s.locked ? '<span class="st-bad">Too many wrong passwords: cancel it and make a new one</span>' : s.started ? '<span class="st-warn">Finishing setup</span>' : '<span class="st-mute">Not signed in yet</span>'}</td>
        <td><button type="button" class="danger" data-act="dropstarter" data-id="${s.id}" data-u="${esc(s.username)}">${s.expired ? 'Remove' : 'Cancel…'}</button></td></tr>`).join('');
    return `<div class="adm-bar"><label for="uq">Search</label><input id="uq" size="32" value="${esc(USER_Q)}" placeholder="Username, name or email"><span id="ucount" class="st-mute"></span><span class="sp"></span><button type="button" data-act="newstarter">New account…</button><button type="button" data-tab="codes">Generate sign-up code…</button></div>
      ${ns ? `<div class="newcode">New account <code>${esc(ns.username)}</code> &nbsp; Temporary password <code>${esc(NEWSTARTER.password)}</code> <button type="button" data-act="copycode" data-code="${esc(NEWSTARTER.password)}">Copy</button>${IN_APP ? '' : ' <button type="button" data-act="printstarter">Print signup info</button>'}
        <span class="st-mute">Shown only now. Give both to the person: they sign in with them, then add their details, their own password and an authenticator. Works until ${utc(ns.expiresAt)} UTC.</span></div>` : ''}
      <table class="tbl" id="ut"><thead><tr><th>Username</th><th>Name / email</th><th>Role</th><th>Status</th><th class="num">Nextcloud quota</th><th class="num">Immich quota</th><th class="num">AI credits</th><th class="num">Devices</th><th class="num">Passkeys</th><th>Messages</th><th>Last sign-in (UTC)</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>
      ${starters.length ? `<h3 class="adm-sub">New accounts waiting for their first sign-in</h3>
      <table class="tbl"><thead><tr><th>Username</th><th>Role</th><th>Made by</th><th>Made (UTC)</th><th>Temporary password works until (UTC)</th><th>Status</th><th>Actions</th></tr></thead><tbody>${waiting}</tbody></table>` : ''}
      <p class="small">Accounts lock after too many failed sign-in attempts in a row. Passwords app data is end-to-end encrypted per user and is not visible to administrators. Neither are Messages: the admin console only shows whether someone has Messages turned on.</p>`;
  }

  function pendingTab({ signups }) {
    const help = '<p class="small">Requests appear here as soon as someone enters a valid sign-up code. They can fill in their details while waiting. The account is created only after approval and authenticator setup.</p>';
    if (!signups.length) return `<div class="empty">No pending sign-ups.</div>${help}`;
    return `<table class="tbl"><thead><tr><th>Requested (UTC)</th><th>Sign-up code</th><th>Full name</th><th>Email</th><th>Mobile</th><th>Username</th><th>Device</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      ${signups.map((p) => { const d = p.details; return `<tr><td class="nowrap">${utc(p.createdAt)}</td><td class="nowrap">${p.starter ? '<span class="st-mute">New account</span>' : `<code>${esc(p.code)}</code>`}</td>
        ${d ? `<td>${v(d.name)}</td><td>${v(d.email)}</td><td class="nowrap">${v(d.phone)}</td><td>${v(d.username)}</td>` : '<td colspan="4" class="st-mute">Details not yet submitted</td>'}
        <td>${v(p.device)}</td><td>${p.denied ? '<span class="st-bad">Denied</span>' : p.starter ? '<span class="st-ok">Started by an admin</span> &ndash; finishing setup' : p.approved ? '<span class="st-ok">Approved</span> &ndash; awaiting authenticator setup' : '<span class="st-warn">Awaiting approval</span>'}</td>
        <td class="nowrap">${!p.approved && !p.denied ? `<button type="button" data-act="approve" data-id="${esc(p.id)}">Approve</button> <button type="button" class="danger" data-act="deny" data-id="${esc(p.id)}">Deny…</button>` : `<button type="button" data-act="drop-signup" data-id="${esc(p.id)}">Remove</button>`}</td></tr>`; }).join('')}</tbody></table>${help}`;
  }

  function codesTab({ invites, defaultMinutes = 10, maxMinutes = 43200 }) {
    const cls = { active: 'st-ok', in_use: 'st-warn', used: 'st-mute', expired: 'st-mute', revoked: 'st-bad' };
    const label = { active: 'Active', in_use: 'In use', used: 'Used', expired: 'Expired', revoked: 'Revoked' };
    const nc = NEWCODE && invites.find((i) => i.code === NEWCODE.code && i.status === 'active');
    return `<div class="adm-bar"><button type="button" data-act="gencode" data-def="${defaultMinutes}" data-max="${maxMinutes}">Generate sign-up code…</button><span class="st-mute">Each code works once, for as long as you choose (up to ${duration(maxMinutes)}). You still approve every sign-up.</span></div>
      ${nc ? `<div class="newcode">New code <code>${esc(nc.code)}</code> Expires in <b data-exp="${nc.expiresAt}" title="${esc(utc(nc.expiresAt))} UTC">${timeLeft(nc.expiresAt - Date.now())}</b> <button type="button" data-act="copycode" data-code="${esc(nc.code)}">Copy</button>${IN_APP ? '' : ' <button type="button" data-act="printcode">Print</button>'}</div>` : ''}
      ${invites.length ? `<table class="tbl"><thead><tr><th>Code</th><th>Created by</th><th>Created (UTC)</th><th class="num">Expires in</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      ${invites.map((i) => `<tr class="${i.status === 'active' || i.status === 'in_use' ? '' : 'dim'}"><td><code>${esc(i.code)}</code></td><td>${v(i.createdBy)}</td><td class="nowrap">${utc(i.createdAt)}</td><td class="num nowrap">${i.status === 'active' ? `<span data-exp="${i.expiresAt}" title="${esc(utc(i.expiresAt))} UTC">${timeLeft(i.expiresAt - Date.now())}</span>` : '&ndash;'}</td><td><span class="${cls[i.status]}">${label[i.status]}</span></td><td>${i.status === 'active' ? `<button type="button" class="danger" data-act="revoke" data-code="${esc(i.code)}">Revoke…</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No sign-up codes yet.</div>'}`;
  }

  function appsTab({ apps, issuer, discovery, domain, missingBuiltins = [] }) {
    const dom = esc(domain || 'example.com');
    const prot = { full: 'Every request', web: 'Web UI only', off: 'Off' };
    const ssoCell = (a) => {
      if (a.kind !== 'link') return '&ndash;';
      if (!a.sso) return owner ? `<span class="st-mute">Off</span> <button type="button" data-act="ssoopen" data-id="${esc(a.id)}">Set up…</button>` : '<span class="st-mute">Off</span>';
      return `<span class="st-ok">On</span>${a.sso.publicClient ? ' <span class="sub">(no secret)</span>' : ''}${owner ? ` <button type="button" data-act="ssoopen" data-id="${esc(a.id)}">Details…</button>` : ''}`;
    };
    const open = owner && SSO_OPEN && apps.find((a) => a.id === SSO_OPEN && a.kind === 'link');
    return `<table class="tbl"><thead><tr><th>Name</th><th>Description</th><th>Type</th><th>Address</th><th>Gateway check</th><th>Visible to</th><th>Single sign-on</th><th>Actions</th></tr></thead><tbody>
      ${apps.map((a) => `<tr${open && open.id === a.id ? ' class="sel"' : ''}><td>${v(a.name)}</td><td>${v(a.description || '')}</td><td class="nowrap">${a.kind === 'builtin' ? 'Built in' : 'Link'}</td><td>${a.url ? `<code>${esc(a.url)}</code>` : '&ndash;'}${owner && a.upstream ? `<br><span class="sub">&rarr; <code>${esc(a.upstream)}</code></span>` : ''}</td>
        <td class="nowrap">${a.kind === 'builtin' || !a.upstream ? '&ndash;' : prot[a.protect]}${owner && a.gatewayModes?.length > 1 ? ` <button type="button" data-act="gateway" data-id="${esc(a.id)}" data-cur="${esc(a.protect)}" data-modes="${esc(a.gatewayModes.join(','))}">Change…</button>` : ''}</td>
        <td class="nowrap">${a.adminOnly ? 'Administrators' : 'All users'}${a.onLauncher ? '' : '<br><span class="sub">No launcher tile</span>'}${a.kind === 'link' ? ` <button type="button" data-act="visible" data-id="${esc(a.id)}" data-adm="${a.adminOnly}" data-tile="${a.onLauncher}">Change…</button>` : ''}</td>
        <td class="nowrap">${ssoCell(a)}</td>
        <td>${a.id === 'admin' || (a.sso && !owner) ? '' : `<button type="button" class="danger" data-act="delapp" data-id="${esc(a.id)}" data-sso="${!!a.sso}">Remove…</button>`}</td></tr>`).join('')}
      </tbody></table>
      ${missingBuiltins.length ? `<p class="small">Removed built-in apps: ${missingBuiltins.map((b) => `${v(b.name)} <button type="button" data-act="restoreapp" data-id="${esc(b.id)}">Put back</button>`).join(' &nbsp; ')}${missingBuiltins.some((b) => b.id === 'messages') ? ' &nbsp;(Messages is off for everyone while it’s removed.)' : ''}</p>` : ''}
      ${open ? ssoPanel(open, issuer, discovery) : ''}
      <fieldset><legend>Add application</legend>
        <form id="af" novalidate><table class="form">
          <tr><td><label for="af-name">Name</label></td><td><input id="af-name" size="28"></td></tr>
          <tr><td><label for="af-desc">Description</label></td><td><input id="af-desc" size="40"></td></tr>
          <tr><td><label for="af-url">Address</label></td><td><input id="af-url" size="44" placeholder="https://wiki.${dom}/"></td></tr>
          ${owner ? `<tr><td><label for="af-up">Server address (optional)</label></td><td><input id="af-up" size="24" placeholder="192.168.1.20:3000"> <span class="small">Adds it to the generated Caddyfile behind the gateway.</span></td></tr>
          <tr><td><label for="af-prot">Gateway check</label></td><td><select id="af-prot"><option value="full">Every request</option><option value="off">Off</option></select></td></tr>` : ''}
          <tr><td>Visible to</td><td><label><input type="radio" name="who" value="all" checked> All users</label> &nbsp; <label><input type="radio" name="who" value="adm"> Administrators only</label></td></tr>
          <tr><td>Launcher</td><td><label><input type="checkbox" id="af-tile" checked> Show a tile on the launcher</label> <span class="small">Leave it off for something that only uses the portal to sign people in.</span></td></tr>
          ${owner ? `<tr><td>Single sign-on</td><td><label><input type="checkbox" id="af-sso"> People sign in to it with their ${esc(site.name)} account (OpenID Connect)</label></td></tr>
          <tr class="af-sso" hidden><td><label for="af-kind">Kind of app</label></td><td>${kindSelect('af-kind', false)}</td></tr>
          <tr class="af-sso" hidden><td><label for="af-uris">Redirect URIs</label></td><td><textarea id="af-uris" rows="3" cols="64" placeholder="https://wiki.${dom}/oauth/callback"></textarea>${URI_HELP}</td></tr>` : ''}
          <tr><td></td><td><button type="submit">Add application</button> <span class="err" id="aerr" style="display:inline;margin-left:8px"></span></td></tr>
        </table></form>
      </fieldset>`;
  }
  const URI_HELP = '<br><span class="small">One per line. It’s the address the app sends people back to after they sign in; the app’s sign-in settings or its docs show it (it often ends in <code>/callback</code>). It has to start with <code>https://</code> (<code>http://localhost</code> is fine while testing).</span>';
  const kindSelect = (id, pub) => `<select id="${id}"><option value="server"${pub ? '' : ' selected'}>Website or server app (keeps a secret)</option><option value="public"${pub ? ' selected' : ''}>Phone, desktop or in-browser app (no secret)</option></select>`;
  function ssoPanel(a, issuer, discovery) {
    const s = a.sso;
    const copy = (val) => `<code>${esc(val)}</code> <button type="button" data-act="copycode" data-code="${esc(val)}">Copy</button>`;
    return `<fieldset id="ssop"><legend>Single sign-on: ${v(a.name)}</legend>
      ${s ? `<p>${v(a.name)} signs people in with their ${esc(site.name)} account. Copy these into its OpenID Connect (or “OAuth”, “SSO”) settings.</p>
      <table class="form">
        <tr><td>Discovery URL</td><td>${copy(discovery)}<br><span class="small">Apps that ask for an “issuer”, “provider URL” or “discovery URL” only need this or the issuer.</span></td></tr>
        <tr><td>Issuer</td><td>${copy(issuer)}</td></tr>
        <tr><td>Client ID</td><td>${copy(s.clientId)}</td></tr>
        <tr><td>Client secret</td><td>${s.publicClient ? '<span class="st-mute">None. This kind of app proves itself with PKCE instead.</span>' : `${copy(s.clientSecret)} <button type="button" data-act="ssosecret" data-id="${esc(a.id)}">New secret…</button>`}</td></tr>
        <tr><td>Scopes</td><td><code>openid profile email groups</code><br><span class="small">Add <code>offline_access</code> if the app should stay signed in for up to 14 days on its own.</span></td></tr>
        <tr><td>Who can sign in</td><td>${a.adminOnly ? 'Administrators only' : 'Everyone with an account'} <span class="small">(the same as “Visible to”; anyone else is turned away)</span></td></tr>
      </table>` : `<p>Turn this on if ${v(a.name)} can sign people in with OpenID Connect: look for “OpenID Connect”, “OIDC”, “OAuth” or “SSO” in its settings. It gets a client ID and secret to paste in there.</p>`}
      <form id="ssof" novalidate><table class="form">
        <tr><td><label for="sso-kind">Kind of app</label></td><td>${kindSelect('sso-kind', s?.publicClient)}</td></tr>
        <tr><td><label for="sso-uris">Redirect URIs</label></td><td><textarea id="sso-uris" rows="3" cols="64">${esc((s?.redirectUris || []).join('\n'))}</textarea>${URI_HELP}</td></tr>
        <tr><td></td><td><button type="submit">${s ? 'Save' : 'Turn on single sign-on'}</button> <button type="button" data-act="ssoclose">Close</button>${s ? ` &nbsp;<button type="button" class="danger" data-act="ssooff" data-id="${esc(a.id)}">Turn off…</button>` : ''} <span class="err" id="ssoerr" style="display:inline;margin-left:8px"></span></td></tr>
      </table></form>
      <p class="small">How to connect apps, and how to add “Sign in with ${esc(site.name)}” to your own: <b>docs/connect-apps.md</b> in the portal’s source.</p>
    </fieldset>`;
  }
  function bindAddApp() {
    const af = $('#af'); if (!af) return;
    const ssoBox = $('#af-sso');
    if (ssoBox) ssoBox.onchange = () => $$('.af-sso', af).forEach((tr) => { tr.hidden = !ssoBox.checked; });
    bindSubmit(af, async () => {
      const b = $('button[type=submit]', af); b.disabled = true; b.textContent = 'Adding…';
      try {
        const sso = ssoBox?.checked ? { publicClient: $('#af-kind').value === 'public', redirectUris: $('#af-uris').value } : undefined;
        const r = await api('POST', '/api/admin/apps', { name: $('#af-name').value, description: $('#af-desc').value, url: $('#af-url').value, upstream: $('#af-up')?.value || '', protect: $('#af-prot')?.value || 'full', adminOnly: $('input[name=who]:checked', af).value === 'adm', onLauncher: $('#af-tile').checked, sso });
        if (sso) SSO_OPEN = r.app.id;
        await render();
        if (sso) $('#ssop')?.scrollIntoView({ block: 'start' });
      } catch (e) { $('#aerr').textContent = e.message; b.disabled = false; b.textContent = 'Add application'; }
    });
    const sf = $('#ssof');
    if (sf) bindSubmit(sf, async () => {
      const b = $('button[type=submit]', sf); const label = b.textContent; b.disabled = true; b.textContent = 'Saving…';
      try {
        await api('PUT', `/api/admin/apps/${encodeURIComponent(SSO_OPEN)}/sso`, { publicClient: $('#sso-kind').value === 'public', redirectUris: $('#sso-uris').value });
        await render();
        $('#ssop')?.scrollIntoView({ block: 'start' });
      } catch (e) {
        if (e.code === 'elevation_required') return gate('Elevated access expired. Enter a new code to continue.');
        $('#ssoerr').textContent = e.message; b.disabled = false; b.textContent = label;
      }
    });
  }

  function sessionsTab({ sessions, current }) {
    const help = '<p class="small">Sessions end after the idle limit without activity, or a few minutes after the last portal page is closed.</p>';
    if (!sessions.length) return `<div class="empty">No active sessions.</div>${help}`;
    return `<table class="tbl"><thead><tr><th>User</th><th>Session</th><th>Device</th><th>IP address</th><th>Sign-in method</th><th>Started (UTC)</th><th>Last activity</th><th class="num">Idle timeout in</th><th>Actions</th></tr></thead><tbody>
      ${sessions.map((s) => `<tr><td class="nowrap">${v(s.username)}${s.id === current ? ' <span class="st-mute">(current)</span>' : ''}</td><td><code>${esc(s.id)}…</code></td><td>${v(s.device)}</td><td><code>${esc(s.ip || '')}</code></td><td>${esc(cap1(s.method))}</td><td class="nowrap">${utc(s.createdAt)}</td><td class="nowrap">${ago(s.lastActivityAt)} ago</td><td class="num"><span data-idle="${s.idleEndsAt}">${hms(s.idleEndsAt - Date.now())}</span></td><td><button type="button" class="danger" data-act="kill" data-id="${esc(s.id)}" data-self="${s.id === current}">End session…</button></td></tr>`).join('')}
      </tbody></table>${help}`;
  }

  function auditTab({ entries }) {
    const rows = entries.map((e) => { const det = Object.entries(e.details).map(([k, val]) => `${k}=${typeof val === 'object' ? JSON.stringify(val) : val}`).join(' '); return `<tr data-q="${esc(`${e.event} ${e.actor || ''} ${det} ${e.ip || ''}`.toLowerCase())}"><td class="nowrap"><code>${utc(e.at)}</code></td><td class="nowrap">${esc(cap1(e.event.replace(/[._]/g, ' ')))}</td><td>${v(e.actor || '')}</td><td><code>${esc(det)}</code></td><td><code>${esc(e.ip || '')}</code></td></tr>`; }).join('');
    return `<div class="adm-bar"><label for="lq">Filter</label><input id="lq" size="32" value="${esc(LOG_Q)}" placeholder="Event, user or value"><span id="lcount" class="st-mute"></span><span class="sp"></span><a href="/api/admin/audit.csv" download>Export CSV</a></div>
      <table class="tbl" id="lt"><thead><tr><th style="width:150px">Time (UTC)</th><th style="width:260px">Event</th><th>Who</th><th>Details</th><th>IP address</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function settingsTab(s) {
    const sec = s.security, sms = s.sms, mail = s.mail;
    const sel = (cur, val) => (cur === val ? 'selected' : '');
    return `
      <fieldset><legend>Sign-in and sessions</legend><form id="sf" novalidate><table class="form">
        <tr><td>Wrong answers before lock</td><td><input id="s-max" size="4" value="${sec.maxFailedAttempts}"></td></tr>
        <tr><td>When locked</td><td><select id="s-mode"><option value="admin" ${sel(sec.lockoutMode, 'admin')}>Stay locked until an admin unlocks it</option><option value="cooldown" ${sel(sec.lockoutMode, 'cooldown')}>Unlock automatically after a cooldown</option></select> <input id="s-cool" size="4" value="${sec.cooldownMinutes}"> minutes (doubles each time)</td></tr>
        <tr><td>Sign out after idle</td><td><input id="s-idle" size="5" value="${sec.idleMinutes}"> minutes</td></tr>
        <tr><td>End session after all pages close</td><td><input id="s-pres" size="5" value="${sec.presenceMinutes}"> minutes (0 = never)</td></tr>
        <tr><td>Longest session</td><td><input id="s-maxh" size="5" value="${sec.maxSessionHours}"> hours</td></tr>
        <tr><td>Text code on new devices</td><td><label><input type="checkbox" id="s-sms" ${sec.smsOnNewDevice ? 'checked' : ''}> Yes</label></td></tr>
        <tr><td>Trust a device for</td><td><input id="s-trust" size="5" value="${sec.deviceTrustDays}"> days</td></tr>
        <tr><td>Sign-up codes last</td><td><input id="s-inv" size="5" value="${sec.inviteMinutes}"> minutes by default <span class="small">(you can choose up to 30 days for each code)</span></td></tr>
        <tr><td></td><td><button type="submit">Save</button> <span id="s-msg" class="small"></span></td></tr>
      </table></form></fieldset>

      <fieldset><legend>Text messages</legend><form id="smsf" novalidate><table class="form">
        <tr><td>Provider</td><td><select id="m-prov"><option value="voipms" ${sel(sms.provider, 'voipms')}>VoIP.ms</option><option value="webhook" ${sel(sms.provider, 'webhook')}>Webhook</option><option value="log" ${sel(sms.provider, 'log')}>Server log (testing only)</option><option value="none" ${sel(sms.provider, 'none')}>Off (authenticator only)</option></select></td></tr>
        <tr class="p-voipms"><td>API username</td><td><input id="m-vu" size="28" value="${esc(sms.voipms?.username || '')}"></td></tr>
        <tr class="p-voipms"><td>API password</td><td><input id="m-vp" type="password" size="28" value="${esc(sms.voipms?.password || '')}"></td></tr>
        <tr class="p-voipms"><td>Send from (DID)</td><td><input id="m-vd" size="16" value="${esc(sms.voipms?.did || '')}"></td></tr>
        <tr class="p-webhook"><td>Webhook URL</td><td><input id="m-wu" size="44" value="${esc(sms.webhook?.url || '')}"></td></tr>
        <tr class="p-webhook"><td>Authorization header</td><td><input id="m-wa" type="password" size="28" value="${esc(sms.webhook?.authorization || '')}"></td></tr>
        <tr><td></td><td><button type="submit">Save</button> <button type="button" id="m-test">Send me a test text</button> <span id="m-msg" class="small"></span></td></tr>
      </table></form></fieldset>

      <fieldset><legend>Email</legend><form id="mailf" novalidate><table class="form">
        <tr><td>Provider</td><td><select id="e-prov"><option value="smtp" ${sel(mail.provider, 'smtp')}>SMTP</option><option value="log" ${sel(mail.provider, 'log')}>Server log (testing only)</option><option value="none" ${sel(mail.provider, 'none')}>Off</option></select></td></tr>
        <tr class="e-smtp"><td>Server</td><td><input id="e-host" size="28" value="${esc(mail.host || '')}"> port <input id="e-port" size="5" value="${esc(mail.port || 587)}"> <select id="e-sec"><option value="starttls" ${sel(mail.security, 'starttls')}>STARTTLS</option><option value="tls" ${sel(mail.security, 'tls')}>TLS</option><option value="none" ${sel(mail.security, 'none')}>None</option></select></td></tr>
        <tr class="e-smtp"><td>Username</td><td><input id="e-user" size="28" value="${esc(mail.user || '')}"></td></tr>
        <tr class="e-smtp"><td>Password / token</td><td><input id="e-pass" type="password" size="28" value="${esc(mail.pass || '')}"></td></tr>
        <tr class="e-smtp"><td>Self-signed certificate</td><td><label><input type="checkbox" id="e-self" ${mail.allowSelfSigned ? 'checked' : ''}> Allow (Proton Mail Bridge)</label></td></tr>
        <tr class="e-any"><td>From address</td><td><input id="e-from" size="28" value="${esc(mail.from || '')}"> name <input id="e-name" size="20" value="${esc(mail.fromName || site.name)}"></td></tr>
        <tr><td></td><td><button type="submit">Save</button> <button type="button" id="e-test">Send me a test email</button> <span id="e-msg" class="small"></span></td></tr>
      </table></form></fieldset>

      <fieldset><legend>Reverse proxy (Caddyfile)</legend>
        <p class="small" style="margin-top:0">Generated from your apps. Put it where Caddy reads its config and reload Caddy after adding apps.</p>
        <pre id="caddy">Loading…</pre>
        <button type="button" id="c-copy">Copy</button>
      </fieldset>`;
  }
  function bindSettings() {
    const smsBody = () => ({ provider: $('#m-prov').value, voipms: { username: $('#m-vu').value, password: $('#m-vp').value, did: $('#m-vd').value }, webhook: { url: $('#m-wu').value, authorization: $('#m-wa').value } });
    const mailBody = () => ({ provider: $('#e-prov').value, host: $('#e-host').value, port: $('#e-port').value, security: $('#e-sec').value, user: $('#e-user').value, pass: $('#e-pass').value, allowSelfSigned: $('#e-self').checked, from: $('#e-from').value, fromName: $('#e-name').value });
    const showSms = () => { const p = $('#m-prov').value; $$('.p-voipms').forEach((r) => { r.style.display = p === 'voipms' ? '' : 'none'; }); $$('.p-webhook').forEach((r) => { r.style.display = p === 'webhook' ? '' : 'none'; }); };
    const showMail = () => { const p = $('#e-prov').value; $$('.e-smtp').forEach((r) => { r.style.display = p === 'smtp' ? '' : 'none'; }); $$('.e-any').forEach((r) => { r.style.display = p === 'none' ? 'none' : ''; }); };
    $('#m-prov').onchange = showSms; $('#e-prov').onchange = showMail; showSms(); showMail();
    const run = async (msgEl, label, fn) => { const el = $(msgEl); el.textContent = label; el.className = 'small'; try { await fn(); el.textContent = 'Done.'; } catch (e) { el.textContent = e.message; el.className = 'err'; el.style.display = 'inline'; } };
    bindSubmit($('#sf'), () => run('#s-msg', 'Saving…', () => api('PUT', '/api/admin/settings/security', {
      maxFailedAttempts: $('#s-max').value, lockoutMode: $('#s-mode').value, cooldownMinutes: $('#s-cool').value, idleMinutes: $('#s-idle').value, presenceMinutes: $('#s-pres').value,
      maxSessionHours: $('#s-maxh').value, smsOnNewDevice: $('#s-sms').checked, deviceTrustDays: $('#s-trust').value, inviteMinutes: $('#s-inv').value, elevationMinutes: 15,
    })));
    bindSubmit($('#smsf'), () => run('#m-msg', 'Saving…', () => api('PUT', '/api/admin/settings/sms', smsBody())));
    $('#m-test').onclick = () => run('#m-msg', 'Sending…', () => api('POST', '/api/admin/settings/test-sms', smsBody()));
    bindSubmit($('#mailf'), () => run('#e-msg', 'Saving…', () => api('PUT', '/api/admin/settings/mail', mailBody())));
    $('#e-test').onclick = () => run('#e-msg', 'Sending…', () => api('POST', '/api/admin/settings/test-mail', mailBody()));
    fetch('/api/admin/caddyfile', { credentials: 'same-origin' }).then((r) => r.text()).then((t) => { $('#caddy').textContent = t; });
    $('#c-copy').onclick = async (e) => {
      const ok = await copyText($('#caddy').textContent);
      e.target.textContent = ok ? 'Copied' : 'Copy failed';
      if (ok) api('POST', '/api/admin/caddyfile/applied', {}).catch(() => {});   // clears the Pending actions reminder
    };
  }

  // ---------- News Sender ----------
  async function newsPage(notice) {
    let d;
    try { d = await load('/api/admin/news/outbox'); } catch { return; }
    const toLabel = { subscribers: 'Newsletter subscribers', all: 'All users', me: 'Test to self' };
    app().innerHTML = `${hdr(true)}<div class="adm-wrap">
      <div class="adm-title"><h1>News Sender</h1><span class="meta">Sends from ${v('@' + (d.senders[0] || '').split('@')[1])} addresses</span></div>
      ${!d.mailEnabled ? `<div class="err" style="margin:0 0 10px">Email isn’t set up yet.${owner ? ' Add it in the admin console under Settings.' : ' Ask the owner to set it up.'}</div>` : ''}
      ${notice ? `<div class="adm-ok">${esc(notice)}</div>` : ''}
      <fieldset><legend>New message</legend>
        <form id="nf" novalidate><table class="form">
          <tr><td><label for="nf-from">From</label></td><td><select id="nf-from">${d.senders.map((a) => `<option value="${esc(a)}">${esc(site.name)} &lt;${esc(a)}&gt;</option>`).join('')}</select></td></tr>
          <tr><td>To</td><td><label><input type="radio" name="to" value="subscribers" checked> Newsletter subscribers (${d.audience.subscribers})</label><br><label><input type="radio" name="to" value="all"> All users (${d.audience.all})</label><br><label><input type="radio" name="to" value="me"> Test to myself (${v(d.audience.me)})</label></td></tr>
          <tr><td><label for="nf-subj">Subject</label></td><td><input id="nf-subj" maxlength="140" style="width:100%;max-width:520px"></td></tr>
          <tr><td><label for="nf-body">Message</label></td><td><textarea id="nf-body" rows="9" style="width:100%;max-width:640px"></textarea></td></tr>
          <tr><td></td><td><label><input type="checkbox" id="nf-feed" checked> Also post to the news feed (bell icon on the launcher). Tests are never posted.</label></td></tr>
          <tr><td></td><td><button type="submit">Send</button> <span class="err" id="nerr" style="display:inline;margin-left:8px"></span></td></tr>
        </table></form>
        <p class="small">Each person gets their own copy, so nobody sees anyone else’s address. Emails to everyone include a line on how to turn news emails off.</p>
      </fieldset>
      <fieldset><legend>Sent (${d.outbox.length})</legend>
        ${d.outbox.length ? `<table class="tbl"><thead><tr><th>Sent (UTC)</th><th>From</th><th>To</th><th class="num">Recipients</th><th class="num">Delivered</th><th>Subject</th><th>News feed</th><th>Actions</th></tr></thead><tbody>
        ${d.outbox.map((m) => `<tr><td class="nowrap">${utc(m.created_at)}</td><td>${v(m.sender)}</td><td class="nowrap">${toLabel[m.audience] || esc(m.audience)}</td><td class="num">${m.recipients}</td><td class="num">${m.delivered}${m.failed ? ` <span class="st-bad">(${m.failed} failed)</span>` : ''}</td><td>${v(m.subject)}</td><td>${m.feed ? 'Posted' : '&ndash;'}</td><td><button type="button" data-act="viewmail" data-id="${esc(m.id)}">View</button></td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">Nothing sent yet.</div>'}
      </fieldset>${foot}</div>`;
    newsPage.outbox = d.outbox;
    bindSubmit($('#nf'), async () => {
      $('#nerr').textContent = '';
      const to = $('input[name=to]:checked', $('#nf')).value;
      const body = { from: $('#nf-from').value, to, subject: $('#nf-subj').value, body: $('#nf-body').value, feed: $('#nf-feed').checked };
      const b = $('#nf button[type=submit]'); b.disabled = true; b.textContent = 'Sending…';
      try {
        const r = await api('POST', '/api/admin/news/send', body);
        newsPage(`Sent to ${r.delivered} of ${r.recipients} ${r.recipients === 1 ? 'recipient' : 'recipients'}${r.feed ? ' and posted to the news feed' : ''}.`);
      } catch (e) { $('#nerr').textContent = e.message; b.disabled = false; b.textContent = 'Send'; }
    });
  }

  function openMail(m) {
    const ov = document.createElement('div');
    ov.className = 'overlay ask mail-ov';
    ov.innerHTML = `<div class="mailpop" role="dialog" aria-modal="true" aria-label="${esc(m.subject)}">
      <div class="mp-bar"><span>${esc(m.subject)}</span><button type="button" aria-label="Close">&times;</button></div>
      <table class="mp-meta"><tr><td>From:</td><td>${esc(site.name)} &lt;${esc(m.sender)}&gt;</td></tr><tr><td>Sent:</td><td>${esc(new Date(m.created_at).toLocaleString())}</td></tr><tr><td>Recipients:</td><td>${m.recipients}</td></tr></table>
      <div class="mp-body">${esc(m.body)}</div></div>`;
    document.body.appendChild(ov);
    const close = () => { ov.remove(); document.removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', key, true);
    $('.mp-bar button', ov).onclick = close;
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  }

  // ---------- actions ----------
  async function act(name, d, el) {
    const vu = v(d.u || '');
    const busyEl = () => { if (el && document.body.contains(el)) { el.disabled = true; if (el.tagName === 'SELECT') el.options[0].textContent = 'Working…'; else el.textContent = 'Working…'; } };
    try {
      switch (name) {
        case 'logout': await api('POST', '/api/auth/logout', {}).catch(() => {}); return go('/?bye=1');
        case 'refresh': break;
        case 'actpost':
          if (d.confirm && !(await ask({ title: 'Are you sure?', msg: d.confirm, ok: 'Yes' }))) return;
          busyEl(); await api('POST', d.url, {}); break;
        case 'actscroll': $(`#${d.to}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return;
        case 'actdismiss': busyEl(); await api('POST', `/api/admin/actions/${encodeURIComponent(d.id)}/dismiss`, {}); break;
        case 'actrestore': await api('POST', '/api/admin/actions/restore', {}); break;
        case 'vidpick': { const f = $('#vidfile'); f.dataset.step = d.id; f.click(); return; }
        case 'vidcancel': { const up = UPLOADS[d.id]; delete UPLOADS[d.id]; up?.xhr.abort(); break; }
        case 'viddel':
          if (!(await ask({ title: 'Remove video', msg: 'Remove this step’s video? The tour shows the step without one until you upload another.', ok: 'Remove', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/tour/videos/${encodeURIComponent(d.id)}`); break;
        case 'upcheck': busyEl(); await api('POST', '/api/admin/update/check', {}); break;
        case 'upgo': {
          if (!(await ask({ title: 'Update the portal', msg: 'Download the newest version and restart the portal with it? It takes a minute or two. People stay signed in; pages that are open reconnect by themselves.', ok: 'Update now' }))) return;
          busyEl();
          const r = await api('POST', '/api/admin/update', {});
          UPDATING = { from: r.current.revision, note: 'Asked the updater to download the new version…' };
          render();
          return waitForUpdate(r.current.revision);
        }
        case 'viewmail': { const m = (newsPage.outbox || []).find((x) => x.id === d.id); if (m) openMail(m); return; }
        case 'unlock': case 'confirm': case 'forget-devices': busyEl(); await api('POST', `/api/admin/users/${d.id}/${name}`, {}); break;
        case 'messages-on': case 'messages-off':
          busyEl(); await api('PATCH', `/api/admin/users/${d.id}`, { messagesOn: name === 'messages-on' }); break;
        case 'role': {
          const r = await ask({ title: 'Change role', msgHTML: `Choose a new role for ${vu}.`, input: 'user', options: [{ value: 'admin', label: 'Administrator' }, { value: 'user', label: 'User' }], ok: 'Save' });
          if (r == null) return; busyEl(); await api('PATCH', `/api/admin/users/${d.id}`, { role: r }); break;
        }
        case 'quota': {
          const nc = await ask({ title: 'Storage quotas', msgHTML: `Nextcloud quota for ${vu}, in GB. Single sign-on passes it to Nextcloud.`, input: '20', ok: 'Next' });
          if (nc == null) return;
          const im = await ask({ title: 'Storage quotas', msgHTML: `Immich quota for ${vu}, in GB.`, input: '50', ok: 'Save' });
          if (im == null) return; busyEl(); await api('PATCH', `/api/admin/users/${d.id}`, { nextcloudGb: nc, immichGb: im }); break;
        }
        case 'credits': {
          const n = await ask({ title: 'AI credit limit', msgHTML: `Monthly AI credit limit for ${vu}.`, input: '1000', ok: 'Save' });
          if (n == null) return; busyEl(); await api('PATCH', `/api/admin/users/${d.id}`, { creditLimit: Number(n) }); break;
        }
        case 'reset-totp': {
          if (!(await ask({ title: 'Reset TOTP', msgHTML: `Reset TOTP for ${vu}? They’re signed out and need the new key to sign in again.`, ok: 'Reset TOTP', danger: true }))) return;
          busyEl();
          const r = await api('POST', `/api/admin/users/${d.id}/reset-totp`, {});
          await ask({ title: 'New authenticator key', msgHTML: `Give this key to ${vu} in person. It won’t be shown again.<br><br><code>${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</code>`, ok: 'Done', cancel: null });
          break;
        }
        case 'remove-passkeys':
          if (!(await ask({ title: 'Remove passkeys', msgHTML: `Remove all of ${vu}’s passkeys? They sign in with their password and authenticator code instead, and can add new passkeys afterwards. Use this if a phone or computer with a passkey is lost.`, ok: 'Remove passkeys', danger: true }))) return;
          busyEl(); await api('POST', `/api/admin/users/${d.id}/remove-passkeys`, {}); break;
        case 'end-sessions':
          if (!(await ask({ title: 'End all sessions', msgHTML: `Sign ${vu} out everywhere?`, ok: 'End sessions', danger: true }))) return;
          busyEl(); await api('POST', `/api/admin/users/${d.id}/end-sessions`, {}); if (d.u === me.username) return go('/'); break;
        case 'delete':
          if (!(await ask({ title: 'Delete user', msgHTML: `Delete ${vu}? This can’t be undone. Their accounts inside Nextcloud, Immich and other apps aren’t touched; remove those in each app.`, ok: 'Delete user', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/users/${d.id}`); break;
        case 'approve': busyEl(); await api('POST', `/api/admin/signups/${d.id}/approve`, {}); break;
        case 'deny':
          if (!(await ask({ title: 'Deny sign-up', msg: 'Deny this sign-up request? Its sign-up code is revoked.', ok: 'Deny', danger: true }))) return;
          busyEl(); await api('POST', `/api/admin/signups/${d.id}/deny`, {}); break;
        case 'drop-signup': busyEl(); await api('DELETE', `/api/admin/signups/${d.id}`); break;
        case 'gencode': {
          const def = +d.def || 10, max = +d.max || 43200;
          const lengths = [def, 60, 1440, 10080, max].filter((m, i, all) => m <= max && all.indexOf(m) === i);
          const minutes = await ask({
            title: 'New sign-up code',
            msgHTML: 'How long should it work? Choose longer if you’re sending it by email or post. It still works only once, and you approve each sign-up.',
            input: String(def), options: lengths.map((m) => ({ value: String(m), label: duration(m) + (m === def ? ' (the default)' : '') })), ok: 'Generate',
          });
          if (minutes == null) return;
          busyEl();
          const r = await api('POST', '/api/admin/invites', { minutes: +minutes });
          NEWCODE = { code: r.code, expiresAt: r.expiresAt, signUpUrl: r.signUpUrl, confirmEmail: r.confirmEmail };
          break;
        }
        case 'printcode': if (NEWCODE) printSlip(codeSlip(NEWCODE)); return;
        case 'newstarter': {
          const username = await ask({ title: 'New account', msgHTML: 'Choose their username. You’ll get a temporary password to give them with it. When they sign in, they add their own details, choose their own password and set up an authenticator.', input: '', ok: owner ? 'Next' : 'Create account' });
          if (username == null || !username.trim()) return;
          let role = 'user';
          if (owner) {
            role = await ask({ title: 'New account', msgHTML: `Role for <b>${esc(username.trim().toLowerCase())}</b>`, input: 'user', options: [{ value: 'user', label: 'User' }, { value: 'admin', label: 'Administrator' }], ok: 'Create account' });
            if (role == null) return;
          }
          busyEl();
          const r = await api('POST', '/api/admin/starters', { username: username.trim(), role });
          NEWSTARTER = { id: r.starter.id, username: r.starter.username, expiresAt: r.starter.expiresAt, password: r.password, signInUrl: r.signInUrl, confirmEmail: r.confirmEmail };
          break;
        }
        case 'dropstarter':
          if (!(await ask({ title: 'Cancel new account', msgHTML: `Cancel the account for <b>${vu}</b>? Its temporary password stops working, and if they’ve started filling it in, that stops too.`, ok: 'Cancel account', cancel: 'Keep it', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/starters/${encodeURIComponent(d.id)}`); break;
        case 'copycode': { const ok = await copyText(d.code); el.textContent = ok ? 'Copied' : 'Copy failed'; return; }
        case 'printstarter': {
          if (NEWSTARTER) printSlip(starterSlip(NEWSTARTER));
          return;
        }
        case 'revoke':
          if (!(await ask({ title: 'Revoke sign-up code', msgHTML: `Revoke <code>${esc(d.code)}</code>? It stops working immediately.`, ok: 'Revoke', danger: true }))) return;
          busyEl(); await api('POST', `/api/admin/invites/${encodeURIComponent(d.code)}/revoke`, {}); break;
        case 'gateway': {
          const labels = { full: 'Every request', web: 'Web UI only (paths its apps use are let through)', off: 'Off (the app’s own sign-in only)' };
          const r = await ask({ title: 'Gateway check', msgHTML: 'Which requests Caddy checks with the portal first. Afterwards, copy the new Caddyfile from <b>Settings</b> and reload Caddy.', input: d.cur, options: d.modes.split(',').map((m) => ({ value: m, label: labels[m] })), ok: 'Save' });
          if (r == null || r === d.cur) return;
          busyEl(); await api('PATCH', `/api/admin/apps/${encodeURIComponent(d.id)}`, { protect: r }); break;
        }
        case 'restoreapp':
          busyEl(); await api('POST', `/api/admin/apps/builtin/${encodeURIComponent(d.id)}`); break;
        case 'delapp':
          if (!(await ask({ title: 'Remove application', msg: d.id === 'messages' ? 'Remove Messages from every user’s launcher? This turns messaging off for everyone until you put it back. Conversations are kept.' : d.sso === 'true' ? 'Remove this app? Its tile goes, and it can no longer sign anyone in with the portal.' : 'Remove this app from every user’s launcher?', ok: 'Remove', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/apps/${encodeURIComponent(d.id)}`); if (SSO_OPEN === d.id) SSO_OPEN = null; break;
        case 'visible': {
          const cur = `${d.adm === 'true' ? 'adm' : 'all'}-${d.tile === 'true' ? 'tile' : 'none'}`;
          const r = await ask({ title: 'Who can use it', msgHTML: 'Who can open this app, sign in to it with the portal and get through its gateway check, and whether it has a tile on their launcher.', input: cur,
            options: [{ value: 'all-tile', label: 'All users, with a launcher tile' }, { value: 'all-none', label: 'All users, no tile' }, { value: 'adm-tile', label: 'Administrators only, with a tile' }, { value: 'adm-none', label: 'Administrators only, no tile' }], ok: 'Save' });
          if (r == null || r === cur) return;
          busyEl(); await api('PATCH', `/api/admin/apps/${encodeURIComponent(d.id)}`, { adminOnly: r.startsWith('adm'), onLauncher: r.endsWith('tile') }); break;
        }
        case 'ssoopen': SSO_OPEN = d.id; await render(); $('#ssop')?.scrollIntoView({ block: 'start' }); return;
        case 'ssoclose': SSO_OPEN = null; break;
        case 'ssosecret':
          if (!(await ask({ title: 'New client secret', msg: 'Make a new secret for this app? The old one stops working at once, so paste the new one into the app’s settings straight away.', ok: 'Make a new secret', danger: true }))) return;
          busyEl(); await api('POST', `/api/admin/apps/${encodeURIComponent(d.id)}/sso/secret`, {}); break;
        case 'ssooff':
          if (!(await ask({ title: 'Turn off single sign-on', msg: 'Turn off single sign-on for this app? Its client ID and secret stop working at once. People who are signed in to it stay signed in until the app’s own session ends. Turning it on again makes a new client ID.', ok: 'Turn off', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/apps/${encodeURIComponent(d.id)}/sso`); break;
        case 'kill': {
          const own = d.self === 'true';
          if (!(await ask({ title: 'End session', msg: own ? 'This is your current session. You’ll be signed out. Continue?' : 'End this session? The person is signed out immediately.', ok: 'End session', danger: true }))) return;
          busyEl(); await api('DELETE', `/api/admin/sessions/${encodeURIComponent(d.id)}`); if (own) return go('/'); break;
        }
        default: return;
      }
    } catch (e) {
      if (e.code === 'elevation_required') return gate('Elevated access expired. Enter a new code to continue.');
      if (e.status === 401) return endedSession(e);
      await ask({ title: 'That didn’t work', msg: e.message || 'Something went wrong.', ok: 'OK', cancel: null });
    }
    render();
  }
}
