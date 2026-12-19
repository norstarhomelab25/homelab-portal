import { $, $$, esc, api, ApiError, go, later, every, svg, authShell, alertBox, setCard, bindSubmit, busy, otpHTML, bindOtp, firstName, app } from '../core.js';
import { site } from '../site.js';

/** Only our own SSO hand-off pages may be a "next" target, so this can't be used as an open redirect. */
const safeNext = (n) => (n && /^\/oidc-interaction\/[\w-]+$/.test(n) ? n : null);

export async function viewSignin(q) {
  const next = safeNext(q.get('next'));
  try { if ((await api('GET', '/api/auth/session')).user) return next ? location.assign(next) : go('/launch', { replace: true }); } catch { /* server unreachable: show the form */ }

  app().innerHTML = authShell('<div class="card frame" id="card"></div>',
    `<p>Have a sign-up code? <a class="lnk" href="/signup">Create an account</a></p><p><a class="lnk" href="/about">About ${esc(site.name)}</a>${site.demoUrl ? ` <span aria-hidden="true">·</span> <a class="lnk" href="${esc(site.demoUrl)}" rel="noopener">Try the demo</a>` : ''}</p>`, site.name);
  const card = $('#card');
  let ctx = { lastU: '' };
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

  function renderCreds(err) {
    setCard(card, `
      <h1>Sign in</h1>
      <p class="lede">Use your ${esc(site.name)} account.</p>
      ${err ? alertBox('warn', err) : notice ? alertBox('info', notice) : ''}
      <form id="f" novalidate>
        <div class="field"><label for="u">Username</label><input class="input" id="u" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(ctx.lastU)}"></div>
        <div class="field"><label for="p">Password</label><div class="pw"><input class="input" id="p" type="password" autocomplete="current-password"><button type="button" id="reveal" aria-label="Show password">Show</button></div></div>
        <button class="btn primary block" type="submit">Continue</button>
      </form>`, !err);
    const u = $('#u', card), p = $('#p', card);
    (ctx.lastU ? p : u).focus();
    $('#reveal', card).onclick = (e) => { const show = p.type === 'password'; p.type = show ? 'text' : 'password'; e.currentTarget.textContent = show ? 'Hide' : 'Show'; };
    bindSubmit($('#f', card), async () => {
      ctx.lastU = u.value.trim();
      if (!ctx.lastU || !p.value) return renderCreds('Enter your username and password.');
      try {
        const r = await busy($('button[type=submit]', card), 'Signing in…', 700, () => api('POST', '/api/auth/login', { username: ctx.lastU, password: p.value }));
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
        setCard(card, `<div class="welcome" role="status"><div class="big-icon">${svg('check')}</div><h1>Welcome back, ${esc(firstName(r.name))}</h1><p class="lede">${next ? 'Taking you to your app…' : 'Opening your launcher…'}</p><div class="bar"><i></i></div></div>`);
        later(900, () => (next ? location.assign(next) : go('/launch')));
      } catch (e) { handle(e, (m) => { renderTotp(m); $('.otp', card)?.classList.add('bad'); }); }
    });
    if (err) $('.otp', card).classList.add('bad');
    otp.focus();
    $('#back', card).onclick = () => { ctx = { lastU: '' }; renderCreds(); };
  }

  renderCreds();
}
