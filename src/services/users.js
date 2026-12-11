import { hashPassword } from '../security/passwords.js';

export const ROLES = ['owner', 'admin', 'user'];
export const isAdmin = (u) => u && (u.role === 'owner' || u.role === 'admin');
const PERIOD = () => new Date().toISOString().slice(0, 7);

export function createUsers(db, sealer, settings) {
  const svc = {
    byId: (id) => db.get('SELECT * FROM users WHERE id = ?', id),
    byUsername: (u) => db.get('SELECT * FROM users WHERE username = ?', String(u || '')),
    byEmail: (e) => db.get('SELECT * FROM users WHERE email = ?', String(e || '')),
    all: () => db.all('SELECT * FROM users ORDER BY created_at'),
    count: () => db.get('SELECT COUNT(*) AS n FROM users').n,

    async create(fields) {
      return svc.insert({ ...fields, passwordHash: fields.passwordHash || await hashPassword(fields.password) });
    },
    /** Synchronous insert (safe inside a transaction). Needs passwordHash. */
    insert({ username, name, email, phone, passwordHash, totpSecret, role = 'user', status = 'active', newsletter = false, emailToken = null }) {
      const q = settings.quotas();
      const limited = role !== 'owner';
      const res = db.run(`INSERT INTO users (username, name, email, phone, role, status, password_hash, totp_secret, newsletter,
          nextcloud_quota_gb, immich_quota_gb, credit_limit, credits_period, email_token, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        username, name, email, phone || null, role, status, passwordHash, sealer.seal(totpSecret),
        newsletter ? 1 : 0, limited ? q.nextcloudGb : null, limited ? q.immichGb : null, limited ? q.aiCredits : null, PERIOD(), emailToken, Date.now());
      return svc.byId(Number(res.lastInsertRowid));
    },
    totpSecret: (u) => sealer.open(u.totp_secret),
    setTotpStep: (id, step) => db.run('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', step, id, step),
    update(id, fields) {
      const keys = Object.keys(fields);
      if (!keys.length) return;
      db.run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => fields[k]), id);
    },
    remove: (id) => db.run('DELETE FROM users WHERE id = ?', id),

    /** Lock state, honouring timed cooldowns. */
    isLocked(u) {
      if (u.status !== 'locked') return false;
      if (u.locked_until && u.locked_until < Date.now()) { svc.update(u.id, { status: 'active', failed_attempts: 0, locked_until: null }); return false; }
      return true;
    },
    /** Counts a failed password / text code / TOTP. Returns attempts left (0 = now locked). */
    recordFailure(u) {
      const sec = settings.security();
      const n = u.failed_attempts + 1;
      if (n >= sec.maxFailedAttempts) {
        const until = sec.lockoutMode === 'cooldown' ? Date.now() + sec.cooldownMinutes * 60e3 * 2 ** Math.min(u.lock_count, 6) : null;
        svc.update(u.id, { failed_attempts: n, status: 'locked', locked_until: until, lock_count: u.lock_count + 1 });
        return 0;
      }
      svc.update(u.id, { failed_attempts: n });
      return sec.maxFailedAttempts - n;
    },
    clearFailures: (id) => db.run('UPDATE users SET failed_attempts = 0, lock_count = 0 WHERE id = ?', id),
    unlock: (id) => db.run("UPDATE users SET status = 'active', failed_attempts = 0, locked_until = NULL WHERE id = ? AND status = 'locked'", id),

    /** Monthly AI credits. Returns the user with the period rolled over if needed. */
    credits(u) {
      if (u.credits_period !== PERIOD()) { svc.update(u.id, { credits_used: 0, credits_period: PERIOD() }); u = svc.byId(u.id); }
      return { used: u.credits_used, limit: u.credit_limit, left: u.credit_limit == null ? null : Math.max(0, u.credit_limit - u.credits_used) };
    },
    spendCredit(u) { db.run('UPDATE users SET credits_used = credits_used + 1 WHERE id = ?', u.id); },

    publicView(u) {
      return {
        id: u.id, username: u.username, name: u.name, email: u.email, role: u.role, status: u.status,
        newsletter: !!u.newsletter, prefs: JSON.parse(u.prefs || '{}'),
        quotas: { nextcloudGb: u.nextcloud_quota_gb, immichGb: u.immich_quota_gb },
        credits: svc.credits(u),
      };
    },
  };
  return svc;
}
