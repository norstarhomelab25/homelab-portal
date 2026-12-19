// Accounts an administrator starts with only a username and a temporary password. The person signs in with
// them once, which opens the normal sign-up steps (already approved, username fixed): their details, their own
// password and their authenticator. Until then nothing exists in `users`, so a starter can't reach any app.
import crypto from 'node:crypto';

/** Temporary passwords look like kq7m-x2rd-9hpt-wa3c: 16 characters, no look-alikes, about 79 bits. */
export function temporaryPassword() {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 16; i++) out += (i && i % 4 === 0 ? '-' : '') + A[crypto.randomInt(A.length)];
  return out;
}

export function createStarters(db) {
  const svc = {
    all: () => db.all('SELECT * FROM starters ORDER BY created_at DESC'),
    byId: (id) => db.get('SELECT * FROM starters WHERE id = ?', id),
    byUsername: (u) => db.get('SELECT * FROM starters WHERE username = ?', String(u || '')),
    /** A starter that can still be used to sign in. */
    active(username) { const s = svc.byUsername(username); return s && s.expires_at > Date.now() ? s : null; },
    add({ username, passwordHash, role, createdBy, days }) {
      const t = Date.now();
      db.run('DELETE FROM starters WHERE username = ? AND expires_at <= ?', username, t);   // an expired one gives the name back
      const res = db.run('INSERT INTO starters (username, password_hash, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        username, passwordHash, role, createdBy, t, t + days * 86400e3);
      return svc.byId(Number(res.lastInsertRowid));
    },
    remove: (id) => db.run('DELETE FROM starters WHERE id = ?', id),   // also ends a sign-up in progress (ON DELETE CASCADE)
    failed: (id) => db.run('UPDATE starters SET failed_attempts = failed_attempts + 1 WHERE id = ?', id),
    publicView: (s) => ({
      id: s.id, username: s.username, role: s.role, createdBy: s.created_by, createdAt: s.created_at, expiresAt: s.expires_at,
      expired: s.expires_at <= Date.now(), failedAttempts: s.failed_attempts,
      started: !!db.get('SELECT 1 FROM signups WHERE starter_id = ?', s.id),
    }),
  };
  return svc;
}
