// Password hashing with scrypt (built into Node, memory-hard, on OWASP's recommended list).
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const maxmem = (n, r) => 256 * n * r;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password).normalize('NFKC'), salt, KEYLEN, { N, r: R, p: P, maxmem: maxmem(N, R) });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [alg, n, r, p, salt, hash] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(hash, 'base64');
    const key = await scrypt(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length,
      { N: Number(n), r: Number(r), p: Number(p), maxmem: maxmem(Number(n), Number(r)) });
    return crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Used when a username doesn't exist, so the response takes as long as a real check.
const DUMMY = await hashPassword(crypto.randomBytes(16).toString('hex'));
export async function burnTime(password) {
  await verifyPassword(password, DUMMY);
  return false;
}

export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 12) return 'Use at least 12 characters for your password.';
  if (password.length > 256) return 'Use 256 characters or fewer.';
  return null;
}
