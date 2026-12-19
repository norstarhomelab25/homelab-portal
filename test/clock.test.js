// Authenticator codes fail when the server's clock is wrong. Sign-in says so instead of "that code isn't right",
// and `homelab-portal unlock` gets the owner back in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep, clockProblem, roughDuration } from '../src/security/totp.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
let P, secret;

before(async () => {
  P = await startPortal();
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  secret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  const done = await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex', username: 'alex', email: 'a@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: secret, totpCode: totpAt(secret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H);
  assert.equal(done.status, 200);
});
after(async () => { await P.stop(); });

async function toCodeStep() {
  const c = client(P.base);
  assert.equal((await c.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' })).status, 200);
  return c;
}
const alex = () => P.ctx.users.byUsername('alex');
const reset = () => { P.ctx.users.unlock(alex().id); P.ctx.users.clearFailures(alex().id); P.ctx.db.run('UPDATE users SET totp_last_step = 0 WHERE id = ?', alex().id); };

test('clockProblem only looks at clocks, never at the code', () => {
  const now = 1_800_000_000_000;
  assert.equal(clockProblem({ clientTime: now + 20e3, now }), null, 'a few seconds apart is fine');
  assert.deepEqual(clockProblem({ clientTime: now + 4 * 60e3, now }), { kind: 'skew', seconds: 240 });
  assert.deepEqual(clockProblem({ clientTime: now - 5 * 3600e3, now }), { kind: 'skew', seconds: -18000 });
  assert.equal(clockProblem({ clientTime: Number('nope'), now }), null);
  assert.deepEqual(clockProblem({ lastStep: currentStep(now) + 20, now }), { kind: 'back', seconds: 600 });
  assert.equal(clockProblem({ lastStep: currentStep(now) + 1, now }), null);
  assert.equal(roughDuration(240), 'about 4 minutes');
  assert.equal(roughDuration(-18000), 'about 5 hours');
  assert.equal(roughDuration(20), 'about 1 minute');
});

test('a device clock far from the server’s gets a clock message, and still counts as a failed attempt', async () => {
  reset();
  const c = await toCodeStep();
  const r = await c.post('/api/auth/totp', { code: '000000', clientTime: Date.now() + 4 * 60e3 });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'clock');
  assert.match(r.json.message, /server’s clock is about 4 minutes behind this device’s/);
  assert.match(r.json.message, /2 attempts left/);
  assert.equal(alex().failed_attempts, 1);
});

test('with clocks that agree, a wrong code gets the usual message', async () => {
  reset();
  const c = await toCodeStep();
  const r = await c.post('/api/auth/totp', { code: '000000', clientTime: Date.now() });
  assert.equal(r.json.error, 'invalid');
  assert.match(r.json.message, /isn’t right/);
  const ok = await c.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', secret), clientTime: Date.now() + 4 * 60e3 });
  assert.equal(ok.status, 200, 'a right code still works whatever the device clock says');
});

test('admin verification explains a wrong server clock too', async () => {
  reset();
  const c = await toCodeStep();
  assert.equal((await c.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', secret) })).status, 200);
  const r = await c.post('/api/auth/elevate', { code: '000000', clientTime: Date.now() - 3 * 3600e3 });
  assert.equal(r.json.error, 'clock');
  assert.match(r.json.message, /about 3 hours ahead of this device’s/);
});

test('a clock that went back blocks every code; sign-in says so and the CLI unlock clears it', async () => {
  reset();
  P.ctx.db.run('UPDATE users SET totp_last_step = ? WHERE id = ?', currentStep() + 20, alex().id);
  const c = await toCodeStep();
  const r = await c.post('/api/auth/totp', { code: totpAt(secret, currentStep()), clientTime: Date.now() });
  assert.equal(r.status, 401, 'even the right code is refused');
  assert.match(r.json.message, /clock has gone back since your last sign-in/);
  for (let i = 0; i < 3; i++) await c.post('/api/auth/totp', { code: '000000' });
  assert.equal(alex().status, 'locked');

  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'unlock', 'alex'], {
    env: { ...process.env, DATA_DIR: P.ctx.config.dataDir, SECRET_KEY: P.ctx.config.secretKey, NODE_ENV: 'test' }, encoding: 'utf8',
  });
  assert.match(out, /Unlocked alex\./);
  assert.match(out, /Server time: \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/);
  assert.equal(alex().status, 'active');
  assert.equal(alex().totp_last_step, 0);
  const c2 = await toCodeStep();
  assert.equal((await c2.post('/api/auth/totp', { code: totpAt(secret, currentStep()), clientTime: Date.now() })).status, 200);
});
