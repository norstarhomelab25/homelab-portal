// Small, dependency-free crypto helpers. Everything random comes from the OS CSPRNG.
import crypto from 'node:crypto';

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('base64url');
export const sixDigitCode = () => String(crypto.randomInt(1_000_000)).padStart(6, '0');
export const shortId = () => crypto.randomBytes(9).toString('base64url');

/** Sign-up codes look like ABCD-EFGH-IJKL-MNOP: 16 letters, about 75 bits. */
export function inviteCode() {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += A[crypto.randomInt(26)];
    if (i % 4 === 3 && i < 15) out += '-';
  }
  return out;
}

/** Setup codes are shown in the server log on first start: 8 characters, no look-alikes. */
export function setupCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += A[crypto.randomInt(A.length)] + (i === 3 ? '-' : '');
  return out;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** AES-256-GCM for secrets at rest (TOTP seeds, SMTP and SMS credentials, OIDC keys). */
export function createSealer(keyBase64) {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('SECRET_KEY must be 32 bytes, base64-encoded');
  return {
    seal(plain) {
      if (plain == null) return null;
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return 'v1:' + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
    },
    open(sealed) {
      if (sealed == null) return null;
      if (!String(sealed).startsWith('v1:')) throw new Error('unknown sealed format');
      const buf = Buffer.from(String(sealed).slice(3), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      d.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
