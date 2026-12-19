// The Messages window: private one-to-one conversations with other people here. Both people need Messages
// turned on (by themselves, or by an administrator for them). Administrators can't read anyone's messages.
import { $, $$, esc, api, ApiError, svg, overlay, ask, initials, firstName } from '../core.js';

const LIST_POLL = 10_000, THREAD_POLL = 4_000, MAX = 2000;
// Polls send x-heartbeat so an open Messages window doesn't keep you signed in forever.
const quiet = { headers: { 'x-heartbeat': '1' } };

/**
 * Opens the Messages window. `me` is the launcher's /api/me result; `onChange(state)` hears about the
 * unread count and the on/off switch so the tile badge and the account menu can follow; `onClosed` runs when
 * the window closes.
 */
export function openMessages({ me, fromEl, onChange, onClosed, onEnded, startWith }) {
  let view = 'list', withUser = null, timer = null, closed = false;
  let state = { on: !!me.messages?.on, unread: me.messages?.unread || 0, conversations: [] };
  let thread = { lastId: 0, seenUpTo: 0, canSend: false, with: null, messages: [] };

  const { ov, close } = overlay(`
    <section class="card frame win msgwin" role="dialog" aria-modal="true" aria-labelledby="mwt">
      <header class="win-bar"><span class="win-title" id="mwt">${svg('message')} Messages</span><span class="win-meta" id="mwm"></span><button class="xbtn" type="button" aria-label="Close">${svg('x')}</button></header>
      <div class="win-body" id="mwb"><div class="win-loading"><span class="spin" aria-hidden="true"></span>Loading…</div></div>
    </section>`, fromEl, () => { closed = true; clearTimeout(timer); onClosed?.(); });
  $('.xbtn', ov).onclick = close;
  const body = $('#mwb', ov);
  const h24 = () => !!me.user.prefs.h24;
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !h24() });
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const when = (t) => (sameDay(t, Date.now()) ? clock(t) : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' }));
  const dayLabel = (t) => (sameDay(t, Date.now()) ? 'Today' : sameDay(t, Date.now() - 86400e3) ? 'Yesterday' : new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
  const snip = (s, n = 80) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s).replace(/\s+/g, ' ');
  const tell = () => onChange?.({ on: state.on, unread: state.unread });
  const schedule = (fn, ms) => { clearTimeout(timer); if (!closed) timer = setTimeout(fn, ms); };
  const failed = (e) => {
    if (e instanceof ApiError && e.status === 401) { close(); onEnded?.(e); return true; }
    if (e instanceof ApiError && e.status === 404 && e.body?.error === 'no_messages') {
      body.innerHTML = `<div class="msg-empty"><p>Messages has been turned off on this server.</p></div>`;
      clearTimeout(timer); return true;
    }
    return false;
  };

  // ---------- conversation list ----------
  async function loadList({ silent = false } = {}) {
    try {
      const r = await api('GET', '/api/messages', undefined, silent ? quiet : {});
      if (closed || view !== 'list') return;
      state = r; tell(); renderList();
    } catch (e) { if (!failed(e) && !silent) body.innerHTML = `<div class="msg-empty"><p>${esc(e instanceof ApiError ? e.message : 'Couldn’t reach the server.')}</p></div>`; }
    if (view === 'list') schedule(() => loadList({ silent: true }), LIST_POLL);
  }
  function renderList() {
    $('#mwm', ov).textContent = state.on ? 'Only you and the person you’re talking to can read these' : '';
    const conv = state.conversations;
    const y = $('.msg-list', body)?.scrollTop || 0;
    body.innerHTML = `
      ${state.on ? `
        <div class="subbar"><button class="btn primary sm" id="mnew" type="button">New message</button>
          <label class="switch msg-switch">Messages on<input type="checkbox" id="mon" checked></label></div>` : `
        <div class="msg-off">
          <div class="tile-icon">${svg('message')}</div>
          <h3>Messages is off</h3>
          <p>Turn it on to send private messages to other people here who have it on too. You can turn it off again any time, and only people who have it on can message you.</p>
          <button class="btn primary" id="mon-btn" type="button">Turn on Messages</button>
          <p class="fine">Administrators can turn Messages on or off for you, but they can’t read your messages.</p>
        </div>`}
      ${conv.length ? `
        ${state.on ? '' : '<h4 class="msg-h">Earlier conversations</h4>'}
        <ul class="msg-list" role="list">${conv.map((c) => `
          <li><button class="msg-row ${c.unread ? 'unread' : ''}" type="button" data-u="${esc(c.with.username)}">
            <span class="avatar">${esc(initials(c.with.name))}</span>
            <span class="msg-who"><b>${esc(c.with.name)}</b><small>${c.last.mine ? 'You: ' : ''}${esc(snip(c.last.text))}</small></span>
            <span class="msg-side"><time>${esc(when(c.last.at))}</time>${c.unread ? `<span class="msg-count" aria-label="${c.unread} unread">${c.unread > 9 ? '9+' : c.unread}</span>` : ''}</span>
          </button></li>`).join('')}</ul>`
      : state.on ? `<div class="msg-empty"><p>No conversations yet.</p><p class="fine">Start one with <b>New message</b>. You can message anyone here who has Messages turned on.</p></div>` : ''}`;
    const list = $('.msg-list', body); if (list) list.scrollTop = y;
    $$('.msg-row', body).forEach((b) => { b.onclick = () => openThread(b.dataset.u); });
    const nb = $('#mnew', body); if (nb) nb.onclick = openPeople;
    const sw = $('#mon', body); if (sw) sw.onchange = () => setOn(false, sw);
    const ob = $('#mon-btn', body); if (ob) { ob.onclick = () => setOn(true, ob); ob.focus(); }
  }
  async function setOn(on, el) {
    if (!on && !(await ask({ title: 'Turn off Messages?', msg: 'Nobody will be able to message you, and you won’t be able to send messages, until you turn it back on. Your conversations stay.', ok: 'Turn off' }))) { el.checked = true; return; }
    el.disabled = true;
    try { state.on = (await api('PUT', '/api/messages/on', { on })).on; tell(); renderList(); } catch (e) {
      if (failed(e)) return;
      el.disabled = false; if (el.type === 'checkbox') el.checked = !on;
      ask({ title: 'Couldn’t change that', msg: e instanceof ApiError ? e.message : 'Couldn’t reach the server.', cancel: '' });
    }
  }

  // ---------- choosing someone ----------
  async function openPeople() {
    view = 'people'; clearTimeout(timer);
    $('#mwm', ov).textContent = '';
    body.innerHTML = `<div class="subbar"><button class="lnk msg-back" type="button">${svg('chevL')} Back</button><span>New message</span></div>
      <div class="msg-pick"><label class="sr" for="mq">Find someone</label><input class="input" id="mq" placeholder="Find someone by name or username" autocomplete="off"></div>
      <ul class="msg-list" role="list" id="mpl"><li class="msg-empty"><span class="spin" aria-hidden="true"></span></li></ul>`;
    $('.msg-back', body).onclick = backToList;
    let people = [];
    try { people = (await api('GET', '/api/messages/people')).people; } catch (e) { if (!failed(e)) $('#mpl', body).innerHTML = `<li class="msg-empty">${esc(e instanceof ApiError ? e.message : 'Couldn’t reach the server.')}</li>`; return; }
    if (closed || view !== 'people') return;
    const q = $('#mq', body);
    const paint = () => {
      const t = q.value.trim().toLowerCase();
      const shown = people.filter((p) => !t || p.name.toLowerCase().includes(t) || p.username.includes(t));
      $('#mpl', body).innerHTML = shown.length ? shown.map((p) => `
        <li><button class="msg-row" type="button" data-u="${esc(p.username)}"><span class="avatar">${esc(initials(p.name))}</span>
          <span class="msg-who"><b>${esc(p.name)}</b><small>@${esc(p.username)}</small></span></button></li>`).join('')
        : `<li class="msg-empty">${people.length ? 'Nobody matches that.' : 'Nobody else has Messages turned on yet. Once someone does, they’ll show up here.'}</li>`;
      $$('#mpl .msg-row', body).forEach((b) => { b.onclick = () => openThread(b.dataset.u); });
    };
    q.oninput = paint; q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#mpl .msg-row', body)?.click(); } };
    paint(); q.focus();
  }

  // ---------- one conversation ----------
  async function openThread(username) {
    view = 'thread'; withUser = username; clearTimeout(timer);
    thread = { lastId: 0, seenUpTo: 0, canSend: false, with: null, messages: [] };
    body.innerHTML = `<div class="win-loading"><span class="spin" aria-hidden="true"></span>Loading…</div>`;
    let r;
    try { r = await api('GET', `/api/messages/with/${encodeURIComponent(username)}`); } catch (e) {
      if (!failed(e)) body.innerHTML = `<div class="subbar"><button class="lnk msg-back" type="button">${svg('chevL')} All messages</button></div><div class="msg-empty"><p>${esc(e instanceof ApiError ? e.message : 'Couldn’t reach the server.')}</p></div>`;
      const b = $('.msg-back', body); if (b) b.onclick = backToList;
      return;
    }
    if (closed || withUser !== username) return;
    // opening it read their messages: the tile badge can drop now, not only when the window closes
    const c = state.conversations.find((x) => x.with.username === r.with.username);
    if (c?.unread) { state.unread = Math.max(0, state.unread - c.unread); c.unread = 0; tell(); }
    $('#mwm', ov).textContent = '';
    body.innerHTML = `
      <div class="subbar msg-tbar"><button class="lnk msg-back" type="button">${svg('chevL')} All messages</button>
        <span class="msg-with"><span class="avatar">${esc(initials(r.with.name))}</span><span><b>${esc(r.with.name)}</b><small>@${esc(r.with.username)}</small></span></span></div>
      <div class="chat-log msg-log" id="mlog" aria-live="polite"></div>
      <p class="msg-note" id="mnote" hidden></p>
      <form class="chat-form msg-form" id="mform">
        <label class="sr" for="mtext">Message ${esc(r.with.name)}</label>
        <textarea class="input" id="mtext" rows="1" maxlength="${MAX}" placeholder="Message ${esc(firstName(r.with.name))}"></textarea>
        <button class="btn primary" type="submit">Send</button>
      </form>`;
    $('.msg-back', body).onclick = backToList;
    const log = $('#mlog', body), ta = $('#mtext', body), form = $('#mform', body);
    const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; };
    ta.oninput = grow;
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
    let sending = false;
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text || sending || !thread.canSend) return;
      sending = true; form.classList.add('sending');
      try {
        const m = (await api('POST', `/api/messages/with/${encodeURIComponent(username)}`, { text })).message;
        ta.value = ''; grow();
        add([m]);
      } catch (err) {
        if (!failed(err)) { note(err instanceof ApiError ? err.message : 'Couldn’t reach the server. Your message wasn’t sent.'); if (err instanceof ApiError && err.status === 409) refresh(); }
      } finally { sending = false; form.classList.remove('sending'); ta.focus(); }
    };
    apply(r); ta.focus();
    schedule(refresh, THREAD_POLL);

    async function refresh() {
      try {
        const n = await api('GET', `/api/messages/with/${encodeURIComponent(username)}?after=${thread.lastId}`, undefined, quiet);
        if (closed || withUser !== username || view !== 'thread') return;
        apply(n);
      } catch (e) { if (failed(e)) return; }
      if (view === 'thread' && withUser === username) schedule(refresh, THREAD_POLL);
    }
    function apply(n) {
      thread.with = n.with; thread.canSend = n.canSend; thread.seenUpTo = n.seenUpTo;
      add(n.messages);
      const off = !state.on ? 'Turn on Messages to reply.' : !n.with.on ? `${n.with.name} isn’t taking messages right now, so you can’t send any.` : '';
      ta.disabled = !n.canSend; $('button[type=submit]', form).disabled = !n.canSend;
      if (off) note(off, true); else if ($('#mnote', body).dataset.sticky) note('');
    }
    function note(text, sticky = false) {
      const el = $('#mnote', body); el.textContent = text; el.hidden = !text;
      if (sticky) el.dataset.sticky = '1'; else delete el.dataset.sticky;
    }
    function add(list) {
      const fresh = list.filter((m) => m.id > thread.lastId);
      const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
      for (const m of fresh) {
        const prev = thread.messages[thread.messages.length - 1];
        if (!prev || m.at - prev.at > 15 * 60e3 || !sameDay(m.at, prev.at)) log.insertAdjacentHTML('beforeend', `<div class="msg-day">${esc(dayLabel(m.at))} · ${esc(clock(m.at))}</div>`);
        log.insertAdjacentHTML('beforeend', `<div class="msg ${m.mine ? 'me' : 'them'}" data-id="${m.id}" title="${esc(new Date(m.at).toLocaleString())}">${esc(m.text)}</div>`);
        thread.messages.push(m); thread.lastId = m.id;
      }
      if (!thread.messages.length && !$('.msg-empty', log)) log.innerHTML = `<div class="msg-empty"><p>No messages yet. Say hello.</p><p class="fine">Only you and ${esc(firstName(thread.with?.name || ''))} can read this conversation.</p></div>`;
      if (fresh.length) $('.msg-empty', log)?.remove();
      // "Seen" under the last of my messages they've read
      $('.msg-seen', log)?.remove();
      const seen = [...thread.messages].reverse().find((m) => m.mine && m.id <= thread.seenUpTo);
      const lastMine = [...thread.messages].reverse().find((m) => m.mine);
      if (seen && seen === lastMine) $(`.msg[data-id="${seen.id}"]`, log)?.insertAdjacentHTML('afterend', '<div class="msg-seen">Seen</div>');
      if (fresh.length && (atBottom || fresh.some((m) => m.mine))) log.scrollTop = log.scrollHeight;
    }
  }

  function backToList() { view = 'list'; withUser = null; clearTimeout(timer); loadList(); }

  if (startWith) openThread(startWith); else loadList();
  return { close };
}
