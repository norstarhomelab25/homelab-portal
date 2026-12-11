// Key/value settings. Secret groups (SMS, email, OIDC keys) are sealed with AES-256-GCM.
export const DEFAULT_SECURITY = {
  idleMinutes: 120,          // signed out after 2 hours without activity
  presenceMinutes: 5,        // ...or this long after the last open page stopped checking in (0 = off)
  maxSessionHours: 24,       // hard limit
  elevationMinutes: 15,      // admin verification lasts this long
  maxFailedAttempts: 3,      // wrong password / text code / TOTP before the account locks
  lockoutMode: 'admin',      // 'admin' = until an admin unlocks it, 'cooldown' = timed lock that grows
  cooldownMinutes: 15,
  smsOnNewDevice: true,
  deviceTrustDays: 90,
  inviteMinutes: 10,
};
export const DEFAULT_QUOTAS = { nextcloudGb: 20, immichGb: 50, aiCredits: 1000 };

export function createSettings(db, sealer) {
  const read = (key) => { const r = db.get('SELECT value FROM settings WHERE key = ?', key); return r ? r.value : null; };
  const write = (key, value) => db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  return {
    get(key, fallback = null) { const v = read(key); return v == null ? fallback : JSON.parse(v); },
    set(key, value) { write(key, JSON.stringify(value)); },
    getSecret(key, fallback = null) { const v = read(key); return v == null ? fallback : JSON.parse(sealer.open(v)); },
    setSecret(key, value) { write(key, sealer.seal(JSON.stringify(value))); },
    site() { return this.get('site', { name: 'Homelab Portal', setupComplete: false }); },
    security() { return { ...DEFAULT_SECURITY, ...this.get('security', {}) }; },
    quotas() { return { ...DEFAULT_QUOTAS, ...this.get('quotas', {}) }; },
  };
}
