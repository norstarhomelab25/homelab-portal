// Server-side sessions. The browser only holds a random token in an HttpOnly cookie;
// the database keeps its SHA-256, so a leaked database can't be replayed as live sessions.
import { randomToken, sha256 } from '../security/crypto.js';

export function createSessions(db, settings) {
  const reasons = new Map();   // recently ended session id -> reason, so the UI can explain
  const remember = (id, why) => { reasons.set(id, why); if (reasons.size > 500) reasons.delete(reasons.keys().next().value); };

  function expired(s, sec, t) {
    if (t - s.last_activity_at > sec.idleMinutes * 60e3) return 'expired';
    if (sec.presenceMinutes > 0 && t - s.last_seen_at > sec.presenceMinutes * 60e3) return 'expired';
    if (t - s.created_at > sec.maxSessionHours * 3600e3) return 'expired';
    return null;
  }

  const svc = {
    create(user, { method, ip, userAgent }) {
      const token = randomToken(32);
      const t = Date.now();
      db.run(`INSERT INTO sessions (id, user_id, method, created_at, last_activity_at, last_seen_at, ip, user_agent)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, sha256(token), user.id, method, t, t, t, ip, userAgent);
      return token;
    },
    /** Returns { session, user } for a valid token, or { reason } if it ended. */
    resolve(token) {
      if (!token) return { reason: null };
      const id = sha256(token);
      const s = db.get('SELECT * FROM sessions WHERE id = ?', id);
      if (!s) return { reason: reasons.get(id) || 'expired' };
      const why = expired(s, settings.security(), Date.now());
      if (why) { svc.end(id, why); return { reason: why }; }
      const user = db.get('SELECT * FROM users WHERE id = ?', s.user_id);
      if (!user || user.status !== 'active') { svc.end(id, 'revoked'); return { reason: 'revoked' }; }
      return { session: s, user };
    },
    touch(s, { activity = false } = {}) {
      const t = Date.now();
      if (t - s.last_seen_at < 15e3 && !(activity && t - s.last_activity_at > 15e3)) return;   // throttle writes
      if (activity) db.run('UPDATE sessions SET last_seen_at = ?, last_activity_at = ? WHERE id = ?', t, t, s.id);
      else db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', t, s.id);
    },
    elevate(s) { db.run('UPDATE sessions SET elevated_until = ? WHERE id = ?', Date.now() + settings.security().elevationMinutes * 60e3, s.id); },
    isElevated: (s) => s.elevated_until > Date.now(),
    end(id, reason = 'signout') { remember(id, reason); db.run('DELETE FROM sessions WHERE id = ?', id); },
    endForUser(userId, reason = 'revoked') {
      for (const s of db.all('SELECT id FROM sessions WHERE user_id = ?', userId)) svc.end(s.id, reason);
      const u = db.get('SELECT username FROM users WHERE id = ?', userId);
      if (u) svc.endAppSignIns(u.username);
    },
    /** Ends someone's single sign-on in every app: refresh and access tokens stop working, so apps that renew
     *  sign-ins on their own (phone apps, TVs) have to send the person through the portal again. */
    endAppSignIns(username) {
      for (const g of db.all("SELECT id FROM oidc_store WHERE model = 'Grant' AND json_extract(payload, '$.accountId') = ?", username)) {
        db.run("DELETE FROM oidc_store WHERE grant_id = ? OR (model = 'Grant' AND id = ?)", g.id, g.id);
      }
      db.run("DELETE FROM oidc_store WHERE model = 'Session' AND json_extract(payload, '$.accountId') = ?", username);
    },
    list: () => db.all('SELECT s.*, u.username FROM sessions s JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC'),
    sweep() {
      const sec = settings.security(); const t = Date.now();
      for (const s of db.all('SELECT * FROM sessions')) { const why = expired(s, sec, t); if (why) svc.end(s.id, why); }
      db.run('DELETE FROM login_challenges WHERE expires_at < ?', t);
      db.run('DELETE FROM passkey_challenges WHERE expires_at < ?', t);
    },
  };
  return svc;
}
