// Messages: private one-to-one chat between people who have it turned on (themselves, or an admin for them).
// There's deliberately no admin route here or in admin.js that returns message contents or who talks to whom.
import { Router } from 'express';
import { fail, clientIp, str, HttpError } from '../http.js';
import { MAX_MESSAGE } from '../services/messages.js';

export function messagesRoutes(ctx) {
  const { users, apps, audit, guards, limit } = ctx;
  const r = Router();
  r.use(guards.requireUser);
  // Removing the Messages app in the admin console turns messaging off for everyone.
  r.use((req, _res, next) => (apps.byId('messages')?.roles.includes(req.user.role) ? next() : next(new HttpError(404, 'no_messages', 'Messages isn’t available on this server.'))));

  const reachable = (u) => !!u.messages_on && u.status === 'active';
  const person = (u) => ({ username: u.username, name: u.name, on: reachable(u) });
  const other = (req) => {
    const u = users.byUsername(req.params.username);
    if (!u || u.id === req.user.id) fail(404, 'not_found', 'There’s nobody with that username.');
    return u;
  };

  r.get('/', (req, res) => {
    const me = req.user;
    res.json({
      on: !!me.messages_on,
      unread: ctx.messages.unread(me.id),
      conversations: ctx.messages.conversations(me.id).map((c) => {
        const u = users.byId(c.other);
        return u && { with: person(u), last: c.last, unread: c.unread };
      }).filter(Boolean),
    });
  });

  r.get('/unread', (req, res) => res.json({ on: !!req.user.messages_on, unread: ctx.messages.unread(req.user.id) }));

  r.put('/on', (req, res) => {
    const on = !!req.body.on;
    users.update(req.user.id, { messages_on: on ? 1 : 0 });
    audit.log(on ? 'messages.turned_on' : 'messages.turned_off', { username: req.user.username }, { actor: req.user.username, ip: clientIp(req) });
    res.json({ on });
  });

  // Who I can start a conversation with: everyone else who has Messages on. Only for people who have it on too.
  r.get('/people', (req, res) => {
    if (!req.user.messages_on) fail(409, 'off', 'Turn on Messages to see who you can message.');
    res.json({ people: users.all().filter((u) => u.id !== req.user.id && reachable(u)).map(person).sort((a, b) => a.name.localeCompare(b.name)) });
  });

  r.get('/with/:username', (req, res) => {
    const u = other(req);
    const after = Math.max(0, Number(req.query.after) || 0);
    const messages = ctx.messages.thread(req.user.id, u.id, { after });
    ctx.messages.markRead(req.user.id, u.id);
    res.json({ with: person(u), canSend: reachable(req.user) && reachable(u), seenUpTo: ctx.messages.lastRead(req.user.id, u.id), messages });
  });

  r.post('/with/:username', limit('message', 30, 60e3), (req, res) => {
    const u = other(req);
    if (!req.user.messages_on) fail(409, 'off', 'Turn on Messages to send messages.');
    if (!reachable(u)) fail(409, 'unavailable', `${u.name} isn’t taking messages right now.`);
    const raw = typeof req.body.text === 'string' ? req.body.text : '';
    if (raw.length > MAX_MESSAGE * 2) fail(400, 'too_long', `Messages can be up to ${MAX_MESSAGE.toLocaleString('en-US')} characters.`);
    const text = str(raw, MAX_MESSAGE * 2);
    if (!text) fail(400, 'empty', 'Type a message first.');
    if (text.length > MAX_MESSAGE) fail(400, 'too_long', `Messages can be up to ${MAX_MESSAGE.toLocaleString('en-US')} characters.`);
    res.json({ message: ctx.messages.send(req.user.id, u.id, text) });
  });

  return r;
}
