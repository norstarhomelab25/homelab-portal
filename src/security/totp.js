// RFC 6238 TOTP (SHA-1, 6 digits, 30 s): what Nextcloud Authenticator, iCloud Passwords,
// Google Authenticator, Aegis and friends all use.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).replace(/[\s=]/g, '').toUpperCase();
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export const currentStep = (now = Date.now()) => Math.floor(now / 30000);

export function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[19] & 15;
  const bin = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/**
 * Checks a code against the current step and one step either side (clock drift).
 * Returns the matching step, or null. Pass lastStep to refuse codes that were already used.
 */
export function verifyTotp(secret, code, { lastStep = 0, now = Date.now() } = {}) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const c = currentStep(now);
  for (const d of [0, -1, 1]) {
    const step = c + d;
    if (step > lastStep && crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(String(code)))) return step;
  }
  return null;
}

/**
 * Whether a refused code is one that was already used: it matches a recent step (up to two minutes back, or
 * the next one) at or before the last step used. Typing the same code twice is easy (signing in, then opening
 * the admin console while it's still on screen), so these don't count as failed attempts. Saying a code was
 * already used gives nothing away: only someone who already had that right code can get this answer, and an
 * old code says nothing about the next one.
 */
export function usedTotp(secret, code, { lastStep = 0, now = Date.now() } = {}) {
  if (!lastStep || !/^\d{6}$/.test(String(code))) return false;
  const c = currentStep(now);
  let used = false;
  for (let step = c - 4; step <= c + 1; step++) {
    if (step <= lastStep && crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(String(code)))) used = true;
  }
  return used;
}

/**
 * When a code fails, says whether a clock problem means no code could work right now. It never looks at the
 * code itself, so it can't help anyone guess one: `clientTime` is the browser's own clock, and the server's
 * time is public anyway (every response's Date header).
 *   { kind: 'skew', seconds }  the browser's clock minus the server's, when they differ by over a minute
 *   { kind: 'back', seconds }  the server's clock went back since the last code was used; codes are refused until it catches up
 */
export function clockProblem({ clientTime, lastStep = 0, now = Date.now() } = {}) {
  const skew = Number.isFinite(clientTime) && clientTime > 0 ? clientTime - now : 0;
  if (Math.abs(skew) > 60e3) return { kind: 'skew', seconds: Math.round(skew / 1000) };
  const c = currentStep(now);
  if (lastStep > c + 1) return { kind: 'back', seconds: (lastStep - c) * 30 };
  return null;
}

/** "about 4 minutes", "about 5 hours", "about 2 days". */
export function roughDuration(seconds) {
  const s = Math.abs(seconds);
  const [n, unit] = s < 5400 ? [Math.max(1, Math.round(s / 60)), 'minute'] : s < 172800 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86400), 'day'];
  return `about ${n} ${unit}${n === 1 ? '' : 's'}`;
}

export function otpauthUri({ secret, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
