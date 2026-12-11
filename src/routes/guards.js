import { COOKIES } from '../cookies.js';
import { HttpError } from '../http.js';
import { isAdmin } from '../services/users.js';

export function createGuards({ sessions }) {
  function load(req) {
    if (req._auth !== undefined) return req._auth;
    const r = sessions.resolve(req.cookies[COOKIES.session]);
    req._auth = r.session ? r : null;
    req._authReason = r.reason;
    return req._auth;
  }
  const requireUser = (req, _res, next) => {
    const a = load(req);
    if (!a) return next(new HttpError(401, 'signed_out', 'Sign in to continue.', { reason: req._authReason }));
    req.user = a.user;
    req.session = a.session;
    sessions.touch(a.session, { activity: req.get('x-heartbeat') !== '1' });
    next();
  };
  const requireAdmin = [requireUser, (req, _res, next) => (isAdmin(req.user) ? next() : next(new HttpError(403, 'forbidden', 'Administrators only.')))];
  const requireElevated = [...requireAdmin, (req, _res, next) => (sessions.isElevated(req.session) ? next() : next(new HttpError(403, 'elevation_required', 'Enter your authenticator code to continue.')))];
  const requireOwner = [...requireElevated, (req, _res, next) => (req.user.role === 'owner' ? next() : next(new HttpError(403, 'owner_only', 'Only the owner can do this.')))];
  return { load, requireUser, requireAdmin, requireElevated, requireOwner };
}
