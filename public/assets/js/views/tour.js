// The launcher's guided tour: a few simple things people do in the portal, one step at a time, each with a
// video an administrator recorded (Admin console → Pending actions). The part of the launcher a step is about
// stays lit while the rest dims.
import { $, $$, esc, api, svg } from '../core.js';
import { site } from '../site.js';

const IN_APP = /HomelabPortalApp\//.test(navigator.userAgent);

/** What each step says. `when` leaves a step out for people it doesn't apply to; `spot` is what it points at. */
function words(me, { passkeys }) {
  const name = esc(site.name);
  const hours = Math.round((me.security.idleMinutes / 60) * 10) / 10;
  const many = me.apps.length > 6;
  const touch = IN_APP || matchMedia('(pointer: coarse)').matches;
  const Click = touch ? 'Tap' : 'Click';
  return {
    welcome: {
      title: `Welcome to ${name}`,
      body: `<p>This is your launcher. Every app you can use is here, and signing in once here signs you in to all of them.</p>
        <p>This short tour shows the basics. Use <b>Next</b> to go on, or close it any time.</p>`,
    },
    'open-app': {
      spot: '#pages .tile', when: me.apps.length > 0,
      title: 'Open an app',
      body: (IN_APP
        ? '<p>Tap a tile to open that app. The <b>Launcher</b> button at the bottom of the screen brings you back here.</p>'
        : `<p>${Click} a tile to open that app. It opens in a new tab, so this page stays open and you can come back to it.</p>
           <p>Rather have apps open in this tab? Turn off <b>Open apps in a new tab</b> in your menu.</p>`)
        + (many ? `<p>More apps than fit? ${touch ? 'Swipe sideways' : 'Use the arrows at the sides'} to see the next page.</p>` : ''),
    },
    menu: {
      spot: '#chip',
      title: 'Your menu and preferences',
      body: `<p>${Click} ${$('#chip .who')?.offsetParent ? 'your name' : 'your initials'} at the top right to open your menu. It shows how much storage you’re using, and lets you change a few things:</p>
        <ul><li><b>24-hour clock</b></li><li><b>Reduce motion</b>, for fewer animations</li><li><b>News emails</b>, to get the news by email as well</li></ul>`,
    },
    passkey: {
      spot: '#chip', when: passkeys,
      title: 'Sign in with a passkey',
      body: `<p>A passkey lets you sign in with your face, fingerprint or device PIN. No password, and no codes to type.</p>
        <p>Open your menu, go to <b>Security</b> and choose <b>Add a passkey</b>. Do it once on each device you use. Your password still works if you ever need it.</p>`,
    },
    news: {
      spot: '#bellbtn',
      title: 'News',
      body: `<p>The bell shows news from the people who run ${name}. A number on it means there’s something you haven’t read yet. ${Click} a story to read all of it.</p>`,
    },
    messages: {
      spot: '[data-app="messages"]', when: !!me.messages,
      title: 'Messages',
      body: `<p>Messages is for writing privately to other people here.${me.messages?.on ? ' Open the <b>Messages</b> tile to start.' : ' Turn on <b>Messages</b> in your menu under Preferences, then open the <b>Messages</b> tile.'}</p>
        <p>Only people who have Messages on can write to each other, and administrators can’t read your messages.</p>`,
    },
    'sign-out': {
      spot: '#chip',
      title: 'Signing out',
      body: `<p>On a computer other people use, open your menu and choose <b>Sign out</b> at the bottom when you’re done.</p>
        <p>${name} also signs you out after ${hours} hours without using it, or soon after every ${name} page is closed.</p>`,
    },
  };
}

/** Opens the tour. `me` is the launcher's /api/me answer; `fromEl` gets the focus back afterwards. */
export async function openTour(me, { fromEl, passkeys }) {
  let data;
  try { data = await api('GET', '/api/tour'); } catch { data = { steps: [] }; }
  const w = words(me, { passkeys });
  const admin = me.user.role !== 'user';
  const list = data.steps.filter((s) => w[s.id] && w[s.id].when !== false).map((s) => ({ ...s, ...w[s.id] }));
  list.push({
    id: 'done', last: true,
    title: 'That’s the tour',
    body: `<p>Take it again any time with <b>Take a tour</b> at the bottom left.</p><p>If something doesn’t work the way you expect, ask one of the people who run ${esc(site.name)}.</p>`,
  });

  let i = 0;
  const ov = document.createElement('div');
  ov.className = 'tour';
  ov.innerHTML = `<div class="tour-dim"></div><div class="tour-spot" hidden></div>
    <div class="tour-card card frame" role="dialog" aria-modal="true" aria-labelledby="tour-t"></div>`;
  document.body.appendChild(ov);
  document.body.classList.add('touring');
  const card = $('.tour-card', ov), spotEl = $('.tour-spot', ov), dim = $('.tour-dim', ov);

  const media = (s) => {
    if (s.last) return '';
    if (s.video) return `<div class="tour-media"><video controls playsinline preload="metadata" src="${esc(s.video.url)}" aria-label="Video: ${esc(s.title)}"></video></div>`;
    if (!admin) return '';
    return `<div class="tour-media empty">${svg('play')}<p><b>No video for this step yet.</b><br>Upload one in Admin console → Pending actions. Only administrators see this box.</p></div>`;
  };

  function show() {
    const s = list[i];
    card.innerHTML = `
      <div class="tour-top"><span class="eyebrow">${s.last ? 'Done' : `Step ${i + 1} of ${list.length - 1}`}</span>
        <button class="xbtn" type="button" data-x aria-label="Close the tour">${svg('x')}</button></div>
      ${media(s)}
      <h2 id="tour-t">${s.title}</h2>
      <div class="tour-body">${s.body}</div>
      <div class="tour-nav">
        <button class="btn ghost" type="button" data-back ${i === 0 ? 'hidden' : ''}>Back</button>
        <div class="tour-dots" role="group" aria-label="Tour steps">${list.map((x, n) => `<button type="button" data-go="${n}" aria-label="${esc(x.last ? 'End' : `Step ${n + 1}`)}" ${n === i ? 'aria-current="step"' : ''}></button>`).join('')}</div>
        <button class="btn primary" type="button" data-next>${s.last ? 'Finish' : 'Next'}</button>
      </div>`;
    $('[data-x]', card).onclick = close;
    $('[data-next]', card).onclick = () => (s.last ? close() : go(i + 1));
    const back = $('[data-back]', card); if (back) back.onclick = () => go(i - 1);
    $$('[data-go]', card).forEach((b) => { b.onclick = () => go(Number(b.dataset.go)); });
    place();
    $('[data-next]', card).focus({ preventScroll: true });
  }
  const go = (n) => { i = Math.max(0, Math.min(list.length - 1, n)); show(); };

  /** Light up what the step is about, and put the card where it doesn't cover it (when there's room). */
  function place() {
    const s = list[i];
    const el = s.spot && [...document.querySelectorAll(s.spot)].find((e) => e.offsetParent !== null);
    const vw = innerWidth, vh = innerHeight, m = 16;
    let r = null;
    if (el) {
      const b = el.getBoundingClientRect();
      const pad = 8;
      r = { left: b.left - pad, top: b.top - pad, width: b.width + pad * 2, height: b.height + pad * 2 };
      r.right = r.left + r.width; r.bottom = r.top + r.height;
      Object.assign(spotEl.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    }
    spotEl.hidden = !r; dim.hidden = !!r;
    card.classList.remove('sheet');
    card.style.left = card.style.top = '';
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const clampX = (x) => Math.max(m, Math.min(vw - cw - m, x));
    const clampY = (y) => Math.max(m, Math.min(vh - ch - m, y));
    let pos = null;
    if (!r) pos = { left: (vw - cw) / 2, top: Math.max(m, (vh - ch) / 2) };
    else {
      const tries = [
        { left: clampX(r.left + r.width / 2 - cw / 2), top: r.bottom + m },       // below
        { left: r.right + m, top: clampY(r.top + r.height / 2 - ch / 2) },       // right
        { left: r.left - m - cw, top: clampY(r.top + r.height / 2 - ch / 2) },   // left
        { left: clampX(r.left + r.width / 2 - cw / 2), top: r.top - m - ch },    // above
      ];
      pos = tries.find((p) => p.left >= m && p.left + cw <= vw - m && p.top >= m && p.top + ch <= vh - m) || null;
    }
    if (pos) Object.assign(card.style, { left: `${Math.round(pos.left)}px`, top: `${Math.round(pos.top)}px` });
    else card.classList.add('sheet');   // no room anywhere: along the bottom, over the page
  }

  // Keys belong to the tour while it's open, so the launcher behind it doesn't turn pages or open menus.
  // A video's own keys (space, arrows to seek) still work; ov's listener below stops them going further.
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.target.closest?.('video')) return;
    e.stopPropagation();
    if (e.key === 'ArrowRight' && !list[i].last) go(i + 1);
    else if (e.key === 'ArrowLeft' && i > 0) go(i - 1);
    else if (e.key === 'Tab') {   // keep the keyboard inside the tour
      const f = $$('button:not([hidden]), video', card);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    }
  };
  const onResize = () => place();
  document.addEventListener('keydown', onKey, true);
  addEventListener('resize', onResize);
  ov.addEventListener('keydown', (e) => e.stopPropagation());
  ov.addEventListener('mousedown', (e) => { if (e.target === dim || e.target === spotEl || e.target === ov) e.preventDefault(); });
  // A video's size isn't known until it loads; place the card again then.
  card.addEventListener('loadedmetadata', () => place(), true);

  function close() {
    document.removeEventListener('keydown', onKey, true);
    removeEventListener('resize', onResize);
    ov.remove();
    document.body.classList.remove('touring');
    if (fromEl && document.body.contains(fromEl)) fromEl.focus();
  }
  show();
  return { close };
}
