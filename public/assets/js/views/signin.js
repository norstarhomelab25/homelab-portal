import { $, $$, esc, api, ApiError, go, later, every, onLeave, svg, authShell, alertBox, setCard, bindSubmit, busy, otpHTML, bindOtp, firstName, app,
  passkeysWork, hasPasskeyUnlock, canAutofillPasskeys, passkeyGet, passkeyCreate, passkeyProblem, passkeyForget } from '../core.js';
import { site } from '../site.js';

/** Only our own SSO hand-off pages may be a "next" target, so this can't be used as an open redirect. */
const safeNext = (n) => (n && /^\/oidc-interaction\/[\w-]+$/.test(n) ? n : null);
// "Not now" to adding a passkey: don't ask again on this device for a month.
const LATER_KEY = 'hp:passkey-later';
const askedLately = () => { try { return Date.now() - Number(localStorage.getItem(LATER_KEY) || 0) < 30 * 86400e3; } catch { return true; } };
const notNow = () => { try { localStorage.setItem(LATER_KEY, String(Date.now())); } catch { /* private mode */ } };

export async function viewSignin(q) {
  const next = safeNext(q.get('next'));
  try { if ((await api('GET', '/api/auth/session')).user) return next ? location.assign(next) : go('/launch', { replace: true }); } catch { /* server unreachable: show the form */ }

  app().innerHTML = authShell('<div class="card frame" id="card"></div>',
    `<p>Have a sign-up code? <a class="lnk" href="/signup">Create an account</a></p><p><a class="lnk" href="/about">About ${esc(site.name)}</a>${site.demoUrl ? ` <span aria-hidden="true">·</span> <a class="lnk" href="${esc(site.demoUrl)}" rel="noopener">Try the demo</a>` : ''}</p>`, site.name);
  const card = $('#card');
  let ctx = { lastU: '' };
  const pk = passkeysWork();
  // The passkey offer in the username box's autofill list waits in the background; stop it when we move on.
  let autofill = null, optionsInFlight = null, autofillFailures = 0;
  const stopAutofill = () => { autofill?.abort(); autofill = null; };
  onLeave(stopAutofill);
  const notice = q.get('bye') ? 'You’ve been signed out.' : next ? 'Sign in to continue to the app you opened.' : '';

  const steps = (cur) => {
    const labels = ctx.next === 'sms' || ctx.sawSms ? ['Password', 'Text code', 'Authenticator'] : ['Password', 'Authenticator'];
    return `<ol class="steps">${labels.map((l, i) => `<li class="${i < cur ? 'done' : i === cur ? 'on' : ''}">${l}</li>`).join('')}</ol>`;
  };
  const handle = (err, rerender) => {
    if (!(err instanceof ApiError)) return rerender('Couldn’t reach the server. Check your connection and try again.');
    if (err.code === 'locked') return go('/blocked?reason=locked');
    if (err.code === 'restart') { ctx = { lastU: ctx.lastU }; return renderCreds(err.message); }
    rerender(err.message);
  };
  const keepUsername = () => { const u = $('#u', card); if (u) ctx.lastU = u.value.trim(); };
  const proceed = () => (next ? location.assign(next) : go('/launch'));
  function welcome(name) {
    stopAutofill();
    setCard(card, `<div class="welcome" role="status"><div class="big-icon">${svg('check')}</div><h1>Welcome back, ${esc(firstName(name))}</h1><p class="lede">${next ? 'Taking you to your app…' : 'Opening your launcher…'}</p><div class="bar"><i></i></div></div>`);
    later(900, proceed);
  }

  // ---- passkeys ----
  async function passkeySignIn(btn) {
    stopAutofill();
    await optionsInFlight?.catch(() => {});   // the autofill's request, so its cookie can't land after ours
    let o;
    try {
      const r = await busy(btn, 'Waiting for your passkey…', 0, async () => {
        o = await api('POST', '/api/auth/passkey/options', {});
        return api('POST', '/api/auth/passkey', { response: await passkeyGet(o) });
      });
      welcome(r.name);
    } catch (e) { passkeyFailed(e); }
  }
  async function startAutofill() {
    stopAutofill();
    // After two failures from the autofill list on this page, leave it to the button.
    if (autofillFailures >= 2 || !(await canAutofillPasskeys()) || !document.body.contains($('#u', card))) return;
    const ac = new AbortController(); autofill = ac;
    let o;
    try {
      optionsInFlight = api('POST', '/api/auth/passkey/options', {}).finally(() => { optionsInFlight = null; });
      o = await optionsInFlight;
    } catch {
      if (autofill === ac) autofill = null;
      return;   // no autofill offer this time (server busy or unreachable); the button still works
    }
    if (ac.signal.aborted) return;
    try {
      const response = await passkeyGet(o, { mediation: 'conditional', signal: ac.signal });
      if (ac.signal.aborted) return;
      autofill = null;
      welcome((await api('POST', '/api/auth/passkey', { response })).name);
    } catch (e) {
      if (ac.signal.aborted) return;
      if (autofill === ac) autofill = null;
      autofillFailures += 1;
      passkeyFailed(e, true);
    }
  }
  function passkeyFailed(e, fromAutofill = false) {
    keepUsername();
    if (e instanceof ApiError) {
      if (e.code === 'locked') return go('/blocked?reason=locked');
      if (e.code === 'passkey_unknown') passkeyForget(e.body.rpId, e.body.credentialId);
    }
    const msg = passkeyProblem(e);
    if (msg) return renderCreds(msg);
    if (!fromAutofill) startAutofill();   // closed the prompt: offer passkeys in autofill again
  }

  function renderCreds(err) {
    setCard(card, `
      <h1>Sign in</h1>
      <p class="lede">Use your ${esc(site.name)} account.</p>
      ${err ? alertBox('warn', err) : notice ? alertBox('info', notice) : ''}
      <form id="f" novalidate>
        <div class="field"><label for="u">Username</label><input class="input" id="u" autocomplete="${pk ? 'username webauthn' : 'username'}" autocapitalize="none" spellcheck="false" value="${esc(ctx.lastU)}"></div>
        <div class="field"><label for="p">Password</label><div class="pw"><input class="input" id="p" type="password" autocomplete="current-password"><button type="button" id="reveal" aria-label="Show password">Show</button></div></div>
        <button class="btn primary block" type="submit">Continue</button>
      </form>
      ${pk ? `<div class="divider">or</div><button class="btn ghost block" id="pk" type="button">${svg('passkey')}<span>Sign in with a passkey</span></button>` : ''}`, !err);
    const u = $('#u', card), p = $('#p', card);
    (ctx.lastU ? p : u).focus();
    $('#reveal', card).onclick = (e) => { const show = p.type === 'password'; p.type = show ? 'text' : 'password'; e.currentTarget.textContent = show ? 'Hide' : 'Show'; };
    if (pk) { $('#pk', card).onclick = (e) => passkeySignIn(e.currentTarget); startAutofill(); }
    bindSubmit($('#f', card), async () => {
      ctx.lastU = u.value.trim();
      if (!ctx.lastU || !p.value) return renderCreds('Enter your username and password.');
      try {
        const r = await busy($('button[type=submit]', card), 'Signing in…', 700, () => api('POST', '/api/auth/login', { username: ctx.lastU, password: p.value }));
        stopAutofill();
        if (r.next === 'finish-account') return go('/signup?finish=1');
        Object.assign(ctx, r, { sawSms: r.next === 'sms' });
        r.next === 'sms' ? renderSms() : renderTotp();
      } catch (e) { handle(e, renderCreds); }
    });
  }

  function renderSms(err) {
    setCard(card, `
      ${steps(1)}
      <h1>Check your phone</h1>
      <p class="lede">We texted a 6-digit code to your phone ending ${esc((ctx.phone || '').slice(-4))}. It’s only needed because this device is new to ${esc(site.name)}.</p>
      ${err ? alertBox('warn', err) : ''}
      ${otpHTML()}
      <label class="check"><input type="checkbox" id="trust" ${ctx.trust === false ? '' : 'checked'}><span>Remember this device. Next time you’ll only need your authenticator code.</span></label>
      <div class="row-between"><button class="lnk" id="resend" type="button">Resend code</button><button class="lnk" id="back" type="button">Use a different account</button></div>`, !err);
    const trust = $('#trust', card);
    trust.onchange = () => { ctx.trust = trust.checked; };
    const otp = bindOtp($('.otp', card), async (code) => {
      try { await api('POST', '/api/auth/sms', { code, trustDevice: trust.checked }); ctx.trust = trust.checked; renderTotp(); }
      catch (e) { handle(e, (m) => { renderSms(m); $('.otp', card)?.classList.add('bad'); }); }
    });
    otp.focus();
    const rs = $('#resend', card);
    ctx.sentAt = ctx.sentAt || Date.now();
    const cool = () => { const s = Math.ceil((ctx.sentAt + 30e3 - Date.now()) / 1000); rs.disabled = s > 0; rs.textContent = s > 0 ? `Resend code (${s}s)` : 'Resend code'; };
    cool(); every(1000, () => { if (document.body.contains(rs)) cool(); });
    rs.onclick = async () => {
      if (rs.disabled) return;
      try { rs.disabled = true; rs.textContent = 'Sending…'; await api('POST', '/api/auth/sms/resend', {}); ctx.sentAt = Date.now(); cool(); }
      catch (e) { handle(e, renderSms); }
    };
    $('#back', card).onclick = () => { ctx = { lastU: '' }; renderCreds(); };
  }

  function renderTotp(err) {
    setCard(card, `
      ${steps(ctx.sawSms ? 2 : 1)}
      <h1>Authenticator code</h1>
      <p class="lede">Open your authenticator app (Nextcloud Authenticator, iCloud Passwords, Aegis…) and enter the current 6-digit code for ${esc(site.name)}.</p>
      ${err ? alertBox('warn', err) : ''}
      ${otpHTML()}
      <div class="row-between"><span class="fine">Signing in as <b style="color:var(--text-2)">${esc(ctx.lastU)}</b></span><button class="lnk" id="back" type="button">Start over</button></div>`, !err);
    const otp = bindOtp($('.otp', card), async (code) => {
      try {
        const r = await api('POST', '/api/auth/totp', { code, clientTime: Date.now() });
        // No passkey yet, on a device that can unlock one, and not on the way to an app: offer one.
        if (r.passkeys === 0 && !next && !askedLately() && await hasPasskeyUnlock()) return renderOffer(r.name);
        welcome(r.name);
      } catch (e) { handle(e, (m) => { renderTotp(m); $('.otp', card)?.classList.add('bad'); }); }
    });
    if (err) $('.otp', card).classList.add('bad');
    otp.focus();
    $('#back', card).onclick = () => { ctx = { lastU: '' }; renderCreds(); };
  }

  function renderOffer(name, err) {
    setCard(card, `
      <div class="big-icon">${svg('passkey')}</div>
      <h1>Welcome back, ${esc(firstName(name))}</h1>
      <p class="lede">Want to skip the password and code next time? Add a passkey, and sign in on this device with your face, fingerprint or device PIN.</p>
      ${err ? alertBox('warn', err) : ''}
      <button class="btn primary block" id="add" type="button">${svg('passkey')}<span>Add a passkey</span></button>
      <button class="btn ghost block" id="later" type="button" style="margin-top:10px">Not now</button>
      <p class="fine" style="margin-top:16px">Your face or fingerprint never leaves this device. If it ever doesn’t work, your password and authenticator code still do. You can add or remove passkeys any time in your account menu.</p>`, !err);
    $('#later', card).onclick = () => { notNow(); proceed(); };
    $('#add', card).onclick = async (e) => {
      try {
        await busy(e.currentTarget, 'Waiting for your device…', 0, async () => {
          const o = await api('POST', '/api/me/passkeys/options', {});
          await api('POST', '/api/me/passkeys', { response: await passkeyCreate(o) });
        });
        setCard(card, `<div class="welcome" role="status"><div class="big-icon">${svg('check')}</div><h1>Passkey added</h1><p class="lede">Next time, choose “Sign in with a passkey”. ${next ? 'Taking you to your app…' : 'Opening your launcher…'}</p><div class="bar"><i></i></div></div>`);
        later(1800, proceed);
      } catch (err2) {
        const msg = passkeyProblem(err2);
        if (msg) renderOffer(name, msg);
      }
    };
    $('#add', card).focus();
  }

  renderCreds();
}
