// First-run setup wizard API. Only works until setup is finished, and only with the setup code
// printed in the server log (run `homelab-portal setup-code` to make a new one).
import os from 'node:os';
import { Router } from 'express';
import QRCode from 'qrcode';
import { fail, clientIp, str, HttpError } from '../http.js';
import { setupCode, sha256, safeEqual } from '../security/crypto.js';
import { passwordProblem, hashPassword } from '../security/passwords.js';
import { newTotpSecret, verifyTotp, otpauthUri, currentStep } from '../security/totp.js';
import { normalizePhone } from '../services/messaging.js';
import { PRESETS, caddyfile } from '../services/apps.js';
import { USERNAME_RE, EMAIL_RE } from './signup.js';
import { smsConfig as validateSms, mailConfig as validateMail } from '../services/validate.js';

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const UPSTREAM_RE = /^(https?:\/\/)?[a-z0-9.\-[\]:]+(:\d{1,5})?(\/[^\s]*)?$/i;

export function newSetupCode(settings) {
  const code = setupCode();
  settings.set('setupCode', { hash: sha256(code), createdAt: Date.now() });
  return code;
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '192.168.1.10';
}

export function setupRoutes(ctx) {
  const { settings, users, apps, messaging, audit, config, limit } = ctx;
  const r = Router();
  const needed = () => !settings.site().setupComplete;

  const requireCode = [limit('setup', 30, 10 * 60e3), (req, _res, next) => {
    if (!needed()) return next(new HttpError(410, 'done', 'Setup is already finished.'));
    const saved = settings.get('setupCode');
    const given = sha256(str(req.get('x-setup-code'), 20).toUpperCase());
    if (!saved || !safeEqual(saved.hash, given)) return next(new HttpError(401, 'bad_code', 'That setup code isn’t right. Find it in the server log.'));
    next();
  }];

  r.get('/state', (req, res) => {
    res.json({ needed: needed(), siteName: settings.site().name, demoUrl: config.demoHost ? `https://${config.demoHost}/` : null, defaults: { serverIp: lanAddress(), presets: Object.fromEntries(Object.entries(PRESETS).filter(([k]) => k !== 'custom').map(([k, p]) => [k, { name: p.name, subdomain: p.subdomain, port: p.port, path: p.path || '' }])) } });
  });
  r.post('/check', requireCode, (req, res) => res.json({ ok: true }));

  r.post('/totp', requireCode, async (req, res) => {
    const secret = newTotpSecret();
    const account = str(req.body.username, 24) || 'owner';
    const uri = otpauthUri({ secret, account, issuer: str(req.body.siteName, 60) || 'Homelab Portal' });
    res.json({ secret, uri, qr: await QRCode.toString(uri, { type: 'svg', margin: 1 }) });
  });

  const smsConfig = (b) => validateSms(b, { env: config.env });
  const mailConfig = (b) => validateMail(b, { env: config.env });
  let verifiedSecret = null;   // the owner's authenticator, checked when they typed the code

  r.post('/verify-totp', requireCode, (req, res) => {
    const secret = String(req.body.secret || '');
    if (!/^[A-Z2-7]{32}$/.test(secret) || verifyTotp(secret, str(req.body.code, 6)) == null) fail(400, 'invalid', 'That code doesn’t match. Check the key was added exactly, then try the newest code.');
    verifiedSecret = secret;
    res.json({ ok: true });
  });

  r.post('/test-sms', requireCode, async (req, res) => {
    const cfg = smsConfig(req.body.sms);
    try { await messaging.sendSms(str(req.body.phone, 30), 'This is a test text from your new homelab portal. Text codes work!', cfg); }
    catch (err) { fail(502, 'sms_failed', `That didn’t work: ${err.message}`); }
    res.json({ ok: true });
  });
  r.post('/test-email', requireCode, async (req, res) => {
    const cfg = mailConfig(req.body.mail);
    try { await messaging.sendMail({ to: str(req.body.to, 200), subject: 'Test email from your homelab portal', text: 'If you can read this, email works.' }, cfg); }
    catch (err) { fail(502, 'mail_failed', `That didn’t work: ${err.message}`); }
    res.json({ ok: true });
  });

  r.post('/complete', requireCode, async (req, res) => {
    const b = req.body;
    // --- site ---
    const name = str(b.site?.name, 60) || 'Homelab Portal';
    const domain = str(b.site?.domain, 200).toLowerCase().replace(/^\.+|\.+$/g, '');
    const portalHost = str(b.site?.portalHost, 253).toLowerCase() || domain;
    const local = config.env !== 'production' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(portalHost);
    if (!local && (!HOST_RE.test(domain) || !HOST_RE.test(portalHost))) fail(400, 'invalid', 'Enter your domain, like example.com.', { step: 'site' });
    if (!local && portalHost !== domain && !portalHost.endsWith('.' + domain)) fail(400, 'invalid', `The portal address has to be ${domain} or a subdomain of it.`, { step: 'site' });
    const serverIp = str(b.site?.serverIp, 100) || lanAddress();
    const portalUrl = `${local ? 'http' : 'https'}://${portalHost}`;
    // --- owner ---
    const o = b.owner || {};
    const owner = { name: str(o.name, 80), username: str(o.username, 24).toLowerCase(), email: str(o.email, 200).toLowerCase(), phone: normalizePhone(str(o.phone, 30)) };
    if (!owner.name) fail(400, 'invalid', 'Enter your name.', { step: 'owner' });
    if (!USERNAME_RE.test(owner.username)) fail(400, 'invalid', 'Usernames are 3–24 characters: letters, numbers, dots, dashes or underscores.', { step: 'owner' });
    if (!EMAIL_RE.test(owner.email)) fail(400, 'invalid', 'Enter a valid email address.', { step: 'owner' });
    const pw = passwordProblem(o.password);
    if (pw) fail(400, 'invalid', pw, { step: 'owner' });
    if (!/^[A-Z2-7]{32}$/.test(String(o.totpSecret || ''))) fail(400, 'invalid', 'Set up your authenticator app first.', { step: 'owner' });
    const step = o.totpSecret === verifiedSecret ? currentStep() - 2 : verifyTotp(o.totpSecret, str(o.totpCode, 6));
    if (step == null) fail(400, 'invalid', 'That authenticator code doesn’t match. Try the newest one.', { step: 'owner' });
    // --- messaging ---
    const sms = smsConfig(b.sms);
    const mail = mailConfig(b.mail);
    if (sms.provider !== 'none' && !owner.phone) fail(400, 'invalid', 'Add your mobile number so text codes can reach you.', { step: 'owner' });
    // --- apps ---
    const chosen = [];
    for (const [key, a] of Object.entries(b.apps || {})) {
      if (!PRESETS[key] || key === 'custom' || !a?.enabled) continue;
      const p = PRESETS[key];
      const upstream = str(a.upstream, 200) || `${serverIp}:${p.port}`;
      if (!UPSTREAM_RE.test(upstream)) fail(400, 'invalid', `${p.name}: enter an address like ${serverIp}:${p.port}.`, { step: 'apps' });
      const sub = (str(a.subdomain, 63) || p.subdomain).toLowerCase();
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(sub)) fail(400, 'invalid', `${p.name}: the subdomain can only use letters, numbers and dashes.`, { step: 'apps' });
      chosen.push({ key, upstream, subdomain: sub });
    }
    const chat = b.chat?.enabled ? { ollamaUrl: str(b.chat.ollamaUrl, 200) || `http://${serverIp}:11434`, model: str(b.chat.model, 80) || 'qwen2.5' } : null;
    if (chat) { try { new URL(chat.ollamaUrl); } catch { fail(400, 'invalid', 'Enter the Ollama address, like http://192.168.1.20:11434.', { step: 'apps' }); } }
    const lockoutMode = b.security?.lockoutMode === 'cooldown' ? 'cooldown' : 'admin';
    const quotas = { nextcloudGb: Number(b.quotas?.nextcloudGb) > 0 ? Number(b.quotas.nextcloudGb) : 20, immichGb: Number(b.quotas?.immichGb) > 0 ? Number(b.quotas.immichGb) : 50, aiCredits: Number.isInteger(Number(b.quotas?.aiCredits)) && Number(b.quotas.aiCredits) >= 0 ? Number(b.quotas.aiCredits) : 1000 };
    const acmeEmail = str(b.site?.acmeEmail, 200).toLowerCase() || owner.email;

    // --- save everything ---
    settings.set('quotas', quotas);
    const passwordHash = await hashPassword(o.password);
    ctx.db.tx(() => {
      const user = users.insert({ ...owner, passwordHash, totpSecret: o.totpSecret, role: 'owner', status: 'active', newsletter: true });
      users.setTotpStep(user.id, step);
      settings.set('security', { lockoutMode, maxFailedAttempts: Math.min(20, Math.max(3, Number(b.security?.maxFailedAttempts) || 3)), idleMinutes: Math.min(1440, Math.max(5, Number(b.security?.idleMinutes) || 120)) });
      if (chat) settings.set('chat', chat);
      settings.setSecret('sms', sms);
      settings.setSecret('mail', mail);
      for (const c of chosen) apps.addPreset(c.key, { domain, upstream: c.upstream, subdomain: c.subdomain });
      if (chat) apps.addBuiltin('chat');
      apps.addBuiltin('admin');
      apps.addBuiltin('news');
      apps.addBuiltin('messages');
      settings.set('builtinMessages', true);
      settings.set('site', { name, domain, portalUrl, cookieDomain: local ? null : domain, serverIp, acmeEmail, setupComplete: true, setupAt: Date.now() });
      ctx.db.run("DELETE FROM settings WHERE key = 'setupCode'");
    });
    ctx.news.post({ sender: `news@${domain}`, subject: `Welcome to ${name}`, body: `This is where news from ${name} shows up. Anything sent in the newsletter is posted here too, so you won’t miss it even if you don’t get the emails.` });
    audit.log('setup.completed', { apps: chosen.map((c) => c.key), sms: sms.provider, mail: mail.provider }, { actor: owner.username, ip: clientIp(req) });
    await ctx.onSetupComplete?.();
    res.json({ ok: true, portalUrl, caddyfile: caddyfile({ portalUrl, portalUpstream: config.portalUpstream, email: acmeEmail, apps: apps.all(), demoHost: config.demoHost }) });
  });

  return r;
}
