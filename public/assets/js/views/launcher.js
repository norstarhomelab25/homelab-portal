import { $, $$, esc, api, ApiError, go, on, every, later, sleep, svg, EMBLEM, busy, overlay, ask, scrollHint, initials, firstName, ROLE, setMotionPref, app, bindSubmit,
  passkeysWork, passkeyCreate, passkeyProblem, passkeysAccepted } from '../core.js';
import { site } from '../site.js';
import { openMessages } from './messages.js';
import { openTour } from './tour.js';

// Inside the phone app there are no tabs: apps open in the same view and its bar brings you back.
const IN_APP = /HomelabPortalApp\//.test(navigator.userAgent);

export function endedSession(err) {
  const reason = err?.body?.reason;
  go(reason === 'revoked' ? '/blocked?reason=revoked' : reason === 'expired' ? '/blocked?reason=expired' : '/', { replace: true });
}
/** Presence heartbeat: tells the server a portal page is still open (doesn't count as activity). */
export function heartbeat() {
  const ping = () => api('POST', '/api/session/ping', {}, { headers: { 'x-heartbeat': '1' } }).catch((e) => { if (e instanceof ApiError && e.status === 401) endedSession(e); });
  every(60_000, ping);
  on(document, 'visibilitychange', () => { if (!document.hidden) ping(); });
}

export async function viewLaunch() {
  let me;
  try { me = await api('GET', '/api/me'); } catch (e) { return endedSession(e); }
  document.body.classList.add('home');
  setMotionPref(me.user.prefs.motion);
  heartbeat();

  let page = 0, menuOpen = false, bellOpen = false, openNews = null, news = [], intro = true;
  const calcPer = () => { const w = innerWidth; return w >= 980 ? { cols: 4, n: 8 } : w >= 640 ? { cols: 3, n: 6 } : { cols: 2, n: 6 }; };
  let per = calcPer();

  app().innerHTML = `
    <div class="launch">
      <header class="topbar">
        <a class="brand" href="/launch" aria-label="${esc(site.name)} home">${EMBLEM}<span>${esc(site.name)}</span></a>
        <div class="topright"><div class="bellwrap" id="bell"></div><div class="usermenu" id="um"></div></div>
      </header>
      <main class="stage">
        <div class="greet"><p class="eyebrow" id="greet"></p><h1>${esc(firstName(me.user.name))}</h1></div>
        <div class="carousel">
          <button class="navbtn" id="prev" type="button" aria-label="Previous page">${svg('chevL')}</button>
          <div class="pages" id="pages"></div>
          <button class="navbtn" id="next" type="button" aria-label="Next page">${svg('chevR')}</button>
        </div>
        <div class="dots" id="dots" role="tablist" aria-label="App pages"></div>
      </main>
      <footer class="footbar">
        <div class="foot-left"><a class="lnk" href="/about">About</a><span aria-hidden="true">·</span><button class="tourbtn" id="tourbtn" type="button">${svg('play')}Take a tour</button></div>
        <div class="clock" id="clock"></div>
      </footer>
    </div>`;

  // ---------- tiles ----------
  function renderGrid(dir) {
    const apps = me.apps;
    const pages = Math.max(1, Math.ceil(apps.length / per.n));
    page = Math.min(page, pages - 1);
    const slice = apps.slice(page * per.n, (page + 1) * per.n);
    const introNow = intro; intro = false;
    $('#pages').innerHTML = apps.length ? `<div class="grid ${dir ? 'in-' + dir : introNow ? 'intro' : ''}" style="--cols:${per.cols}">${slice.map((a, i) => `
      <button class="tile" type="button" data-app="${esc(a.id)}" style="--i:${i}">
        ${a.adminOnly ? '<span class="tag admin">Admin</span>' : ''}
        <span class="tile-corner tl" aria-hidden="true"></span><span class="tile-corner" aria-hidden="true"></span>
        ${a.id === 'messages' ? msgBadge() : ''}
        <span class="tile-icon">${svg(a.icon)}</span>
        <span class="tile-name">${esc(a.name)}</span>
        <span class="tile-sub">${esc(a.description || '')}</span>
      </button>`).join('')}</div>` : '<p class="muted" style="text-align:center">No apps yet. An administrator can add them in the admin console.</p>';
    const prev = $('#prev'), next = $('#next');
    prev.disabled = page === 0; next.disabled = page >= pages - 1;
    prev.style.visibility = next.style.visibility = pages > 1 ? 'visible' : 'hidden';
    $('#dots').innerHTML = pages > 1 ? Array.from({ length: pages }, (_, i) => `<button type="button" role="tab" aria-selected="${i === page}" aria-label="Page ${i + 1} of ${pages}" class="${i === page ? 'on' : ''}" data-p="${i}"></button>`).join('') : '';
    $$('#dots button').forEach((b) => { b.onclick = () => setPage(+b.dataset.p); });
    $$('.tile').forEach((t) => {
      t.onclick = async () => {
        if (t.classList.contains('pressed') || $('.overlay')) return;
        const a = me.apps.find((x) => x.id === t.dataset.app); if (!a) return;
        // Apps open in a new tab so the launcher stays put. Opened straight from the click so pop-up
        // blockers allow it; noopener means the app's tab can't reach back into this one.
        const newTab = a.kind !== 'builtin' && !IN_APP && me.user.prefs.newTab !== false;
        if (newTab) window.open(a.url, '_blank', 'noopener');
        t.classList.add('pressed'); await sleep(200); t.classList.remove('pressed');
        if (!newTab) launch(a, t);
      };
    });
  }
  function setPage(p) {
    const pages = Math.max(1, Math.ceil(me.apps.length / per.n));
    const np = Math.max(0, Math.min(pages - 1, p)); if (np === page) return;
    const dir = np > page ? 'next' : 'prev'; page = np; renderGrid(dir);
  }
  $('#prev').onclick = () => setPage(page - 1);
  $('#next').onclick = () => setPage(page + 1);
  on(window, 'resize', () => { const n = calcPer(); if (n.n !== per.n || n.cols !== per.cols) { per = n; renderGrid(); } });
  on(document, 'keydown', (e) => {
    if ($('.overlay') || menuOpen || bellOpen || /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
    if (e.key === 'ArrowRight') setPage(page + 1);
    if (e.key === 'ArrowLeft') setPage(page - 1);
  });
  let sx = null;
  $('#pages').addEventListener('pointerdown', (e) => { sx = e.clientX; });
  $('#pages').addEventListener('pointerup', (e) => { if (sx == null) return; const dx = e.clientX - sx; sx = null; if (Math.abs(dx) > 60) setPage(page + (dx < 0 ? 1 : -1)); });

  function launch(a, fromEl) {
    if (a.kind === 'builtin') {
      if (a.id === 'admin') return go('/admin');
      if (a.id === 'news') return go('/news-sender');
      if (a.id === 'chat') return openChat(fromEl);
      if (a.id === 'messages') return openMsgs(fromEl);
      return;
    }
    const { ov, close } = overlay(`
      <div class="card frame launchcard" role="dialog" aria-modal="true" aria-labelledby="lch">
        <div class="tile-icon">${svg(a.icon)}</div>
        <h2 id="lch">Opening ${esc(a.name)}</h2>
        <code class="lc-url">${esc(a.url)}</code>
        <ol class="lc-steps"><li>Checking your sign-in</li><li>Handing off to ${esc(a.name)}</li></ol>
        <button class="btn ghost block" id="lcb" type="button">Cancel</button>
      </div>`, fromEl);
    $('#lcb', ov).onclick = close;
    const lis = $$('.lc-steps li', ov); let i = 0, cancelled = false;
    $('#lcb', ov).addEventListener('click', () => { cancelled = true; });
    const stepf = () => {
      lis.forEach((l, j) => { l.className = j < i ? 'done' : j === i ? 'on' : ''; });
      if (i < lis.length) { i++; later(450, stepf); } else if (!cancelled) location.assign(a.url);
    };
    stepf();
  }

  // ---------- messages ----------
  // The unread count shows on the Messages tile. It's checked quietly (x-heartbeat), so a launcher left open
  // doesn't count as activity.
  const msgBadge = () => { const n = me.messages?.unread || 0; return n ? `<span class="tile-badge" aria-label="${n} unread">${n > 9 ? '9+' : n}</span>` : ''; };
  function paintMsgBadge() {
    const t = $('.tile[data-app="messages"]'); if (!t) return;
    $('.tile-badge', t)?.remove();
    t.insertAdjacentHTML('afterbegin', msgBadge());
    t.setAttribute('aria-label', `Messages${me.messages?.unread ? `, ${me.messages.unread} unread` : ''}`);
  }
  let msgWinOpen = false;
  async function checkMessages() {
    if (!me.messages || msgWinOpen || document.hidden) return;
    try { const r = await api('GET', '/api/messages/unread', undefined, { headers: { 'x-heartbeat': '1' } }); Object.assign(me.messages, r); paintMsgBadge(); }
    catch (e) { if (e instanceof ApiError && e.status === 401) endedSession(e); else if (e instanceof ApiError && e.status === 404) { me.messages = null; paintMsgBadge(); } }
  }
  function openMsgs(fromEl) {
    msgWinOpen = true;
    openMessages({
      me, fromEl, onEnded: endedSession,
      onChange: (st) => { if (!me.messages) return; const was = me.messages.on; Object.assign(me.messages, st); paintMsgBadge(); if (was !== st.on) renderMenu(); },
      onClosed: () => { msgWinOpen = false; checkMessages(); },
    });
  }

  // ---------- chat (Ollama) ----------
  function openChat(fromEl) {
    const { ov, close } = overlay(`
      <section class="card frame win" role="dialog" aria-modal="true" aria-label="Chat">
        <header class="win-bar"><span class="win-title">${svg('chat')} Chat <span class="live" title="Running"></span></span><span class="win-meta">Local AI on your server</span><button class="xbtn" type="button" aria-label="Close">${svg('x')}</button></header>
        <div class="win-body">
          <div class="subbar"><span>Your messages stay on this server</span><span id="cred"></span></div>
          <div class="chat-log" id="log"><div class="msg ai">Hi ${esc(firstName(me.user.name))}. Ask me anything.</div></div>
          <form class="chat-form" id="cf"><label class="sr" for="ci">Message</label><input class="input" id="ci" placeholder="Message Chat" autocomplete="off"><button class="btn primary" type="submit">Send</button></form>
        </div>
      </section>`, fromEl);
    $('.xbtn', ov).onclick = close;
    const history = [];
    const showCredits = (c) => { $('#cred', ov).textContent = c.limit == null ? 'Unlimited credits' : `${c.left.toLocaleString()} credits left`; };
    showCredits(me.user.credits);
    const logEl = $('#log', ov), ci = $('#ci', ov); ci.focus();
    bindSubmit($('#cf', ov), async () => {
      const text = ci.value.trim(); if (!text) return;
      ci.value = '';
      history.push({ role: 'user', content: text });
      logEl.insertAdjacentHTML('beforeend', `<div class="msg me">${esc(text)}</div><div class="msg ai typing">Thinking…</div>`);
      logEl.scrollTop = logEl.scrollHeight;
      const typing = $('.typing', logEl);
      try {
        const r = await api('POST', '/api/chat', { messages: history });
        history.push({ role: 'assistant', content: r.reply });
        typing.className = 'msg ai'; typing.textContent = r.reply;
        me.user.credits = r.credits; showCredits(r.credits);
      } catch (e) { typing.className = 'msg ai'; typing.textContent = e instanceof ApiError ? e.message : 'Couldn’t reach the server.'; history.pop(); }
      logEl.scrollTop = logEl.scrollHeight;
    });
  }

  // ---------- account menu ----------
  function meter(label, used, quota, unit) {
    if (unit === 'GB') {
      return quota == null
        ? `<div class="meter"><div class="meter-row"><span>${label}</span><span class="num">unlimited</span></div></div>`
        : `<div class="meter"><div class="meter-row"><span>${label}</span><span class="num">${quota} GB quota</span></div></div>`;
    }
    if (quota == null) return `<div class="meter"><div class="meter-row"><span>${label}</span><span class="num">${used.toLocaleString()} used · unlimited</span></div></div>`;
    const left = Math.max(0, quota - used), pct = Math.max(0, Math.min(100, (left / quota) * 100));
    return `<div class="meter"><div class="meter-row"><span>${label}</span><span class="num">${left.toLocaleString()} of ${quota.toLocaleString()} left</span></div><div class="track" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><i style="width:${pct}%"></i></div></div>`;
  }
  // ---------- passkeys (in the account menu) ----------
  const shortDay = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  function passkeysHTML() {
    const list = me.passkeys || [];
    if (!passkeysWork()) {
      return list.length ? `<p>You have ${list.length === 1 ? 'a passkey' : `${list.length} passkeys`}. They work in web browsers; in this app, sign in with your password and code.</p>` : '';
    }
    const rows = list.map((k) => `<div class="pk-row"><span class="pk-ic">${svg('passkey')}</span><span class="pk-t"><b>${esc(k.name)}</b><small>${k.synced ? 'Synced · ' : ''}Added ${shortDay(k.createdAt)}${k.lastUsedAt ? ` · Last used ${shortDay(k.lastUsedAt)}` : ''}</small></span>
        <button class="lnk" type="button" data-pkren="${k.id}" aria-label="Rename ${esc(k.name)}">Rename</button><button class="lnk" type="button" data-pkdel="${k.id}" aria-label="Remove ${esc(k.name)}">Remove</button></div>`).join('');
    return `${rows ? `<div class="pk-list">${rows}</div>` : ''}
      <button class="btn ghost sm" id="addpk" type="button">${svg('passkey')}<span>${list.length ? 'Add another passkey' : 'Add a passkey'}</span></button>
      <p class="fine">${list.length ? 'Sign in with your face, fingerprint or device PIN: no password or code. Add one on each device you use, or keep them in a password manager that syncs.' : 'Sign in with your face, fingerprint or device PIN instead of your password and code.'}</p>`;
  }
  /** "Confirm it's you" with a fresh authenticator code, when the sign-in was a while ago. */
  async function confirmIt() {
    let err = '';
    for (;;) {
      const asking = ask({ title: 'Confirm it’s you', msgHTML: `${err ? `<b class="ask-err">${esc(err)}</b><br>` : ''}Enter the current 6-digit code from your authenticator app. You signed in a while ago, and this makes sure nobody else using this device adds their own passkey.`, input: '', ok: 'Continue' });
      const box = $('#askin');
      if (box) Object.assign(box, { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, placeholder: '000000' });
      const code = await asking;
      if (code == null) return false;
      try { await api('POST', '/api/auth/verify', { code: code.replace(/\D/g, ''), clientTime: Date.now() }); return true; } catch (e) {
        if (e instanceof ApiError && e.code === 'locked') { go('/blocked?reason=locked'); return false; }
        if (e instanceof ApiError && e.code === 'signed_out') { endedSession(e); return false; }
        err = e instanceof ApiError ? e.message : 'Couldn’t reach the server. Try again.';
      }
    }
  }
  const keepScroll = () => { const y = $('#menu .menu-scroll')?.scrollTop || 0; renderMenu(); const m = $('#menu .menu-scroll'); if (m) m.scrollTop = y; };
  async function addPasskey(btn) {
    try {
      let o;
      try { o = await api('POST', '/api/me/passkeys/options', {}); } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'verify_required') throw e;
        if (!(await confirmIt())) return;
        o = await api('POST', '/api/me/passkeys/options', {});
      }
      const r = await busy(document.body.contains(btn) ? btn : null, 'Waiting for your device…', 0, async () => api('POST', '/api/me/passkeys', { response: await passkeyCreate(o) }));
      me.passkeys = r.passkeys; keepScroll();
      await ask({ title: 'Passkey added', msg: `“${r.added.name}” is ready. Next time, choose “Sign in with a passkey” on the sign-in page.`, ok: 'OK', cancel: null });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'signed_out') return endedSession(e);
      const msg = passkeyProblem(e);
      if (msg) await ask({ title: 'Passkey not added', msg, ok: 'OK', cancel: null });
    }
  }
  async function renamePasskey(id) {
    const k = (me.passkeys || []).find((x) => String(x.id) === String(id)); if (!k) return;
    const name = await ask({ title: 'Rename passkey', msg: 'A name that tells you where it is, like “My iPhone” or “Work laptop”.', input: k.name, ok: 'Save' });
    if (name == null || !name.trim()) return;
    try { me.passkeys = (await api('PATCH', `/api/me/passkeys/${k.id}`, { name })).passkeys; keepScroll(); } catch (e) { if (e instanceof ApiError) await ask({ title: 'Not renamed', msg: e.message, ok: 'OK', cancel: null }); }
  }
  async function removePasskey(id) {
    const k = (me.passkeys || []).find((x) => String(x.id) === String(id)); if (!k) return;
    if (!(await ask({ title: 'Remove passkey?', msg: `You won’t be able to sign in with “${k.name}” anymore. Your password and authenticator code still work, and you can add a new passkey any time.`, ok: 'Remove', danger: true }))) return;
    try {
      const r = await api('DELETE', `/api/me/passkeys/${k.id}`);
      me.passkeys = r.passkeys; passkeysAccepted(r); keepScroll();
    } catch (e) { if (e instanceof ApiError) await ask({ title: 'Not removed', msg: e.message, ok: 'OK', cancel: null }); }
  }

  function renderMenu() {
    const u = me.user, p = u.prefs;
    $('#um').innerHTML = `
      <button class="userchip" id="chip" type="button" aria-haspopup="true" aria-expanded="${menuOpen}" aria-controls="menu">
        <span class="avatar">${esc(initials(u.name))}</span><span class="who"><b>${esc(u.name)}</b><small>${ROLE[u.role]}</small></span>${svg('chevD')}
      </button>
      <div class="menu card frame" id="menu" role="menu" ${menuOpen ? '' : 'hidden'}><div class="menu-scroll">
        <div class="menu-head"><span class="avatar lg">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><span>@${esc(u.username)} · <span class="role ${u.role}">${ROLE[u.role]}</span></span></div></div>
        <div class="menu-sec"><h4>Storage</h4>${meter('Nextcloud', 0, u.quotas.nextcloudGb, 'GB')}${meter('Photos (Immich)', 0, u.quotas.immichGb, 'GB')}</div>
        <div class="menu-sec"><h4>AI credits</h4>${meter('This month', u.credits.used, u.credits.limit, 'credits')}</div>
        <div class="menu-sec"><h4>Preferences</h4>
          <label class="switch">24-hour clock<input type="checkbox" data-pref="h24" ${p.h24 ? 'checked' : ''}></label>
          <label class="switch">Reduce motion<input type="checkbox" data-pref="motion" ${p.motion ? 'checked' : ''}></label>
          ${IN_APP ? '' : `<label class="switch">Open apps in a new tab<input type="checkbox" data-pref="newTab" ${p.newTab !== false ? 'checked' : ''}></label>`}
          <label class="switch">News emails<input type="checkbox" id="newsletter" ${u.newsletter ? 'checked' : ''}></label>
          ${me.messages ? `<label class="switch">Messages<input type="checkbox" id="msgson" ${me.messages.on ? 'checked' : ''}></label>
          <p class="fine">${me.messages.on ? 'People here who have Messages on can message you.' : 'Turn on to message people here, and let them message you.'} Administrators can’t read your messages.</p>` : ''}
        </div>
        <div class="menu-sec"><h4>Security</h4>
          ${passkeysHTML()}
          <p>${me.session.trustedDevice ? 'This device is trusted, so text codes are skipped here. <button class="lnk" id="forget" type="button">Forget this device</button>' : 'This device isn’t trusted. You’ll get a text code each time you sign in here.'}</p>
          <p class="fine">Signed in with ${me.session.method === 'passkey' ? 'a passkey' : esc(me.session.method)}. You’re signed out after ${Math.round(me.security.idleMinutes / 60 * 10) / 10} hours idle, or when every ${esc(site.name)} page is closed.</p>
        </div>
        <nav class="menu-links">
          ${u.role !== 'user' ? `<a href="/admin" role="menuitem">${svg('gear')} Admin console</a>` : ''}
          <a href="/about" role="menuitem">${svg('info')} About ${esc(site.name)}</a>
          <button type="button" class="out" id="signout" role="menuitem">${svg('out')} Sign out</button>
        </nav>
      </div></div>`;
    $('#chip').onclick = (e) => { e.stopPropagation(); menuOpen = !menuOpen; if (menuOpen && bellOpen) { bellOpen = false; renderBell(); } renderMenu(); };
    $('#menu').addEventListener('click', (e) => e.stopPropagation());
    scrollHint($('#menu .menu-scroll'));
    $$('[data-pref]').forEach((i) => {
      i.onchange = async () => {
        u.prefs = { ...u.prefs, [i.dataset.pref]: i.checked };
        setMotionPref(u.prefs.motion); tick();
        api('PUT', '/api/me/prefs', u.prefs).catch(() => {});
      };
    });
    $('#newsletter').onchange = (e) => { u.newsletter = e.target.checked; api('PUT', '/api/me/newsletter', { subscribed: e.target.checked }).catch(() => {}); };
    const ms = $('#msgson');
    if (ms) ms.onchange = async () => {
      const want = ms.checked;
      if (!want && !(await ask({ title: 'Turn off Messages?', msg: 'Nobody will be able to message you, and you won’t be able to send messages, until you turn it back on. Your conversations stay.', ok: 'Turn off' }))) { ms.checked = true; return; }
      try { me.messages.on = (await api('PUT', '/api/messages/on', { on: want })).on; } catch { ms.checked = !want; return; }
      const y = $('#menu .menu-scroll').scrollTop; renderMenu(); $('#menu .menu-scroll').scrollTop = y;
    };
    const ap = $('#addpk');
    if (ap) ap.onclick = (e) => addPasskey(e.currentTarget);
    $$('[data-pkren]').forEach((b) => { b.onclick = () => renamePasskey(b.dataset.pkren); });
    $$('[data-pkdel]').forEach((b) => { b.onclick = () => removePasskey(b.dataset.pkdel); });
    const fg = $('#forget');
    if (fg) fg.onclick = async (e) => { await busy(e.currentTarget, 'Forgetting…', 450, () => api('POST', '/api/me/forget-device', {})); me.session.trustedDevice = false; renderMenu(); };
    $('#signout').onclick = async (e) => { await busy(e.currentTarget, 'Signing out…', 600, () => api('POST', '/api/auth/logout', {}).catch(() => {})); go('/?bye=1'); };
  }

  // ---------- news bell ----------
  async function loadNews() { try { news = (await api('GET', '/api/news')).items; } catch (e) { if (e instanceof ApiError && e.status === 401) endedSession(e); } renderBell(); }
  function renderBell() {
    const unread = news.filter((n) => !n.read).length;
    const snip = (t) => (t.length > 120 ? t.slice(0, 117).trimEnd() + '…' : t);
    const day = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
    $('#bell').innerHTML = `
      <button class="bellbtn" id="bellbtn" type="button" aria-haspopup="true" aria-expanded="${bellOpen}" aria-controls="np" aria-label="News${unread ? `, ${unread} unread` : ''}">${svg('bell')}${unread ? `<span class="badge">${unread > 9 ? '9+' : unread}</span>` : ''}</button>
      <div class="newspanel card frame" id="np" ${bellOpen ? '' : 'hidden'}><div class="np-scroll">
        <div class="np-head"><b>News</b>${unread ? '<button class="lnk" id="markall" type="button">Mark all as read</button>' : ''}</div>
        ${news.length ? news.map((n) => { const isOpen = openNews === n.id; return `
          <article class="np-item ${n.read ? '' : 'unread'} ${isOpen ? 'open' : ''}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-expanded="${isOpen}">
            <div class="np-meta">${n.read ? '' : '<span class="np-dot" aria-label="Unread"></span>'}${esc(day(n.at))} · ${esc(site.name)}</div>
            <h5>${esc(n.subject)}</h5>
            <p class="np-body">${esc(isOpen ? n.body : snip(n.body))}</p>
            ${!isOpen && n.body.length > 120 ? '<span class="np-more">Read more</span>' : ''}
          </article>`; }).join('') : `<p class="np-empty">No news yet. Updates from the ${esc(site.name)} newsletter will show up here.</p>`}
        <p class="np-foot">Newsletter subscribers also get these by email.</p>
      </div></div>`;
    $('#bellbtn').onclick = (e) => { e.stopPropagation(); bellOpen = !bellOpen; if (bellOpen && menuOpen) { menuOpen = false; renderMenu(); } renderBell(); };
    $('#np').addEventListener('click', (e) => e.stopPropagation());
    const markRead = (ids) => { news.forEach((n) => { if (ids.includes(n.id)) n.read = true; }); api('POST', '/api/news/read', { ids }).catch(() => {}); };
    const mk = $('#markall');
    if (mk) mk.onclick = async (e) => { await busy(e.currentTarget, 'Marking…', 350); markRead(news.map((n) => n.id)); renderBell(); };
    $$('.np-item').forEach((el) => {
      const toggle = () => { const id = el.dataset.id; openNews = openNews === id ? null : id; markRead([id]); const y = $('.np-scroll').scrollTop; renderBell(); $('.np-scroll').scrollTop = y; };
      el.onclick = toggle;
      el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
    });
    scrollHint($('.np-scroll'));
  }

  on(document, 'click', (e) => {
    if (e.target.closest?.('.overlay.ask')) return;   // answering a dialog the menu opened keeps the menu open
    if (menuOpen) { menuOpen = false; renderMenu(); } if (bellOpen) { bellOpen = false; renderBell(); }
  });
  on(document, 'keydown', (e) => {
    if (e.key !== 'Escape' || $('.overlay')) return;
    if (menuOpen) { menuOpen = false; renderMenu(); $('#chip').focus(); }
    if (bellOpen) { bellOpen = false; renderBell(); $('#bellbtn').focus(); }
  });

  // ---------- clock ----------
  function tick() {
    const d = new Date(), h24 = me.user.prefs.h24;
    const parts = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit', hour12: !h24 }).formatToParts(d);
    const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
    const dp = parts.find((p) => p.type === 'dayPeriod');
    $('#clock').innerHTML = `<div class="time">${esc(time)}${dp ? `<small>${esc(dp.value)}</small>` : ''}</div><div class="date">${esc(d.toLocaleDateString([], innerWidth < 640 ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}</div>`;
    const h = d.getHours();
    $('#greet').textContent = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }
  tick(); every(1000, tick);
  every(5 * 60_000, loadNews);
  every(30_000, checkMessages);
  on(document, 'visibilitychange', () => { if (!document.hidden) checkMessages(); });

  renderMenu(); renderBell(); renderGrid(); loadNews();

  // ---------- tour ----------
  $('#tourbtn').onclick = (e) => {
    if (menuOpen || bellOpen) { menuOpen = bellOpen = false; renderMenu(); renderBell(); }
    openTour(me, { fromEl: e.currentTarget, passkeys: passkeysWork() });
  };
}
