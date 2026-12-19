// Invite-only sign-up: code -> details (admin approves meanwhile) -> authenticator -> email confirmation.
// An account an admin started (see services/starters.js) enters here already approved, with its username fixed.
import { Router } from 'express';
import QRCode from 'qrcode';
import { COOKIES, cookieOptions } from '../cookies.js';
import { fail, clientIp, userAgent, str, requireHttps } from '../http.js';
import { randomToken, sha256, shortId } from '../security/crypto.js';
import { hashPassword, verifyPassword, passwordProblem } from '../security/passwords.js';
import { newTotpSecret, verifyTotp, otpauthUri, currentStep } from '../security/totp.js';
import { normalizePhone } from '../services/messaging.js';

export const USERNAME_RE = /^[a-z0-9._-]{3,24}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const maskEmail = (e) => { const [a, d] = String(e).split('@'); return `${(a || '')[0] || ''}•••@${d || ''}`; };

export function signupRoutes(ctx) {
  const { db, sealer, settings, users, messaging, audit, config, limit } = ctx;
  const r = Router();
  const cookie = (extra = {}) => cookieOptions(config, settings, { path: '/api/signup', maxAge: 2 * 3600e3, ...extra });

  function current(req) {
    const token = req.cookies[COOKIES.signup];
    const s = token && db.get('SELECT * FROM signups WHERE id = ?', sha256(token));
    if (!s) fail(404, 'no_signup', 'This sign-up isn’t active any more. Ask an administrator for a new code.');
    const starter = s.starter_id ? ctx.starters.byId(s.starter_id) : null;
    if (starter && starter.expires_at <= Date.now()) fail(410, 'expired', 'This new account’s temporary password has expired. Ask an administrator for a new one.');
    return { ...s, starter, details: s.details ? JSON.parse(s.details) : null };
  }
  /** A username someone else is already using or has been promised. */
  const usernameTaken = (username, s) => !!(users.byUsername(username)
    || db.all('SELECT details FROM signups WHERE id != ? AND details IS NOT NULL', s.id).some((x) => JSON.parse(x.details).username === username)
    || (ctx.starters.active(username) && s.starter?.username !== username));

  r.post('/start', limit('signup', 10, 60e3), (req, res) => {
    requireHttps(req, config, settings.site().portalUrl);
    const code = str(req.body.code, 19).toUpperCase();
    if (!/^[A-Z]{4}(-[A-Z]{4}){3}$/.test(code)) fail(400, 'format', 'Codes look like ABCD-EFGH-IJKL-MNOP.');
    const inv = db.get('SELECT * FROM invites WHERE code = ?', code);
    if (!inv || inv.used_at || inv.revoked_at || inv.claimed_by || inv.expires_at < Date.now()) {
      audit.log('signup.bad_code', {}, { ip: clientIp(req) });
      fail(400, 'invalid_code', 'That code isn’t valid or has expired. Ask an administrator for a new one.');
    }
    const token = randomToken();
    const publicId = shortId();
    db.tx(() => {
      db.run('UPDATE invites SET claimed_by = ? WHERE code = ?', publicId, code);
      db.run('INSERT INTO signups (id, public_id, code, created_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)', sha256(token), publicId, code, Date.now(), clientIp(req), userAgent(req));
    });
    // Kept for 14 days: the person may have to wait a while for approval, and the code can't be used twice.
    res.cookie(COOKIES.signup, token, cookie({ maxAge: 14 * 86400e3 }));
    audit.log('signup.started', { signup: publicId }, { ip: clientIp(req) });
    res.json({ ok: true });
  });

  r.get('/status', (req, res) => {
    const s = current(req);
    res.json({ approved: !!s.approved_at, denied: !!s.denied_at, hasDetails: !!s.details, starter: s.starter ? { username: s.starter.username } : null });
  });

  r.post('/details', limit('signup', 20, 60e3), async (req, res) => {
    const s = current(req);
    if (s.denied_at) fail(403, 'denied', 'An administrator declined this sign-up.');
    const v = {
      name: str(req.body.name, 80), email: str(req.body.email, 200).toLowerCase(), phone: normalizePhone(str(req.body.phone, 30)),
      username: s.starter ? s.starter.username : str(req.body.username, 24).toLowerCase(), newsletter: !!req.body.newsletter,
    };
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const bad = (field, message) => fail(400, 'invalid', message, { field });
    if (!v.name) bad('name', 'Enter your name.');
    if (!EMAIL_RE.test(v.email)) bad('email', 'Enter a valid email address.');
    if (!v.phone || v.phone.replace(/\D/g, '').length < 10) bad('phone', 'Enter a mobile number that can receive texts.');
    if (!USERNAME_RE.test(v.username)) bad('username', 'Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores.');
    if (usernameTaken(v.username, s)) bad('username', 'That username is taken.');
    if (users.byEmail(v.email)) bad('email', 'There’s already an account with that email.');
    const pw = passwordProblem(password);
    if (pw) bad('password', pw);
    if (s.starter && await verifyPassword(password, s.starter.password_hash)) bad('password', 'Choose a new password of your own, not the temporary one.');
    db.run('UPDATE signups SET details = ?, password_hash = ? WHERE id = ?', JSON.stringify(v), await hashPassword(password), s.id);
    res.json({ approved: !!s.approved_at });
  });

  r.post('/totp/begin', async (req, res) => {
    const s = current(req);
    if (!s.approved_at || !s.details) fail(409, 'not_ready', 'Waiting for approval.');
    let secret = s.totp_secret ? sealer.open(s.totp_secret) : null;
    if (!secret) { secret = newTotpSecret(); db.run('UPDATE signups SET totp_secret = ? WHERE id = ?', sealer.seal(secret), s.id); }
    const uri = otpauthUri({ secret, account: s.details.username, issuer: settings.site().name });
    res.json({ secret, uri, qr: await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) });
  });

  r.post('/totp/verify', limit('signup', 20, 60e3), async (req, res) => {
    const s = current(req);
    if (!s.approved_at || !s.details || !s.totp_secret) fail(409, 'not_ready', 'Set up your authenticator first.');
    const secret = sealer.open(s.totp_secret);
    if (verifyTotp(secret, str(req.body.code, 6)) == null) fail(401, 'invalid', 'That code doesn’t match. Check the key was entered exactly, then try the newest code.');
    const d = s.details;
    if (users.byUsername(d.username)) fail(409, 'taken', 'That username was just taken. Go back and pick another.');
    if (users.byEmail(d.email)) fail(409, 'taken', 'There’s already an account with that email. Go back and use another.');
    const mailOn = messaging.mailEnabled();
    const emailToken = randomToken();
    const user = await users.create({
      username: d.username, name: d.name, email: d.email, phone: d.phone, passwordHash: s.password_hash, totpSecret: secret,
      newsletter: d.newsletter, status: mailOn ? 'unconfirmed' : 'active', emailToken: mailOn ? sha256(emailToken) : null,
      role: s.starter ? s.starter.role : 'user',
    });
    users.setTotpStep(user.id, currentStep());
    db.tx(() => {
      db.run('UPDATE invites SET used_at = ? WHERE code = ?', Date.now(), s.code);
      db.run('DELETE FROM signups WHERE id = ?', s.id);
      if (s.starter) ctx.starters.remove(s.starter.id);   // the temporary password stops working
    });
    res.clearCookie(COOKIES.signup, { path: '/api/signup' });
    audit.log('account.created', { username: user.username, ...(s.starter ? { startedBy: s.starter.created_by } : {}) }, { actor: user.username, ip: clientIp(req) });
    let emailSent = false;
    if (mailOn) {
      const site = settings.site();
      try {
        await messaging.sendMail({
          to: user.email, subject: `Confirm your ${site.name} account`,
          text: `Hi ${user.name.split(' ')[0]},\n\nConfirm your email address to finish setting up your ${site.name} account:\n\n${site.portalUrl}/confirm-email?token=${emailToken}\n\nThe link works for 48 hours. If you didn't ask for an account, ignore this email.\n\n${site.name}`,
        });
        emailSent = true;
      } catch (err) { audit.log('mail.failed', { to: user.email, error: String(err.message) }); }
    }
    res.json({ ok: true, needsConfirmation: mailOn, emailSent, email: maskEmail(user.email) });
  });

  r.post('/confirm', limit('signup', 20, 60e3), (req, res) => {
    const token = str(req.body.token, 100);
    const user = token && db.get("SELECT * FROM users WHERE email_token = ? AND status = 'unconfirmed'", sha256(token));
    if (!user || Date.now() - user.created_at > 48 * 3600e3) fail(400, 'invalid', 'That link is invalid or has expired. Ask an administrator to confirm your account.');
    users.update(user.id, { status: 'active', email_token: null });
    audit.log('email.confirmed', { username: user.username }, { actor: user.username, ip: clientIp(req) });
    res.json({ ok: true });
  });

  return r;
}
