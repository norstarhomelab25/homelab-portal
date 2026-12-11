// Forward-auth endpoint for the reverse proxy. Caddy calls it before passing a request to an app;
// a 2xx lets the request through (with Remote-* headers), anything else goes back to the browser.
import { Router } from 'express';
import { COOKIES } from '../cookies.js';

export function gatewayRoutes(ctx) {
  const { settings, sessions, apps } = ctx;
  const r = Router();
  r.get('/verify', (req, res) => {
    const portal = settings.site().portalUrl;
    const host = String(req.get('x-forwarded-host') || '').split(',')[0].trim();
    const method = String(req.get('x-forwarded-method') || 'GET').toUpperCase();
    const app = apps.forHost(host);
    // ?redirect=false: answer 401/403 instead of redirecting (nginx auth_request treats a redirect as an error).
    const redirect = req.query.redirect !== 'false';
    const deny = (reason, status) => {
      if (redirect && (method === 'GET' || method === 'HEAD')) {
        const to = new URL('/blocked', portal);
        to.searchParams.set('reason', reason);
        if (host) to.searchParams.set('host', host);
        return res.redirect(302, to.href);
      }
      res.status(status).json({ error: reason });
    };
    const a = sessions.resolve(req.cookies[COOKIES.session]);
    if (!a.session) return deny(a.reason === 'revoked' ? 'revoked' : a.reason === 'expired' ? 'expired' : 'signed-out', 401);
    if (!app) return deny('unknown-app', 403);
    if (!app.roles.includes(a.user.role)) return deny('forbidden', 403);
    sessions.touch(a.session, { activity: true });
    res.set({
      'Remote-User': a.user.username,
      'Remote-Name': a.user.name.replace(/[^\x20-\x7e]/g, ''),
      'Remote-Email': a.user.email,
      'Remote-Groups': a.user.role === 'user' ? 'users' : `users,admins${a.user.role === 'owner' ? ',owners' : ''}`,
      'Cache-Control': 'no-store',
    });
    res.status(200).end();
  });
  return r;
}
