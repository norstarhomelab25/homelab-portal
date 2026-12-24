// The launcher tour and its videos, the admin console's Pending actions, and checking for and starting updates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startPortal, client, freshCode } from './helpers.js';
import { totpAt, currentStep, newTotpSecret } from '../src/security/totp.js';
import { hashPassword } from '../src/security/passwords.js';

let P, owner, chris, sam, ownerSecret, adminSecret, userSecret;

async function setUp(portal) {
  const H = { headers: { 'x-setup-code': portal.setupCode } };
  const c0 = client(portal.base);
  const secret = (await c0.post('/api/setup/totp', { username: 'alex' }, H)).json.secret;
  const done = await c0.post('/api/setup/complete', {
    site: { name: 'T', domain: 'example.com', portalHost: 'portal.example.com' },
    owner: { name: 'Alex Rivera', username: 'alex', email: 'alex@example.com', phone: '5555550100', password: 'correct horse battery', totpSecret: secret, totpCode: totpAt(secret, currentStep()) },
    sms: { provider: 'none' }, mail: { provider: 'none' }, apps: {},
  }, H);
  assert.equal(done.status, 200, done.text);
  return secret;
}
async function signIn(portal, username, password, secret, { elevate = false } = {}) {
  const c = client(portal.base);
  assert.equal((await c.post('/api/auth/login', { username, password })).status, 200);
  assert.equal((await c.post('/api/auth/totp', { code: freshCode(portal.ctx, username, secret) })).status, 200);
  if (elevate) assert.equal((await c.post('/api/auth/elevate', { code: freshCode(portal.ctx, username, secret) })).status, 200);
  return c;
}

before(async () => {
  P = await startPortal();
  ownerSecret = await setUp(P);
  adminSecret = newTotpSecret(); userSecret = newTotpSecret();
  P.ctx.users.insert({ username: 'chris', name: 'Chris Park', email: 'chris@example.com', role: 'admin', passwordHash: await hashPassword('admin password here'), totpSecret: adminSecret });
  P.ctx.users.insert({ username: 'sam', name: 'Sam Lee', email: 'sam@example.com', passwordHash: await hashPassword('another good password'), totpSecret: userSecret });
  owner = await signIn(P, 'alex', 'correct horse battery', ownerSecret, { elevate: true });
  chris = await signIn(P, 'chris', 'admin password here', adminSecret, { elevate: true });
  sam = await signIn(P, 'sam', 'another good password', userSecret);
});
after(async () => { await P.stop(); });

// A few bytes that start the way an MP4 or WebM file does.
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(4000, 7)]);
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(3000, 9)]);
const upload = (c, step, body, type = 'video/mp4', name = 'clip.mp4') =>
  c.req('PUT', `/api/admin/tour/videos/${step}`, { raw: body, headers: { 'content-type': type, 'x-file-name': encodeURIComponent(name) } });

test('the tour: steps for everyone, videos uploaded by administrators and played with seeking', async () => {
  const t = await sam.get('/api/tour');
  assert.equal(t.status, 200);
  assert.deepEqual(t.json.steps.map((s) => s.id), ['welcome', 'open-app', 'menu', 'passkey', 'news', 'messages', 'sign-out']);
  assert.ok(t.json.steps.every((s) => s.video === null));
  assert.equal((await client(P.base).get('/api/tour')).status, 401, 'signed-in people only');

  // admins upload; people can't
  assert.equal((await upload(sam, 'welcome', MP4)).status, 403);
  const up = await upload(chris, 'welcome', MP4, 'video/mp4', 'Welcome – take 2.mp4');
  assert.equal(up.status, 200, up.text);
  const w = up.json.steps.find((s) => s.id === 'welcome').video;
  assert.equal(w.size, MP4.length);
  assert.equal(w.name, 'Welcome – take 2.mp4');
  assert.equal(w.by, 'chris');

  // people see it and can play it, including the byte ranges phones ask for
  const seen = (await sam.get('/api/tour')).json.steps.find((s) => s.id === 'welcome').video;
  assert.match(seen.url, /^\/api\/tour\/videos\/welcome\?v=\d+$/);
  const whole = await fetch(P.base + seen.url, { headers: { cookie: sam.cookieHeader() } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(Buffer.from(await whole.arrayBuffer()).length, MP4.length);
  const part = await fetch(P.base + seen.url, { headers: { cookie: sam.cookieHeader(), range: 'bytes=0-11' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-11/${MP4.length}`);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString('latin1', 4, 8), 'ftyp');
  assert.equal((await fetch(P.base + seen.url)).status, 401, 'not without signing in');

  // replacing it with another kind of video removes the old file
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.join(P.ctx.config.dataDir, 'tour');
  assert.ok(fs.existsSync(path.join(dir, 'welcome.mp4')));
  assert.equal((await upload(owner, 'welcome', WEBM, 'video/webm', 'welcome.webm')).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, 'welcome.mp4')));
  assert.ok(fs.existsSync(path.join(dir, 'welcome.webm')));
  assert.equal((await sam.get('/api/tour')).json.steps[0].video.type, 'video/webm');

  // refused: unknown steps, other file types, a file that isn't what it says, and empty uploads
  assert.equal((await upload(owner, 'nope', MP4)).status, 404);
  assert.equal((await upload(owner, 'news', Buffer.from('GIF89a…'), 'image/gif')).status, 415);
  assert.equal((await upload(owner, 'news', Buffer.from('<html>not a video at all</html>'), 'video/mp4')).status, 415);
  assert.equal((await upload(owner, 'news', Buffer.alloc(0))).status, 400);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('.upload-')).length, 0, 'no half-written files left');

  // removing
  assert.equal((await chris.del('/api/admin/tour/videos/welcome')).status, 200);
  assert.equal((await sam.get('/api/tour')).json.steps[0].video, null);
  assert.ok(!fs.existsSync(path.join(dir, 'welcome.webm')));
  assert.equal((await chris.del('/api/admin/tour/videos/welcome')).status, 404);
  const audit = P.ctx.audit.list(20).map((e) => e.event);
  assert.ok(audit.includes('tour.video_uploaded') && audit.includes('tour.video_removed'));
});

test('pending actions: what needs doing, with the buttons that do it', async () => {
  const items = async (c) => (await c.get('/api/admin/actions')).json.items;
  const ids = async (c) => (await items(c)).map((i) => i.id);

  // a fresh portal: email and texting aren't set up (texting only matters while new-device codes are on), no tour videos
  let mine = await ids(owner);
  assert.ok(mine.includes('mail'));
  assert.ok(mine.includes('sms'));
  assert.ok(mine.includes('tour-videos'));
  assert.ok(!mine.includes('caddyfile'), 'the first look takes the current Caddyfile as applied');
  assert.deepEqual(await ids(chris), ['tour-videos'], 'admins don’t get the owner’s settings items');
  assert.equal((await sam.get('/api/admin/actions')).status, 403);

  // someone locked out
  const samId = P.ctx.users.byUsername('sam').id;
  P.ctx.users.update(samId, { status: 'locked', failed_attempts: 3, locked_until: null });
  const lockedItem = (await items(chris)).find((i) => i.id === `locked-${samId}`);
  assert.match(lockedItem.title, /Sam Lee \(@sam\) is locked out/);
  assert.equal(lockedItem.level, 'now');
  assert.equal((await chris.post(lockedItem.buttons[0].post, {})).status, 200, 'its button unlocks them');
  assert.ok(!(await ids(chris)).includes(`locked-${samId}`));

  // a sign-up waiting for approval
  P.ctx.db.run("INSERT INTO signups (id, public_id, code, created_at, details) VALUES ('x', 'pub1', 'ABCD', ?, ?)", Date.now(), JSON.stringify({ name: 'Riley Quinn', username: 'riley' }));
  const su = (await items(chris)).find((i) => i.id === 'signups');
  assert.match(su.detail, /Riley Quinn/);
  assert.deepEqual(su.buttons, [{ label: 'Review', tab: 'pending' }]);
  assert.equal((await owner.get('/api/admin/overview')).json.counts.actions, (await items(owner)).length, 'the tab’s count');

  // the Caddyfile changes when an app behind the gateway is added, until it's marked as done
  assert.equal((await owner.post('/api/admin/apps', { name: 'Wiki', url: 'https://wiki.example.com/', upstream: '192.168.1.20:3000', protect: 'full' })).status, 200);
  const cf = (await items(owner)).find((i) => i.id === 'caddyfile');
  assert.ok(cf, 'Caddyfile item');
  assert.equal(cf.level, 'now');
  assert.equal((await owner.post('/api/admin/caddyfile/applied', {})).status, 200);
  assert.ok(!(await ids(owner)).includes('caddyfile'));
  assert.equal((await chris.post('/api/admin/caddyfile/applied', {})).status, 403);

  // some can be put aside
  assert.equal((await owner.post('/api/admin/actions/mail/dismiss', {})).status, 200);
  assert.ok(!(await ids(owner)).includes('mail'));
  assert.equal((await owner.post('/api/admin/actions/signups/dismiss', {})).status, 400, 'not the ones that need doing');
  assert.equal((await owner.post('/api/admin/actions/restore', {})).status, 200);
  assert.ok((await ids(owner)).includes('mail'));

  // the texting item goes away when new-device codes are turned off
  P.ctx.settings.set('security', { ...P.ctx.settings.get('security', {}), smsOnNewDevice: false });
  assert.ok(!(await ids(owner)).includes('sms'));

  // most pressing first
  const levels = (await items(owner)).map((i) => i.level);
  assert.deepEqual(levels, [...levels].sort((a, b) => ['now', 'soon', 'later'].indexOf(a) - ['now', 'soon', 'later'].indexOf(b)));
  P.ctx.db.run("DELETE FROM signups WHERE id = 'x'");
});

// ---- updates, against a pretend GitHub and a pretend updater ----
function fakeServer(handler) {
  return new Promise((resolve) => {
    const calls = [];
    const s = http.createServer((req, res) => { calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, ua: req.headers['user-agent'] }); handler(req, res); });
    s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, calls, close: () => new Promise((r) => { s.close(r); s.closeAllConnections(); }) }));
  });
}
const RUNNING = 'a'.repeat(40), LATEST = 'b'.repeat(40);

async function updatesAgainst(U, gh, updater, set) {
  const secret = await setUp(U);
  const o = await signIn(U, 'alex', 'correct horse battery', secret, { elevate: true });
  let v = (await o.get('/api/admin/update')).json;
  assert.deepEqual(v.current, { revision: RUNNING, repository: 'someone/portal', version: U.ctx.config.version });
  assert.equal(v.updater.configured, true);
  assert.equal(v.check, null, 'nothing checked yet');
  v = (await o.post('/api/admin/update/check', {})).json;
  assert.equal(v.check.status, 'available');
  assert.equal(v.check.behindBy, 2);
  assert.deepEqual(v.check.changes.map((c) => c.message), ['Add the tour', 'Fix the clock'], 'newest first, first lines only');
  assert.equal(gh.calls[0].ua, 'homelab-portal-update-check');
  const item = (await o.get('/api/admin/actions')).json.items.find((i) => i.id === 'update');
  assert.match(item.detail, /2 changes since this version/);
  // installing: the portal asks the updater, with the token, and doesn't wait for it
  const st = await o.post('/api/admin/update', {});
  assert.equal(st.status, 200, st.text);
  assert.equal(updater.calls.at(-1).method, 'POST');
  assert.equal(updater.calls.at(-1).url, '/v1/update?async=true');
  assert.equal(updater.calls.at(-1).auth, 'Bearer shared-token');
  assert.equal(st.json.started.from, RUNNING);
  assert.ok(U.ctx.audit.list(5).some((e) => e.event === 'portal.update_started'));
  set(LATEST, false);
  const bad = await o.post('/api/admin/update', {});
  assert.equal(bad.status, 502);
  assert.match(bad.json.message, /UPDATE_TOKEN/);
  // the console's background look reuses a recent answer instead of asking GitHub again
  const asked = gh.calls.length;
  assert.equal((await o.get('/api/admin/update?check=1')).json.check.status, 'available');
  assert.equal(gh.calls.length, asked);
  // once the portal is running the new build, the old answer no longer counts
  U.ctx.config.revision = LATEST;
  assert.equal((await o.get('/api/admin/update')).json.check, null);
  assert.ok(!(await o.get('/api/admin/actions')).json.items.some((i) => i.id === 'update'));
  set(LATEST, true);
  assert.equal((await o.get('/api/admin/update?check=1')).json.check.status, 'current');
  U.ctx.config.revision = RUNNING;
  // up to date
  set(RUNNING, false);
  assert.equal((await o.post('/api/admin/update/check', {})).json.check.status, 'current');
}

test('updates: checking GitHub for a newer image, and asking the updater to install it', async () => {
  let latest = LATEST, tokenOk = true;
  const gh = await fakeServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/repos/someone/portal/actions/workflows/docker.yml/runs')) {
      return res.end(JSON.stringify({ workflow_runs: [{ head_sha: latest, updated_at: '2026-12-20T10:00:00Z', head_commit: { message: 'Add the tour\n\nLonger text', timestamp: '2026-12-20T09:55:00Z' } }] }));
    }
    if (req.url === `/repos/someone/portal/compare/${RUNNING}...${LATEST}`) {
      return res.end(JSON.stringify({ status: 'ahead', ahead_by: 2, commits: [
        { sha: 'c1', commit: { message: 'Fix the clock', author: { date: '2026-12-19T00:00:00Z' } } },
        { sha: LATEST, commit: { message: 'Add the tour\n\nmore', author: { date: '2026-12-20T00:00:00Z' } } },
      ] }));
    }
    res.statusCode = 404; res.end('{}');
  });
  const updater = await fakeServer((req, res) => { res.statusCode = tokenOk ? 202 : 401; res.end(); });
  const U = await startPortal({ PORTAL_REVISION: RUNNING, PORTAL_REPOSITORY: 'someone/portal', GITHUB_API_URL: gh.url, UPDATE_URL: updater.url + '/', UPDATE_TOKEN: 'shared-token' });
  try {
    await updatesAgainst(U, gh, updater, (l, t) => { latest = l; tokenOk = t; });
  } finally { await U.stop(); await gh.close(); await updater.close(); }

  // owner only, and the plain portal (no source, no updater) says so instead of failing
  assert.equal((await chris.get('/api/admin/update')).status, 403);
  assert.equal((await chris.post('/api/admin/update', {})).status, 403);
  const plain = (await owner.post('/api/admin/update/check', {})).json;
  assert.equal(plain.check.status, 'unknown');
  assert.equal(plain.updater.configured, false);
  const no = await owner.post('/api/admin/update', {});
  assert.equal(no.status, 400);
  assert.match(no.json.message, /docs\/updating\.md/);

  // an updater that isn't running
  const deadPort = (await fakeServer(() => {}));
  await deadPort.close();
  const D = await startPortal({ UPDATE_URL: deadPort.url, UPDATE_TOKEN: 't' });
  try {
    const secret = await setUp(D);
    const o = await signIn(D, 'alex', 'correct horse battery', secret, { elevate: true });
    const r = await o.post('/api/admin/update', {});
    assert.equal(r.status, 502);
    assert.match(r.json.message, /Couldn’t reach the updater/);
  } finally { await D.stop(); }
});
