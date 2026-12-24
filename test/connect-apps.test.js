// Single sign-on for any app: the owner adds one in the admin console, and it signs people in over OpenID Connect.
// Includes the example app in examples/sign-in-with-the-portal, run for real against this portal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep, newTotpSecret } from '../src/security/totp.js';
import { hashPassword } from '../src/security/passwords.js';
import { checkRedirectUris, redirectProblem } from '../src/services/apps.js';

const EXAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'sign-in-with-the-portal', 'app.js');
let P, PORTAL, ISSUER, owner, ownerSecret, userSecret, adminSecret;

// The portal runs at http://localhost:<port> here (allowed outside production), so the example app can reach it.
before(async () => {
  P = await startPortal();
  PORTAL = P.base.replace('127.0.0.1', 'localhost');
  ISSUER = `${PORTAL}/oidc`;
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  ownerSecret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  const done = await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'localhost', portalHost: new URL(PORTAL).host },
    owner: { name: 'Alex Rivera', username: 'alex', email: 'alex@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: ownerSecret, totpCode: totpAt(ownerSecret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H);
  assert.equal(done.status, 200, done.text);
  userSecret = newTotpSecret(); adminSecret = newTotpSecret();
  P.ctx.users.insert({ username: 'sam', name: 'Sam Lee', email: 'sam@example.com', passwordHash: await hashPassword('another good password'), totpSecret: userSecret });
  P.ctx.users.insert({ username: 'chris', name: 'Chris Park', email: 'chris@example.com', role: 'admin', passwordHash: await hashPassword('admin password here'), totpSecret: adminSecret });
  owner = await signIn('alex', 'correct horse battery', ownerSecret, { elevate: true });
});
after(async () => { await P.stop(); });

async function signIn(username, password, secret, { elevate = false } = {}) {
  const c = client(P.base, { publicOrigin: PORTAL });
  assert.equal((await c.post('/api/auth/login', { username, password })).status, 200);
  assert.equal((await c.post('/api/auth/totp', { code: freshCode(P.ctx, username, secret) })).status, 200);
  if (elevate) assert.equal((await c.post('/api/auth/elevate', { code: freshCode(P.ctx, username, secret) })).status, 200);
  return c;
}
const b64u = (b) => Buffer.from(b).toString('base64url');
const pkce = () => { const verifier = b64u(crypto.randomBytes(32)); return { verifier, challenge: b64u(crypto.createHash('sha256').update(verifier).digest()) }; };
async function addApp(body) {
  const r = await owner.post('/api/admin/apps', body);
  assert.equal(r.status, 200, r.text);
  return r.json.app;
}
/** Runs the browser part: the portal sends a signed-in person back to the app with a code (or an error). */
async function authorize(c, params) {
  const r = await c.follow(`/oidc/auth?${new URLSearchParams({ response_type: 'code', scope: 'openid profile email groups', state: 'st', nonce: 'nn', ...params })}`,
    { stop: (u) => u.startsWith(params.redirect_uri) });
  return r.location && r.location.startsWith(params.redirect_uri) ? new URL(r.location) : r;
}
/** Answers the "Sign in to <app>?" page and follows the way back to the app. */
async function confirmAs(c, pageRes, choice, redirectUri) {
  const action = pageRes.text.match(/action="([^"]+)"/)[1].replace(/&amp;/g, '&');
  let r = await c.req('POST', action, { form: { choice } });
  for (let i = 0; i < 6 && r.status >= 300 && r.status < 400; i++) {
    const next = new URL(r.location, PORTAL).href;
    if (next.startsWith(redirectUri)) return new URL(next);
    r = await c.get(next);
  }
  return r;
}
const token = (form, headers = {}) => client(P.base).req('POST', '/oidc/token', { form, headers });
const basic = (id, secret) => ({ authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}` });
const claimsOf = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'));

test('redirect addresses: https, localhost while testing, and app links only for phone and desktop apps', () => {
  assert.equal(redirectProblem('https://wiki.example.com/callback'), null);
  assert.equal(redirectProblem('http://localhost:3000/cb'), null);
  assert.equal(redirectProblem('http://127.0.0.1/cb'), null);
  assert.match(redirectProblem('http://192.168.1.20:8123/cb'), /https/);
  assert.match(redirectProblem('com.example.app:/callback'), /Phone, desktop/);
  assert.equal(redirectProblem('com.example.app:/callback', { publicClient: true }), null);
  assert.match(redirectProblem('javascript:alert(1)', { publicClient: true }), /isn’t an address/);
  assert.match(redirectProblem('https://x.example.com/cb#frag'), /#/);
  assert.match(redirectProblem('https://*.example.com/cb'), /\*/);
  assert.match(redirectProblem('https://me:pw@x.example.com/cb'), /user name/);
  assert.match(redirectProblem('/callback'), /full address/);
  assert.deepEqual(checkRedirectUris('https://a.example.com/cb\r\n\n  https://a.example.com/cb \nhttps://b.example.com/cb').uris, ['https://a.example.com/cb', 'https://b.example.com/cb']);
  assert.match(checkRedirectUris('').error, /at least one/);
  assert.match(checkRedirectUris(Array.from({ length: 11 }, (_, i) => `https://a.example.com/${i}`)).error, /At most 10/);
});

test('any app with a secret: sign in, tokens, claims, and both ways of sending the secret', async () => {
  const app = await addApp({ name: 'Wiki', url: 'https://wiki.example.com/', sso: { redirectUris: 'https://wiki.example.com/oauth/callback' } });
  assert.ok(app.sso.clientId.startsWith('wiki-'));
  assert.ok(app.sso.clientSecret.length >= 32);
  assert.equal(app.sso.publicClient, false);
  const list = (await owner.get('/api/admin/apps')).json;
  assert.equal(list.discovery, `${ISSUER}/.well-known/openid-configuration`);
  assert.equal(list.apps.find((a) => a.id === 'wiki').sso.clientSecret, app.sso.clientSecret);

  const disc = await client(P.base).get('/oidc/.well-known/openid-configuration');
  assert.equal(disc.json.issuer, ISSUER);
  assert.ok(disc.json.token_endpoint_auth_methods_supported.includes('client_secret_basic'));
  assert.ok(disc.json.token_endpoint_auth_methods_supported.includes('client_secret_post'));
  assert.ok(disc.json.code_challenge_methods_supported.includes('S256'));

  const sam = await signIn('sam', 'another good password', userSecret);
  const redirect_uri = 'https://wiki.example.com/oauth/callback';
  // Basic auth, with PKCE
  const { verifier, challenge } = pkce();
  let back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256' });
  assert.equal(back.searchParams.get('state'), 'st');
  let t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri, code_verifier: verifier }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.equal(t.status, 200, t.text);
  const id = claimsOf(t.json.id_token);
  assert.equal(id.iss, ISSUER);
  assert.equal(id.aud, app.sso.clientId);
  assert.equal(id.nonce, 'nn');
  assert.equal(id.sub, 'sam');
  assert.equal(id.preferred_username, 'sam');
  assert.equal(id.name, 'Sam Lee');
  assert.equal(id.email, 'sam@example.com');
  assert.deepEqual(id.groups, ['users']);
  const info = await client(P.base).get('/oidc/me', { headers: { authorization: `Bearer ${t.json.access_token}` } });
  assert.equal(info.json.email, 'sam@example.com');
  // The secret in the body works too, and without PKCE (not every app sends it)
  back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri });
  t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri, client_id: app.sso.clientId, client_secret: app.sso.clientSecret });
  assert.equal(t.status, 200, t.text);
  // Staying signed in: offline_access with prompt=consent gives a refresh token, and no consent screen for a website
  back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, scope: 'openid profile offline_access', prompt: 'consent' });
  assert.ok(back.searchParams, `no page in between (${back.status})`);
  t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.ok(t.json.refresh_token, t.text);
  const refreshed = await token({ grant_type: 'refresh_token', refresh_token: t.json.refresh_token }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.equal(claimsOf(refreshed.json.id_token).sub, 'sam');
  // without prompt=consent the portal leaves offline_access out (as OpenID Connect says), so no refresh token
  back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, scope: 'openid offline_access' });
  t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.equal(t.json.refresh_token, undefined);
  // A wrong secret doesn't
  back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri });
  t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri }, basic(app.sso.clientId, 'not-the-secret'));
  assert.equal(t.status, 401);
  assert.equal(t.json.error, 'invalid_client');
  // An address that isn't registered is refused before anyone is sent anywhere
  const bad = await sam.get(`/oidc/auth?${new URLSearchParams({ client_id: app.sso.clientId, redirect_uri: 'https://evil.example.net/cb', response_type: 'code', scope: 'openid' })}`);
  assert.equal(bad.status, 400);
  assert.match(bad.text, /redirect_uri/);
  // Admins get groups that apps can map to their own admin role
  const chris = await signIn('chris', 'admin password here', adminSecret);
  back = await authorize(chris, { client_id: app.sso.clientId, redirect_uri });
  t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.deepEqual(claimsOf(t.json.id_token).groups, ['users', 'admins']);
});

test('phone, desktop and in-browser apps: no secret, PKCE required, app links allowed', async () => {
  const redirect_uri = 'org.example.notes:/oauth2redirect';
  const refused = await owner.post('/api/admin/apps', { name: 'Notes', url: 'https://notes.example.com/', sso: { redirectUris: [redirect_uri] } });
  assert.equal(refused.status, 400, 'a server app can’t use an app link');
  assert.match(refused.json.message, /Phone, desktop/);
  const app = await addApp({ name: 'Notes', url: 'https://notes.example.com/', sso: { publicClient: true, redirectUris: [redirect_uri, 'https://notes.example.com/cb'] } });
  assert.equal(app.sso.publicClient, true);
  assert.equal(app.sso.clientSecret, undefined);
  const sam = await signIn('sam', 'another good password', userSecret);
  // Without PKCE the portal says no, back to the app
  const noPkce = await authorize(sam, { client_id: app.sso.clientId, redirect_uri });
  assert.equal(noPkce.searchParams.get('error'), 'invalid_request');
  assert.match(noPkce.searchParams.get('error_description'), /PKCE|code_challenge/i);
  const { verifier, challenge } = pkce();
  // An app link could be claimed by any app on the phone, so the person confirms it was them.
  const ask = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256' });
  assert.equal(ask.status, 200);
  assert.match(ask.text, /Sign in to Notes\?/);
  assert.match(ask.text, /Sam Lee<\/b> \(sam\)/);
  assert.match(ask.headers.get('content-security-policy'), /form-action 'self' org\.example\.notes:/);
  const back = await confirmAs(sam, ask, 'continue', redirect_uri);
  const code = back.searchParams.get('code');
  assert.ok(code, String(back.href || back.location));
  const wrongVerifier = await token({ grant_type: 'authorization_code', code, redirect_uri, client_id: app.sso.clientId, code_verifier: pkce().verifier });
  assert.equal(wrongVerifier.status, 400, 'a stolen code is useless without the verifier');
  // Cancel: the app is told no
  const cancelled = await confirmAs(sam, await authorize(sam, { client_id: app.sso.clientId, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256' }), 'cancel', redirect_uri);
  assert.equal(cancelled.searchParams.get('error'), 'access_denied');
  // Every sign-in asks again
  const again = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256' });
  assert.equal(again.status, 200);
  const back2 = await confirmAs(sam, again, 'continue', redirect_uri);
  const t = await token({ grant_type: 'authorization_code', code: back2.searchParams.get('code'), redirect_uri, client_id: app.sso.clientId, code_verifier: verifier });
  assert.equal(t.status, 200, t.text);
  assert.equal(claimsOf(t.json.id_token).sub, 'sam');
});

test('editing an app’s sign-on takes effect at once: addresses, a new secret, turning it off', async () => {
  const app = await addApp({ name: 'Recipes', url: 'https://recipes.example.com/', sso: { redirectUris: ['https://recipes.example.com/old'] } });
  const sam = await signIn('sam', 'another good password', userSecret);
  const put = await owner.put('/api/admin/apps/recipes/sso', { redirectUris: 'https://recipes.example.com/new' });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.sso.clientId, app.sso.clientId, 'same client ID');
  assert.equal(put.json.sso.clientSecret, app.sso.clientSecret, 'same secret');
  const old = await sam.get(`/oidc/auth?${new URLSearchParams({ client_id: app.sso.clientId, redirect_uri: 'https://recipes.example.com/old', response_type: 'code', scope: 'openid' })}`);
  assert.equal(old.status, 400, 'the old address stops working');
  let back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri: 'https://recipes.example.com/new' });
  const code = back.searchParams.get('code');
  assert.ok(code);

  const ns = await owner.post('/api/admin/apps/recipes/sso/secret', {});
  assert.equal(ns.status, 200);
  assert.notEqual(ns.json.sso.clientSecret, app.sso.clientSecret);
  const withOld = await token({ grant_type: 'authorization_code', code, redirect_uri: 'https://recipes.example.com/new' }, basic(app.sso.clientId, app.sso.clientSecret));
  assert.equal(withOld.json.error, 'invalid_client', 'the old secret stops working');
  back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri: 'https://recipes.example.com/new' });
  const withNew = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: 'https://recipes.example.com/new' }, basic(app.sso.clientId, ns.json.sso.clientSecret));
  assert.equal(withNew.status, 200);

  // switching to a phone/desktop app drops the secret; switching back makes a new one
  const pub = await owner.put('/api/admin/apps/recipes/sso', { publicClient: true, redirectUris: ['https://recipes.example.com/new'] });
  assert.equal(pub.json.sso.clientSecret, undefined);
  const priv = await owner.put('/api/admin/apps/recipes/sso', { publicClient: false, redirectUris: ['https://recipes.example.com/new'] });
  assert.ok(priv.json.sso.clientSecret && priv.json.sso.clientSecret !== ns.json.sso.clientSecret);

  assert.equal((await owner.del('/api/admin/apps/recipes/sso')).status, 200);
  assert.equal((await owner.get('/api/admin/apps')).json.apps.find((a) => a.id === 'recipes').sso, null);
  const off = await sam.get(`/oidc/auth?${new URLSearchParams({ client_id: app.sso.clientId, redirect_uri: 'https://recipes.example.com/new', response_type: 'code', scope: 'openid' })}`);
  assert.equal(off.status, 400, 'turned off: the client is gone');
  const audit = P.ctx.audit.list(30).map((e) => e.event);
  for (const e of ['sso.updated', 'sso.secret_replaced', 'sso.disabled']) assert.ok(audit.includes(e), e);
});

test('who can sign in follows “Visible to”; apps can sign in without a launcher tile; removing an app ends its sign-on', async () => {
  const redirect_uri = 'https://grafana.example.com/login/generic_oauth';
  const app = await addApp({ name: 'Grafana', url: 'https://grafana.example.com/', adminOnly: true, onLauncher: false, sso: { redirectUris: [redirect_uri] } });
  const sam = await signIn('sam', 'another good password', userSecret);
  const denied = await authorize(sam, { client_id: app.sso.clientId, redirect_uri });
  assert.equal(denied.searchParams.get('error'), 'access_denied');
  assert.equal((await owner.patch('/api/admin/apps/grafana', { adminOnly: false })).status, 200);
  assert.ok((await authorize(sam, { client_id: app.sso.clientId, redirect_uri })).searchParams.get('code'));
  const tiles = (await sam.get('/api/me')).json.apps.map((a) => a.id);
  assert.ok(!tiles.includes('grafana'), 'no tile');
  assert.equal((await owner.patch('/api/admin/apps/grafana', { onLauncher: true })).status, 200);
  assert.ok((await sam.get('/api/me')).json.apps.some((a) => a.id === 'grafana'), 'tile back');

  const chris = await signIn('chris', 'admin password here', adminSecret, { elevate: true });
  assert.equal((await chris.post('/api/admin/apps', { name: 'Other', url: 'https://other.example.com/', sso: { redirectUris: ['https://other.example.com/cb'] } })).status, 403, 'only the owner sets up single sign-on');
  assert.equal((await chris.put('/api/admin/apps/grafana/sso', { redirectUris: [redirect_uri] })).status, 403);
  assert.equal((await chris.post('/api/admin/apps/grafana/sso/secret', {})).status, 403);
  assert.equal((await chris.del('/api/admin/apps/grafana')).status, 403, 'nor removes an app that uses it');
  assert.equal((await chris.get('/api/admin/apps')).json.apps.find((a) => a.id === 'grafana').sso.clientSecret, undefined, 'admins don’t see secrets');
  assert.equal((await chris.patch('/api/admin/apps/grafana', { adminOnly: true })).status, 200, 'admins can change who uses it');

  assert.equal((await owner.del('/api/admin/apps/grafana')).status, 200);
  const gone = await sam.get(`/oidc/auth?${new URLSearchParams({ client_id: app.sso.clientId, redirect_uri, response_type: 'code', scope: 'openid' })}`);
  assert.equal(gone.status, 400);
});

test('losing access ends an app’s sign-in too, even one that renews itself', async () => {
  const redirect_uri = 'https://tv.example.com/cb';
  const app = await addApp({ name: 'TV', url: 'https://tv.example.com/', sso: { redirectUris: [redirect_uri] } });
  const sam = await signIn('sam', 'another good password', userSecret);
  const auth = basic(app.sso.clientId, app.sso.clientSecret);
  const fresh = async () => {
    const back = await authorize(sam, { client_id: app.sso.clientId, redirect_uri, scope: 'openid offline_access', prompt: 'consent' });
    const t = await token({ grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri }, auth);
    assert.ok(t.json.refresh_token, t.text);
    return t.json;
  };
  const refresh = (t) => token({ grant_type: 'refresh_token', refresh_token: t.refresh_token }, auth);
  const userinfo = (t) => client(P.base).get('/oidc/me', { headers: { authorization: `Bearer ${t.access_token}` } });

  // the app is made administrators-only: Sam's tokens stop working
  let t = await fresh();
  assert.equal((await owner.patch('/api/admin/apps/tv', { adminOnly: true })).status, 200);
  assert.equal((await refresh(t)).json.error, 'invalid_grant');
  assert.equal((await userinfo(t)).status, 401);
  assert.equal((await owner.patch('/api/admin/apps/tv', { adminOnly: false })).status, 200);

  // an admin ends Sam's sessions: apps have to send Sam through the portal again
  t = await fresh();
  assert.equal((await refresh(t)).status, 200);
  const samId = P.ctx.users.byUsername('sam').id;
  assert.equal((await owner.post(`/api/admin/users/${samId}/end-sessions`, {})).status, 200);
  assert.equal((await refresh(t)).json.error, 'invalid_grant');
  assert.equal((await userinfo(t)).status, 401);
  assert.equal((await sam.get('/api/me')).status, 401, 'signed out of the portal too');
});

// ---- the example app, for real ----
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function runExample(env) {
  const child = spawn(process.execPath, [EXAMPLE], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { out += d; if (out.includes('Example app on')) resolve(); });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => reject(new Error(`example exited (${code}): ${out}`)));
  });
  return child;
}
/** A browser: the portal's cookies in the signed-in test client, the example app's in a jar of its own. */
async function browse(appBase, portalSession) {
  const appJar = new Map();
  const portalPort = new URL(P.base).port;
  const get = async (url) => {
    const u = new URL(url);
    if (u.port === portalPort) return { ...(await portalSession.req('GET', u.pathname + u.search)), base: PORTAL };
    const res = await fetch(url, { redirect: 'manual', headers: { cookie: [...appJar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const sc of res.headers.getSetCookie()) { const [pair] = sc.split(';'); const i = pair.indexOf('='); const v = pair.slice(i + 1); if (v) appJar.set(pair.slice(0, i), v); else appJar.delete(pair.slice(0, i)); }
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), base: appBase };
  };
  const run = async (r) => {
    for (let i = 0; i < 12 && r.status >= 300 && r.status < 400; i++) r = await get(new URL(r.location, r.base).href);
    return r;
  };
  let r = await run(await get(`${appBase}/login`));
  // An app on this computer (it comes back to 127.0.0.1) without a secret: the portal asks "Sign in to …?" first.
  if (r.base === PORTAL && /Sign in to .*\?/.test(r.text)) {
    const action = r.text.match(/action="([^"]+)"/)[1].replace(/&amp;/g, '&');
    r = await run({ ...(await portalSession.req('POST', action, { form: { choice: 'continue' } })), base: PORTAL });
  }
  return { page: r, get };
}

for (const kind of ['server app with a secret', 'app without a secret (PKCE only)']) {
  test(`the example app signs people in: ${kind}`, async () => {
    const port = await freePort();
    const appBase = `http://127.0.0.1:${port}`;
    const publicClient = kind.startsWith('app without');
    const name = `Example ${port}`;
    const app = await addApp({ name, url: `${appBase}/`, onLauncher: false, sso: { publicClient, redirectUris: [`${appBase}/callback`] } });
    const child = await runExample({ PORTAL_ISSUER: ISSUER, CLIENT_ID: app.sso.clientId, CLIENT_SECRET: app.sso.clientSecret || '', APP_URL: appBase, PORT: String(port) });
    try {
      const chris = await signIn('chris', 'admin password here', adminSecret);
      const { page, get } = await browse(appBase, chris);
      assert.equal(page.status, 200, page.text);
      assert.match(page.text, /Signed in as <b>Chris Park<\/b> \(chris, chris@example\.com\)/);
      assert.match(page.text, /Groups: users, admins/);
      // signing out of the example ends its sign-on session at the portal, not the portal sign-in
      const out = await get(`${appBase}/logout`);
      assert.equal(out.status, 302);
      assert.ok(out.location.startsWith(`${ISSUER}/session/end`), out.location);
      const ask = await get(out.location);
      assert.equal(ask.status, 200);
      assert.match(ask.text, new RegExp(`Sign out of ${name}\\?`));
      assert.doesNotMatch(ask.text, /googleapis|<link|<script/, 'nothing loaded from elsewhere');
      assert.match(ask.headers.get('content-security-policy'), new RegExp(`form-action 'self' ${appBase.replace(/\./g, '\\.')};`));
      const xsrf = ask.text.match(/name="xsrf" value="([^"]+)"/)[1];
      const action = new URL(ask.text.match(/action="([^"]+)"/)[1]);
      const done = await chris.req('POST', action.pathname, { form: { xsrf } });
      assert.equal(done.status, 303);
      assert.equal(done.location, `${appBase}/`, 'back to the app');
      assert.match((await get(done.location)).text, /Sign in with the portal/);
      assert.equal((await chris.get('/api/me')).status, 200, 'still signed in to the portal');
    } finally { child.kill(); }
  });
}
