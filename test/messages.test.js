// Messages: private one-to-one conversations. Both people opt in; administrators can switch it on or off for
// someone but never see what's said.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep } from '../src/security/totp.js';

const PUBLIC = 'https://portal.example.com';
let P, admin, alexSecret;
const people = {};
const SECRET_TEXT = 'the spare key is under the blue flowerpot';

before(async () => {
  P = await startPortal();
  const H = { headers: { 'x-setup-code': P.setupCode } };
  const c0 = client(P.base);
  alexSecret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  assert.equal((await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex Rivera', username: 'alex', email: 'alex@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: alexSecret, totpCode: totpAt(alexSecret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H)).status, 200);
  admin = client(P.base, { publicOrigin: PUBLIC });
  await admin.post('/api/auth/login', { username: 'alex', password: 'correct horse battery' });
  await admin.post('/api/auth/totp', { code: freshCode(P.ctx, 'alex', alexSecret) });
  await admin.post('/api/auth/elevate', { code: freshCode(P.ctx, 'alex', alexSecret) });
  people.alex = admin;
  for (const [username, name] of [['sam', 'Sam Park'], ['kim', 'Kim Lee']]) {
    const temp = (await admin.post('/api/admin/starters', { username })).json.password;
    const c = client(P.base, { publicOrigin: PUBLIC });
    await c.post('/api/auth/login', { username, password: temp });
    await c.post('/api/signup/details', { name, email: `${username}@example.com`, phone: '5555550111', username, password: `${username} long password`, newsletter: false });
    const t = (await c.post('/api/signup/totp/begin', {})).json;
    assert.equal((await c.post('/api/signup/totp/verify', { code: totpAt(t.secret, currentStep()) })).status, 200);
    await c.post('/api/auth/login', { username, password: `${username} long password` });
    assert.equal((await c.post('/api/auth/totp', { code: freshCode(P.ctx, username, t.secret) })).status, 200);
    people[username] = c;
  }
});
after(async () => { await P.stop(); });

const id = (u) => P.ctx.users.byUsername(u).id;

test('Messages is a launcher app, off for everyone until they (or an admin) turn it on', async () => {
  const me = (await people.sam.get('/api/me')).json;
  assert.ok(me.apps.some((a) => a.id === 'messages'));
  assert.deepEqual(me.messages, { on: false, unread: 0 });
  assert.equal((await people.sam.get('/api/messages/people')).status, 409);
  assert.equal((await people.sam.post('/api/messages/with/alex', { text: 'hi' })).status, 409);
});

test('both people need it on', async () => {
  assert.equal((await people.alex.put('/api/messages/on', { on: true })).json.on, true);
  assert.deepEqual((await people.alex.get('/api/messages/people')).json.people, [], 'nobody else is on yet');
  const r = await people.alex.post('/api/messages/with/sam', { text: 'hello?' });
  assert.equal(r.status, 409);
  assert.match(r.json.message, /Sam Park isn’t taking messages/);
  const t = (await people.alex.get('/api/messages/with/sam')).json;
  assert.equal(t.canSend, false);
  assert.equal(t.with.on, false);
});

test('an administrator can turn it on for someone', async () => {
  assert.equal((await admin.patch(`/api/admin/users/${id('sam')}`, { messagesOn: true })).status, 200);
  const list = (await admin.get('/api/admin/users')).json.users;
  assert.equal(list.find((u) => u.username === 'sam').messagesOn, true);
  assert.deepEqual((await people.alex.get('/api/messages/people')).json.people, [{ username: 'sam', name: 'Sam Park', on: true }]);
  assert.equal((await people.sam.get('/api/me')).json.messages.on, true);
});

test('sending, reading, unread counts and “seen”', async () => {
  const sent = await people.alex.post('/api/messages/with/sam', { text: `  ${SECRET_TEXT}\nsecond line  ` });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.message.text, `${SECRET_TEXT}\nsecond line`, 'trimmed, newlines kept');
  assert.equal(sent.json.message.mine, true);
  assert.deepEqual((await people.sam.get('/api/messages/unread')).json, { on: true, unread: 1 });
  assert.equal((await people.sam.get('/api/me')).json.messages.unread, 1);
  let conv = (await people.sam.get('/api/messages')).json.conversations;
  assert.equal(conv.length, 1);
  assert.equal(conv[0].with.username, 'alex');
  assert.equal(conv[0].unread, 1);
  assert.equal(conv[0].last.mine, false);
  assert.equal((await people.alex.get('/api/messages/with/sam')).json.seenUpTo, 0);

  const thread = (await people.sam.get('/api/messages/with/alex')).json;
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.messages[0].text, `${SECRET_TEXT}\nsecond line`);
  assert.equal(thread.canSend, true);
  assert.equal((await people.sam.get('/api/messages/unread')).json.unread, 0, 'opening the conversation reads it');
  assert.equal((await people.alex.get('/api/messages/with/sam')).json.seenUpTo, sent.json.message.id);

  const reply = (await people.sam.post('/api/messages/with/alex', { text: 'got it' })).json.message;
  const newer = (await people.alex.get(`/api/messages/with/sam?after=${sent.json.message.id}`)).json.messages;
  assert.deepEqual(newer.map((m) => [m.id, m.text, m.mine]), [[reply.id, 'got it', false]], '?after= returns only newer messages');
  conv = (await people.alex.get('/api/messages')).json.conversations;
  assert.equal(conv[0].last.text, 'got it');
});

test('limits: empty, too long, unknown people, yourself', async () => {
  assert.equal((await people.alex.post('/api/messages/with/sam', { text: '   ' })).status, 400);
  assert.equal((await people.alex.post('/api/messages/with/sam', { text: 'x'.repeat(2001) })).json.error, 'too_long');
  assert.equal((await people.alex.post('/api/messages/with/sam', { text: 'x'.repeat(2000) })).status, 200);
  assert.equal((await people.alex.post('/api/messages/with/nobody', { text: 'hi' })).status, 404);
  assert.equal((await people.alex.get('/api/messages/with/alex')).status, 404);
});

test('a third person can’t see anyone else’s conversation', async () => {
  await people.kim.put('/api/messages/on', { on: true });
  const kimSam = (await people.kim.get('/api/messages/with/sam')).json;
  assert.deepEqual(kimSam.messages, []);
  assert.deepEqual((await people.kim.get('/api/messages')).json.conversations, []);
  assert.equal((await people.kim.get('/api/messages/unread')).json.unread, 0);
});

test('message text is encrypted at rest and never appears in admin responses', async () => {
  for (const row of P.ctx.db.all('SELECT body FROM messages')) {
    assert.match(row.body, /^v1:/);
    assert.ok(!row.body.includes('flowerpot'));
  }
  const routes = ['/api/admin/overview', '/api/admin/users', '/api/admin/audit', '/api/admin/sessions', '/api/admin/signups', '/api/admin/apps', '/api/admin/settings'];
  for (const path of routes) {
    const r = await admin.get(path);
    assert.equal(r.status, 200, path);
    assert.ok(!JSON.stringify(r.json).includes('flowerpot'), `${path} doesn’t include message text`);
    assert.ok(!JSON.stringify(r.json).includes('got it'), `${path} doesn’t include message text`);
  }
  // the audit log says who switched Messages on, not who talks to whom
  const events = (await admin.get('/api/admin/audit')).json.entries.map((e) => e.event);
  assert.ok(events.includes('messages.turned_on'));
  assert.ok(!events.some((e) => /message\.sent|messages\.sent/.test(e)));
});

test('turning it off stops messages both ways, and keeps the conversation', async () => {
  await people.sam.put('/api/messages/on', { on: false });
  assert.equal((await people.alex.post('/api/messages/with/sam', { text: 'still there?' })).status, 409);
  assert.equal((await people.sam.post('/api/messages/with/alex', { text: 'hi' })).json.error, 'off');
  assert.ok(!(await people.alex.get('/api/messages/people')).json.people.some((p) => p.username === 'sam'));
  const old = (await people.sam.get('/api/messages')).json;
  assert.equal(old.on, false);
  assert.equal(old.conversations.length, 1, 'earlier conversations stay readable');
  await admin.patch(`/api/admin/users/${id('sam')}`, { messagesOn: true });
  assert.equal((await people.alex.post('/api/messages/with/sam', { text: 'welcome back' })).status, 200);
});

test('removing the Messages app turns messaging off for everyone; putting it back restores it', async () => {
  assert.equal((await admin.del('/api/admin/apps/messages')).status, 200);
  assert.equal((await people.sam.get('/api/messages')).status, 404);
  assert.equal((await people.sam.get('/api/me')).json.messages, null);
  assert.ok((await admin.get('/api/admin/apps')).json.missingBuiltins.some((b) => b.id === 'messages'));
  assert.equal((await admin.post('/api/admin/apps/builtin/messages', {})).status, 200);
  assert.equal((await admin.post('/api/admin/apps/builtin/admin', {})).status, 404);
  assert.equal((await people.sam.get('/api/messages')).json.conversations.length, 1, 'conversations survive');
});

test('polling with the heartbeat header doesn’t count as activity', async () => {
  const sid = () => P.ctx.db.get("SELECT last_activity_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.username = 'kim' ORDER BY s.created_at DESC").last_activity_at;
  const before = sid();
  await new Promise((r) => setTimeout(r, 20));
  await people.kim.get('/api/messages/unread', { headers: { 'x-heartbeat': '1' } });
  assert.equal(sid(), before);
});

test('deleting an account deletes its messages', async () => {
  const n = () => P.ctx.db.get('SELECT COUNT(*) AS n FROM messages').n;
  assert.ok(n() > 0);
  assert.equal((await admin.del(`/api/admin/users/${id('sam')}`)).status, 200);
  assert.equal(n(), 0);
  assert.deepEqual((await people.alex.get('/api/messages')).json.conversations, []);
});
