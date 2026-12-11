// First-run setup wizard.
import { $, $$, esc, api, ApiError, go, svg, EMBLEM, alertBox, setCard, bindSubmit, busy, otpHTML, bindOtp, copyText, app } from '../core.js';
import { site } from '../site.js';

const STEPS = ['Welcome', 'Your portal', 'Apps', 'Your account', 'Text messages', 'Email', 'Security', 'Review'];
const APPS = [
  ['nextcloud', 'Nextcloud', 'Files and sharing. Also adds Calendar, Contacts, Tasks and Passwords tiles.'],
  ['immich', 'Immich', 'Photos and videos.'],
  ['jellyfin', 'Jellyfin', 'Movies and shows.'],
  ['guacamole', 'Guacamole', 'Remote desktop and SSH in the browser. Administrators only.'],
];

export async function viewSetup() {
  let state;
  try { state = await api('GET', '/api/setup/state'); } catch { state = { needed: true, defaults: { serverIp: '192.168.1.10', presets: {} } }; }
  if (!state.needed) return go('/', { replace: true });
  const P = state.defaults.presets;
  const w = {
    code: '', step: 0,
    site: { name: 'Homelab Portal', domain: '', portalHost: '', serverIp: state.defaults.serverIp, acmeEmail: '' },
    apps: Object.fromEntries(APPS.map(([k]) => [k, { enabled: k !== 'guacamole', subdomain: P[k]?.subdomain || k, upstream: '' }])),
    chat: { enabled: false, ollamaUrl: '', model: 'qwen2.5' },
    owner: { name: '', username: '', email: '', phone: '', password: '', totpSecret: '', verified: false },
    sms: { provider: 'voipms', voipms: { username: '', password: '', did: '' }, webhook: { url: '', authorization: '' } },
    mail: { provider: 'smtp', host: 'smtp.protonmail.ch', port: 587, security: 'starttls', user: '', pass: '', from: '', fromName: '', allowSelfSigned: false },
    security: { lockoutMode: 'admin', maxFailedAttempts: 3, idleMinutes: 120 },
  };
  const H = () => ({ headers: { 'x-setup-code': w.code } });
  const call = (path, body) => api('POST', `/api/setup/${path}`, body, H());

  app().innerHTML = `<div class="auth wiz"><div class="auth-col"><div class="auth-brand">${EMBLEM}<div class="word">Set up your portal</div></div><div class="card frame" id="card"></div><div class="auth-foot"><p class="fine">You can change everything here later in the admin console.</p></div></div></div>`;
  const card = $('#card');
  const head = (err) => `<p class="eyebrow">Step ${w.step + 1} of ${STEPS.length}</p><ol class="steps wsteps">${STEPS.map((l, i) => `<li class="${i < w.step ? 'done' : i === w.step ? 'on' : ''}" title="${l}"></li>`).join('')}</ol>${err ? alertBox('warn', err) : ''}`;
  const nav = (nextLabel = 'Continue') => `<div class="wiz-nav">${w.step > 0 ? '<button class="btn ghost" type="button" id="back">Back</button>' : '<span></span>'}<button class="btn primary" type="submit">${nextLabel}</button></div>`;
  const field = (id, label, value, { type = 'text', hint = '', ph = '', attrs = '' } = {}) => `<div class="field"><label for="${id}">${label}</label><input class="input" id="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(ph)}" ${attrs}>${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
  const val = (id) => ($('#' + id, card)?.value || '').trim();
  const show = (fn, err) => { fn(err); const b = $('#back', card); if (b) b.onclick = () => { w.step--; STEP_FNS[w.step](); }; };
  const next = () => { w.step++; show(STEP_FNS[w.step]); };

  function welcome(err) {
    setCard(card, `${head(err)}<h1>Welcome</h1>
      <p class="lede">This sets up your portal: your address, your apps, your own account, and how sign-in codes are sent. It takes about ten minutes.</p>
      <form id="f" novalidate>${field('code', 'Setup code', w.code, { hint: 'It’s printed in the server log. With Docker: <code>docker compose logs portal</code>. Run <code>homelab-portal setup-code</code> for a new one.', ph: 'ABCD-1234', attrs: 'autocomplete="off" autocapitalize="characters" spellcheck="false"' })}${nav('Start')}</form>`);
    $('#code', card).focus();
    bindSubmit($('#f', card), async () => {
      w.code = val('code').toUpperCase();
      try { await busy($('button[type=submit]', card), 'Checking…', 500, () => call('check', {})); next(); } catch (e) { show(welcome, e.message); }
    });
  }

  function portal(err) {
    setCard(card, `${head(err)}<h1>Your portal</h1>
      <p class="lede">The domain you own, and where the portal itself lives. Apps get their own subdomains, like <code>cloud.your-domain</code>.</p>
      <form id="f" novalidate>
        ${field('name', 'Portal name', w.site.name, { hint: 'Shown on the sign-in page and in emails.' })}
        ${field('domain', 'Your domain', w.site.domain, { ph: 'example.com', attrs: 'autocapitalize="none" spellcheck="false"' })}
        ${field('host', 'Portal address', w.site.portalHost, { ph: 'example.com or portal.example.com', hint: 'Leave empty to use the domain itself.', attrs: 'autocapitalize="none" spellcheck="false"' })}
        ${field('ip', 'Server address on your network', w.site.serverIp, { hint: 'The LAN IP of the machine running your apps. Used to fill in app addresses below.' })}
        ${nav()}
      </form>`);
    $('#name', card).focus();
    bindSubmit($('#f', card), () => {
      Object.assign(w.site, { name: val('name') || 'Homelab Portal', domain: val('domain').toLowerCase(), portalHost: val('host').toLowerCase(), serverIp: val('ip') });
      if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(w.site.domain)) return show(portal, 'Enter your domain, like example.com.');
      site.name = w.site.name;
      next();
    });
  }

  function apps(err) {
    const ip = w.site.serverIp;
    setCard(card, `${head(err)}<h1>Apps</h1>
      <p class="lede">Pick what runs on your server. Each one gets a subdomain and goes behind the portal’s sign-in. You can add others later.</p>
      <form id="f" novalidate>
        ${APPS.map(([k, name, desc]) => { const a = w.apps[k]; const p = P[k] || {}; return `
          <div class="wapp ${a.enabled ? 'on' : ''}" data-k="${k}">
            <label class="check"><input type="checkbox" data-en="${k}" ${a.enabled ? 'checked' : ''}><span><b>${name}</b><br><span class="fine">${desc}</span></span></label>
            <div class="wapp-fields">
              ${field(`sub-${k}`, 'Subdomain', a.subdomain, { hint: `${esc(a.subdomain)}.${esc(w.site.domain)}` })}
              ${field(`up-${k}`, 'Address on your network', a.upstream, { ph: `${ip}:${p.port || ''}` })}
            </div>
          </div>`; }).join('')}
        <div class="wapp ${w.chat.enabled ? 'on' : ''}" data-k="chat">
          <label class="check"><input type="checkbox" data-en="chat" ${w.chat.enabled ? 'checked' : ''}><span><b>Chat (Ollama)</b><br><span class="fine">A local AI chat inside the portal, with monthly credits per user.</span></span></label>
          <div class="wapp-fields">${field('ollama', 'Ollama address', w.chat.ollamaUrl, { ph: `http://${ip}:11434` })}${field('model', 'Model', w.chat.model)}</div>
        </div>
        ${nav()}
      </form>`);
    $$('[data-en]', card).forEach((c) => { c.onchange = () => c.closest('.wapp').classList.toggle('on', c.checked); });
    $$('[id^=sub-]', card).forEach((i) => { i.oninput = () => { i.nextElementSibling.textContent = `${i.value || '…'}.${w.site.domain}`; }; });
    bindSubmit($('#f', card), () => {
      for (const [k] of APPS) Object.assign(w.apps[k], { enabled: $(`[data-en=${k}]`, card).checked, subdomain: val(`sub-${k}`).toLowerCase(), upstream: val(`up-${k}`) });
      Object.assign(w.chat, { enabled: $('[data-en=chat]', card).checked, ollamaUrl: val('ollama'), model: val('model') || 'qwen2.5' });
      next();
    });
  }

  function owner(err) {
    const o = w.owner;
    setCard(card, `${head(err)}<h1>Your account</h1>
      <p class="lede">You’ll be the owner: the one account that can change everything, including other administrators.</p>
      <form id="f" novalidate>
        ${field('oname', 'Full name', o.name, { attrs: 'autocomplete="name"' })}
        ${field('ouser', 'Username', o.username, { attrs: 'autocomplete="username" autocapitalize="none" spellcheck="false"' })}
        ${field('oemail', 'Email', o.email, { type: 'email', attrs: 'autocomplete="email"' })}
        ${field('ophone', 'Mobile number', o.phone, { type: 'tel', hint: 'Text codes for new devices are sent here.', attrs: 'autocomplete="tel"' })}
        ${field('opass', 'Password', o.password, { type: 'password', hint: 'At least 12 characters.', attrs: 'autocomplete="new-password"' })}
        ${field('opass2', 'Confirm password', o.password, { type: 'password', attrs: 'autocomplete="new-password"' })}
        ${nav()}
      </form>`);
    $('#oname', card).focus();
    bindSubmit($('#f', card), async () => {
      if (val('opass') !== val('opass2')) return show(owner, 'The passwords don’t match.');
      if (val('opass').length < 12) return show(owner, 'Use at least 12 characters for your password.');
      if (!/^[a-z0-9._-]{3,24}$/.test(val('ouser').toLowerCase())) return show(owner, 'Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores.');
      const changedUser = o.username !== val('ouser').toLowerCase();
      Object.assign(o, { name: val('oname'), username: val('ouser').toLowerCase(), email: val('oemail'), phone: val('ophone'), password: val('opass') });
      if (changedUser) { o.verified = false; o.totpSecret = ''; }
      o.verified ? next() : authenticator();
    });
  }

  async function authenticator(err) {
    let t = authenticator.cache;
    if (!w.owner.totpSecret || !t) {
      try { t = await call('totp', { username: w.owner.username, siteName: w.site.name }); } catch (e) { return show(owner, e.message); }
      authenticator.cache = t; w.owner.totpSecret = t.secret;
    }
    setCard(card, `${head(err)}<h1>Your authenticator</h1>
      <p class="lede">Scan this with your authenticator app (Nextcloud Authenticator, iCloud Passwords, Aegis…), then enter the code it shows.</p>
      <div class="qr">${t.qr}</div>
      <div class="keybox"><code>${esc(t.secret.replace(/(.{4})/g, '$1 ').trim())}</code><button type="button" id="copy">Copy</button></div>
      ${otpHTML()}
      <div class="wiz-nav"><button class="btn ghost" type="button" id="back2">Back</button><span></span></div>`, !err);
    $('#copy', card).onclick = (e) => copyText(t.secret).then((ok) => { e.target.textContent = ok ? 'Copied' : 'Select it'; });
    $('#back2', card).onclick = () => show(owner);
    bindOtp($('.otp', card), async (code) => {
      try { await call('verify-totp', { secret: t.secret, code }); w.owner.verified = true; next(); }
      catch (e) { authenticator(e.message); }
    }).focus();
  }

  function sms(err) {
    const s = w.sms;
    setCard(card, `${head(err)}<h1>Text messages</h1>
      <p class="lede">The first time someone signs in on a new device, they get a 6-digit code by text as well as their authenticator code.</p>
      <form id="f" novalidate>
        <div class="seg">${[['voipms', 'VoIP.ms'], ['webhook', 'Webhook'], ['log', 'Server log (testing)'], ['none', 'Off']].map(([k, l]) => `<label class="seg-opt"><input type="radio" name="prov" value="${k}" ${s.provider === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
        <div class="pv" data-p="voipms">
          <p class="fine">In the VoIP.ms portal: turn on the API, set an API password, and allow this server’s public IP address. Your DID needs SMS turned on.</p>
          ${field('vu', 'API username (your VoIP.ms login email)', s.voipms.username)}
          ${field('vp', 'API password', s.voipms.password, { type: 'password' })}
          ${field('vd', 'Send from (your DID)', s.voipms.did, { ph: '5555550123' })}
        </div>
        <div class="pv" data-p="webhook">
          <p class="fine">The portal POSTs <code>{"to": "+15555550123", "message": "…"}</code> as JSON. Use this for FreePBX scripts, Twilio-style relays and the like.</p>
          ${field('wu', 'Webhook URL', s.webhook.url, { ph: 'https://…' })}
          ${field('wa', 'Authorization header (optional)', s.webhook.authorization, { type: 'password', ph: 'Bearer …' })}
        </div>
        <div class="pv" data-p="log"><p class="fine">Codes are written to the server log instead of being sent. Only for trying things out.</p></div>
        <div class="pv" data-p="none"><p class="fine">No text codes. People sign in with their password and authenticator code only.</p></div>
        <div class="test-row"><button class="btn ghost" type="button" id="test">Send a test text to ${esc(w.owner.phone || 'my phone')}</button><span id="tmsg" class="fine"></span></div>
        ${nav()}
      </form>`);
    const read = () => { s.provider = $('input[name=prov]:checked', card).value; s.voipms = { username: val('vu'), password: $('#vp', card).value, did: val('vd') }; s.webhook = { url: val('wu'), authorization: $('#wa', card).value }; };
    const vis = () => { const p = $('input[name=prov]:checked', card).value; $$('.pv', card).forEach((d) => { d.hidden = d.dataset.p !== p; }); $('.test-row', card).hidden = p === 'none'; };
    $$('input[name=prov]', card).forEach((r) => { r.onchange = vis; }); vis();
    $('#test', card).onclick = async (e) => {
      read(); const m = $('#tmsg', card); m.textContent = '';
      try { await busy(e.currentTarget, 'Sending…', 600, () => call('test-sms', { sms: s, phone: w.owner.phone })); m.textContent = 'Sent. Check your phone.'; }
      catch (er) { m.textContent = er.message; }
    };
    bindSubmit($('#f', card), () => { read(); next(); });
  }

  function mail(err) {
    const m = w.mail;
    if (!m.from && w.site.domain) m.from = `noreply@${w.site.domain}`;
    if (!m.fromName) m.fromName = w.site.name;
    setCard(card, `${head(err)}<h1>Email</h1>
      <p class="lede">Used for confirming new accounts and for the newsletter. Any mail service with SMTP works.</p>
      <form id="f" novalidate>
        <div class="seg">${[['smtp', 'SMTP'], ['log', 'Server log (testing)'], ['none', 'Off']].map(([k, l]) => `<label class="seg-opt"><input type="radio" name="prov" value="${k}" ${m.provider === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
        <div class="pv" data-p="smtp">
          <p class="fine">Presets: <button class="lnk" type="button" data-preset="proton">Proton Mail (SMTP token)</button> · <button class="lnk" type="button" data-preset="bridge">Proton Mail Bridge</button></p>
          <div class="row2">${field('host', 'Mail server', m.host)}${field('port', 'Port', m.port)}</div>
          <div class="field"><label for="sec">Security</label><select class="input" id="sec"><option value="starttls" ${m.security === 'starttls' ? 'selected' : ''}>STARTTLS (usually port 587)</option><option value="tls" ${m.security === 'tls' ? 'selected' : ''}>TLS (usually port 465)</option><option value="none" ${m.security === 'none' ? 'selected' : ''}>None</option></select></div>
          ${field('user', 'Username', m.user, { hint: 'For Proton: the address you send from.' })}
          ${field('pass', 'Password or SMTP token', m.pass, { type: 'password' })}
          <label class="check"><input type="checkbox" id="self" ${m.allowSelfSigned ? 'checked' : ''}><span>Allow a self-signed certificate (Proton Mail Bridge does this)</span></label>
        </div>
        <div class="pv-any">${field('from', 'Send from', m.from, { hint: `An address on ${esc(w.site.domain)} that your mail service lets you send from.` })}${field('fname', 'Sender name', m.fromName)}</div>
        <div class="pv" data-p="none"><p class="fine">No email. New accounts are switched on without an email check, and the newsletter is off.</p></div>
        <div class="test-row"><button class="btn ghost" type="button" id="test">Send a test email to ${esc(w.owner.email || 'me')}</button><span id="tmsg" class="fine"></span></div>
        ${nav()}
      </form>`);
    const read = () => Object.assign(m, { provider: $('input[name=prov]:checked', card).value, host: val('host'), port: Number(val('port')) || 587, security: $('#sec', card).value, user: val('user'), pass: $('#pass', card).value, allowSelfSigned: $('#self', card).checked, from: val('from'), fromName: val('fname') });
    const vis = () => { const p = $('input[name=prov]:checked', card).value; $$('.pv', card).forEach((d) => { d.hidden = d.dataset.p !== p; }); $('.pv-any', card).hidden = p === 'none'; $('.test-row', card).hidden = p === 'none'; };
    $$('input[name=prov]', card).forEach((r) => { r.onchange = vis; }); vis();
    $$('[data-preset]', card).forEach((b) => { b.onclick = () => {
      read();
      if (b.dataset.preset === 'proton') Object.assign(m, { host: 'smtp.protonmail.ch', port: 587, security: 'starttls', allowSelfSigned: false, user: m.from });
      else Object.assign(m, { host: 'host.docker.internal', port: 1025, security: 'starttls', allowSelfSigned: true, user: m.from });
      show(mail);
    }; });
    $('#test', card).onclick = async (e) => {
      read(); const t = $('#tmsg', card); t.textContent = '';
      try { await busy(e.currentTarget, 'Sending…', 600, () => call('test-email', { mail: m, to: w.owner.email })); t.textContent = 'Sent. Check your inbox.'; }
      catch (er) { t.textContent = er.message; }
    };
    bindSubmit($('#f', card), () => { read(); next(); });
  }

  function security(err) {
    const s = w.security;
    setCard(card, `${head(err)}<h1>Security</h1>
      <p class="lede">Sensible defaults are filled in. Sign-in always needs a password and an authenticator code.</p>
      <form id="f" novalidate>
        <div class="field"><label for="max">Wrong answers before an account locks</label><input class="input" id="max" value="${s.maxFailedAttempts}" inputmode="numeric"><span class="hint">Wrong passwords, text codes and authenticator codes all count.</span></div>
        <div class="field"><span class="lbl">When an account locks</span>
          <label class="check"><input type="radio" name="mode" value="admin" ${s.lockoutMode === 'admin' ? 'checked' : ''}><span>It stays locked until an administrator unlocks it. Safest, but anyone who knows a username can lock that person out on purpose.</span></label>
          <label class="check"><input type="radio" name="mode" value="cooldown" ${s.lockoutMode === 'cooldown' ? 'checked' : ''}><span>It unlocks by itself after 15 minutes, longer each time. Harder to abuse.</span></label></div>
        <div class="field"><label for="idle">Sign people out after this many minutes without activity</label><input class="input" id="idle" value="${s.idleMinutes}" inputmode="numeric"></div>
        ${nav()}
      </form>`);
    bindSubmit($('#f', card), () => {
      Object.assign(s, { maxFailedAttempts: Number(val('max')) || 3, lockoutMode: $('input[name=mode]:checked', card).value, idleMinutes: Number(val('idle')) || 120 });
      next();
    });
  }

  function review(err) {
    const on = APPS.filter(([k]) => w.apps[k].enabled).map(([k, n]) => `${n} <span class="fine">(${esc(w.apps[k].subdomain)}.${esc(w.site.domain)})</span>`);
    if (w.chat.enabled) on.push('Chat');
    const prov = { voipms: 'VoIP.ms', webhook: 'Webhook', log: 'Server log', none: 'Off' };
    setCard(card, `${head(err)}<h1>Review</h1>
      <table class="review">
        <tr><td>Portal</td><td>${esc(w.site.name)} at <code>https://${esc(w.site.portalHost || w.site.domain)}</code></td></tr>
        <tr><td>Apps</td><td>${on.join('<br>') || 'None yet'}</td></tr>
        <tr><td>Owner</td><td>${esc(w.owner.name)} (<code>${esc(w.owner.username)}</code>), ${esc(w.owner.email)}</td></tr>
        <tr><td>Text codes</td><td>${prov[w.sms.provider]}</td></tr>
        <tr><td>Email</td><td>${w.mail.provider === 'smtp' ? `${esc(w.mail.host)}, from ${esc(w.mail.from)}` : prov[w.mail.provider]}</td></tr>
        <tr><td>Lockout</td><td>${w.security.maxFailedAttempts} wrong answers, ${w.security.lockoutMode === 'admin' ? 'admin unlocks' : 'timed cooldown'}</td></tr>
      </table>
      <form id="f" novalidate>${nav('Finish setup')}</form>`);
    bindSubmit($('#f', card), async () => {
      const body = {
        site: { ...w.site }, apps: w.apps, chat: w.chat, sms: w.sms, mail: w.mail, security: w.security,
        owner: { name: w.owner.name, username: w.owner.username, email: w.owner.email, phone: w.owner.phone, password: w.owner.password, totpSecret: w.owner.totpSecret },
      };
      try {
        const r = await busy($('button[type=submit]', card), 'Setting up…', 900, () => call('complete', body));
        done(r);
      } catch (e) {
        if (e instanceof ApiError && e.body?.step) {
          const map = { site: 1, apps: 2, owner: 3, sms: 4, mail: 5 };
          w.step = map[e.body.step] ?? w.step;
          return show(STEP_FNS[w.step], e.message);
        }
        show(review, e.message);
      }
    });
  }

  function done(r) {
    const hosts = [...new Set([...r.caddyfile.matchAll(/^([a-z0-9.-]+\.[a-z]{2,}) \{$/gm)].map((m) => m[1]))];
    setCard(card, `<div class="big-icon">${svg('check')}</div><h1>You’re set up</h1>
      <p class="lede">Three things left before people can use it from anywhere:</p>
      <ol class="todo">
        <li><b>DNS.</b> Point these names at your home’s public IP address (A records, or AAAA for IPv6):<br>${hosts.map((h) => `<code>${esc(h)}</code>`).join(' ')}</li>
        <li><b>Router.</b> Forward ports 80 and 443 to the machine running Caddy.</li>
        <li><b>Caddy.</b> Use this configuration. Caddy gets HTTPS certificates by itself. It’s also in the admin console under Settings, and updates when you add apps.</li>
      </ol>
      <pre class="caddy">${esc(r.caddyfile)}</pre>
      <div class="wiz-nav"><button class="btn ghost" type="button" id="copy">Copy Caddyfile</button><a class="btn primary" href="/" data-reload>Go to sign in</a></div>`);
    $('#copy', card).onclick = (e) => copyText(r.caddyfile).then((ok) => { e.target.textContent = ok ? 'Copied' : 'Select it above'; });
  }

  const STEP_FNS = [welcome, portal, apps, owner, sms, mail, security, review];
  show(welcome);
}
