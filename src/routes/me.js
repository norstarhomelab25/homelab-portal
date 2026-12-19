// The signed-in user: profile, preferences, news feed, newsletter opt-in, trusted device, chat.
import { Router } from 'express';
import { COOKIES } from '../cookies.js';
import { fail, clientIp, str } from '../http.js';
import { sha256 } from '../security/crypto.js';

export function meRoutes(ctx) {
  const { db, settings, users, apps, news, sessions, audit, guards, limit } = ctx;
  const r = Router();
  r.use(guards.requireUser);

  r.get('/me', (req, res) => {
    const devCookie = req.cookies[COOKIES.device];
    const trusted = !!(devCookie && db.get('SELECT 1 FROM devices WHERE id = ? AND user_id = ?', sha256(devCookie), req.user.id));
    res.json({
      user: users.publicView(req.user),
      session: { method: req.session.method, startedAt: req.session.created_at, elevated: sessions.isElevated(req.session), trustedDevice: trusted },
      apps: apps.visibleTo(req.user).map((a) => ({ id: a.id, name: a.name, description: a.description, icon: a.icon, kind: a.kind, url: a.url, adminOnly: !a.roles.includes('user') })),
      site: { name: settings.site().name },
      messages: apps.byId('messages')?.roles.includes(req.user.role) ? { on: !!req.user.messages_on, unread: ctx.messages.unread(req.user.id) } : null,
      security: { idleMinutes: settings.security().idleMinutes },
    });
  });

  r.post('/session/ping', (req, res) => res.json({ ok: true }));   // presence heartbeat from open portal pages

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
