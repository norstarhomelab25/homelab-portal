// Passkeys: adding one, signing in with it instead of a password and codes, using it for the admin
// console, and every way a passkey sign-in has to be refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { softKey } from './softkey.js';
import { totpAt, currentStep, newTotpSecret } from '../src/security/totp.js';
import { hashPassword } from '../src/security/passwords.js';

const ICLOUD = 'fbfc3007-154e-4ecc-8c0b-6e020557d7bd';
let P, secret, sam, samSecret;

before(async () => {
  P = await startPortal();
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  secret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  assert.equal((await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex', username: 'alex', email: 'a@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: secret, totpCode: totpAt(secret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H)).status, 200);
  samSecret = newTotpSecret();
  sam = P.ctx.users.insert({ username: 'sam', name: 'Sam', email: 's@example.com', passwordHash: await hashPassword('another good password'), totpSecret: samSecret });
});
after(async () => { await P.stop(); });

const alex = () => P.ctx.users.byUsername('alex');
async function signIn(username = 'alex', password = 'correct horse battery', s = secret) {
  const c = client(P.base);
  assert.equal((await c.post('/api/auth/login', { username, password })).status, 200);
  const r = await c.post('/api/auth/totp', { code: freshCode(P.ctx, username, s) });
  assert.equal(r.status, 200, r.text);
  return { c, r };
}
async function addPasskey(c, key, extra = {}) {
  const o = await c.post('/api/me/passkeys/options', {});
  assert.equal(o.status, 200, o.text);
  return c.post('/api/me/passkeys', { response: key.create(o.json), ...extra });
}
async function passkeySignIn(key, opts) {
  const c = client(P.base);
  const o = await c.post('/api/auth/passkey/options', {});
  assert.equal(o.status, 200, o.text);
  const r = await c.post('/api/auth/passkey', { response: key.get(o.json, opts) });
  return { c, r, options: o.json };
}

test('adding a passkey right after signing in, then signing in with it alone', async () => {
  const { c, r: first } = await signIn();
  assert.equal(first.json.passkeys, 0, 'the page is told there’s no passkey yet, so it can offer one');
  const key = softKey({ aaguid: ICLOUD });
  const o = await c.post('/api/me/passkeys/options', {});
  assert.equal(o.status, 200);
  assert.equal(o.json.rp.id, 'portal.example.com');
  assert.equal(o.json.authenticatorSelection.residentKey, 'required');
  assert.equal(o.json.authenticatorSelection.userVerification, 'required');
  assert.equal(o.json.attestation, 'none');
  assert.ok(!JSON.stringify(o.json.user).includes(String(alex().id)) || o.json.user.id.length > 20, 'the user handle is opaque');
  const add = await c.post('/api/me/passkeys', { response: key.create(o.json) });
  assert.equal(add.status, 200, add.text);
  assert.equal(add.json.added.name, 'iCloud Keychain');
  assert.equal(add.json.added.synced, true);
  assert.equal(add.json.passkeys.length, 1);
  assert.equal((await c.get('/api/me')).json.passkeys.length, 1);

  const { c: c2, r, options } = await passkeySignIn(key);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(options.allowCredentials ?? [], [], 'any passkey: no username needed');
  assert.equal(options.userVerification, 'required');
  const me = await c2.get('/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.username, 'alex');
  assert.equal(me.json.session.method, 'passkey');
  assert.ok(P.ctx.audit.list(20).some((e) => e.event === 'login.success' && e.details.method === 'passkey'));
  assert.ok(P.ctx.audit.list(20).some((e) => e.event === 'passkey.added' && e.actor === 'alex'));
  assert.ok(P.ctx.db.get('SELECT last_used_at FROM passkeys').last_used_at > 0);
  // The gateway lets the passkey session into the apps like any other.
  const gw = await c2.get('/api/gateway/verify', { headers: { 'x-forwarded-host': 'cloud.example.com', 'x-forwarded-uri': '/' } });
  assert.notEqual(gw.status, 401);
});

test('a passkey sign-in can’t be replayed, faked or used from another site', async () => {
  const key = softKey();
  const { c } = await signIn();
  assert.equal((await addPasskey(c, key)).status, 200);

  // The same answer twice: the challenge works once.
  const c1 = client(P.base);
  const o = (await c1.post('/api/auth/passkey/options', {})).json;
  const answer = key.get(o);
  assert.equal((await c1.post('/api/auth/passkey', { response: answer })).status, 200);
  const again = await c1.post('/api/auth/passkey', { response: answer });
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'passkey_expired');

  // A look-alike site: the browser reports its real address, and the portal refuses it.
  const phish = await passkeySignIn(key, { origin: 'https://portal.example.com.evil.test' });
  assert.equal(phish.r.status, 400);
  assert.equal(phish.r.json.error, 'passkey_failed');
  const otherRp = await passkeySignIn(key, { rp: 'evil.test' });
  assert.equal(otherRp.r.json.error, 'passkey_failed');

  // Unlocked without Face ID / fingerprint / PIN: not enough on its own.
  const noUv = await passkeySignIn(key, { userVerified: false });
  assert.equal(noUv.r.json.error, 'passkey_failed');

  // Someone else's key that claims to be this passkey: the signature doesn't match.
  const forged = await passkeySignIn(softKey(), {});
  assert.equal(forged.r.json.error, 'passkey_unknown');
  const c3 = client(P.base);
  const o3 = (await c3.post('/api/auth/passkey/options', {})).json;
  const fake = softKey().get(o3);
  fake.id = key.id; fake.rawId = key.id;
  const r3 = await c3.post('/api/auth/passkey', { response: fake });
  assert.equal(r3.json.error, 'passkey_failed');

  // No options asked for first (no challenge cookie).
  const r4 = await client(P.base).post('/api/auth/passkey', { response: key.get({ challenge: 'made-up' }) });
  assert.equal(r4.json.error, 'passkey_expired');
  const r5 = await client(P.base).post('/api/auth/passkey', {});
  assert.equal(r5.status, 400);

  // None of this counts towards locking the account.
  assert.equal(alex().failed_attempts, 0);
  assert.equal(alex().status, 'active');
});

test('a passkey that was removed is refused, and the page is told which one so the browser can forget it', async () => {
  const key = softKey();
  const { c } = await signIn();
  const id = (await addPasskey(c, key)).json.added.id;
  const del = await c.del(`/api/me/passkeys/${id}`);
  assert.equal(del.status, 200);
  assert.ok(del.json.userHandle && del.json.rpId === 'portal.example.com', 'enough for the browser to tidy up its list');
  const { r } = await passkeySignIn(key);
  assert.equal(r.json.error, 'passkey_unknown');
  assert.equal(r.json.credentialId, key.id);
  assert.equal(r.json.rpId, 'portal.example.com');
  assert.match(r.json.message, /password and code/);
  assert.ok(P.ctx.audit.list(20).some((e) => e.event === 'passkey.removed'));
});

test('adding a passkey needs a recent sign-in or a fresh code', async () => {
  const { c } = await signIn();
  P.ctx.db.run('UPDATE sessions SET created_at = ? WHERE user_id = ?', Date.now() - 11 * 60e3, alex().id);
  const r = await c.post('/api/me/passkeys/options', {});
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'verify_required');
  assert.equal((await c.get('/api/me/passkeys')).json.fresh, false);
  const v = await c.post('/api/auth/verify', { code: freshCode(P.ctx, 'alex', secret), clientTime: Date.now() });
  assert.equal(v.status, 200, v.text);
  assert.equal((await c.get('/api/me/passkeys')).json.fresh, true);
  assert.equal((await addPasskey(c, softKey())).status, 200);

  // Wrong codes still count, the same as anywhere else.
  P.ctx.db.run('UPDATE sessions SET created_at = ?, elevated_until = 0 WHERE user_id = ?', Date.now() - 11 * 60e3, alex().id);
  const bad = await c.post('/api/auth/verify', { code: '000000', clientTime: Date.now() });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.attemptsLeft, 2);
  P.ctx.users.clearFailures(alex().id);
});

test('the same passkey can’t be added twice, and a passkey made for another account can’t be added here', async () => {
  const key = softKey();
  const { c } = await signIn();
  assert.equal((await addPasskey(c, key)).status, 200);
  const o = (await c.post('/api/me/passkeys/options', {})).json;
  assert.ok(o.excludeCredentials.some((x) => x.id === key.id), 'the browser is told it’s already there');
  assert.throws(() => key.create(o), /already registered/);

  // A registration answer made for someone else's challenge.
  const { c: samC } = await signIn('sam', 'another good password', samSecret);
  const samOptions = (await samC.post('/api/me/passkeys/options', {})).json;
  const answer = softKey().create(samOptions);
  const r = await c.post('/api/me/passkeys', { response: answer });
  assert.equal(r.status, 400);
  assert.equal((await samC.post('/api/me/passkeys', { response: answer })).status, 200, 'Sam’s own challenge is untouched');
});

test('renaming and listing passkeys; nobody else’s can be touched', async () => {
  const { c } = await signIn();
  const id = (await addPasskey(c, softKey())).json.added.id;
  const ren = await c.patch(`/api/me/passkeys/${id}`, { name: '  Work laptop\u0007 ' });
  assert.equal(ren.status, 200);
  assert.equal(ren.json.passkeys.find((p) => p.id === id).name, 'Work laptop');
  assert.equal((await c.patch(`/api/me/passkeys/${id}`, { name: '' })).status, 400);

  const { c: samC } = await signIn('sam', 'another good password', samSecret);
  assert.equal((await samC.patch(`/api/me/passkeys/${id}`, { name: 'mine now' })).status, 404);
  assert.equal((await samC.del(`/api/me/passkeys/${id}`)).status, 404);
  assert.equal(P.ctx.passkeys.get(alex().id, id).name, 'Work laptop');
  const list = (await samC.get('/api/me/passkeys')).json;
  assert.ok(!list.passkeys.some((p) => p.id === id));
});

test('the admin console accepts a passkey instead of the code', async () => {
  const key = softKey();
  const { c } = await signIn();
  assert.equal((await addPasskey(c, key)).status, 200);
  P.ctx.db.run('UPDATE sessions SET elevated_until = 0 WHERE user_id = ?', alex().id);
  assert.equal((await c.get('/api/admin/users')).json.error, 'elevation_required');
  const st = await c.get('/api/admin/status');
  assert.ok(st.json.passkeys >= 1, 'the gate knows to offer the passkey');

  const o = await c.post('/api/auth/verify/options', {});
  assert.equal(o.status, 200);
  assert.ok(o.json.allowCredentials.some((x) => x.id === key.id), 'only this account’s passkeys');
  const r = await c.post('/api/auth/elevate', { passkey: key.get(o.json) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.method, 'passkey');
  assert.equal((await c.get('/api/admin/users')).status, 200);
  assert.ok(P.ctx.audit.list(10).some((e) => e.event === 'admin.elevated' && e.details.method === 'passkey'));

  // Sam's passkey can't confirm it's Alex.
  const { c: samC } = await signIn('sam', 'another good password', samSecret);
  const samKey = softKey();
  assert.equal((await addPasskey(samC, samKey)).status, 200);
  P.ctx.db.run('UPDATE sessions SET elevated_until = 0 WHERE user_id = ?', alex().id);
  const o2 = (await c.post('/api/auth/verify/options', {})).json;
  const wrong = await c.post('/api/auth/elevate', { passkey: samKey.get(o2) });
  assert.equal(wrong.json.error, 'passkey_wrong_account');
  assert.equal((await c.get('/api/admin/users')).json.error, 'elevation_required');

  // And Sam, who isn't an admin, can confirm it's him (to add a passkey), but that doesn't open the admin console.
  const o3 = (await samC.post('/api/auth/verify/options', {})).json;
  assert.equal((await samC.post('/api/auth/verify', { passkey: samKey.get(o3) })).status, 200);
  assert.equal((await samC.get('/api/admin/users')).status, 403);
  assert.equal((await samC.post('/api/auth/elevate', { code: '123456' })).status, 403);
});

test('a locked or unconfirmed account stays shut, passkey or not', async () => {
  const key = softKey();
  const { c } = await signIn();
  assert.equal((await addPasskey(c, key)).status, 200);
  P.ctx.users.update(alex().id, { status: 'locked' });
  const locked = await passkeySignIn(key);
  assert.equal(locked.r.status, 423);
  assert.equal(locked.r.json.error, 'locked');
  P.ctx.users.unlock(alex().id);
  P.ctx.users.update(alex().id, { status: 'unconfirmed' });
  assert.equal((await passkeySignIn(key)).r.json.error, 'unconfirmed');
  P.ctx.users.update(alex().id, { status: 'active' });
  // A user handle that doesn't belong to the account is refused.
  const odd = await passkeySignIn(key, { handle: Buffer.from('someone else').toString('base64url') });
  assert.equal(odd.r.json.error, 'passkey_failed');
  assert.equal((await passkeySignIn(key)).r.status, 200);
});

test('an admin can take every passkey off an account; deleting the account removes them too', async () => {
  const key = softKey();
  const { c: samC } = await signIn('sam', 'another good password', samSecret);
  assert.equal((await addPasskey(samC, key)).status, 200);
  const { c } = await signIn();
  assert.equal((await c.post('/api/auth/elevate', { code: freshCode(P.ctx, 'alex', secret) })).status, 200);
  const users = (await c.get('/api/admin/users')).json.users;
  assert.ok(users.find((u) => u.username === 'sam').passkeys >= 1);
  const r = await c.post(`/api/admin/users/${sam.id}/remove-passkeys`, {});
  assert.equal(r.status, 200);
  assert.ok(r.json.removed >= 1);
  assert.equal(P.ctx.passkeys.count(sam.id), 0);
  assert.equal((await passkeySignIn(key)).r.json.error, 'passkey_unknown');
  assert.ok(P.ctx.audit.list(10).some((e) => e.event === 'passkeys.removed' && e.details.username === 'sam'));

  const temp = P.ctx.users.insert({ username: 'temp', name: 'Temp', email: 't@example.com', passwordHash: await hashPassword('temporary words here'), totpSecret: samSecret });
  P.ctx.db.run("INSERT INTO passkeys (user_id, credential_id, public_key, name, created_at) VALUES (?, 'x', x'00', 'k', 0)", temp.id);
  assert.equal((await c.del(`/api/admin/users/${temp.id}`)).status, 200);
  assert.equal(P.ctx.db.get("SELECT COUNT(*) n FROM passkeys WHERE credential_id = 'x'").n, 0);
});
