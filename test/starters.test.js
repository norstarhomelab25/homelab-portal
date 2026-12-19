// Accounts an admin starts with a username and a temporary password, which the person finishes themselves.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep } from '../src/security/totp.js';
import { temporaryPassword } from '../src/services/starters.js';

const PUBLIC = 'https://portal.example.com';
let P, admin, ownerSecret;

before(async () => {
  P = await startPortal();
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  ownerSecret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  const done = await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex Rivera', username: 'alex', email: 'alex@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: ownerSecret, totpCode: totpAt(ownerSecret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H);
  assert.equal(done.status, 200);
  admin = client(P.base, { publicOrigin: PUBLIC });
  await admin.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' });
  assert.equal((await admin.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', ownerSecret) })).status, 200);
  assert.equal((await admin.post('/api/auth/elevate', { code: freshCode(P.ctx, 'alex', ownerSecret) })).status, 200);
});
after(async () => { await P.stop(); });

const login = (c, username, password) => c.post('/api/auth/login', { username, password });
const details = (over = {}) => ({ name: 'Sam Park', email: `sam${Math.random().toString(36).slice(2, 7)}@example.com`, phone: '5555550111', username: 'ignored-name', password: 'sams own long password', newsletter: false, ...over });

async function finish(c) {
  const t = (await c.post('/api/signup/totp/begin', {})).json;
  const r = await c.post('/api/signup/totp/verify', { code: totpAt(t.secret, currentStep()) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return t.secret;
}

test('temporary passwords are long and readable', () => {
  const p = temporaryPassword();
  assert.match(p, /^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
  assert.notEqual(p, temporaryPassword());
});

test('an admin starts an account; the person finishes it with their own details, password and authenticator', async () => {
  const made = await admin.post('/api/admin/starters', { username: 'Sam.Park', role: 'admin' });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal(made.json.starter.username, 'sam.park');
  assert.equal(made.json.starter.role, 'admin', 'the owner can start an administrator account');
  assert.equal(made.json.signInUrl, 'https://portal.example.com', 'for the printed slip');
  assert.equal(made.json.confirmEmail, false, 'no email step without an email provider');
  const temp = made.json.password;
  let list = (await admin.get('/api/admin/users')).json;
  assert.equal(list.starters.length, 1);
  assert.equal(list.starters[0].started, false);
  assert.equal(list.starters[0].password, undefined, 'the temporary password is never listed');
  assert.equal(P.ctx.users.byUsername('sam.park'), undefined, 'no real account until they finish');

  const sam = client(P.base, { publicOrigin: PUBLIC });
  const r = await login(sam, 'sam.park', temp);
  assert.equal(r.status, 200);
  assert.equal(r.json.next, 'finish-account');
  assert.equal((await sam.get('/api/me')).status, 401, 'a temporary password signs in to nothing');
  const st = (await sam.get('/api/signup/status')).json;
  assert.deepEqual(st.starter, { username: 'sam.park' });
  assert.equal(st.approved, true, 'no approval needed: an admin made it');
  assert.equal((await admin.get('/api/admin/users')).json.starters[0].started, true);

  const same = await sam.post('/api/signup/details', details({ password: temp }));
  assert.equal(same.status, 400);
  assert.equal(same.json.field, 'password');
  assert.match(same.json.message, /not the temporary one/);
  const ok = await sam.post('/api/signup/details', details());
  assert.equal(ok.status, 200);
  assert.equal(ok.json.approved, true);
  const secret = await finish(sam);

  const u = P.ctx.users.byUsername('sam.park');
  assert.ok(u, 'the real account exists now');
  assert.equal(u.name, 'Sam Park');
  assert.equal(u.role, 'admin');
  assert.equal(u.status, 'active');
  assert.equal(P.ctx.users.byUsername('ignored-name'), undefined, 'the username the admin chose can’t be changed');
  list = (await admin.get('/api/admin/users')).json;
  assert.equal(list.starters.length, 0, 'the temporary password is gone');
  assert.ok((await admin.get('/api/admin/audit')).json.entries.some((e) => e.event === 'account.created' && e.details.startedBy === 'alex'));

  const again = await login(client(P.base), 'sam.park', temp);
  assert.equal(again.status, 401, 'the temporary password stops working');
  const c = client(P.base, { publicOrigin: PUBLIC });
  assert.equal((await login(c, 'sam.park', 'sams own long password')).json.next, 'totp');
  assert.equal((await c.post('/api/auth/totp', { code: freshCode(P.ctx, 'sam.park', secret) })).status, 200);
});

test('wrong temporary passwords lock the new account until an admin makes another', async () => {
  const temp = (await admin.post('/api/admin/starters', { username: 'jordan' })).json.password;
  const c = client(P.base);
  assert.equal((await login(c, 'jordan', 'not the password at all')).json.attemptsLeft, 2);
  await login(c, 'jordan', 'still not it here');
  const locked = await login(c, 'jordan', 'wrong a third time');
  assert.equal(locked.status, 423);
  assert.match(locked.json.message, /new temporary password/);
  assert.equal((await login(c, 'jordan', temp)).status, 423, 'even the right one, once locked');
  const s = (await admin.get('/api/admin/users')).json.starters.find((x) => x.username === 'jordan');
  assert.equal(s.locked, true);
  assert.equal((await admin.del(`/api/admin/starters/${s.id}`)).status, 200);
  const temp2 = (await admin.post('/api/admin/starters', { username: 'jordan' })).json.password;
  assert.equal((await login(c, 'jordan', temp2)).json.next, 'finish-account');
});

test('cancelling a new account stops a setup in progress', async () => {
  const made = (await admin.post('/api/admin/starters', { username: 'kim' })).json;
  const kim = client(P.base);
  assert.equal((await login(kim, 'kim', made.password)).json.next, 'finish-account');
  await admin.del(`/api/admin/starters/${made.starter.id}`);
  const r = await kim.post('/api/signup/details', details());
  assert.equal(r.status, 404);
  assert.equal((await login(client(P.base), 'kim', made.password)).status, 401);
});

test('an expired temporary password doesn’t work, and gives the username back', async () => {
  const made = (await admin.post('/api/admin/starters', { username: 'lee', days: 3 })).json;
  const lee = client(P.base);
  assert.equal((await login(lee, 'lee', made.password)).json.next, 'finish-account');
  P.ctx.db.run('UPDATE starters SET expires_at = ? WHERE id = ?', Date.now() - 1000, made.starter.id);
  assert.equal((await lee.get('/api/signup/status')).status, 410);
  assert.equal((await login(client(P.base), 'lee', made.password)).status, 401);
  assert.equal((await admin.post('/api/admin/starters', { username: 'lee' })).status, 200, 'the name can be used again');
});

test('usernames are checked, and a started account’s username is reserved', async () => {
  assert.equal((await admin.post('/api/admin/starters', { username: 'x' })).status, 400);
  assert.equal((await admin.post('/api/admin/starters', { username: 'alex' })).status, 409, 'an existing user');
  assert.equal((await admin.post('/api/admin/starters', { username: 'lee' })).status, 409, 'another new account');
  assert.equal((await admin.post('/api/admin/starters', { username: 'pat', password: 'short' })).status, 400, 'a chosen temporary password still has to be 12+ characters');
  const own = await admin.post('/api/admin/starters', { username: 'pat', password: 'a long chosen temp pw' });
  assert.equal(own.json.password, 'a long chosen temp pw');

  // someone with a sign-up code can't take "pat"
  const { code } = (await admin.post('/api/admin/invites', {})).json;
  const v = client(P.base);
  await v.post('/api/signup/start', { code });
  const r = await v.post('/api/signup/details', details({ username: 'pat' }));
  assert.equal(r.status, 400);
  assert.equal(r.json.field, 'username');
});

test('only the owner can start an administrator account', async () => {
  // make sam.park (an admin from the first test) start one
  const sam = client(P.base, { publicOrigin: PUBLIC });
  const secret = P.ctx.users.totpSecret(P.ctx.users.byUsername('sam.park'));
  await login(sam, 'sam.park', 'sams own long password');
  await sam.post('/api/auth/totp', { code: freshCode(P.ctx, 'sam.park', secret) });
  await sam.post('/api/auth/elevate', { code: freshCode(P.ctx, 'sam.park', secret) });
  assert.equal((await sam.post('/api/admin/starters', { username: 'boss', role: 'admin' })).status, 403);
  const plain = await sam.post('/api/admin/starters', { username: 'regular' });
  assert.equal(plain.status, 200);
  assert.equal(plain.json.starter.role, 'user');
});
