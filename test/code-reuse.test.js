// An authenticator code that was already used is refused, but it's a right code typed twice, so it doesn't
// count towards locking the account. Wrong codes still do.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client } from './helpers.js';
import { totpAt, currentStep, usedTotp, newTotpSecret } from '../src/security/totp.js';

let P, secret;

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
});
after(async () => { await P.stop(); });

const alex = () => P.ctx.users.byUsername('alex');
/** A code that matches none of the steps usedTotp or verifyTotp look at, so it's simply wrong. */
const wrongCode = (s, c = currentStep()) => {
  const recent = new Set([-4, -3, -2, -1, 0, 1, 2].map((d) => totpAt(s, c + d)));
  for (let n = 0; ; n++) { const code = String(n).padStart(6, '0'); if (!recent.has(code)) return code; }
};
const reset = () => { P.ctx.users.unlock(alex().id); P.ctx.users.clearFailures(alex().id); P.ctx.db.run('UPDATE users SET totp_last_step = 0 WHERE id = ?', alex().id); };
async function toCodeStep() {
  const c = client(P.base);
  assert.equal((await c.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' })).status, 200);
  return c;
}

test('usedTotp only recognises codes at or before the last one used', () => {
  const s = newTotpSecret(), now = 1_800_000_000_000, c = currentStep(now);
  assert.equal(usedTotp(s, totpAt(s, c), { lastStep: c, now }), true, 'the code just used');
  assert.equal(usedTotp(s, totpAt(s, c - 1), { lastStep: c, now }), true, 'one that was on screen a moment ago');
  assert.equal(usedTotp(s, totpAt(s, c + 1), { lastStep: c, now }), false, 'a newer code isn’t used yet');
  assert.equal(usedTotp(s, totpAt(s, c), { lastStep: 0, now }), false, 'nothing used yet');
  assert.equal(usedTotp(s, totpAt(s, c - 10), { lastStep: c, now }), false, 'old codes are just wrong');
  assert.equal(usedTotp(s, 'abcdef', { lastStep: c, now }), false);
  assert.equal(usedTotp(s, wrongCode(s, c), { lastStep: c, now }), false, 'a wrong code');
});

test('signing in again with a code that was already used doesn’t count as a failed attempt', async () => {
  reset();
  const code = totpAt(secret, currentStep());
  assert.equal((await (await toCodeStep()).post('/api/auth/totp', { code })).status, 200);

  const c = await toCodeStep();
  for (let i = 0; i < 5; i++) {   // more than the 3 attempts that would lock the account
    const r = await c.post('/api/auth/totp', { code, clientTime: Date.now() });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'used');
    assert.match(r.json.message, /already used/);
    assert.match(r.json.message, /didn’t count as a wrong attempt/);
    assert.equal(r.json.attemptsLeft, undefined);
  }
  assert.equal(alex().failed_attempts, 0);
  assert.equal(alex().status, 'active');
  const entries = P.ctx.audit.list(50);
  assert.ok(entries.some((e) => e.event === 'login.code_reused' && e.details.stage === 'totp'));

  const wrong = await c.post('/api/auth/totp', { code: wrongCode(secret), clientTime: Date.now() });
  assert.equal(wrong.json.error, 'invalid');
  assert.equal(wrong.json.attemptsLeft, 2, 'wrong codes still count');
  assert.match(wrong.json.message, /isn’t right/);
  const next = await c.post('/api/auth/totp', { code: totpAt(secret, currentStep() + 1), clientTime: Date.now() });
  assert.equal(next.status, 200, 'the next code works');
  assert.equal(alex().failed_attempts, 0, 'and clears the count');
});

test('the code used to sign in, typed again for the admin console, doesn’t count either', async () => {
  reset();
  const code = totpAt(secret, currentStep());
  const c = await toCodeStep();
  assert.equal((await c.post('/api/auth/totp', { code })).status, 200);
  const r = await c.post('/api/auth/elevate', { code, clientTime: Date.now() });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'used');
  assert.equal(alex().failed_attempts, 0);
  assert.ok(P.ctx.audit.list(20).some((e) => e.event === 'login.code_reused' && e.details.stage === 'elevation'));
  assert.equal((await c.post('/api/auth/elevate', { code: totpAt(secret, currentStep() + 1), clientTime: Date.now() })).status, 200);
});
