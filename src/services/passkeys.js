// Passkeys: sign in with your face, fingerprint or device PIN instead of a password and code.
// A passkey is a key pair that lives in the person's password manager (iCloud Keychain, Google Password
// Manager, Windows Hello, 1Password…). The portal keeps only the public half, which can check a sign-in
// but can't make one. The browser only offers a passkey to the site it was made for, so a look-alike
// site can't collect one. The checks themselves are done by @simplewebauthn/server.
import crypto from 'node:crypto';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { HttpError } from '../http.js';

// Names for the password managers and devices that make most passkeys, by the AAGUID they report.
const PROVIDERS = {
  'fbfc3007-154e-4ecc-8c0b-6e020557d7bd': 'iCloud Keychain',
  'dd4ec289-e01d-41c9-bb89-70fa845d4bf2': 'iCloud Keychain',
  'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4': 'Google Password Manager',
  '08987058-cadc-4b81-b6e1-30de50dcbe96': 'Windows Hello',
  '9ddd1817-af5a-4672-a2b9-3e3dd95000a9': 'Windows Hello',
  '6028b017-b1d4-4c02-b4b3-afcdafc96bb2': 'Windows Hello',
  'adce0002-35bc-c60a-648b-0b25f1f05503': 'Chrome on Mac',
  'bada5566-a7aa-401f-bd96-45619a55120d': '1Password',
  'd548826e-79b4-db40-a3d8-11116f7e8349': 'Bitwarden',
};
export const providerName = (aaguid) => PROVIDERS[aaguid] || null;

const SIGNIN_TTL = 10 * 60e3;   // the sign-in page can sit open a while before someone picks a passkey
const TTL = 5 * 60e3;           // long enough to scan a QR code with a phone
export const MAX_PASSKEYS = 20;

const failed = (code, message, extra) => new HttpError(400, code, message, extra);

export function createPasskeys(db, settings) {
  /** The portal's own address. Passkeys belong to its host name, and only work on pages from it. */
  function rp() {
    const site = settings.site();
    const url = new URL(site.portalUrl);
    return { rpID: url.hostname, origin: url.origin, rpName: site.name || 'Homelab Portal' };
  }
  /** WebAuthn's "user handle": opaque bytes that stay the same for an account, with nothing personal in them. */
  const userHandle = (user) => crypto.createHash('sha256').update(`homelab-portal passkey user\0${user.id}\0${user.created_at}`).digest();
  const row = (r) => r && { ...r, transports: JSON.parse(r.transports || '[]') };

  function saveChallenge(id, purpose, challenge, userId = null, ttl = TTL) {
    db.run('INSERT INTO passkey_challenges (id, user_id, purpose, challenge, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, purpose = excluded.purpose, challenge = excluded.challenge, expires_at = excluded.expires_at',
      id, userId, purpose, challenge, Date.now() + ttl);
  }
  /** A challenge works once: it's taken out whether the check that follows passes or not. */
  function takeChallenge(id, purpose) {
    const c = id && db.get('SELECT * FROM passkey_challenges WHERE id = ?', id);
    if (c) db.run('DELETE FROM passkey_challenges WHERE id = ?', id);
    if (!c || c.purpose !== purpose || c.expires_at < Date.now()) throw failed('passkey_expired', 'That took too long. Try again.');
    return c;
  }

  const svc = {
    rp,
    userHandle: (user) => userHandle(user).toString('base64url'),
    forUser: (userId) => db.all('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at', userId).map(row),
    count: (userId) => db.get('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', userId).n,
    get: (userId, id) => row(db.get('SELECT * FROM passkeys WHERE id = ? AND user_id = ?', Number(id), userId)),
    rename: (userId, id, name) => db.run('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?', name, Number(id), userId).changes > 0,
    remove: (userId, id) => db.run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', Number(id), userId).changes > 0,
    removeAll: (userId) => Number(db.run('DELETE FROM passkeys WHERE user_id = ?', userId).changes),
    publicView: (p) => ({
      id: p.id, name: p.name, provider: providerName(p.aaguid), synced: !!p.backed_up,
      createdAt: p.created_at, lastUsedAt: p.last_used_at,
    }),

    // ---- adding a passkey to a signed-in account ----
    async registrationOptions(user, challengeId) {
      const { rpID, rpName } = rp();
      const existing = svc.forUser(user.id);
      if (existing.length >= MAX_PASSKEYS) throw failed('too_many', `You already have ${MAX_PASSKEYS} passkeys. Remove one you don’t use first.`);
      const options = await generateRegistrationOptions({
        rpName, rpID, userName: user.username, userDisplayName: user.name || user.username, userID: userHandle(user),
        attestationType: 'none', timeout: TTL,
        // A passkey on this device or password manager already? The browser says so instead of making a second one.
        excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports })),
        // "Discoverable", so signing in needs no username; and always unlocked with the face, fingerprint or PIN.
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      });
      saveChallenge(challengeId, 'register', options.challenge, user.id);
      return options;
    },
    async register(user, challengeId, response, { name }) {
      const c = takeChallenge(challengeId, 'register');
      if (c.user_id !== user.id) throw failed('passkey_expired', 'That took too long. Try again.');
      const { rpID, origin } = rp();
      let v;
      try {
        v = await verifyRegistrationResponse({ response, expectedChallenge: c.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
      } catch { v = null; }
      if (!v?.verified) throw failed('passkey_failed', 'That passkey couldn’t be added. Try again.');
      const { credential, aaguid, credentialBackedUp } = v.registrationInfo;
      if (db.get('SELECT 1 FROM passkeys WHERE credential_id = ?', credential.id)) throw failed('passkey_exists', 'That passkey is already added.');
      const label = String(name || '').trim().slice(0, 60) || providerName(aaguid) || 'Passkey';
      const res = db.run(`INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, aaguid, backed_up, name, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        user.id, credential.id, credential.publicKey, credential.counter, JSON.stringify(credential.transports || []), aaguid, credentialBackedUp ? 1 : 0, label, Date.now());
      return row(db.get('SELECT * FROM passkeys WHERE id = ?', Number(res.lastInsertRowid)));
    },

    // ---- signing in, or confirming it's you, with a passkey ----
    /** `user` set: only that account's passkeys (confirming it's you). Not set: any passkey (signing in). */
    async authenticationOptions(challengeId, { user = null } = {}) {
      const { rpID } = rp();
      const purpose = user ? 'verify' : 'signin';
      const options = await generateAuthenticationOptions({
        rpID, userVerification: 'required', timeout: TTL,
        allowCredentials: user ? svc.forUser(user.id).map((p) => ({ id: p.credential_id, transports: p.transports })) : [],
      });
      saveChallenge(challengeId, purpose, options.challenge, user?.id ?? null, user ? TTL : SIGNIN_TTL);
      return options;
    },
    /** Checks a passkey sign-in. Returns the passkey; its user_id says whose account it opens. */
    async authenticate(challengeId, purpose, response) {
      const c = takeChallenge(challengeId, purpose);
      const { rpID, origin } = rp();
      const credentialId = typeof response?.id === 'string' ? response.id : '';
      const pk = credentialId && row(db.get('SELECT * FROM passkeys WHERE credential_id = ?', credentialId));
      if (!pk) {
        throw failed('passkey_unknown', 'That passkey isn’t on any account here anymore. Sign in with your password and code instead, then add a new passkey.', { rpId: rpID, credentialId: credentialId || undefined });
      }
      if (c.user_id != null && pk.user_id !== c.user_id) throw failed('passkey_wrong_account', 'That passkey is for a different account. Use one for the account you’re signed in to.');
      // The handle the password manager sends back has to be the one this account's passkeys were made with.
      const owner = db.get('SELECT id, created_at FROM users WHERE id = ?', pk.user_id);
      if (response.response?.userHandle && owner && response.response.userHandle !== svc.userHandle(owner)) throw failed('passkey_failed', 'That passkey didn’t work. Try again.');
      let v;
      try {
        v = await verifyAuthenticationResponse({
          response, expectedChallenge: c.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
          credential: { id: pk.credential_id, publicKey: new Uint8Array(pk.public_key), counter: pk.counter, transports: pk.transports },
        });
      } catch { v = null; }
      if (!v?.verified) throw failed('passkey_failed', 'That passkey didn’t work. Try again.');
      const info = v.authenticationInfo;
      db.run('UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?', info.newCounter, info.credentialBackedUp ? 1 : 0, Date.now(), pk.id);
      return pk;
    },
  };
  return svc;
}
