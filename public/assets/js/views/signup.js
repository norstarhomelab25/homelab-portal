import { $, $$, esc, api, ApiError, every, later, svg, authShell, alertBox, setCard, bindSubmit, busy, otpHTML, bindOtp, copyText, app } from '../core.js';
import { site } from '../site.js';

// An account an admin started skips the code step: its steps are Details, Auth app, Email.
let STARTER = null;
const steps = (cur) => {
  const labels = STARTER ? ['Details', 'Auth app', 'Email'] : ['Code', 'Details', 'Auth app', 'Email'];
  const at = STARTER ? cur - 1 : cur;
  return `<ol class="steps">${labels.map((l, i) => `<li class="${i < at ? 'done' : i === at ? 'on' : ''}">${l}</li>`).join('')}</ol>`;
};
const oops = (e) => (e instanceof ApiError ? e.message : 'Couldn’t reach the server. Check your connection and try again.');

export async function viewSignup(q) {
  STARTER = null;
  app().innerHTML = authShell('<div class="card frame" id="card"></div>', '<p>Already have an account? <a class="lnk" href="/">Sign in</a></p>', site.name);
  const card = $('#card');
  let step = 'code', approved = false, lastAppr = '';

  const approvalHTML = (st) => (st.denied ? `<div class="status wait">${svg('alert')} An administrator declined this sign-up.</div>`
    : st.approved ? `<div class="status ok">${svg('check')} An administrator approved this sign-up.</div>`
      : '<div class="status wait"><span class="pulse"></span>Waiting for an administrator to approve this sign-up. You can fill in your details meanwhile.</div>');
  const apprBox = () => `<div id="appr">${lastAppr}</div>`;

  every(3000, async () => {
    if (STARTER || step === 'code' || step === 'done' || step === 'totp') return;
    try {
      const st = await api('GET', '/api/signup/status');
      const h = approvalHTML(st);
      const box = $('#appr');
      if (box && h !== lastAppr) box.innerHTML = h;
      lastAppr = h; approved = st.approved;
      if (step === 'waiting' && st.approved) { step = 'approved'; later(900, renderTotp); }
      if (st.denied && step !== 'denied') renderDenied();
    } catch { /* keep polling */ }
  });

  function renderCode(err) {
    step = 'code';
    setCard(card, `
      ${steps(0)}
      <h1>Enter your sign-up code</h1>
      <p class="lede">An administrator gives you this code. It’s 16 letters and works once.</p>
      ${err ? alertBox('warn', err) : ''}
      <form id="f" novalidate>
        <div class="field"><label for="code">Sign-up code</label><input class="input mono" id="code" placeholder="ABCD-EFGH-IJKL-MNOP" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="19"></div>
        <button class="btn primary block" type="submit">Continue</button>
      </form>`, !err);
    const inp = $('#code', card); inp.focus();
    inp.oninput = () => { const L = inp.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 16); inp.value = L.replace(/(.{4})(?=.)/g, '$1-'); };
    bindSubmit($('#f', card), async () => {
      if (!/^[A-Z]{4}(-[A-Z]{4}){3}$/.test(inp.value)) return renderCode('Codes look like ABCD-EFGH-IJKL-MNOP.');
      try {
        await busy($('button[type=submit]', card), 'Checking code…', 700, () => api('POST', '/api/signup/start', { code: inp.value }));
        lastAppr = approvalHTML({}); renderDetails();
      } catch (e) { renderCode(oops(e)); }
    });
  }

  function renderDetails(d = {}) {
    step = 'details';
    setCard(card, `
      ${steps(1)}
      <h1>${STARTER ? 'Finish your account' : 'Your details'}</h1>
      <p class="lede">${STARTER ? `An administrator made this account for you. Add your details and choose your own password. It signs you in to every ${esc(site.name)} app.` : `This account signs you in to every ${esc(site.name)} app.`}</p>
      ${STARTER ? '' : apprBox()}
      <div id="ferr"></div>
      <form id="f" novalidate>
        <div class="field"><label for="name">Full name</label><input class="input" id="name" autocomplete="name" value="${esc(d.name || '')}"></div>
        <div class="field"><label for="email">Email</label><input class="input" id="email" type="email" autocomplete="email" value="${esc(d.email || '')}"><span class="hint">You’ll confirm this before the account works.</span></div>
        <div class="field"><label for="phone">Mobile number</label><input class="input" id="phone" type="tel" autocomplete="tel" placeholder="+1 555 555 0123" value="${esc(d.phone || '')}"><span class="hint">Sign-in codes for new devices are texted here.</span></div>
        <div class="field"><label for="username">Username</label><input class="input" id="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(STARTER?.username || d.username || '')}" ${STARTER ? 'readonly aria-readonly="true"' : ''}>${STARTER ? '<span class="hint">Chosen by your administrator.</span>' : ''}</div>
        <div class="field"><label for="password">${STARTER ? 'New password' : 'Password'}</label><input class="input" id="password" type="password" autocomplete="new-password"><span class="hint">${STARTER ? 'At least 12 characters, and not the temporary password.' : 'At least 12 characters.'}</span></div>
        <div class="field"><label for="password2">Confirm password</label><input class="input" id="password2" type="password" autocomplete="new-password"></div>
        <label class="check"><input type="checkbox" id="newsletter" ${d.newsletter ? 'checked' : ''}><span>Email me news and updates about ${esc(site.name)} (optional).</span></label>
        <button class="btn primary block" type="submit">Continue</button>
      </form>`);
    const f = $('#f', card); $('#name', f).focus();
    const val = (id) => $('#' + id, f).value;
    bindSubmit(f, async () => {
      $$('.input', f).forEach((i) => i.classList.remove('bad'));
      const show = (msg, field) => { $('#ferr', card).innerHTML = alertBox('warn', msg); if (field) { $('#' + field, f).classList.add('bad'); $('#' + field, f).focus(); } };
      if (val('password') !== val('password2')) return show('The passwords don’t match.', 'password2');
      const body = { name: val('name'), email: val('email'), phone: val('phone'), username: val('username'), password: val('password'), newsletter: $('#newsletter', f).checked };
      try {
        const r = await busy($('button[type=submit]', f), 'Saving…', 650, () => api('POST', '/api/signup/details', body));
        approved = r.approved;
        approved ? renderTotp() : renderWaiting();
      } catch (e) { show(oops(e), e.body?.field); }
    });
  }

  function renderWaiting() {
    step = 'waiting';
    setCard(card, `
      ${steps(1)}
      <div class="big-icon">${svg('users')}</div>
      <h1>Almost there</h1>
      <p class="lede">Your details are saved. An administrator still needs to approve the account. This page moves on by itself as soon as they do. You can also close it and come back to this address on this device later.</p>
      ${apprBox()}`);
  }

  function renderDenied() {
    step = 'denied';
    setCard(card, `<div class="big-icon warn">${svg('alert')}</div><h1>Sign-up declined</h1><p class="lede">An administrator didn’t approve this account. If you think that’s a mistake, ask them for a new code.</p><a class="btn ghost block" href="/">Back to sign in</a>`);
  }

  async function renderTotp(err) {
    step = 'totp';
    let t;
    try { t = await api('POST', '/api/signup/totp/begin', {}); } catch (e) { return renderCode(oops(e)); }
    const grouped = t.secret.replace(/(.{4})/g, '$1 ').trim();
    setCard(card, `
      ${steps(2)}
      <h1>Set up your authenticator</h1>
      <p class="lede">Scan this with your authenticator app (Nextcloud Authenticator, iCloud Passwords, Aegis…). You’ll use its code when you sign in (once you’re in, you can add a passkey to skip it).</p>
      ${err ? alertBox('warn', err) : ''}
      <div class="qr">${t.qr}</div>
      <div class="keybox"><code>${esc(grouped)}</code><button type="button" id="copy">Copy</button></div>
      <a class="btn ghost block" href="${esc(t.uri)}" data-reload>${svg('key')} Open in authenticator app</a>
      <div class="field" style="margin:16px 0 0"><span class="lbl">Enter the code your app shows</span></div>
      ${otpHTML()}`, !err);
    const cb = $('#copy', card);
    cb.onclick = () => copyText(t.secret).then((ok) => { cb.textContent = ok ? 'Copied' : 'Select it'; setTimeout(() => { if (document.body.contains(cb)) cb.textContent = 'Copy'; }, 1500); });
    bindOtp($('.otp', card), async (code) => {
      try { const r = await api('POST', '/api/signup/totp/verify', { code }); renderDone(r); }
      catch (e) { renderTotp(oops(e)); }
    }).focus();
  }

  function renderDone(r) {
    step = 'done';
    if (!r.needsConfirmation) {
      setCard(card, `<div class="big-icon">${svg('check')}</div><h1>You’re all set</h1><p class="lede">Your account is ready. Sign in with your username, password and authenticator code.</p><a class="btn primary block" href="/">Go to sign in</a>`);
      return;
    }
    setCard(card, `
      ${steps(3)}
      <div class="big-icon">${svg('mail')}</div>
      <h1>Confirm your email</h1>
      <p class="lede">${r.emailSent ? `We sent a link to <b style="color:var(--text)">${esc(r.email)}</b>. Your account switches on as soon as you open it.` : 'We couldn’t send the confirmation email. Ask an administrator to confirm your account for you.'}</p>
      <a class="btn ghost block" href="/">Back to sign in</a>`);
  }

  // Pick up where the person left off: a code they already entered can't be entered again. (Signed in with a
  // temporary password, it's the account the admin started.)
  let st = null;
  try { st = await api('GET', '/api/signup/status'); } catch { /* no sign-up in progress on this device */ }
  if (st?.starter) { STARTER = st.starter; return renderDetails(); }
  if (st && !STARTER) {
    lastAppr = approvalHTML(st); approved = st.approved;
    if (st.denied) return renderDenied();
    if (!st.hasDetails) return renderDetails();
    return st.approved ? renderTotp() : renderWaiting();
  }
  renderCode();
}

export async function viewConfirm(q) {
  app().innerHTML = authShell('<div class="card frame" id="card"><p class="lede">Confirming…</p></div>', '', site.name);
  const card = $('#card');
  try {
    await api('POST', '/api/signup/confirm', { token: q.get('token') || '' });
    setCard(card, `<div class="big-icon">${svg('check')}</div><h1>Email confirmed</h1><p class="lede">Your account is active. Sign in with your username, password and authenticator code. The first time on each new device, we’ll also text you a code.</p><a class="btn primary block" href="/">Go to sign in</a>`);
  } catch (e) {
    setCard(card, `<div class="big-icon warn">${svg('alert')}</div><h1>That link didn’t work</h1><p class="lede">${esc(oops(e))}</p><a class="btn ghost block" href="/">Back to sign in</a>`);
  }
}
