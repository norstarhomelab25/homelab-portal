// Sign-in: password, then a text code on devices we haven't seen, then TOTP. Or a passkey on its own.
import { Router } from 'express';
import { COOKIES, cookieOptions } from '../cookies.js';
import { fail, clientIp, userAgent, str, deviceLabel, requireHttps } from '../http.js';
import { randomToken, sha256, sixDigitCode, safeEqual, shortId } from '../security/crypto.js';
import { verifyPassword, burnTime } from '../security/passwords.js';
import { verifyTotp, usedTotp, clockProblem, roughDuration } from '../security/totp.js';

const LOCKED = 'This account is locked after too many unsuccessful attempts. An administrator can unlock it.';
const STARTER_LOCKED = 'Too many wrong passwords for this new account. Ask an administrator for a new temporary password.';
export const maskPhone = (p) => (p ? `•••• ${String(p).replace(/\D/g, '').slice(-4)}` : null);

export function authRoutes(ctx) {
  const { db, settings, users, sessions, messaging, audit, config, guards, limit, passkeys } = ctx;
  const r = Router();
  const unknownTries = new Map();   // failed attempts for usernames that don't exist, so they lock like real ones

  const meta = (req) => ({ ip: clientIp(req) });
  const attemptsMsg = (left) => ` ${left} ${left === 1 ? 'attempt' : 'attempts'} left before the account is locked.`;

  /** A failed authenticator code: if a clock problem means no code can work, say so (and log it) instead of "isn't right". */
  function clockNote(req, user) {
    const p = clockProblem({ clientTime: Number(req.body?.clientTime), lastStep: user.totp_last_step });
    if (!p) return null;
    const d = roughDuration(p.seconds);
    if (p.kind === 'skew') {
      ctx.log?.warn?.(`Sign-in: ${user.username}'s device clock and the server's differ by ${p.seconds} s. Authenticator codes fail until the server's time is right.`);
      return `The server’s clock is ${d} ${p.seconds > 0 ? 'behind' : 'ahead of'} this device’s, so authenticator codes won’t match. Set the server’s time right (turn on automatic time), then try again.`;
    }
    ctx.log?.warn?.(`Sign-in: the server's clock went back ${p.seconds} s since ${user.username} last used a code; codes are refused until it catches up, or until \`homelab-portal unlock ${user.username}\`.`);
    return `The server’s clock has gone back since your last sign-in, so codes won’t be accepted for ${d}. An admin can clear this by unlocking the account.`;
  }

  /** A refused authenticator code. A code that was already used is a right code typed twice, so it doesn't count. */
  function refuseCode(req, user, code, stage) {
    const clock = clockNote(req, user);
    if (usedTotp(users.totpSecret(user), code, { lastStep: user.totp_last_step })) {
      audit.log('login.code_reused', { username: user.username, stage }, meta(req));
      fail(401, clock ? 'clock' : 'used', clock ?? 'That code was already used. Wait for the next one in your authenticator app (they change every 30 seconds), then enter that. This didn’t count as a wrong attempt.');
    }
    const left = failed(req, user, stage);
    fail(401, clock ? 'clock' : 'invalid', (clock ?? 'That code isn’t right. Use the newest code in your authenticator app; they change every 30 seconds.') + attemptsMsg(left), { attemptsLeft: left });
  }

  function challenge(req) {
    const token = req.cookies[COOKIES.login];
    const c = token && db.get('SELECT * FROM login_challenges WHERE id = ?', sha256(token));
    if (!c || c.expires_at < Date.now()) fail(401, 'restart', 'That sign-in took too long. Start again.');
    const user = users.byId(c.user_id);
    if (!user) fail(401, 'restart', 'Start again.');
    if (users.isLocked(user)) fail(423, 'locked', LOCKED);
    return { c, user };
  }
  function failed(req, user, stage) {
    const left = users.recordFailure(user);
    audit.log('login.failed', { username: user.username, stage, attemptsLeft: left }, meta(req));
    if (left <= 0) { audit.log('account.locked', { username: user.username }, meta(req)); sessions.endForUser(user.id, 'locked'); fail(423, 'locked', LOCKED); }
    return left;
  }
  function knownDevice(req, user) {
    const token = req.cookies[COOKIES.device];
    if (!token) return false;
    const d = db.get('SELECT * FROM devices WHERE id = ? AND user_id = ?', sha256(token), user.id);
    if (!d || Date.now() - d.created_at > settings.security().deviceTrustDays * 86400e3) return false;
    db.run('UPDATE devices SET last_used_at = ? WHERE id = ?', Date.now(), d.id);
    return true;
  }
  async function sendCode(c, user) {
    const code = sixDigitCode();
    db.run('UPDATE login_challenges SET sms_hash = ?, sms_expires = ?, sms_sent_at = ? WHERE id = ?', sha256(`${c.id}:${code}`), Date.now() + 5 * 60e3, Date.now(), c.id);
    const name = settings.site().name;
    await messaging.sendSms(user.phone, `${code} is your ${name} sign-in code. It expires in 5 minutes. Don't share it with anyone.`);
  }
  function startSession(req, res, user, method) {
    const token = sessions.create(user, { method, ip: clientIp(req), userAgent: userAgent(req) });
    res.cookie(COOKIES.session, token, cookieOptions(config, settings, { shared: true }));   // no expiry: ends with the browser
    users.update(user.id, { last_login_at: Date.now() });
    audit.log('login.success', { username: user.username, method, device: deviceLabel(userAgent(req)) }, { actor: user.username, ip: clientIp(req) });
  }

  function finishStarter(req, res, starter) {
    const token = randomToken();
    db.tx(() => {
      db.run('DELETE FROM signups WHERE starter_id = ?', starter.id);   // one sign-up per new account; the latest wins
      db.run('INSERT INTO signups (id, public_id, code, created_at, approved_at, starter_id, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        sha256(token), shortId(), 'starter', Date.now(), Date.now(), starter.id, clientIp(req), userAgent(req));
      db.run('UPDATE starters SET failed_attempts = 0 WHERE id = ?', starter.id);
    });
    res.cookie(COOKIES.signup, token, cookieOptions(config, settings, { path: '/api/signup', maxAge: 2 * 3600e3 }));
    audit.log('starter.signed_in', { username: starter.username }, { actor: starter.username, ip: clientIp(req) });
    res.json({ next: 'finish-account' });
  }

  r.post('/login', limit('login', 10, 60e3), async (req, res) => {
    requireHttps(req, config, settings.site().portalUrl);
    const username = str(req.body.username, 64).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 256) : '';
    if (!username || !password) fail(400, 'missing', 'Enter your username and password.');
    const user = users.byUsername(username);
    const max = settings.security().maxFailedAttempts;
    // An account an admin started: the temporary password opens the sign-up steps to finish it.
    const starter = !user && ctx.starters.active(username);
    if (starter) {
      if (starter.failed_attempts >= max) { await burnTime(password); fail(423, 'locked', STARTER_LOCKED); }
      if (await verifyPassword(password, starter.password_hash)) return finishStarter(req, res, starter);
      ctx.starters.failed(starter.id);
      const left = max - starter.failed_attempts - 1;
      audit.log('login.failed', { username, stage: 'password', newAccount: true, attemptsLeft: left }, meta(req));
      if (left <= 0) fail(423, 'locked', STARTER_LOCKED);
      fail(401, 'invalid', 'That username and password don’t match.' + attemptsMsg(left), { attemptsLeft: left });
    }
    if (!user) {
      await burnTime(password);
      const t = unknownTries.get(username) || { n: 0, at: 0 };
      if (Date.now() - t.at > 3600e3) t.n = 0;
      t.n += 1; t.at = Date.now(); unknownTries.set(username, t);
      audit.log('login.failed', { username, stage: 'password', unknownUser: true }, meta(req));
      if (t.n >= max) fail(423, 'locked', LOCKED);
      fail(401, 'invalid', 'That username and password don’t match.' + attemptsMsg(max - t.n), { attemptsLeft: max - t.n });
    }
    if (users.isLocked(user)) { await burnTime(password); fail(423, 'locked', LOCKED); }
    if (!(await verifyPassword(password, user.password_hash))) {
      const left = failed(req, user, 'password');
      fail(401, 'invalid', 'That username and password don’t match.' + attemptsMsg(left), { attemptsLeft: left });
    }
    if (user.status === 'unconfirmed') fail(403, 'unconfirmed', 'Confirm your email address first. Open the link we emailed you.');

    const known = knownDevice(req, user);
    const needSms = settings.security().smsOnNewDevice && messaging.smsEnabled() && !known && !!user.phone;
    const token = randomToken();
    const id = sha256(token);
    db.run('DELETE FROM login_challenges WHERE user_id = ?', user.id);
    db.run('INSERT INTO login_challenges (id, user_id, stage, method, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, user.id, needSms ? 'sms' : 'totp', needSms ? 'password + SMS + TOTP' : known ? 'password + TOTP (trusted device)' : 'password + TOTP', Date.now(), Date.now() + 10 * 60e3);
    res.cookie(COOKIES.login, token, cookieOptions(config, settings, { sameSite: 'strict', path: '/api/auth', maxAge: 10 * 60e3 }));
    if (needSms) {
      try { await sendCode({ id }, user); } catch (err) {
        audit.log('sms.failed', { username: user.username, error: String(err.message) }, meta(req));
        fail(502, 'sms_failed', 'We couldn’t send your text code. Try again in a moment, or ask an administrator.');
      }
    }
    res.json({ next: needSms ? 'sms' : 'totp', phone: needSms ? maskPhone(user.phone) : undefined, trustedDevice: known });
  });

  r.post('/sms/resend', limit('sms', 10, 60e3), async (req, res) => {
    const { c, user } = challenge(req);
    if (c.stage !== 'sms') fail(409, 'wrong_step', 'Start again.');
    if (Date.now() - (c.sms_sent_at || 0) < 30e3) fail(429, 'too_soon', 'Wait a few seconds before asking for another code.');
    try { await sendCode(c, user); } catch { fail(502, 'sms_failed', 'We couldn’t send your text code. Try again in a moment.'); }
    res.json({ ok: true });
  });

  r.post('/sms', limit('sms', 10, 60e3), (req, res) => {
    const { c, user } = challenge(req);
    if (c.stage !== 'sms') fail(409, 'wrong_step', 'Start again.');
    const code = str(req.body.code, 6);
    if (!c.sms_expires || c.sms_expires < Date.now()) fail(410, 'expired', 'That code expired. Ask for a new one.');
    if (!/^\d{6}$/.test(code) || !safeEqual(sha256(`${c.id}:${code}`), c.sms_hash)) {
      const left = failed(req, user, 'sms');
      fail(401, 'invalid', 'That code isn’t right.' + attemptsMsg(left), { attemptsLeft: left });
    }
    db.run("UPDATE login_challenges SET stage = 'totp', sms_hash = NULL, trust_device = ? WHERE id = ?", req.body.trustDevice === false ? 0 : 1, c.id);
    res.json({ next: 'totp' });
  });

  r.post('/totp', limit('totp', 10, 60e3), (req, res) => {
    const { c, user } = challenge(req);
    if (c.stage !== 'totp') fail(409, 'wrong_step', 'Start again.');
    const code = str(req.body.code, 6);
    const step = verifyTotp(users.totpSecret(user), code, { lastStep: user.totp_last_step });
    if (step == null) refuseCode(req, user, code, 'totp');
    users.setTotpStep(user.id, step);
    users.clearFailures(user.id);
    db.run('DELETE FROM login_challenges WHERE id = ?', c.id);
    res.clearCookie(COOKIES.login, { path: '/api/auth' });
    if (c.trust_device) {
      const dev = randomToken();
      db.run('INSERT INTO devices (id, user_id, created_at, last_used_at, user_agent) VALUES (?, ?, ?, ?, ?)', sha256(dev), user.id, Date.now(), Date.now(), userAgent(req));
      res.cookie(COOKIES.device, dev, cookieOptions(config, settings, { maxAge: settings.security().deviceTrustDays * 86400e3 }));
    }
    startSession(req, res, user, c.method);
    res.json({ ok: true, name: user.name, passkeys: passkeys.count(user.id) });
  });

  // ---- passkeys: one step instead of password + codes ----
  // A passkey is only unlocked with the person's face, fingerprint or device PIN, and only works on this
  // portal's own address, so it stands in for the password and every code (text and authenticator).
  const passkeyCookie = { sameSite: 'strict', path: '/api/auth/passkey', maxAge: 10 * 60e3 };

  r.post('/passkey/options', limit('passkey', 30, 60e3), async (req, res) => {
    requireHttps(req, config, settings.site().portalUrl);
    const token = randomToken();
    const options = await passkeys.authenticationOptions(sha256(token));
    res.cookie(COOKIES.passkey, token, cookieOptions(config, settings, passkeyCookie));
    res.json(options);
  });

  r.post('/passkey', limit('passkey', 30, 60e3), async (req, res) => {
    requireHttps(req, config, settings.site().portalUrl);
    const token = req.cookies[COOKIES.passkey];
    res.clearCookie(COOKIES.passkey, { path: passkeyCookie.path });
    let pk;
    try { pk = await passkeys.authenticate(token && sha256(token), 'signin', req.body?.response); } catch (err) {
      audit.log('login.failed', { stage: 'passkey', error: err.code }, meta(req));
      throw err;
    }
    const user = users.byId(pk.user_id);
    if (users.isLocked(user)) fail(423, 'locked', LOCKED);
    if (user.status === 'unconfirmed') fail(403, 'unconfirmed', 'Confirm your email address first. Open the link we emailed you.');
    if (user.status !== 'active') fail(403, 'inactive', 'This account can’t sign in right now. Ask an administrator.');
    users.clearFailures(user.id);
    startSession(req, res, user, 'passkey');
    res.json({ ok: true, name: user.name });
  });

  r.get('/session', (req, res) => {
    const a = guards.load(req);
    if (!a) return res.json({ user: null, reason: req._authReason || null });
    res.json({ user: users.publicView(a.user) });
  });

  r.post('/logout', (req, res) => {
    const a = guards.load(req);
    if (a) { sessions.end(a.session.id, 'signout'); audit.log('logout', {}, { actor: a.user.username, ip: clientIp(req) }); }
    res.clearCookie(COOKIES.session, cookieOptions(config, settings, { shared: true }));
    res.json({ ok: true });
  });

  // "Confirm it's you": a fresh authenticator code, or a passkey of this account. It lasts a few minutes
  // and is needed for the admin console and News Sender, and to add a passkey to an account that signed
  // in a while ago.
  async function confirmed(req, stage) {
    const user = users.byId(req.user.id);
    if (req.body?.passkey) {
      await passkeys.authenticate(`verify:${req.session.id}`, 'verify', req.body.passkey);
    } else {
      const code = str(req.body?.code, 6);
      const step = verifyTotp(users.totpSecret(user), code, { lastStep: user.totp_last_step });
      if (step == null) refuseCode(req, user, code, stage);
      users.setTotpStep(user.id, step);
    }
    users.clearFailures(user.id);
    sessions.elevate(req.session);
    return { ok: true, minutes: settings.security().elevationMinutes, method: req.body?.passkey ? 'passkey' : 'code' };
  }

  r.post('/verify/options', limit('passkey', 30, 60e3), guards.requireUser, async (req, res) => {
    if (!passkeys.count(req.user.id)) fail(409, 'no_passkeys', 'You don’t have a passkey yet. Use your authenticator code.');
    res.json(await passkeys.authenticationOptions(`verify:${req.session.id}`, { user: req.user }));
  });

  r.post('/verify', limit('totp', 10, 60e3), guards.requireUser, async (req, res) => {
    const out = await confirmed(req, 'verify');
    audit.log('account.verified', { method: out.method }, { actor: req.user.username, ip: clientIp(req) });
    res.json(out);
  });

  // Admin verification ("step-up") before the admin console or News Sender.
  r.post('/elevate', limit('totp', 10, 60e3), guards.requireAdmin, async (req, res) => {
    const out = await confirmed(req, 'elevation');
    audit.log('admin.elevated', { method: out.method }, { actor: req.user.username, ip: clientIp(req) });
    res.json(out);
  });

  return r;
}
