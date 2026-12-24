// SQLite via Node's built-in driver: no native modules to compile, one file to back up.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = [
  `CREATE TABLE settings (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );
   CREATE TABLE users (
     id               INTEGER PRIMARY KEY,
     username         TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name             TEXT NOT NULL,
     email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
     phone            TEXT,
     role             TEXT NOT NULL CHECK (role IN ('owner','admin','user')),
     status           TEXT NOT NULL CHECK (status IN ('active','locked','unconfirmed')),
     password_hash    TEXT NOT NULL,
     totp_secret      TEXT NOT NULL,           -- sealed
     totp_last_step   INTEGER NOT NULL DEFAULT 0,
     failed_attempts  INTEGER NOT NULL DEFAULT 0,
     lock_count       INTEGER NOT NULL DEFAULT 0,
     locked_until     INTEGER,
     newsletter       INTEGER NOT NULL DEFAULT 0,
     nextcloud_quota_gb REAL,
     immich_quota_gb  REAL,
     credit_limit     INTEGER,
     credits_used     INTEGER NOT NULL DEFAULT 0,
     credits_period   TEXT,
     prefs            TEXT NOT NULL DEFAULT '{}',
     email_token      TEXT,                    -- sha256 of the confirmation token
     created_at       INTEGER NOT NULL,
     last_login_at    INTEGER
   );
   CREATE TABLE sessions (
     id               TEXT PRIMARY KEY,        -- sha256 of the cookie value
     user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     method           TEXT NOT NULL,
     created_at       INTEGER NOT NULL,
     last_activity_at INTEGER NOT NULL,
     last_seen_at     INTEGER NOT NULL,
     elevated_until   INTEGER NOT NULL DEFAULT 0,
     ip               TEXT,
     user_agent       TEXT
   );
   CREATE TABLE devices (
     id           TEXT PRIMARY KEY,            -- sha256 of the device cookie
     user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at   INTEGER NOT NULL,
     last_used_at INTEGER NOT NULL,
     user_agent   TEXT
   );
   CREATE TABLE login_challenges (
     id           TEXT PRIMARY KEY,            -- sha256 of the cookie value
     user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     stage        TEXT NOT NULL CHECK (stage IN ('sms','totp')),
     method       TEXT NOT NULL,
     sms_hash     TEXT,
     sms_expires  INTEGER,
     sms_sent_at  INTEGER,
     trust_device INTEGER NOT NULL DEFAULT 0,
     created_at   INTEGER NOT NULL,
     expires_at   INTEGER NOT NULL
   );
   CREATE TABLE invites (
     code        TEXT PRIMARY KEY,
     created_by  TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     expires_at  INTEGER NOT NULL,
     claimed_by  TEXT,
     used_at     INTEGER,
     revoked_at  INTEGER
   );
   CREATE TABLE signups (
     id          TEXT PRIMARY KEY,             -- sha256 of the cookie value
     public_id   TEXT NOT NULL UNIQUE,
     code        TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     approved_at INTEGER,
     denied_at   INTEGER,
     details     TEXT,                         -- JSON, no password
     password_hash TEXT,
     totp_secret TEXT,                         -- sealed
     ip          TEXT,
     user_agent  TEXT
   );
   CREATE TABLE apps (
     id          TEXT PRIMARY KEY,
     name        TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     kind        TEXT NOT NULL CHECK (kind IN ('link','builtin')),
     url         TEXT,
     upstream    TEXT,
     preset      TEXT,
     protect     TEXT NOT NULL DEFAULT 'web' CHECK (protect IN ('full','web','off')),
     icon        TEXT NOT NULL DEFAULT 'app',
     roles       TEXT NOT NULL DEFAULT '["owner","admin","user"]',
     sort        INTEGER NOT NULL DEFAULT 100,
     oidc_client_id     TEXT UNIQUE,
     oidc_client_secret TEXT,                  -- sealed
     oidc_redirect_uris TEXT NOT NULL DEFAULT '[]'
   );
   CREATE TABLE news (
     id         TEXT PRIMARY KEY,
     created_at INTEGER NOT NULL,
     sender     TEXT NOT NULL,
     subject    TEXT NOT NULL,
     body       TEXT NOT NULL
   );
   CREATE TABLE news_reads (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     news_id TEXT NOT NULL REFERENCES news(id) ON DELETE CASCADE,
     PRIMARY KEY (user_id, news_id)
   );
   CREATE TABLE outbox (
     id         TEXT PRIMARY KEY,
     created_at INTEGER NOT NULL,
     sender     TEXT NOT NULL,
     audience   TEXT NOT NULL,
     recipients INTEGER NOT NULL,
     delivered  INTEGER NOT NULL DEFAULT 0,
     failed     INTEGER NOT NULL DEFAULT 0,
     subject    TEXT NOT NULL,
     body       TEXT NOT NULL,
     feed       INTEGER NOT NULL DEFAULT 0,
     sent_by    TEXT NOT NULL
   );
   CREATE TABLE audit (
     id      INTEGER PRIMARY KEY,
     at      INTEGER NOT NULL,
     actor   TEXT,
     event   TEXT NOT NULL,
     details TEXT NOT NULL DEFAULT '{}',
     ip      TEXT
   );
   CREATE INDEX audit_at ON audit(at);
   CREATE TABLE oidc_store (
     model      TEXT NOT NULL,
     id         TEXT NOT NULL,
     payload    TEXT NOT NULL,
     expires_at INTEGER,
     uid        TEXT,
     grant_id   TEXT,
     user_code  TEXT,
     PRIMARY KEY (model, id)
   );
   CREATE INDEX oidc_uid ON oidc_store(uid);
   CREATE INDEX oidc_grant ON oidc_store(grant_id);`,

  // 0.2: accounts an admin starts (username + temporary password) and the person finishes;
  // private messages between people who have Messages turned on.
  `CREATE TABLE starters (
     id            INTEGER PRIMARY KEY,
     username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
     password_hash TEXT NOT NULL,             -- the temporary password
     role          TEXT NOT NULL CHECK (role IN ('admin','user')),
     created_by    TEXT NOT NULL,
     created_at    INTEGER NOT NULL,
     expires_at    INTEGER NOT NULL,
     failed_attempts INTEGER NOT NULL DEFAULT 0
   );
   ALTER TABLE signups ADD COLUMN starter_id INTEGER REFERENCES starters(id) ON DELETE CASCADE;
   ALTER TABLE users ADD COLUMN messages_on INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE messages (
     id           INTEGER PRIMARY KEY,
     sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     body         TEXT NOT NULL,              -- sealed: unreadable without the server's key
     created_at   INTEGER NOT NULL,
     read_at      INTEGER
   );
   CREATE INDEX messages_pair ON messages(sender_id, recipient_id, id);
   CREATE INDEX messages_unread ON messages(recipient_id, read_at);`,

  // 0.3: passkeys. Only the public half of each key is stored: it can check a sign-in, never make one.
  `CREATE TABLE passkeys (
     id            INTEGER PRIMARY KEY,
     user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     credential_id TEXT NOT NULL UNIQUE,      -- base64url, as the browser reports it
     public_key    BLOB NOT NULL,             -- COSE public key
     counter       INTEGER NOT NULL DEFAULT 0,
     transports    TEXT,                      -- JSON list: internal, hybrid, usb...
     aaguid        TEXT,                      -- which password manager or device made it
     backed_up     INTEGER NOT NULL DEFAULT 0, -- synced (iCloud Keychain, Google Password Manager...)
     name          TEXT NOT NULL,
     created_at    INTEGER NOT NULL,
     last_used_at  INTEGER
   );
   CREATE INDEX passkeys_user ON passkeys(user_id);
   CREATE TABLE passkey_challenges (
     id         TEXT PRIMARY KEY,             -- sha256 of the sign-in cookie, or purpose:session id
     user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,   -- empty for "any passkey" sign-in
     purpose    TEXT NOT NULL CHECK (purpose IN ('signin','register','verify')),
     challenge  TEXT NOT NULL,
     expires_at INTEGER NOT NULL
   );`,

  // 0.3: single sign-on for any app. A "public" app (phone, desktop or in-browser) has no secret and must use PKCE.
  // An app can sign people in without a tile on the launcher.
  `ALTER TABLE apps ADD COLUMN oidc_public INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE apps ADD COLUMN on_launcher INTEGER NOT NULL DEFAULT 1;`,
];

export function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'portal.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get();
  let version = row ? row.version : 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.prepare('UPDATE schema_version SET version = ?').run(i + 1);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return {
    raw: db,
    get: (sql, ...p) => db.prepare(sql).get(...p),
    all: (sql, ...p) => db.prepare(sql).all(...p),
    run: (sql, ...p) => db.prepare(sql).run(...p),
    tx(fn) {
      db.exec('BEGIN');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close: () => db.close(),
  };
}
