// The signed-in user: profile, preferences, news feed, newsletter opt-in, trusted device, passkeys, chat.
import { Router } from 'express';
import { COOKIES } from '../cookies.js';
import { fail, clientIp, str, userAgent, deviceLabel } from '../http.js';
import { sha256 } from '../security/crypto.js';

export function meRoutes(ctx) {
  const { db, settings, users, apps, news, sessions, audit, guards, limit, passkeys } = ctx;
  const r = Router();
  r.use(guards.requireUser);

  r.get('/me', (req, res) => {
    const devCookie = req.cookies[COOKIES.device];
    const trusted = !!(devCookie && db.get('SELECT 1 FROM devices WHERE id = ? AND user_id = ?', sha256(devCookie), req.user.id));
    res.json({
      user: users.publicView(req.user),
      session: { method: req.session.method, startedAt: req.session.created_at, elevated: sessions.isElevated(req.session), trustedDevice: trusted },
      passkeys: passkeys.forUser(req.user.id).map(passkeys.publicView),
      apps: apps.visibleTo(req.user).map((a) => ({ id: a.id, name: a.name, description: a.description, icon: a.icon, kind: a.kind, url: a.url, adminOnly: !a.roles.includes('user') })),
      site: { name: settings.site().name },
      messages: apps.byId('messages')?.roles.includes(req.user.role) ? { on: !!req.user.messages_on, unread: ctx.messages.unread(req.user.id) } : null,
      security: { idleMinutes: settings.security().idleMinutes },
    });
  });

  r.post('/session/ping', (req, res) => res.json({ ok: true }));   // presence heartbeat from open portal pages

  // The launcher's tour: its steps, and the videos an administrator uploaded for them.
  r.get('/tour', (req, res) => res.json({ steps: ctx.tour.list().map(({ id, title, video }) => ({ id, title, video: video ? { url: video.url, type: video.type } : null })) }));
  r.get('/tour/videos/:id', (req, res, next) => {
    const v = ctx.tour.video(req.params.id);
    if (!v) fail(404, 'not_found', 'That step has no video yet.');
    res.set('Cache-Control', 'private, max-age=86400');   // the address changes with every upload
    res.sendFile(v.path, { cacheControl: false, headers: { 'Content-Type': v.type } }, (err) => { if (err && !res.headersSent) next(err); });
  });

  r.put('/me/prefs', (req, res) => {
    const prefs = { h24: !!req.body.h24, motion: !!req.body.motion, newTab: req.body.newTab !== false };   // new tab is on unless turned off
    users.update(req.user.id, { prefs: JSON.stringify(prefs) });
    res.json({ prefs });
  });

  r.put('/me/newsletter', (req, res) => {
    users.update(req.user.id, { newsletter: req.body.subscribed ? 1 : 0 });
    audit.log(req.body.subscribed ? 'newsletter.subscribed' : 'newsletter.unsubscribed', {}, { actor: req.user.username, ip: clientIp(req) });
    res.json({ subscribed: !!req.body.subscribed });
  });

  r.post('/me/forget-device', (req, res) => {
    const token = req.cookies[COOKIES.device];
    if (token) db.run('DELETE FROM devices WHERE id = ? AND user_id = ?', sha256(token), req.user.id);
    res.clearCookie(COOKIES.device, { path: '/' });
    audit.log('device.forgotten', {}, { actor: req.user.username, ip: clientIp(req) });
    res.json({ ok: true });
  });

  // ---- passkeys ----
  // Adding one needs a recent proof that it's really this person (a sign-in or a code in the last few
  // minutes), so someone who finds an unlocked computer can't quietly add their own.
  const FRESH_MS = 10 * 60e3;
  const fresh = (s) => sessions.isElevated(s) || Date.now() - s.created_at < FRESH_MS;
  const pkList = (req) => {
    const list = passkeys.forUser(req.user.id);
    // The ids and handle let the browser tell the password manager which of its passkeys still work here.
    return { passkeys: list.map(passkeys.publicView), rpId: passkeys.rp().rpID, userHandle: passkeys.userHandle(req.user), credentialIds: list.map((p) => p.credential_id) };
  };
  const pkName = (v) => str(v, 60).replace(/[\u0000-\u001f]/g, '');

  r.get('/me/passkeys', (req, res) => res.json({ ...pkList(req), fresh: fresh(req.session) }));

  r.post('/me/passkeys/options', limit('passkey', 30, 60e3), async (req, res) => {
    if (!fresh(req.session)) fail(403, 'verify_required', 'Enter your authenticator code first.', { passkeys: passkeys.count(req.user.id) });
    res.json(await passkeys.registrationOptions(req.user, `register:${req.session.id}`));
  });

  r.post('/me/passkeys', limit('passkey', 30, 60e3), async (req, res) => {
    const name = pkName(req.body?.name) || null;
    const ua = userAgent(req);
    const pk = await passkeys.register(req.user, `register:${req.session.id}`, req.body?.response, { name });
    // No name of its own (an unknown password manager or a security key)? Call it after this browser: "Safari on iOS".
    if (!name && pk.name === 'Passkey' && deviceLabel(ua) !== 'Browser on unknown OS') passkeys.rename(req.user.id, pk.id, deviceLabel(ua));
    audit.log('passkey.added', { name: passkeys.get(req.user.id, pk.id).name, synced: !!pk.backed_up }, { actor: req.user.username, ip: clientIp(req) });
    res.json({ added: passkeys.publicView(passkeys.get(req.user.id, pk.id)), ...pkList(req) });
  });

  r.patch('/me/passkeys/:id', (req, res) => {
    const name = pkName(req.body?.name);
    if (!name) fail(400, 'invalid', 'Give the passkey a name.');
    if (!passkeys.rename(req.user.id, req.params.id, name)) fail(404, 'not_found', 'That passkey isn’t on your account.');
    res.json(pkList(req));
  });

  r.delete('/me/passkeys/:id', (req, res) => {
    const pk = passkeys.get(req.user.id, req.params.id);
    if (!pk || !passkeys.remove(req.user.id, pk.id)) fail(404, 'not_found', 'That passkey isn’t on your account.');
    audit.log('passkey.removed', { name: pk.name }, { actor: req.user.username, ip: clientIp(req) });
    res.json(pkList(req));
  });

  r.get('/news', (req, res) => res.json({ items: news.forUser(req.user.id) }));
  r.post('/news/read', (req, res) => {
    news.markRead(req.user.id, Array.isArray(req.body.ids) ? req.body.ids.map(String) : []);
    res.json({ ok: true });
  });

  // Chat through Ollama on the LAN. Ollama has no login of its own, so it should only be reachable from here.
  r.post('/chat', limit('chat', 30, 60e3), async (req, res) => {
    const chat = settings.get('chat', {});
    if (!chat.ollamaUrl || !apps.byId('chat')?.roles.includes(req.user.role)) fail(404, 'no_chat', 'Chat isn’t set up on this server.');
    const credits = users.credits(req.user);
    if (credits.limit != null && credits.left <= 0) fail(402, 'no_credits', 'You’ve used all your AI credits for this month. They reset on the 1st.');
    const messages = (Array.isArray(req.body.messages) ? req.body.messages : []).slice(-20)
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: str(m.content, 8000) })).filter((m) => m.content);
    if (!messages.length) fail(400, 'empty', 'Type a message first.');
    let reply;
    try {
      const resp = await fetch(new URL('/api/chat', chat.ollamaUrl), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: chat.model || 'qwen2.5', messages, stream: false }), signal: AbortSignal.timeout(120000),
      });
      if (!resp.ok) throw new Error(`Ollama answered ${resp.status}`);
      reply = (await resp.json()).message?.content || '';
    } catch (err) {
      audit.log('chat.failed', { error: String(err.message) }, { actor: req.user.username });
      fail(502, 'chat_failed', 'The AI server didn’t answer. Try again in a moment.');
    }
    users.spendCredit(req.user);
    res.json({ reply, credits: users.credits(users.byId(req.user.id)) });
  });

  return r;
}
