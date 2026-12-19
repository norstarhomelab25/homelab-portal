// Sign-up codes: the admin chooses how long each one lasts (long enough to post it), and a sign-up started with
// one is kept on that device long enough to wait for approval.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep } from '../src/security/totp.js';

let P, admin;
const DAY = 86400e3;

before(async () => {
  P = await startPortal();
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  const secret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  assert.equal((await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex', username: 'alex', email: 'a@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: secret, totpCode: totpAt(secret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H)).status, 200);
  admin = client(P.base, { publicOrigin: 'https://portal.example.com' });
  await admin.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' });
  await admin.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', secret) });
  assert.equal((await admin.post('/api/auth/elevate', { code: freshCode(P.ctx, 'alex', secret) })).status, 200);
});
after(async () => { await P.stop(); });

const make = async (body) => (await admin.post('/api/admin/invites', body)).json;
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 5000, `${what}: off by ${actual - expected} ms`);

test('a code lasts the default unless the admin chooses, from 5 minutes to 30 days', async () => {
  near((await make({})).expiresAt, Date.now() + 10 * 60e3, 'default');
  near((await make({ minutes: 10080 })).expiresAt, Date.now() + 7 * DAY, 'a week');
  near((await make({ minutes: 43200 })).expiresAt, Date.now() + 30 * DAY, '30 days');
  near((await make({ minutes: 999999 })).expiresAt, Date.now() + 30 * DAY, 'capped at 30 days');
  near((await make({ minutes: 1 })).expiresAt, Date.now() + 5 * 60e3, 'at least 5 minutes');
  near((await make({ minutes: 'soon' })).expiresAt, Date.now() + 10 * 60e3, 'nonsense means the default');
  const audit = (await admin.get('/api/admin/audit')).json.entries.find((e) => e.event === 'invite.created');
  assert.ok(Number.isFinite(audit.details.minutes), 'the audit log says how long it was made for');
});

test('the codes list has what the admin console needs to offer lengths and print a code', async () => {
  const r = (await admin.get('/api/admin/invites')).json;
  assert.equal(r.defaultMinutes, 10);
  assert.equal(r.maxMinutes, 43200);
  assert.equal(r.signUpUrl, 'https://portal.example.com/signup');
  assert.equal(r.confirmEmail, false);
  const made = await make({ minutes: 1440 });
  assert.equal(made.signUpUrl, 'https://portal.example.com/signup');
  assert.ok(r.invites.length >= 6);
});

test('a long-lasting code still works only once, and stops at its expiry', async () => {
  const { code } = await make({ minutes: 43200 });
  const a = client(P.base);
  const started = await a.post('/api/signup/start', { code });
  assert.equal(started.status, 200);
  const cookie = started.headers.getSetCookie().find((c) => c.startsWith('hp_signup='));
  assert.ok(cookie, 'sets the sign-up cookie');
  assert.match(cookie, /Max-Age=1209600/, 'kept for 14 days, to wait for approval');
  assert.equal((await client(P.base).post('/api/signup/start', { code })).status, 400, 'nobody else can use it');

  const st = (await a.get('/api/signup/status')).json;
  assert.deepEqual({ approved: st.approved, denied: st.denied, hasDetails: st.hasDetails }, { approved: false, denied: false, hasDetails: false }, 'the page can pick up where it left off');

  const late = await make({ minutes: 43200 });
  P.ctx.db.run('UPDATE invites SET expires_at = ? WHERE code = ?', Date.now() - 1000, late.code);
  assert.equal((await client(P.base).post('/api/signup/start', { code: late.code })).status, 400);
});
