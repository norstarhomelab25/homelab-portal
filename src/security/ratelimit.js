// Fixed-window rate limits per client IP. In memory: fine for a single home server process.
import { HttpError, clientIp } from '../http.js';

export function createLimiter({ factor = 1 } = {}) {
  const windows = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, w] of windows) if (w.reset < t) windows.delete(k); }, 60_000).unref();
  return function limit(name, max, windowMs) {
    return (req, _res, next) => {
      const key = `${name}:${clientIp(req)}`;
      const t = Date.now();
      let w = windows.get(key);
      if (!w || w.reset < t) { w = { count: 0, reset: t + windowMs }; windows.set(key, w); }
      w.count += 1;
      if (w.count > max * factor) return next(new HttpError(429, 'rate_limited', 'Too many attempts. Wait a minute and try again.', { retryAfter: Math.ceil((w.reset - t) / 1000) }));
      next();
    };
  };
}
