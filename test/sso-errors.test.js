// "redirect_uri did not match": the error page says what the app sent, what's registered, and the likely fix.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep } from '../src/security/totp.js';

const PUBLIC = 'https://portal.example.com';
const warnings = [];
let P, admin, jellyfin, photos;

before(async () => {
  P = await startPortal();
  P.ctx.log = { ...P.ctx.log, warn: (m) => warnings.push(String(m)) };
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  const secret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  const done = await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex', username: 'alex', email: 'a@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: secret, totpCode: totpAt(secret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: { immich: { enabled: true }, jellyfin: { enabled: true } },
  }, H);
  assert.equal(done.status, 200);
  admin = client(P.base, { publicOrigin: PUBLIC });
  await admin.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' });
  assert.equal((await admin.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', secret) })).status, 200);
  jellyfin = P.ctx.apps.byId('jellyfin');
  photos = P.ctx.apps.byId('immich');
});
after(async () => { await P.stop(); });

const authorize = (c, clientId, redirectUri) => c.get(`/oidc/auth?${new URLSearchParams({
  client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid', state: 's', nonce: 'n',
})}`);

test('an http:// address from an app behind Caddy points at Scheme Override', async () => {
  const r = await authorize(admin, jellyfin.oidc_client_id, 'http://jellyfin.example.com/sso/OID/redirect/portal');
  assert.equal(r.status, 400);
  assert.match(r.text, /redirect_uri did not match/);
  assert.match(r.text, /http:\/\/jellyfin\.example\.com\/sso\/OID\/redirect\/portal/);
  assert.match(r.text, /https:\/\/jellyfin\.example\.com\/sso\/OID\/r\/portal/, 'shows the registered addresses');
  assert.match(r.text, /Scheme Override → https/);
  assert.doesNotMatch(r.text, /client ID, but the address belongs/);
  assert.ok(warnings.some((w) => w.includes('redirect_uri mismatch for Jellyfin') && w.includes('http://jellyfin.example.com')), 'logged');
});

test("another app's client ID is named as the problem", async () => {
  const r = await authorize(admin, photos.oidc_client_id, 'http://jellyfin.example.com/sso/OID/redirect/portal');
  assert.equal(r.status, 400);
  assert.match(r.text, /<b>Photos<\/b>/);
  assert.match(r.text, /This is Photos’s client ID, but the address belongs to Jellyfin/);
  assert.match(r.text, /Scheme Override → https/, 'and the http part too');
});

test('a renamed Jellyfin provider is spotted', async () => {
  const r = await authorize(admin, jellyfin.oidc_client_id, 'https://jellyfin.example.com/sso/OID/redirect/Portal');
  assert.match(r.text, /provider name must be exactly <code>portal<\/code>/);
  assert.doesNotMatch(r.text, /Scheme Override/);
});

test('an unknown client ID says so', async () => {
  const r = await authorize(admin, 'jellyfin-nope', 'https://jellyfin.example.com/sso/OID/redirect/portal');
  assert.equal(r.status, 400);
  assert.match(r.text, /Sign-in error/);
});

test('visitors who are not signed in as an admin get no details, and nothing is echoed unescaped', async () => {
  const anon = client(P.base, { publicOrigin: PUBLIC });
  const r = await authorize(anon, jellyfin.oidc_client_id, 'https://jellyfin.example.com/<script>alert(1)</script>');
  assert.equal(r.status, 400);
  assert.match(r.text, /redirect_uri did not match/);
  assert.match(r.text, /owner can see the details in the portal’s log/);
  assert.doesNotMatch(r.text, /sso\/OID\/r\/portal/);
  assert.doesNotMatch(r.text, /<script>/);
  const r2 = await authorize(admin, jellyfin.oidc_client_id, 'https://jellyfin.example.com/<script>alert(1)</script>');
  assert.doesNotMatch(r2.text, /<script>/);
  assert.match(r2.text, /&lt;script&gt;/);
});
