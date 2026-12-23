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

  const clients = apps.all().filter((a) => a.oidc_client_id).map((a) => ({
    client_id: a.oidc_client_id,
    client_secret: apps.clientSecret(a),
    client_name: a.name,
    redirect_uris: a.redirectUris,
    post_logout_redirect_uris: [new URL(a.url).origin + '/'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'client_secret_post',
  }));

  const provider = new Provider(`${site.portalUrl}/oidc`, {
    adapter: sqliteAdapter(db),
    clients,
    jwks: { keys: k.jwks },
    cookies: { keys: k.cookieKeys },
    claims: { openid: ['sub'], profile: ['name', 'preferred_username'], email: ['email', 'email_verified'], groups: ['groups'], quota: ['quota', 'immich_quota'] },
    scopes: SCOPES,
    conformIdTokenClaims: false,           // put claims in the ID token too; some apps never call userinfo
    pkce: { required: () => false },       // allowed but not forced: not every homelab app sends PKCE
    // Pushed authorization requests off: some app plugins (e.g. Jellyfin's) use them automatically when
    // advertised and then fail; every homelab app supports the normal redirect flow.
    features: { devInteractions: { enabled: false }, revocation: { enabled: true }, rpInitiatedLogout: { enabled: true }, pushedAuthorizationRequests: { enabled: false } },
    interactions: { policy, url: (_c, interaction) => `/oidc-interaction/${interaction.uid}` },
    ttl: { AccessToken: 3600, AuthorizationCode: 60, IdToken: 3600, Interaction: 600, Grant: 14 * 86400, Session: 14 * 86400, RefreshToken: 14 * 86400 },
    async findAccount(_c, sub) {
      const u = users.byUsername(sub);
      if (!u || u.status !== 'active') return undefined;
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
    if (!app) hints.push('No app in the portal has this client ID. Copy the client ID and secret again from Admin console → Apps → Show details.');
    else if (owner && owner.id !== app.id) {
      const [a, o] = [esc(app.name), esc(owner.name)];
      hints.push(`This is ${a}’s client ID, but the address belongs to ${o}. Give ${o} its own client ID and secret (Admin console → Apps → ${o} → Show details).`);
    }
    if (url?.protocol === 'http:') hints.push('The address starts with http://, because the app is reached over plain http behind Caddy. Tell the app it’s on https: in Jellyfin’s SSO plugin that’s Scheme Override → https.');
    const target = owner ?? app;
    if (url && target?.id === 'jellyfin' && !(target.redirectUris ?? []).some((u) => new URL(u).pathname === url.pathname)) {
      hints.push('The end of the address is different. In Jellyfin’s SSO plugin the provider name must be exactly <code>portal</code>, all lowercase.');
    }
    if (!hints.length) hints.push('Compare the address the app sent with the registered ones and fix the app’s setting so they match exactly.');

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

  /** /oidc-interaction/:uid: finish an app's sign-in with the current portal session, or send them to sign in first. */
  async function interaction(req, res, next) {
    try {
      const details = await provider.interactionDetails(req, res);
      const r = sessions.resolve(req.cookies[COOKIES.session]);
      if (!r.session) return res.redirect(303, `/?next=${encodeURIComponent(req.originalUrl)}`);
      const app = apps.byClientId(details.params.client_id);
      if (!app || !app.roles.includes(r.user.role)) {
        return provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'Your account doesn’t have access to this app.' }, { mergeWithLastSubmission: false });
      }
      sessions.touch(r.session, { activity: true });
      ctx.audit.log('sso.login', { app: app.id }, { actor: r.user.username });
      // How they signed in (RFC 8176): a passkey with face, fingerprint or PIN, or a password and one-time code.
      const amr = r.session.method === 'passkey' ? ['hwk', 'mfa'] : ['pwd', 'otp'];
      return provider.interactionFinished(req, res, { login: { accountId: r.user.username, amr } }, { mergeWithLastSubmission: false });
    } catch (err) {
      if (err.name === 'SessionNotFound') return res.redirect(303, '/blocked?reason=sso-expired');
      next(err);
    }
  }

  return { provider, callback: provider.callback(), interaction };
}
