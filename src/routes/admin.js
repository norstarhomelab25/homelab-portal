// Admin console API. Every route needs an admin whose session passed the TOTP check in the last 15 minutes.
import { Router } from 'express';
import { fail, clientIp, deviceLabel, str } from '../http.js';
import { inviteCode, shortId } from '../security/crypto.js';
import { newTotpSecret, otpauthUri } from '../security/totp.js';
import { ALL, ADMINS, PRESETS, BUILTINS, caddyfile, gatewayModes } from '../services/apps.js';
import { EMAIL_RE, USERNAME_RE } from './signup.js';
import { hashPassword, passwordProblem } from '../security/passwords.js';
import { temporaryPassword } from '../services/starters.js';
import { smsConfig, mailConfig, MASK } from '../services/validate.js';

// The longest a sign-up code can be made to last: long enough to send it by post.
const MAX_INVITE_MINUTES = 30 * 24 * 60;
// Built-in apps that can be removed and put back from the Applications tab.
const RESTORABLE = ['messages', 'news'];

export function adminRoutes(ctx) {
  const { db, settings, users, sessions, apps, news, messaging, audit, guards, config } = ctx;
  const r = Router();

  r.get('/status', guards.requireAdmin, (req, res) => {
    res.json({ elevated: sessions.isElevated(req.session), elevatedUntil: req.session.elevated_until, role: req.user.role, username: req.user.username, passkeys: ctx.passkeys.count(req.user.id) });
  });
  r.use(guards.requireElevated);

  const act = (req, event, details = {}) => audit.log(event, details, { actor: req.user.username, ip: clientIp(req) });
  const target = (req) => {
    const u = users.byId(Number(req.params.id));
    if (!u) fail(404, 'not_found', 'No such user.');
    if (u.role === 'owner' && req.user.role !== 'owner') fail(403, 'owner_only', 'Only the owner can change the owner’s account.');
    return u;
  };
  const inviteStatus = (i) => (i.revoked_at ? 'revoked' : i.used_at ? 'used' : i.claimed_by ? 'in_use' : i.expires_at < Date.now() ? 'expired' : 'active');

  r.get('/overview', (req, res) => {
    const live = new Set(sessions.list().map((s) => s.user_id));
    const all = users.all();
    res.json({
      counts: {
        users: all.length, online: live.size, locked: all.filter((u) => users.isLocked(u)).length,
        pending: db.get('SELECT COUNT(*) n FROM signups WHERE approved_at IS NULL AND denied_at IS NULL').n,
        codes: db.all('SELECT * FROM invites').filter((i) => inviteStatus(i) === 'active').length,
        sessions: sessions.list().length, apps: apps.all().length,
      },
      me: { username: req.user.username, role: req.user.role, elevatedUntil: req.session.elevated_until },
    });
  });

  // ---- users ----
  r.get('/users', (req, res) => {
    const live = new Set(sessions.list().map((s) => s.user_id));
    res.json({
      users: users.all().map((u) => ({
        ...users.publicView(u), phone: u.phone, online: live.has(u.id), failedAttempts: u.failed_attempts, locked: users.isLocked(u),
        lastLoginAt: u.last_login_at, createdAt: u.created_at, devices: db.get('SELECT COUNT(*) n FROM devices WHERE user_id = ?', u.id).n,
        passkeys: ctx.passkeys.count(u.id),
        messagesOn: !!u.messages_on,
      })),
      starters: ctx.starters.all().map((s) => ({ ...ctx.starters.publicView(s), locked: s.failed_attempts >= settings.security().maxFailedAttempts })),
    });
  });

  // ---- accounts started by an admin: a username and a temporary password; the person fills in the rest ----
  r.post('/starters', async (req, res) => {
    const username = str(req.body.username, 40).toLowerCase();
    if (!USERNAME_RE.test(username)) fail(400, 'invalid', 'Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores.', { field: 'username' });
    const pending = db.all('SELECT details FROM signups WHERE details IS NOT NULL').some((x) => JSON.parse(x.details).username === username);
    if (users.byUsername(username) || ctx.starters.active(username) || pending) fail(409, 'taken', 'That username is taken.', { field: 'username' });
    const role = req.body.role === 'admin' ? 'admin' : 'user';
    if (role === 'admin' && req.user.role !== 'owner') fail(403, 'owner_only', 'Only the owner can make administrator accounts.');
    const days = Math.min(30, Math.max(1, Math.round(Number(req.body.days) || 7)));
    const given = typeof req.body.password === 'string' && req.body.password !== '';
    const password = given ? req.body.password : temporaryPassword();
    const bad = given && passwordProblem(password);
    if (bad) fail(400, 'invalid', bad, { field: 'password' });
    const s = ctx.starters.add({ username, passwordHash: await hashPassword(password), role, createdBy: req.user.username, days });
    act(req, 'starter.created', { username, role, days });
    // The temporary password is shown this once; only its hash is kept. The rest is for the printed slip.
    res.json({ starter: ctx.starters.publicView(s), password, signInUrl: settings.site().portalUrl, confirmEmail: messaging.mailEnabled() });
  });
  r.delete('/starters/:id', (req, res) => {
    const s = ctx.starters.byId(Number(req.params.id));
    if (!s) fail(404, 'not_found', 'No such account.');
    ctx.starters.remove(s.id);
    act(req, 'starter.removed', { username: s.username });
    res.json({ ok: true });
  });
  r.post('/users/:id/unlock', (req, res) => { const u = target(req); users.unlock(u.id); users.clearFailures(u.id); act(req, 'account.unlocked', { username: u.username }); res.json({ ok: true }); });
  r.post('/users/:id/confirm', (req, res) => { const u = target(req); users.update(u.id, { status: 'active', email_token: null }); act(req, 'email.confirmed_by_admin', { username: u.username }); res.json({ ok: true }); });
  r.post('/users/:id/forget-devices', (req, res) => { const u = target(req); db.run('DELETE FROM devices WHERE user_id = ?', u.id); act(req, 'devices.cleared', { username: u.username }); res.json({ ok: true }); });
  // A lost phone, or a passkey someone shouldn't have: take them all off the account. The person signs in
  // with their password and code again, and can add new ones.
  r.post('/users/:id/remove-passkeys', (req, res) => { const u = target(req); const n = ctx.passkeys.removeAll(u.id); act(req, 'passkeys.removed', { username: u.username, count: n }); res.json({ ok: true, removed: n }); });
  r.post('/users/:id/end-sessions', (req, res) => { const u = target(req); sessions.endForUser(u.id, 'revoked'); act(req, 'sessions.ended', { username: u.username }); res.json({ ok: true }); });
  r.post('/users/:id/reset-totp', (req, res) => {
    const u = target(req);
    const secret = newTotpSecret();
    users.update(u.id, { totp_secret: ctx.sealer.seal(secret), totp_last_step: 0 });
    sessions.endForUser(u.id, 'revoked');
    act(req, 'totp.reset', { username: u.username });
    // Shown once to the admin, who passes it to the user in person.
    res.json({ secret, uri: otpauthUri({ secret, account: u.username, issuer: settings.site().name }) });
  });
  r.patch('/users/:id', (req, res) => {
    const u = target(req);
    const f = {};
    if (req.body.role !== undefined) {
      if (req.user.role !== 'owner') fail(403, 'owner_only', 'Only the owner can change roles.');
      if (u.role === 'owner' || u.id === req.user.id) fail(400, 'invalid', 'The owner’s role can’t be changed here.');
      if (!['admin', 'user'].includes(req.body.role)) fail(400, 'invalid', 'Role must be admin or user.');
      f.role = req.body.role;
    }
    for (const [k, col] of [['nextcloudGb', 'nextcloud_quota_gb'], ['immichGb', 'immich_quota_gb']]) {
      if (req.body[k] !== undefined) { const n = Number(req.body[k]); if (!(n > 0 && n <= 100000)) fail(400, 'invalid', 'Enter a number of gigabytes greater than 0.'); f[col] = n; }
    }
    if (req.body.creditLimit !== undefined) { const n = Number(req.body.creditLimit); if (!(Number.isInteger(n) && n >= 0)) fail(400, 'invalid', 'Enter a whole number of credits.'); f.credit_limit = n; }
    // Messages on or off for someone. Admins can't read anyone's messages; this only decides who can be messaged.
    if (req.body.messagesOn !== undefined) f.messages_on = req.body.messagesOn ? 1 : 0;
    users.update(u.id, f);
    act(req, 'user.updated', { username: u.username, ...req.body });
    res.json({ ok: true });
  });
  r.delete('/users/:id', (req, res) => {
    const u = target(req);
    if (u.role === 'owner' || u.id === req.user.id) fail(400, 'invalid', 'You can’t delete the owner or yourself.');
    sessions.endForUser(u.id, 'revoked');
    users.remove(u.id);
    act(req, 'user.deleted', { username: u.username });
    res.json({ ok: true });
  });

  // ---- sign-ups ----
  r.get('/signups', (req, res) => {
    res.json({ signups: db.all('SELECT * FROM signups ORDER BY created_at DESC').map((s) => {
      const d = s.details ? JSON.parse(s.details) : null;
      return { id: s.public_id, code: s.starter_id ? null : s.code, starter: !!s.starter_id, createdAt: s.created_at, approved: !!s.approved_at, denied: !!s.denied_at, details: d, device: deviceLabel(s.user_agent || '') };
    }) });
  });
  const signup = (req) => { const s = db.get('SELECT * FROM signups WHERE public_id = ?', req.params.id); if (!s) fail(404, 'not_found', 'No such sign-up.'); return s; };
  r.post('/signups/:id/approve', (req, res) => { const s = signup(req); db.run('UPDATE signups SET approved_at = ? WHERE id = ?', Date.now(), s.id); act(req, 'signup.approved', { signup: s.public_id }); res.json({ ok: true }); });
  r.post('/signups/:id/deny', (req, res) => {
    const s = signup(req);
    db.tx(() => { db.run('UPDATE signups SET denied_at = ? WHERE id = ?', Date.now(), s.id); db.run('UPDATE invites SET revoked_at = ? WHERE code = ?', Date.now(), s.code); });
    act(req, 'signup.denied', { signup: s.public_id }); res.json({ ok: true });
  });
  r.delete('/signups/:id', (req, res) => { const s = signup(req); db.run('DELETE FROM signups WHERE id = ?', s.id); act(req, 'signup.removed', { signup: s.public_id }); res.json({ ok: true }); });

  // ---- invite codes ----
  // What a printed or emailed code needs: where to sign up, and whether there's an email step.
  const signUpInfo = () => ({ signUpUrl: `${settings.site().portalUrl}/signup`, confirmEmail: messaging.mailEnabled() });
  r.get('/invites', (req, res) => {
    res.json({
      invites: db.all('SELECT * FROM invites ORDER BY created_at DESC LIMIT 50').map((i) => ({ code: i.code, createdBy: i.created_by, createdAt: i.created_at, expiresAt: i.expires_at, status: inviteStatus(i) })),
      defaultMinutes: settings.security().inviteMinutes, maxMinutes: MAX_INVITE_MINUTES, ...signUpInfo(),
    });
  });
  // A code lasts the default from Settings, or as long as the admin chooses (5 minutes to 30 days), e.g. to post it.
  // It still works only once, and every sign-up with it still needs approval.
  r.post('/invites', (req, res) => {
    const code = inviteCode();
    const asked = Math.round(Number(req.body.minutes));
    const minutes = asked > 0 ? Math.min(MAX_INVITE_MINUTES, Math.max(5, asked)) : settings.security().inviteMinutes;
    const expiresAt = Date.now() + minutes * 60e3;
    db.run('INSERT INTO invites (code, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)', code, req.user.username, Date.now(), expiresAt);
    act(req, 'invite.created', { code: code.slice(0, 4) + '…', minutes });
    res.json({ code, expiresAt, ...signUpInfo() });
  });
  r.post('/invites/:code/revoke', (req, res) => { db.run('UPDATE invites SET revoked_at = ? WHERE code = ?', Date.now(), req.params.code); act(req, 'invite.revoked', { code: req.params.code.slice(0, 4) + '…' }); res.json({ ok: true }); });

  // ---- apps ----
  r.get('/apps', (req, res) => {
    const owner = req.user.role === 'owner';
    res.json({ apps: apps.all().map((a) => ({
      id: a.id, name: a.name, description: a.description, kind: a.kind, url: a.url, upstream: owner ? a.upstream : undefined, protect: a.protect,
      gatewayModes: a.kind === 'link' && a.upstream ? gatewayModes(a) : [],
      preset: a.preset, icon: a.icon, adminOnly: !a.roles.includes('user'),
      sso: a.oidc_client_id ? { clientId: a.oidc_client_id, redirectUris: a.redirectUris, clientSecret: owner ? apps.clientSecret(a) : undefined } : null,
    })), issuer: `${settings.site().portalUrl}/oidc`, missingBuiltins: RESTORABLE.filter((k) => !apps.byId(k)).map((k) => ({ id: k, name: BUILTINS[k].name })) });
  });
  // Built-in apps an admin removed can be put back. Removing Messages turns messaging off; restoring turns it back on.
  r.post('/apps/builtin/:id', (req, res) => {
    if (!RESTORABLE.includes(req.params.id)) fail(404, 'not_found', 'No such built-in app.');
    apps.addBuiltin(req.params.id);
    act(req, 'app.restored', { id: req.params.id });
    res.json({ ok: true });
  });
  r.post('/apps', (req, res) => {
    const name = str(req.body.name, 60);
    const url = str(req.body.url, 300);
    if (!name) fail(400, 'invalid', 'Enter a name.', { field: 'name' });
    let parsed; try { parsed = new URL(url); } catch { fail(400, 'invalid', 'Enter the full address, starting with https://', { field: 'url' }); }
    if (!/^https?:$/.test(parsed.protocol)) fail(400, 'invalid', 'The address must start with https://', { field: 'url' });
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || shortId();
    if (apps.byId(id)) fail(409, 'exists', 'An application with this name already exists.', { field: 'name' });
    const upstream = str(req.body.upstream, 200) || null;
    if (upstream && req.user.role !== 'owner') fail(403, 'owner_only', 'Only the owner can route traffic to a server address.');
    const a = apps.add({ id, name, description: str(req.body.description, 80), kind: 'link', url: parsed.href, upstream,
      protect: ['full', 'web', 'off'].includes(req.body.protect) ? req.body.protect : 'full', roles: req.body.adminOnly ? ADMINS : ALL, sort: 500 });
    act(req, 'app.added', { id: a.id });
    res.json({ app: { id: a.id } });
  });
  // The gateway mode only changes the generated Caddyfile: Caddy decides which requests it checks.
  r.patch('/apps/:id', guards.requireOwner, (req, res) => {
    const a = apps.byId(req.params.id);
    if (!a || a.kind !== 'link' || !a.upstream) fail(404, 'not_found', 'No such application behind the gateway.');
    const protect = String(req.body.protect || '');
    if (!gatewayModes(a).includes(protect)) fail(400, 'invalid', 'Choose one of the gateway options.');
    apps.setProtect(a.id, protect);
    act(req, 'app.gateway_changed', { id: a.id, from: a.protect, to: protect });
    res.json({ ok: true });
  });
  r.delete('/apps/:id', (req, res) => { if (['admin'].includes(req.params.id)) fail(400, 'invalid', 'The admin console can’t be removed.'); apps.remove(req.params.id); act(req, 'app.removed', { id: req.params.id }); res.json({ ok: true }); });

  // ---- sessions ----
  r.get('/sessions', (req, res) => {
    res.json({ current: req.session.id.slice(0, 8), sessions: sessions.list().map((s) => ({
      id: s.id.slice(0, 8), username: s.username, method: s.method, device: deviceLabel(s.user_agent || ''), ip: s.ip,
      createdAt: s.created_at, lastActivityAt: s.last_activity_at, idleEndsAt: s.last_activity_at + settings.security().idleMinutes * 60e3,
    })) });
  });
  r.delete('/sessions/:id', (req, res) => {
    const s = sessions.list().find((x) => x.id.startsWith(String(req.params.id)) && String(req.params.id).length >= 8);
    if (!s) fail(404, 'not_found', 'No such session.');
    sessions.end(s.id, 'revoked');
    act(req, 'session.ended_by_admin', { username: s.username });
    res.json({ ok: true, self: s.id === req.session.id });
  });

  // ---- audit log ----
  r.get('/audit', (req, res) => res.json({ entries: audit.list(300) }));
  r.get('/audit.csv', (req, res) => {
    res.set('content-type', 'text/csv; charset=utf-8');
    res.set('content-disposition', `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(audit.csv());
  });

  // ---- News Sender ----
  r.get('/news/outbox', (req, res) => {
    const active = users.all().filter((u) => u.status === 'active');
    res.json({
      outbox: db.all('SELECT * FROM outbox ORDER BY created_at DESC LIMIT 100'),
      audience: { subscribers: active.filter((u) => u.newsletter).length, all: active.length, me: req.user.email },
      senders: ['news', 'updates', 'noreply'].map((x) => `${x}@${settings.site().domain}`),
      mailEnabled: messaging.mailEnabled(),
    });
  });
  r.post('/news/send', async (req, res) => {
    const domain = settings.site().domain;
    const from = str(req.body.from, 200);
    if (!from.endsWith('@' + domain)) fail(400, 'invalid', `Send from an address on ${domain}.`, { field: 'from' });
    const audienceKey = ['subscribers', 'all', 'me'].includes(req.body.to) ? req.body.to : 'subscribers';
    const subject = str(req.body.subject, 140);
    const body = str(req.body.body, 20000);
    if (!subject) fail(400, 'invalid', 'Enter a subject.', { field: 'subject' });
    if (!body) fail(400, 'invalid', 'Enter a message.', { field: 'body' });
    const active = users.all().filter((u) => u.status === 'active');
    const people = audienceKey === 'me' ? [users.byId(req.user.id)] : audienceKey === 'all' ? active : active.filter((u) => u.newsletter);
    if (!people.length) fail(400, 'nobody', 'Nobody is subscribed to the newsletter yet. Choose all users or send a test.');
    if (!messaging.mailEnabled()) fail(400, 'mail_off', 'Email isn’t set up yet. Add it under Settings.');
    const feed = audienceKey !== 'me' && !!req.body.feed;
    const site = settings.site();
    let delivered = 0, failed = 0;
    for (const p of people) {   // one email each, so nobody sees anybody else's address
      const footer = audienceKey === 'subscribers' || audienceKey === 'all'
        ? `\n\n—\nYou're getting this because you have an account on ${site.name}. Turn news emails off in your account menu: ${site.portalUrl}/launch`
        : '';
      try { await messaging.sendMail({ to: p.email, from, subject, text: body + footer }); delivered++; } catch (err) { failed++; audit.log('mail.failed', { to: p.email, error: String(err.message) }); }
    }
    const id = shortId();
    db.run(`INSERT INTO outbox (id, created_at, sender, audience, recipients, delivered, failed, subject, body, feed, sent_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, Date.now(), from, audienceKey, people.length, delivered, failed, subject, body, feed ? 1 : 0, req.user.username);
    if (feed) news.post({ id, sender: from, subject, body });
    act(req, 'newsletter.sent', { from, to: audienceKey, recipients: people.length, delivered, failed, feed });
    res.json({ id, recipients: people.length, delivered, failed, feed });
  });

  // ---- settings (owner) ----
  r.get('/settings', guards.requireOwner, (req, res) => {
    const sms = settings.getSecret('sms', { provider: 'none' });
    const mail = settings.getSecret('mail', { provider: 'none' });
    res.json({
      site: settings.site(), security: settings.security(), quotas: settings.quotas(), chat: settings.get('chat', {}),
      sms: { provider: sms.provider, voipms: sms.voipms ? { username: sms.voipms.username, did: sms.voipms.did, password: MASK } : undefined, webhook: sms.webhook ? { url: sms.webhook.url, authorization: sms.webhook.authorization ? MASK : '' } : undefined },
      mail: { ...mail, pass: mail.pass ? MASK : '' },
    });
  });
  r.put('/settings/security', guards.requireOwner, (req, res) => {
    const cur = settings.security();
    const n = (k, min, max) => { const v = Number(req.body[k] ?? cur[k]); if (!(v >= min && v <= max)) fail(400, 'invalid', `${k} must be between ${min} and ${max}.`); return v; };
    const next = {
      idleMinutes: n('idleMinutes', 5, 1440), presenceMinutes: n('presenceMinutes', 0, 120), maxSessionHours: n('maxSessionHours', 1, 720),
      elevationMinutes: n('elevationMinutes', 1, 120), maxFailedAttempts: n('maxFailedAttempts', 3, 20), cooldownMinutes: n('cooldownMinutes', 1, 1440),
      deviceTrustDays: n('deviceTrustDays', 1, 365), inviteMinutes: n('inviteMinutes', 5, 1440),
      lockoutMode: req.body.lockoutMode === 'cooldown' ? 'cooldown' : 'admin', smsOnNewDevice: req.body.smsOnNewDevice !== false,
    };
    settings.set('security', next);
    act(req, 'settings.security', next);
    res.json({ security: next });
  });
  r.put('/settings/sms', guards.requireOwner, (req, res) => {
    const next = smsConfig(req.body, { env: config.env, previous: settings.getSecret('sms', {}) });
    settings.setSecret('sms', next);
    act(req, 'settings.sms', { provider: next.provider });
    res.json({ ok: true });
  });
  r.put('/settings/mail', guards.requireOwner, (req, res) => {
    const next = mailConfig(req.body, { env: config.env, previous: settings.getSecret('mail', {}) });
    settings.setSecret('mail', next);
    act(req, 'settings.mail', { provider: next.provider });
    res.json({ ok: true });
  });
  r.post('/settings/test-sms', guards.requireOwner, async (req, res) => {
    const cfg = smsConfig(req.body, { env: config.env, previous: settings.getSecret('sms', {}) });
    try { await messaging.sendSms(users.byId(req.user.id).phone, `Test text from ${settings.site().name}. Text codes work.`, cfg); } catch (err) { fail(502, 'sms_failed', `That didn’t work: ${err.message}`); }
    res.json({ ok: true });
  });
  r.post('/settings/test-mail', guards.requireOwner, async (req, res) => {
    const cfg = mailConfig(req.body, { env: config.env, previous: settings.getSecret('mail', {}) });
    try { await messaging.sendMail({ to: req.user.email, subject: `Test email from ${settings.site().name}`, text: 'If you can read this, email works.' }, cfg); } catch (err) { fail(502, 'mail_failed', `That didn’t work: ${err.message}`); }
    res.json({ ok: true });
  });
  r.get('/caddyfile', guards.requireOwner, (req, res) => {
    const site = settings.site();
    res.type('text/plain').send(caddyfile({ portalUrl: site.portalUrl, portalUpstream: config.portalUpstream, email: site.acmeEmail || users.byId(req.user.id).email, apps: apps.all(), demoHost: config.demoHost }));
  });
  r.get('/presets', (req, res) => res.json({ presets: Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { name: p.name, subdomain: p.subdomain, port: p.port, protect: p.protect }])) }));

  return r;
}
