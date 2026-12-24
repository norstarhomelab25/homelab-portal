// Single sign-on: an OpenID Connect provider (oidc-provider, an OpenID Certified implementation)
// so Nextcloud, Immich, Jellyfin and others can sign people in with their portal account.
import crypto from 'node:crypto';
import Provider, { interactionPolicy } from 'oidc-provider';
import { parseCookies, COOKIES } from '../cookies.js';
import { randomToken } from '../security/crypto.js';

export const SCOPES = ['openid', 'offline_access', 'profile', 'email', 'groups', 'quota'];

function sqliteAdapter(db) {
  return class SqliteAdapter {
    constructor(model) { this.model = model; }
    row(where, value) {
      const r = db.get(`SELECT payload, expires_at FROM oidc_store WHERE model = ? AND ${where} = ?`, this.model, value);
      if (!r || (r.expires_at && r.expires_at < Date.now())) return undefined;
      return JSON.parse(r.payload);
    }
    async upsert(id, payload, expiresIn) {
      db.run(`INSERT INTO oidc_store (model, id, payload, expires_at, uid, grant_id, user_code) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(model, id) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at,
              uid = excluded.uid, grant_id = excluded.grant_id, user_code = excluded.user_code`,
        this.model, id, JSON.stringify(payload), expiresIn ? Date.now() + expiresIn * 1000 : null, payload.uid ?? null, payload.grantId ?? null, payload.userCode ?? null);
    }
    async find(id) { return this.row('id', id); }
    async findByUid(uid) { return this.row('uid', uid); }
    async findByUserCode(code) { return this.row('user_code', code); }
    async consume(id) {
      const p = this.row('id', id);
      if (p) db.run('UPDATE oidc_store SET payload = ? WHERE model = ? AND id = ?', JSON.stringify({ ...p, consumed: Math.floor(Date.now() / 1000) }), this.model, id);
    }
    async destroy(id) { db.run('DELETE FROM oidc_store WHERE model = ? AND id = ?', this.model, id); }
    async revokeByGrantId(grantId) { db.run('DELETE FROM oidc_store WHERE grant_id = ?', grantId); }
  };
}

function keys(settings) {
  let k = settings.getSecret('oidc');
  if (!k) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    k = { jwks: [{ ...privateKey.export({ format: 'jwk' }), kid: randomToken(8), use: 'sig', alg: 'RS256' }], cookieKeys: [randomToken(32)] };
    settings.setSecret('oidc', k);
  }
  return k;
}

const groupsFor = (u) => (u.role === 'user' ? ['users'] : ['users', 'admins', ...(u.role === 'owner' ? ['owners'] : [])]);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createOidc(ctx) {
  const { db, settings, users, apps, sessions } = ctx;
  const site = settings.site();
  const k = keys(settings);

  // Every app sign-in goes back through the portal unless (a) the portal session behind the SSO session
  // is still alive and (b) that person's role may use this app. Otherwise an existing SSO session from
  // one app could be reused for another, or outlive a portal sign-out.
  const policy = interactionPolicy.base();
  policy.get('login').checks.push(new interactionPolicy.Check('portal_session', 'A portal sign-in is required', (c) => {
    const a = sessions.resolve(parseCookies(c.get('cookie'))[COOKIES.session]);
    if (!a.session || a.user.username !== c.oidc.session.accountId) return interactionPolicy.Check.REQUEST_PROMPT;
    const app = apps.byClientId(c.oidc.client.clientId);
    return app && app.roles.includes(a.user.role) ? interactionPolicy.Check.NO_NEED_TO_PROMPT : interactionPolicy.Check.REQUEST_PROMPT;
  }));

  /** A small page in the portal's colours for the sign-in and sign-out steps. Nothing is loaded from elsewhere. */
  const BTN = 'font:inherit;padding:10px 18px;border-radius:8px;cursor:pointer;text-decoration:none;display:inline-block';
  const PRIMARY = `${BTN};font-weight:600;border:0;background:#4cc9f0;color:#04212c`;
  const SECONDARY = `${BTN};border:1px solid #3a4954;background:transparent;color:#e4ecf0`;
  const shell = (title, inner) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
      <body style="font:16px system-ui;margin:0;padding:40px 20px;background:#0d1216;color:#e4ecf0"><main style="max-width:420px;margin:auto">
      <h1 style="font-size:22px">${esc(title)}</h1>${inner}</main>`;
  const para = (html) => `<p style="color:#a3b3bc;line-height:1.5">${html}</p>`;
  const cspFor = (backTo) => {
    let back = '';
    try { const u = new URL(backTo); back = /^https?:$/.test(u.protocol) ? u.origin : u.protocol; } catch { /* none, or already checked by the library */ }
    return `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${back ? ` ${back}` : ''}; frame-ancestors 'none'; base-uri 'none'`;
  };
  const appName = (clientId) => (clientId && apps.byClientId(clientId)?.name) || null;

  // Every app with single sign-on turned on. The provider is rebuilt whenever an app changes (ctx.startOidc).
  const clients = apps.all().filter((a) => a.oidc_client_id).map((a) => apps.oidcClient(a));

  const provider = new Provider(`${site.portalUrl}/oidc`, {
    adapter: sqliteAdapter(db),
    clients,
    jwks: { keys: k.jwks },
    cookies: { keys: k.cookieKeys },
    claims: { openid: ['sub'], profile: ['name', 'preferred_username'], email: ['email', 'email_verified'], groups: ['groups'], quota: ['quota', 'immich_quota'] },
    scopes: SCOPES,
    conformIdTokenClaims: false,           // put claims in the ID token too; some apps never call userinfo
    // PKCE: required for apps without a secret (phone, desktop, in-browser), which is what keeps a stolen code
    // useless to anyone else; allowed but not forced for server apps, as not every homelab app sends it.
    pkce: { required: (_c, client) => client.clientAuthMethod === 'none' },
    // Pushed authorization requests off: some app plugins (e.g. Jellyfin's) use them automatically when
    // advertised and then fail; every homelab app supports the normal redirect flow.
    features: {
      devInteractions: { enabled: false }, revocation: { enabled: true }, pushedAuthorizationRequests: { enabled: false },
      // An app sending someone here to sign out ends that app's sign-on (its refresh tokens stop working).
      // The portal sign-in itself stays, as do other apps: signing out of everything is the launcher's Sign out.
      rpInitiatedLogout: {
        enabled: true,
        async logoutSource(c, form) {
          const name = appName(c.oidc.client?.clientId);
          c.set('Content-Security-Policy', cspFor(c.oidc.session.state?.postLogoutRedirectUri));
          c.type = 'html';
          c.body = shell(name ? `Sign out of ${name}?` : 'Sign out?', `${form}
            ${para(name ? `You’ll stay signed in to ${esc(site.name)} and your other apps. To sign out of everything, use <b style="color:#e4ecf0">Sign out</b> on the launcher.` : `This signs you out of the app that sent you here. You’ll stay signed in to ${esc(site.name)}.`)}
            <div style="display:flex;gap:10px;margin-top:24px;flex-wrap:wrap">
              <button type="submit" form="op.logoutForm" ${name ? '' : 'name="logout" value="yes"'} autofocus style="${PRIMARY}">Sign out${name ? ` of ${esc(name)}` : ''}</button>
              <a href="${esc(site.portalUrl)}/launch" style="${SECONDARY}">Cancel</a>
            </div>`);
        },
        async postLogoutSuccessSource(c) {
          const name = appName(c.oidc.client?.clientId);
          c.set('Content-Security-Policy', cspFor(null));
          c.type = 'html';
          c.body = shell(name ? `Signed out of ${name}` : 'Signed out', `${para(`You’re still signed in to ${esc(site.name)}.`)}
            <div style="margin-top:24px"><a href="${esc(site.portalUrl)}/launch" style="${PRIMARY}">Back to ${esc(site.name)}</a></div>`);
        },
      },
    },
    interactions: { policy, url: (_c, interaction) => `/oidc-interaction/${interaction.uid}` },
    ttl: { AccessToken: 3600, AuthorizationCode: 60, IdToken: 3600, Interaction: 600, Grant: 14 * 86400, Session: 14 * 86400, RefreshToken: 14 * 86400 },
    // Also asked at every token refresh and userinfo request, so someone who loses access to an app (a role
    // change, "Visible to", a lock or a deleted account) can't keep using it through tokens it already holds.
    async findAccount(c, sub) {
      const u = users.byUsername(sub);
      if (!u || u.status !== 'active') return undefined;
      const clientId = c?.oidc?.client?.clientId;
      if (clientId && !apps.byClientId(clientId)?.roles.includes(u.role)) return undefined;
      return {
        accountId: u.username,
        async claims() {
          return {
            sub: u.username, preferred_username: u.username, name: u.name, email: u.email, email_verified: true, groups: groupsFor(u),
            quota: u.nextcloud_quota_gb == null ? 'none' : `${u.nextcloud_quota_gb} GB`,   // Nextcloud (user_oidc)
            immich_quota: u.immich_quota_gb ?? undefined,                                     // Immich, in GiB
          };
        },
      };
    },
    // First-party apps: no consent screen. Access is decided by the app's roles on the launcher.
    async loadExistingGrant(c) {
      const id = c.oidc.result?.consent?.grantId || c.oidc.session.grantIdFor(c.oidc.client.clientId);
      if (id) { const g = await c.oidc.provider.Grant.find(id); if (g) return g; }
      const grant = new c.oidc.provider.Grant({ clientId: c.oidc.client.clientId, accountId: c.oidc.session.accountId });
      grant.addOIDCScope(SCOPES.join(' '));
      grant.addOIDCClaims(['sub', 'name', 'preferred_username', 'email', 'email_verified', 'groups', 'quota', 'immich_quota']);
      await grant.save();
      return grant;
    },
    async renderError(c, out) {
      const help = out.error === 'invalid_redirect_uri' ? redirectHelp(c) : '';
      c.type = 'html';
      c.body = `<!doctype html><meta charset="utf-8"><title>Sign-in error</title><body style="font:15px system-ui;padding:40px;max-width:560px;margin:auto;overflow-wrap:anywhere">
        <h1 style="font-size:20px">Single sign-on didn’t work</h1><p>${esc(out.error_description || out.error)}</p>${help}<p><a href="${esc(site.portalUrl)}/launch">Back to ${esc(site.name)}</a></p>`;
    },
  });
  provider.proxy = true;

  /**
   * "redirect_uri did not match" is almost always an app setting: the wrong app's client ID, an http:// address
   * from an app that sits behind Caddy on plain http, or a renamed provider. Work out which, log it, and show
   * the details to a signed-in admin (redirect addresses aren't secret, but other visitors don't need them).
   */
  function redirectHelp(c) {
    const p = c.oidc?.params ?? c.query ?? {};
    const sent = typeof p.redirect_uri === 'string' ? p.redirect_uri : '';
    const clientId = c.oidc?.client?.clientId ?? (typeof p.client_id === 'string' ? p.client_id : '');
    const app = clientId ? apps.byClientId(clientId) : null;
    const registered = app?.redirectUris ?? [];
    let url = null;
    try { url = new URL(sent); } catch { /* not an address at all */ }
    const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
    const owner = url && apps.all().find((a) => (a.redirectUris ?? []).some((u) => hostOf(u) === url.host));

    const hints = [];
    if (!app) hints.push('No app in the portal has this client ID. Copy the client ID and secret again from Admin console → Applications → Single sign-on → Details….');
    else if (owner && owner.id !== app.id) {
      const [a, o] = [esc(app.name), esc(owner.name)];
      hints.push(`This is ${a}’s client ID, but the address belongs to ${o}. Give ${o} its own client ID and secret (Admin console → Applications → ${o} → Details…).`);
    }
    const loopback = url && /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(url.hostname);
    if (url?.protocol === 'http:' && !loopback) hints.push('The address starts with http://, because the app is reached over plain http behind Caddy. Tell the app it’s on https: in Jellyfin’s SSO plugin that’s Scheme Override → https.');
    const target = owner ?? app;
    if (url && target?.id === 'jellyfin' && !(target.redirectUris ?? []).some((u) => new URL(u).pathname === url.pathname)) {
      hints.push('The end of the address is different. In Jellyfin’s SSO plugin the provider name must be exactly <code>portal</code>, all lowercase.');
    }
    if (!hints.length) hints.push(`Compare the address the app sent with the registered ones and fix the app’s setting so they match exactly.${app ? ` If the app’s address is the right one, add it under Admin console → Applications → ${esc(app.name)} → Details… → Redirect URIs.` : ''}`);

    ctx.log?.warn?.(`SSO: redirect_uri mismatch for ${app ? app.name : 'an unknown app'}, client ${JSON.stringify(clientId)}: sent ${JSON.stringify(sent)}; registered ${JSON.stringify(registered)}`);

    const r = sessions.resolve(parseCookies(c.get('cookie'))[COOKIES.session]);
    if (!r.session || !['owner', 'admin'].includes(r.user.role)) {
      return '<p>The portal’s owner can see the details in the portal’s log, or by trying the same sign-in while signed in to the portal as an admin.</p>';
    }
    const code = (s) => `<code style="background:#f2f2f2;padding:1px 4px;border-radius:4px">${esc(s)}</code>`;
    return `<p>The app asked to come back to:<br>${code(sent || '(nothing)')}</p>
      <p>${app ? `That client ID (${code(clientId)}) is <b>${esc(app.name)}</b>, registered for:` : `Client ID ${code(clientId || '(none)')} isn’t one of the portal’s apps.`}</p>
      ${registered.length ? `<ul>${registered.map((u) => `<li>${code(u)}</li>`).join('')}</ul>` : ''}
      <p><b>Likely fix:</b> ${hints.join(' ')}</p>`;
  }

  /** The person's portal session and the app, checked again at every step of an app's sign-in. */
  function who(req, details) {
    const r = sessions.resolve(req.cookies[COOKIES.session]);
    const app = apps.byClientId(details.params.client_id);
    return { r, app, allowed: !!(r.session && app && app.roles.includes(r.user.role)) };
  }
  const denied = (req, res) => provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'Your account doesn’t have access to this app.' }, { mergeWithLastSubmission: false });

  /** /oidc-interaction/:uid: finish an app's sign-in with the current portal session, or send them to sign in first. */
  async function interaction(req, res, next) {
    try {
      const details = await provider.interactionDetails(req, res);
      const { r, app, allowed } = who(req, details);
      if (!r.session) return res.redirect(303, `/?next=${encodeURIComponent(req.originalUrl)}`);
      if (!allowed) return denied(req, res);
      sessions.touch(r.session, { activity: true });
      if (details.prompt.name === 'consent') {
        // Phone and desktop apps come back through a link any app on the device could claim, so the person
        // confirms it was them who opened it. Websites and server apps come back to their own https address
        // and get no consent screen (they land here when they ask for prompt=consent, as offline_access needs).
        const client = await provider.Client.find(details.params.client_id);
        if (client?.applicationType === 'native') return confirmPage(res, app, r.user, req.originalUrl, details.params.redirect_uri);
        const grantId = await grantFor(details, r.user.username, app);
        return provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
      }
      ctx.audit.log('sso.login', { app: app.id }, { actor: r.user.username });
      // How they signed in (RFC 8176): a passkey with face, fingerprint or PIN, or a password and one-time code.
      const amr = r.session.method === 'passkey' ? ['hwk', 'mfa'] : ['pwd', 'otp'];
      return provider.interactionFinished(req, res, { login: { accountId: r.user.username, amr } }, { mergeWithLastSubmission: false });
    } catch (err) {
      if (err.name === 'SessionNotFound') return res.redirect(303, '/blocked?reason=sso-expired');
      next(err);
    }
  }

  function confirmPage(res, app, user, action, redirectUri) {
    // Browsers apply form-action to the redirects after the form too, so allow the way back into the app.
    res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': cspFor(redirectUri) });
    res.type('html').send(shell(`Sign in to ${app.name}?`, `
      ${para(`${esc(app.name)} is an app on your phone or computer, asking to sign in as <b style="color:#e4ecf0">${esc(user.name)}</b> (${esc(user.username)}) with your ${esc(site.name)} account.`)}
      ${para(`Only continue if you just opened ${esc(app.name)} yourself.`)}
      <form method="post" action="${esc(action)}" style="display:flex;gap:10px;margin-top:24px">
        <button name="choice" value="continue" style="${PRIMARY}">Continue</button>
        <button name="choice" value="cancel" style="${SECONDARY}">Cancel</button>
      </form>`));
  }

  /** Everything the portal offers, for an app the owner set up. */
  async function grantFor(details, username, app) {
    const grant = (details.grantId && await provider.Grant.find(details.grantId)) || new provider.Grant({ accountId: username, clientId: app.oidc_client_id });
    grant.addOIDCScope(SCOPES.join(' '));
    grant.addOIDCClaims(['sub', 'name', 'preferred_username', 'email', 'email_verified', 'groups', 'quota', 'immich_quota']);
    return grant.save();
  }

  /** POST /oidc-interaction/:uid: the answer to "Sign in to <app>?". */
  async function confirm(req, res, next) {
    try {
      const details = await provider.interactionDetails(req, res);
      const { r, app, allowed } = who(req, details);
      if (!r.session) return res.redirect(303, `/?next=${encodeURIComponent(req.originalUrl)}`);
      if (details.prompt.name !== 'consent' || details.session?.accountId !== r.user.username) return res.redirect(303, '/blocked?reason=sso-expired');
      if (!allowed || req.body?.choice !== 'continue') return denied(req, res);
      const grantId = await grantFor(details, r.user.username, app);
      ctx.audit.log('sso.login', { app: app.id, confirmed: true }, { actor: r.user.username });
      return provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
    } catch (err) {
      if (err.name === 'SessionNotFound') return res.redirect(303, '/blocked?reason=sso-expired');
      next(err);
    }
  }

  return { provider, callback: provider.callback(), interaction, confirm };
}
