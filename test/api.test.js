// End-to-end API test: setup wizard -> sign-in -> gateway -> admin -> sign-up -> lockout -> news -> SSO.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep } from '../src/security/totp.js';

const PUBLIC = 'https://portal.example.com';
let P, owner, ownerSecret;

before(async () => { P = await startPortal(); });
after(async () => { await P.stop(); });

const setup = (c, path, body) => c.post(`/api/setup/${path}`, body, { headers: { 'x-setup-code': P.setupCode } });

async function signIn(c, username, password, secret) {
  let r = await c.post('/api/auth/login', { username, password });
  assert.equal(r.status, 200, r.text);
  if (r.json.next === 'sms') {
    const msg = P.ctx.memory.sms.at(-1).message;
    r = await c.post('/api/auth/sms', { code: msg.match(/\d{6}/)[0], trustDevice: true });
    assert.equal(r.status, 200, r.text);
  }
  r = await c.post('/api/auth/totp', { code: freshCode(P.ctx, username, secret) });
  assert.equal(r.status, 200, r.text);
  return r;
}

test('setup wizard', async () => {
  const c = client(P.base);
  assert.equal((await c.get('/api/setup/state')).json.needed, true);
  assert.equal((await c.get('/api/me')).status, 503, 'API is closed until setup');
  assert.equal((await c.post('/api/setup/check', {}, { headers: { 'x-setup-code': 'WRONG-CODE' } })).status, 401);
  assert.equal((await setup(c, 'check', {})).status, 200);
  ownerSecret = (await setup(c, 'totp', { username: 'alex', siteName: 'Test Portal' })).json.secret;
  assert.equal((await setup(c, 'test-sms', { sms: { provider: 'memory' }, phone: '555 555 0100' })).status, 200);
  assert.equal(P.ctx.memory.sms.length, 1);
  const body = {
    site: { name: 'Test Portal', domain: 'example.com', portalHost: 'portal.example.com', serverIp: '10.0.0.5' },
    owner: { name: 'Alex Rivera', username: 'alex', email: 'alex@example.com', phone: '555 555 0100', password: 'correct horse battery', totpSecret: ownerSecret, totpCode: totpAt(ownerSecret, currentStep()) },
    sms: { provider: 'memory' }, mail: { provider: 'memory', from: 'noreply@example.com' },
    apps: { nextcloud: { enabled: true }, immich: { enabled: true, upstream: '10.0.0.7:2283' }, jellyfin: { enabled: true } },
    chat: { enabled: false },
  };
  const bad = await setup(c, 'complete', { ...body, owner: { ...body.owner, password: 'short' } });
  assert.equal(bad.status, 400); assert.equal(bad.json.step, 'owner');
  const r = await setup(c, 'complete', body);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.portalUrl, PUBLIC);
  assert.match(r.json.caddyfile, /cloud\.example\.com \{/);
  assert.match(r.json.caddyfile, /reverse_proxy 10\.0\.0\.5:8080/);
  assert.equal((await setup(c, 'check', {})).status, 410, 'setup locks itself afterwards');
  owner = { username: 'alex', password: 'correct horse battery' };
});

test('CSRF: API writes need our header', async () => {
  const r = await fetch(`${P.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
  const r2 = await fetch(`${P.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'portal', origin: 'https://evil.example' }, body: '{}' });
  assert.equal(r2.status, 403);
});

test('sign in: password, text code, TOTP; trusted device skips the text next time', async () => {
  const c = client(P.base);
  const r = await c.post('/api/auth/login', owner);
  assert.equal(r.json.next, 'sms');
  assert.match(r.json.phone, /0100$/);
  assert.equal((await c.post('/api/auth/sms', { code: '000000' })).json.attemptsLeft, 2);
  await signIn(c, owner.username, owner.password, ownerSecret);
  assert.ok(c.jar.get('hp_session') && c.jar.get('hp_device'));
  const me = await c.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.role, 'owner');
  // apps open in a new tab unless the person turns it off
  assert.deepEqual((await c.put('/api/me/prefs', { h24: true })).json.prefs, { h24: true, motion: false, newTab: true });
  assert.deepEqual((await c.put('/api/me/prefs', { h24: true, newTab: false })).json.prefs, { h24: true, motion: false, newTab: false });
  assert.equal((await c.get('/api/me')).json.user.prefs.newTab, false);
  assert.deepEqual(me.json.apps.map((a) => a.id).sort(), ['admin', 'immich', 'jellyfin', 'messages', 'news', 'nextcloud', 'nextcloud-calendar', 'nextcloud-contacts', 'nextcloud-passwords', 'nextcloud-tasks'].sort());
  // second sign-in on the same device: no text code
  await c.post('/api/auth/logout', {});
  assert.equal((await c.get('/api/me')).status, 401);
  const again = await c.post('/api/auth/login', owner);
  assert.equal(again.json.next, 'totp');
  assert.equal(again.json.trustedDevice, true);
});

test('gateway: lets signed-in people through to apps, sends everyone else to the portal', async () => {
  const c = client(P.base);
  await signIn(c, owner.username, owner.password, ownerSecret);
  const ok = await c.get('/api/gateway/verify', { headers: { 'x-forwarded-host': 'cloud.example.com', 'x-forwarded-method': 'GET' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('remote-user'), 'alex');
  assert.equal(ok.headers.get('remote-groups'), 'users,admins,owners');
  const anon = await client(P.base).get('/api/gateway/verify', { headers: { 'x-forwarded-host': 'cloud.example.com', 'x-forwarded-method': 'GET' } });
  assert.equal(anon.status, 302);
  assert.equal(anon.location, `${PUBLIC}/blocked?reason=signed-out&host=cloud.example.com`);
  const post = await client(P.base).get('/api/gateway/verify', { headers: { 'x-forwarded-host': 'cloud.example.com', 'x-forwarded-method': 'POST' } });
  assert.equal(post.status, 401);
});

let admin;   // signed-in, elevated owner client
test('admin console needs a fresh TOTP', async () => {
  admin = client(P.base);
  await signIn(admin, owner.username, owner.password, ownerSecret);
  assert.equal((await admin.get('/api/admin/users')).json.error, 'elevation_required');
  assert.equal((await admin.post('/api/auth/elevate', { code: '123456' })).status, 401);
  P.ctx.db.run("UPDATE users SET failed_attempts = 0 WHERE username = 'alex'");
  assert.equal((await admin.post('/api/auth/elevate', { code: freshCode(P.ctx, 'alex', ownerSecret) })).status, 200);
  const users = await admin.get('/api/admin/users');
  assert.equal(users.status, 200);
  assert.equal(users.json.users.length, 1);
  assert.ok(users.json.users[0].online);
});

let jordanSecret;
test('the owner can change an app’s gateway check, and the Caddyfile follows', async () => {
  const site = (host) => (cf) => cf.split(/\n(?=\S)/).find((b) => b.startsWith(`${host} {`));
  const jellyfinBlock = site('jellyfin.example.com');
  const photosBlock = site('photos.example.com');
  let list = (await admin.get('/api/admin/apps')).json.apps;
  const jf = list.find((a) => a.id === 'jellyfin');
  assert.equal(jf.protect, 'off', 'Jellyfin has no gateway check by default: its phone apps load the web client');
  assert.deepEqual(jf.gatewayModes, ['full', 'web', 'off']);
  let cf = (await admin.get('/api/admin/caddyfile')).text;
  assert.doesNotMatch(jellyfinBlock(cf), /forward_auth/);
  assert.match(photosBlock(cf), /forward_auth/);

  assert.equal((await admin.patch('/api/admin/apps/immich', { protect: 'off' })).status, 200);
  assert.equal((await admin.patch('/api/admin/apps/jellyfin', { protect: 'web' })).status, 200);
  cf = (await admin.get('/api/admin/caddyfile')).text;
  assert.doesNotMatch(photosBlock(cf), /forward_auth/);
  assert.match(jellyfinBlock(cf), /@web path \/ \/web \/web\/\*/);
  list = (await admin.get('/api/admin/apps')).json.apps;
  assert.equal(list.find((a) => a.id === 'immich').protect, 'off');

  assert.equal((await admin.patch('/api/admin/apps/immich', { protect: 'sometimes' })).status, 400);
  assert.equal((await admin.patch('/api/admin/apps/admin', { protect: 'off' })).status, 404, 'built-in pages have no gateway');
  assert.equal((await admin.patch('/api/admin/apps/nextcloud-calendar', { protect: 'off' })).status, 404, 'extra tiles share the main app’s site');
  const audit = (await admin.get('/api/admin/audit')).json.entries.find((e) => e.event === 'app.gateway_changed');
  assert.ok(audit, 'logged');
  // put things back for the tests below
  await admin.patch('/api/admin/apps/immich', { protect: 'web' });
  await admin.patch('/api/admin/apps/jellyfin', { protect: 'off' });
});

test('invite, sign-up with approval, authenticator, email confirmation', async () => {
  const { code } = (await admin.post('/api/admin/invites', {})).json;
  const u = client(P.base);
  assert.equal((await u.post('/api/signup/start', { code: 'AAAA-BBBB-CCCC-DDDD' })).status, 400);
  assert.equal((await u.post('/api/signup/start', { code })).status, 200);
  assert.equal((await client(P.base).post('/api/signup/start', { code })).status, 400, 'a code works once');
  const weak = await u.post('/api/signup/details', { name: 'Jordan Lee', email: 'jordan@example.com', phone: '5555550199', username: 'jordan', password: 'short' });
  assert.equal(weak.json.field, 'password');
  const d = await u.post('/api/signup/details', { name: 'Jordan Lee', email: 'jordan@example.com', phone: '5555550199', username: 'jordan', password: 'jordan password 1', newsletter: true });
  assert.equal(d.json.approved, false);
  assert.equal((await u.post('/api/signup/totp/begin', {})).status, 409, 'not before approval');
  const pending = (await admin.get('/api/admin/signups')).json.signups;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].details.username, 'jordan');
  await admin.post(`/api/admin/signups/${pending[0].id}/approve`, {});
  assert.equal((await u.get('/api/signup/status')).json.approved, true);
  const t = await u.post('/api/signup/totp/begin', {});
  jordanSecret = t.json.secret;
  assert.match(t.json.qr, /^<svg/);
  const v = await u.post('/api/signup/totp/verify', { code: totpAt(jordanSecret, currentStep()) });
  assert.equal(v.status, 200, v.text);
  assert.equal(v.json.needsConfirmation, true);
  const mail = P.ctx.memory.mail.at(-1);
  assert.equal(mail.to, 'jordan@example.com');
  const token = mail.text.match(/token=([\w-]+)/)[1];
  assert.equal((await u.post('/api/auth/login', { username: 'jordan', password: 'jordan password 1' })).json.error, 'unconfirmed');
  assert.equal((await u.post('/api/signup/confirm', { token })).status, 200);
  await signIn(u, 'jordan', 'jordan password 1', jordanSecret);
  const me = (await u.get('/api/me')).json;
  assert.equal(me.user.role, 'user');
  assert.ok(!me.apps.some((a) => a.id === 'admin'), 'users don’t see admin apps');
  assert.equal(me.user.quotas.nextcloudGb, 20);
  assert.equal((await u.get('/api/admin/status')).status, 403);
});

test('lockout after 3 wrong answers; an admin unlocks', async () => {
  const c = client(P.base);
  for (let i = 0; i < 2; i++) assert.equal((await c.post('/api/auth/login', { username: 'jordan', password: 'nope nope nope' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { username: 'jordan', password: 'nope nope nope' })).status, 423);
  assert.equal((await c.post('/api/auth/login', { username: 'jordan', password: 'jordan password 1' })).status, 423, 'even the right password');
  const id = (await admin.get('/api/admin/users')).json.users.find((x) => x.username === 'jordan').id;
  await admin.post(`/api/admin/users/${id}/unlock`, {});
  await signIn(c, 'jordan', 'jordan password 1', jordanSecret);
  // unknown usernames behave the same, so they can't be used to find real ones
  const x = client(P.base);
  for (let i = 0; i < 2; i++) assert.equal((await x.post('/api/auth/login', { username: 'nobody', password: 'whatever pass' })).status, 401);
  assert.equal((await x.post('/api/auth/login', { username: 'nobody', password: 'whatever pass' })).status, 423);
});

test('News Sender emails subscribers and posts to the bell', async () => {
  const before = P.ctx.memory.mail.length;
  const r = await admin.post('/api/admin/news/send', { from: 'news@example.com', to: 'subscribers', subject: 'Backups', body: 'Photos now back up nightly.', feed: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.recipients, 2);
  assert.equal(P.ctx.memory.mail.length - before, 2);
  assert.equal((await admin.post('/api/admin/news/send', { from: 'news@evil.com', to: 'me', subject: 'x', body: 'y' })).status, 400);
  const u = client(P.base);
  await signIn(u, 'jordan', 'jordan password 1', jordanSecret);
  const items = (await u.get('/api/news')).json.items;
  assert.equal(items[0].subject, 'Backups');
  assert.equal(items[0].read, false);
  await u.post('/api/news/read', { ids: [items[0].id] });
  assert.equal((await u.get('/api/news')).json.items[0].read, true);
});

test('ending a session signs that person out', async () => {
  const u = client(P.base);
  await signIn(u, 'jordan', 'jordan password 1', jordanSecret);
  const list = (await admin.get('/api/admin/sessions')).json.sessions.filter((s) => s.username === 'jordan');
  for (const s of list) await admin.del(`/api/admin/sessions/${s.id}`);
  const me = await u.get('/api/me');
  assert.equal(me.status, 401);
  assert.equal(me.json.reason, 'revoked');
});

test('single sign-on: an app gets an ID token for the signed-in user', async () => {
  const disc = await client(P.base).get('/oidc/.well-known/openid-configuration');
  assert.equal(disc.status, 200, disc.text);
  assert.equal(disc.json.issuer, `${PUBLIC}/oidc`);
  assert.equal(disc.json.pushed_authorization_request_endpoint, undefined, 'PAR stays off');
  const apps = (await admin.get('/api/admin/apps')).json.apps;
  // every preset's client registration is valid (e.g. no non-web redirect addresses)
  for (const a of apps.filter((x) => x.sso)) {
    const probe = await client(P.base).get(`/oidc/auth?${new URLSearchParams({ client_id: a.sso.clientId, redirect_uri: a.sso.redirectUris[0], response_type: 'code', scope: 'openid', state: 's', nonce: 'n' })}`);
    assert.equal(probe.status, 303, `${a.id}: ${probe.text.slice(0, 200)}`);
  }
  const nc = apps.find((a) => a.id === 'nextcloud').sso;
  assert.ok(nc.clientSecret, 'owner sees the client secret');
  const redirect = nc.redirectUris[0];
  const c = client(P.base, { publicOrigin: PUBLIC });
  const authUrl = `/oidc/auth?${new URLSearchParams({ client_id: nc.clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid profile email groups quota', state: 'st4te', nonce: 'n0nce' })}`;
  // not signed in to the portal: sent to sign in first
  let r = await c.follow(authUrl, { stop: (u) => u.includes('/?next=') });
  assert.match(r.location || '', /^https?:\/\/[^/]+\/\?next=%2Foidc-interaction%2F/);
  // sign in, then the same request goes straight back to the app with a code
  await signIn(c, 'jordan', 'jordan password 1', jordanSecret);
  r = await c.follow(authUrl, { stop: (u) => u.startsWith(redirect) });
  assert.ok(r.location.startsWith(redirect), r.location);
  const back = new URL(r.location);
  assert.equal(back.searchParams.get('state'), 'st4te');
  const tok = await client(P.base).req('POST', '/oidc/token', { form: { grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: redirect, client_id: nc.clientId, client_secret: nc.clientSecret } });
  assert.equal(tok.status, 200, tok.text);
  const claims = JSON.parse(Buffer.from(tok.json.id_token.split('.')[1], 'base64url'));
  assert.equal(claims.sub, 'jordan');
  assert.equal(claims.preferred_username, 'jordan', 'Nextcloud reads the username from the ID token');
  assert.equal(claims.name, 'Jordan Lee');
  assert.equal(claims.email, 'jordan@example.com');
  assert.equal(claims.quota, '20 GB');
  assert.deepEqual(claims.groups, ['users']);
  const info = await client(P.base).get('/oidc/me', { headers: { authorization: `Bearer ${tok.json.access_token}` } });
  assert.equal(info.status, 200, info.text);
  assert.equal(info.json.preferred_username, 'jordan');
  // an admin-only app refuses a regular user, even with an SSO session from another app
  P.ctx.db.run(`UPDATE apps SET roles = '["owner","admin"]' WHERE id = 'immich'`);
  const im = apps.find((a) => a.id === 'immich').sso;
  const imUrl = `/oidc/auth?${new URLSearchParams({ client_id: im.clientId, redirect_uri: im.redirectUris[0], response_type: 'code', scope: 'openid', state: 'x', nonce: 'y' })}`;
  const denied = await c.follow(imUrl, { stop: (u) => u.startsWith(im.redirectUris[0]) });
  const dq = new URL(denied.location).searchParams;
  assert.equal(dq.get('error'), 'access_denied', denied.location);
  assert.equal(dq.get('code'), null);
  P.ctx.db.run(`UPDATE apps SET roles = '["owner","admin","user"]' WHERE id = 'immich'`);
  // after signing out of the portal, the app can't quietly sign them in again
  await c.post('/api/auth/logout', {});
  r = await c.follow(authUrl, { stop: (u) => u.startsWith(redirect) });
  assert.ok(!(r.location || '').startsWith(redirect), 'no code without a portal session');
});
