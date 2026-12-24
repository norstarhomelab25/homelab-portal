// Apps on the launcher, presets for common homelab services, and the generated Caddyfile.
import { randomToken, shortId } from '../security/crypto.js';

export const ALL = ['owner', 'admin', 'user'];
export const ADMINS = ['owner', 'admin'];

/**
 * protect: 'full' = every request needs a portal sign-in,
 *          'web'  = the web UI needs a sign-in, but paths that phone/desktop apps use are let through
 *                   (they have their own logins and can't carry the portal cookie),
 *          'off'  = no gateway check.
 */
export const PRESETS = {
  nextcloud: {
    name: 'Nextcloud', description: 'Files & sharing', icon: 'cloud', subdomain: 'cloud', port: 8080, protect: 'web',
    nativePaths: ['/remote.php/*', '/ocs/*', '/status.php', '/index.php/login/v2*', '/login/v2*', '/.well-known/*'],
    // Phones look up the calendar and contacts address here. Behind a proxy, Nextcloud's own answer points at
    // http://, which iPhones refuse ("verification failed"), so Caddy answers instead, as Nextcloud's docs suggest.
    redirects: [['/.well-known/caldav', '/remote.php/dav/'], ['/.well-known/carddav', '/remote.php/dav/']],
    redirectUris: (u) => [`${u}/apps/user_oidc/code`, `${u}/index.php/apps/user_oidc/code`],
    // Tiles for Nextcloud's own apps. /index.php/ works whether or not Nextcloud has "pretty URLs" turned on.
    extras: [
      { key: 'calendar', name: 'Calendar', description: 'Nextcloud Calendar', icon: 'cal', path: '/index.php/apps/calendar/' },
      { key: 'contacts', name: 'Contacts', description: 'Nextcloud Contacts', icon: 'contact', path: '/index.php/apps/contacts/' },
      { key: 'tasks', name: 'My Tasks', description: 'Nextcloud Tasks', icon: 'tasks', path: '/index.php/apps/tasks/' },
      { key: 'passwords', name: 'Passwords', description: 'Nextcloud Passwords', icon: 'key', path: '/index.php/apps/passwords/' },
    ],
  },
  immich: {
    name: 'Photos', description: 'Immich', icon: 'photo', subdomain: 'photos', port: 2283, protect: 'web',
    nativePaths: ['/api/*', '/.well-known/immich'],
    // The phone app can't be a redirect target for a web client, so Immich's https mobile-redirect hands off to it.
    redirectUris: (u) => [`${u}/auth/login`, `${u}/user-settings`, `${u}/api/oauth/mobile-redirect`],
  },
  jellyfin: {
    // No gateway check by default. Jellyfin's phone apps load its web client from the server, so a gateway on
    // /web signs them out whenever the portal session ends; and its API, which every app uses, can't be behind
    // the gateway anyway. Jellyfin's own sign-in (by single sign-on) doesn't expire. "web" stays available.
    name: 'Jellyfin', description: 'Movies & shows', icon: 'play', subdomain: 'jellyfin', port: 8096, protect: 'off',
    webOnlyPaths: ['/', '/web', '/web/*'],
    redirectUris: (u) => [`${u}/sso/OID/redirect/portal`, `${u}/sso/OID/r/portal`],
  },
  guacamole: {
    name: 'Virtual Desktop', description: 'Remote desktop & SSH', icon: 'monitor', subdomain: 'desktop', port: 8080, path: '/guacamole/',
    protect: 'full', roles: ADMINS,
  },
  custom: { name: '', description: '', icon: 'app', protect: 'full' },
};

export const BUILTINS = {
  admin: { name: 'Admin console', description: 'Users, apps & codes', icon: 'gear', roles: ADMINS, sort: 900 },
  news: { name: 'News Sender', description: 'Newsletter & news feed', icon: 'megaphone', roles: ADMINS, sort: 910 },
  chat: { name: 'Chat', description: 'Local AI', icon: 'chat', roles: ALL, sort: 800 },
  messages: { name: 'Messages', description: 'Talk to people here', icon: 'message', roles: ALL, sort: 790 },
};

/** The gateway modes that make sense for an app: "web" only for presets that know which paths their apps use. */
export function gatewayModes(a) {
  const p = PRESETS[a.preset];
  return ['full', ...(p?.webOnlyPaths || p?.nativePaths ? ['web'] : []), 'off'];
}

// ---- single sign-on: which addresses an app may send people back to ----
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const BAD_SCHEMES = ['javascript:', 'data:', 'vbscript:', 'file:', 'about:', 'blob:', 'ftp:', 'ws:', 'wss:'];
export const MAX_REDIRECTS = 10;

/**
 * What's wrong with one redirect address, or null. Websites and server apps go back to https:// (http:// only
 * for localhost while testing). Phone and desktop apps may also use their own link scheme (com.example.app:/cb).
 */
export function redirectProblem(uri, { publicClient = false } = {}) {
  if (uri.length > 500) return 'is too long';
  if (uri.includes('*')) return 'can’t contain *: list each address in full';
  let u;
  try { u = new URL(uri); } catch { return 'isn’t a full address (it should start with https://)'; }
  if (u.hash || uri.includes('#')) return 'can’t have a # part';
  if (u.username || u.password) return 'can’t contain a user name or password';
  if (u.protocol === 'https:') return u.hostname ? null : 'has no host name';
  if (u.protocol === 'http:') return LOOPBACK.test(u.hostname) ? null : 'must start with https://. Plain http:// only works for localhost, while testing on your own computer';
  if (BAD_SCHEMES.includes(u.protocol)) return 'isn’t an address an app can be sent back to';
  if (!publicClient) return 'must start with https://. Links into a phone or desktop app (like com.example.app:/callback) need the kind “Phone, desktop or in-browser app”';
  return null;
}
/** Cleans up a list of redirect addresses (one per line or an array). Returns { uris } or { error }. */
export function checkRedirectUris(input, opts) {
  const list = (Array.isArray(input) ? input : String(input ?? '').split(/[\r\n]+/)).map((x) => String(x).trim()).filter(Boolean);
  const uris = [...new Set(list)];
  if (!uris.length) return { error: 'Enter at least one redirect address: the app’s settings or docs say what it is.' };
  if (uris.length > MAX_REDIRECTS) return { error: `At most ${MAX_REDIRECTS} redirect addresses.` };
  for (const uri of uris) { const p = redirectProblem(uri, opts); if (p) return { error: `${uri} ${p}.` }; }
  return { uris };
}

export function createApps(db, sealer) {
  const parse = (a) => a && ({ ...a, roles: JSON.parse(a.roles), redirectUris: JSON.parse(a.oidc_redirect_uris), publicClient: !!a.oidc_public, onLauncher: !!a.on_launcher });
  const svc = {
    all: () => db.all('SELECT * FROM apps ORDER BY sort, rowid').map(parse),
    byId: (id) => parse(db.get('SELECT * FROM apps WHERE id = ?', id)),
    byClientId: (cid) => parse(db.get('SELECT * FROM apps WHERE oidc_client_id = ?', cid)),
    /** Launcher tiles for this person. Apps that only use the portal for signing in have none. */
    visibleTo: (user) => svc.all().filter((a) => a.on_launcher && a.roles.includes(user.role)),
    /** The app a gateway request is for, by host (longest path prefix wins between apps sharing a host). */
    forHost(host) {
      const h = String(host || '').toLowerCase();
      return svc.all().filter((a) => a.kind === 'link' && a.upstream && a.url && new URL(a.url).host.toLowerCase() === h)[0] || null;
    },
    add({ id, name, description = '', kind = 'link', url = null, upstream = null, preset = null, protect = 'full', icon = 'app', roles = ALL, sort = 100, sso = false, redirectUris = [], publicClient = false, onLauncher = true }) {
      const appId = id || (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || shortId());
      const clientId = sso ? `${appId}-${randomToken(6)}` : null;
      const secret = sso && !publicClient ? randomToken(32) : null;
      db.run(`INSERT INTO apps (id, name, description, kind, url, upstream, preset, protect, icon, roles, sort, oidc_client_id, oidc_client_secret, oidc_redirect_uris, oidc_public, on_launcher)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        appId, name, description, kind, url, upstream, preset, protect, icon, JSON.stringify(roles), sort, clientId, secret && sealer.seal(secret), JSON.stringify(redirectUris),
        sso && publicClient ? 1 : 0, onLauncher ? 1 : 0);
      return svc.byId(appId);
    },
    clientSecret: (a) => (a.oidc_client_secret ? sealer.open(a.oidc_client_secret) : null),
    /** Turns single sign-on on (a new client ID, and a secret unless it's a public app) or updates it. */
    setSso(id, { redirectUris, publicClient }) {
      const a = svc.byId(id);
      const clientId = a.oidc_client_id || `${a.id}-${randomToken(6)}`;
      // Keep the secret when there is one; make one when a public app becomes a server app.
      const secret = publicClient ? null : a.oidc_client_secret || sealer.seal(randomToken(32));
      db.run('UPDATE apps SET oidc_client_id = ?, oidc_client_secret = ?, oidc_redirect_uris = ?, oidc_public = ? WHERE id = ?',
        clientId, secret, JSON.stringify(redirectUris), publicClient ? 1 : 0, id);
      return svc.byId(id);
    },
    newClientSecret(id) {
      const secret = randomToken(32);
      db.run('UPDATE apps SET oidc_client_secret = ? WHERE id = ? AND oidc_client_id IS NOT NULL AND oidc_public = 0', sealer.seal(secret), id);
      return secret;
    },
    clearSso: (id) => db.run("UPDATE apps SET oidc_client_id = NULL, oidc_client_secret = NULL, oidc_redirect_uris = '[]', oidc_public = 0 WHERE id = ?", id),
    setRoles: (id, roles) => db.run('UPDATE apps SET roles = ? WHERE id = ?', JSON.stringify(roles), id),
    setOnLauncher: (id, on) => db.run('UPDATE apps SET on_launcher = ? WHERE id = ?', on ? 1 : 0, id),
    /** The app as the sign-on library's client registration. */
    oidcClient(a) {
      const native = a.publicClient && a.redirectUris.some((u) => !u.startsWith('https:'));
      let home = null;
      try { home = new URL(a.url).origin + '/'; } catch { /* no address */ }
      return {
        client_id: a.oidc_client_id,
        client_name: a.name,
        // A secret can come in the Authorization header or the request body: the library takes either.
        ...(a.publicClient ? { token_endpoint_auth_method: 'none' } : { client_secret: svc.clientSecret(a), token_endpoint_auth_method: 'client_secret_basic' }),
        application_type: native ? 'native' : 'web',
        redirect_uris: a.redirectUris,
        post_logout_redirect_uris: home ? [home] : [],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      };
    },
    remove: (id) => db.run('DELETE FROM apps WHERE id = ?', id),
    setProtect: (id, protect) => db.run('UPDATE apps SET protect = ? WHERE id = ?', protect, id),

    /** Adds a preset (and its extra tiles) for a service on this server. */
    addPreset(key, { domain, upstream, subdomain, roles }) {
      const p = PRESETS[key];
      const host = `${subdomain || p.subdomain}.${domain}`;
      const base = `https://${host}`;
      const main = svc.add({
        id: key, name: p.name, description: p.description, kind: 'link', url: base + (p.path || '/'), upstream, preset: key,
        protect: p.protect, icon: p.icon, roles: roles || p.roles || ALL, sort: Object.keys(PRESETS).indexOf(key) * 10,
        sso: !!p.redirectUris, redirectUris: p.redirectUris ? p.redirectUris(base) : [],
      });
      (p.extras || []).forEach((x, i) => svc.add({ id: `${key}-${x.key}`, name: x.name, description: x.description, kind: 'link', url: base + x.path, icon: x.icon, roles: roles || ALL, sort: main.sort + i + 1 }));
      return main;
    },
    /** Points each preset's extra tiles (Calendar, Contacts…) at the main app's current address. Runs on start,
     *  which also moves older installs onto the /index.php/ addresses. */
    repairExtras() {
      for (const [key, p] of Object.entries(PRESETS)) {
        const main = p.extras && svc.byId(key);
        if (!main?.url) continue;
        let base;
        try { const u = new URL(main.url); base = (u.origin + u.pathname).replace(/\/+$/, ''); } catch { continue; }
        for (const x of p.extras) db.run('UPDATE apps SET url = ? WHERE id = ? AND url IS NOT ?', base + x.path, `${key}-${x.key}`, base + x.path);
      }
    },
    addBuiltin(key) {
      const b = BUILTINS[key];
      if (svc.byId(key)) return svc.byId(key);
      return svc.add({ id: key, name: b.name, description: b.description, kind: 'builtin', icon: b.icon, roles: b.roles, sort: b.sort });
    },
  };
  return svc;
}

/** Caddyfile for the portal and every app with an upstream. Caddy fetches HTTPS certificates itself. */
export function caddyfile({ portalUrl, portalUpstream, email, apps, demoHost = null }) {
  const portalHost = new URL(portalUrl).host;
  const gate = (indent) => [
    `${indent}forward_auth ${portalUpstream} {`,
    `${indent}\turi /api/gateway/verify`,
    `${indent}\tcopy_headers Remote-User Remote-Name Remote-Email Remote-Groups`,
    `${indent}}`,
  ];
  const out = [
    '# Generated by Homelab Portal. Review it, then put it where Caddy reads its config.',
    '# Every app host below asks the portal "is this person signed in?" before Caddy passes the request on.',
    '{',
    `\temail ${email}`,
    '}',
    '',
    `${portalHost} {`,
    `\treverse_proxy ${portalUpstream}`,
    '}',
  ];
  if (demoHost) out.push('', '# Public demo (runs in the visitor’s browser, no accounts or apps behind it)', `${demoHost} {`, `\treverse_proxy ${portalUpstream}`, '}');
  const seen = new Set([portalHost, demoHost]);
  for (const a of apps) {
    if (a.kind !== 'link' || !a.upstream || !a.url) continue;
    const host = new URL(a.url).host;
    if (seen.has(host)) continue;
    seen.add(host);
    const p = PRESETS[a.preset] || {};
    out.push('', `# ${a.name}${a.protect === 'web' ? ' (web UI behind the portal, app paths let through)' : a.protect === 'off' ? ' (no gateway check)' : ''}`, `${host} {`);
    for (const [from, to] of p.redirects || []) out.push(`\tredir ${from} ${to} 301`);
    if (a.protect === 'off') {
      out.push(`\treverse_proxy ${a.upstream}`);
    } else if (a.protect === 'web' && p.webOnlyPaths) {
      out.push(`\t@web path ${p.webOnlyPaths.join(' ')}`, '\thandle @web {', ...gate('\t\t'), `\t\treverse_proxy ${a.upstream}`, '\t}', '\thandle {', `\t\treverse_proxy ${a.upstream}`, '\t}');
    } else if (a.protect === 'web' && p.nativePaths) {
      out.push(`\t@native path ${p.nativePaths.join(' ')}`, '\thandle @native {', `\t\treverse_proxy ${a.upstream}`, '\t}', '\thandle {', ...gate('\t\t'), `\t\treverse_proxy ${a.upstream}`, '\t}');
    } else {
      out.push(...gate('\t'), `\treverse_proxy ${a.upstream}`);
    }
    out.push('}');
  }
  return out.join('\n') + '\n';
}
