// Builds the portal: database, services and HTTP routes. Used by server.js, the CLI and the tests.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { openDatabase } from './db.js';
import { createSealer } from './security/crypto.js';
import { createLimiter } from './security/ratelimit.js';
import { HttpError } from './http.js';
import { parseCookies } from './cookies.js';
import { createSettings } from './services/settings.js';
import { createAudit } from './services/audit.js';
import { createUsers } from './services/users.js';
import { createSessions } from './services/sessions.js';
import { createMessaging } from './services/messaging.js';
import { createApps } from './services/apps.js';
import { createNews } from './services/news.js';
import { createStarters } from './services/starters.js';
import { createMessages } from './services/messages.js';
import { createGuards } from './routes/guards.js';
import { authRoutes } from './routes/auth.js';
import { signupRoutes } from './routes/signup.js';
import { meRoutes } from './routes/me.js';
import { messagesRoutes } from './routes/messages.js';
import { adminRoutes } from './routes/admin.js';
import { setupRoutes } from './routes/setup.js';
import { gatewayRoutes } from './routes/gateway.js';
import { createOidc } from './oidc/provider.js';
import { demoHandler } from './demo.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
  "connect-src 'self'", "frame-ancestors 'none'", "form-action 'self'", "base-uri 'none'", "object-src 'none'",
].join('; ');

export function createContext(config, { log = console } = {}) {
  const db = openDatabase(config.dataDir);
  const sealer = createSealer(config.secretKey);
  const settings = createSettings(db, sealer);
  const memory = config.env === 'test' ? { sms: [], mail: [] } : null;
  const ctx = { config, db, sealer, settings, log, memory };
  ctx.audit = createAudit(db);
  ctx.users = createUsers(db, sealer, settings);
  ctx.sessions = createSessions(db, settings);
  ctx.messaging = createMessaging(settings, { log, memory });
  ctx.apps = createApps(db, sealer);
  ctx.apps.repairExtras();
  ctx.news = createNews(db);
  ctx.starters = createStarters(db);
  ctx.messages = createMessages(db, sealer);
  // Installs from before Messages existed get its tile once; removing it in the admin console then sticks.
  if (settings.site().setupComplete && !settings.get('builtinMessages')) { ctx.apps.addBuiltin('messages'); settings.set('builtinMessages', true); }
  ctx.guards = createGuards(ctx);
  ctx.limit = createLimiter({ factor: config.env === 'test' && !config.strictLimits ? 100 : 1 });
  ctx.oidc = null;
  ctx.startOidc = () => { ctx.oidc = settings.site().setupComplete ? createOidc(ctx) : null; };
  ctx.onSetupComplete = () => ctx.startOidc();
  return ctx;
}

export function createApp(ctx) {
  const { config, settings } = ctx;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Opener-Policy': 'same-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' });
    if (!req.path.startsWith('/oidc/')) res.set('Content-Security-Policy', CSP);
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // The demo host gets the static demo page and nothing else: no API, no sign-in, no single sign-on.
  if (config.demoHost) {
    const demo = demoHandler(ctx, PUBLIC);
    app.use((req, res, next) => (req.hostname?.toLowerCase() === config.demoHost ? demo(req, res) : next()));
  }

  // Single sign-on. Mounted once setup has given the portal its address.
  app.use('/oidc', (req, res, next) => (ctx.oidc ? ctx.oidc.callback(req, res) : next(new HttpError(404, 'not_found', 'Single sign-on isn’t ready until setup is finished.'))));
  app.get('/oidc-interaction/:uid', (req, res, next) => (ctx.oidc ? ctx.oidc.interaction(req, res, next) : next()));

  app.use('/api', express.json({ limit: '200kb' }));
  // CSRF: state-changing API calls must come from our own pages (custom header + same-origin check).
  app.use('/api', (req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('x-requested-with') !== 'portal') return next(new HttpError(403, 'csrf', 'Request blocked.'));
    const origin = req.get('origin');
    if (origin) {
      let host; try { host = new URL(origin).host; } catch { host = null; }
      if (host !== req.get('x-forwarded-host')?.split(',')[0].trim() && host !== req.get('host')) return next(new HttpError(403, 'csrf', 'Request blocked.'));
    }
    next();
  });
  app.use('/api/setup', setupRoutes(ctx));
  app.use('/api', (req, _res, next) => (settings.site().setupComplete ? next() : next(new HttpError(503, 'setup_required', 'Finish setup first.'))));
  app.use('/api/auth', authRoutes(ctx));
  app.use('/api/signup', signupRoutes(ctx));
  app.use('/api/gateway', gatewayRoutes(ctx));
  app.use('/api/admin', adminRoutes(ctx));
  app.use('/api/messages', messagesRoutes(ctx));
  app.use('/api', meRoutes(ctx));
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'not_found', 'No such endpoint.')));

  app.use('/assets', express.static(path.join(PUBLIC, 'assets'), { maxAge: config.env === 'production' ? '1d' : 0, index: false }));
  app.get('/favicon.svg', (_req, res) => res.sendFile(path.join(PUBLIC, 'favicon.svg')));
  // Every other GET is the single-page app; it decides what to show.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC, 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.parse.failed') err = new HttpError(400, 'bad_json', 'Invalid request.');
    const status = err.status || 500;
    if (status >= 500 && !(err instanceof HttpError)) ctx.log.error(err);
    if (err.extra?.retryAfter) res.set('Retry-After', String(err.extra.retryAfter));
    res.status(status).json({ error: err.code || 'server_error', message: err instanceof HttpError ? err.message : 'Something went wrong on the server.', ...(err.extra || {}) });
  });
  return app;
}
