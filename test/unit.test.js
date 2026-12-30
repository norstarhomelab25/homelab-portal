import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { totpAt, verifyTotp, base32Encode, base32Decode, newTotpSecret } from '../src/security/totp.js';
import { hashPassword, verifyPassword, passwordProblem } from '../src/security/passwords.js';
import { createSealer, inviteCode, setupCode } from '../src/security/crypto.js';
import { caddyfile, PRESETS } from '../src/services/apps.js';
import { normalizePhone } from '../src/services/messaging.js';
import { deviceLabel } from '../src/http.js';

test('TOTP matches the RFC 6238 SHA-1 test vectors', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) {
    assert.equal(totpAt(secret, Math.floor(t / 30)), code.slice(-6));
  }
});

test('TOTP accepts one step of drift, refuses reuse and junk', () => {
  const s = newTotpSecret();
  const now = Date.now();
  const step = Math.floor(now / 30000);
  assert.equal(verifyTotp(s, totpAt(s, step - 1), { now }), step - 1);
  assert.equal(verifyTotp(s, totpAt(s, step), { now, lastStep: step }), null);
  assert.equal(verifyTotp(s, totpAt(s, step + 2), { now }), null);
  assert.equal(verifyTotp(s, 'abcdef', { now }), null);
});

test('base32 round-trips', () => {
  for (let i = 0; i < 50; i++) { const b = crypto.randomBytes(20); assert.deepEqual(base32Decode(base32Encode(b)), b); }
});

test('passwords hash with scrypt and verify', async () => {
  const h = await hashPassword('correct horse battery staple');
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery staple', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.ok(passwordProblem('short'));
  assert.equal(passwordProblem('long enough password'), null);
});

test('sealer encrypts and detects tampering', () => {
  const s = createSealer(crypto.randomBytes(32).toString('base64'));
  const sealed = s.seal('secret');
  assert.notEqual(sealed, 'secret');
  assert.equal(s.open(sealed), 'secret');
  const bad = 'v1:' + Buffer.from(Buffer.from(sealed.slice(3), 'base64').map((b, i) => (i === 30 ? b ^ 1 : b))).toString('base64');
  assert.throws(() => s.open(bad));
});

test('codes have the right shape', () => {
  assert.match(inviteCode(), /^[A-Z]{4}(-[A-Z]{4}){3}$/);
  assert.match(setupCode(), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
});

test('phone numbers normalise to E.164', () => {
  assert.equal(normalizePhone('(555) 555-0123'), '+15555550123');
  assert.equal(normalizePhone('+44 7700 900123'), '+447700900123');
  assert.equal(normalizePhone(''), null);
});

test('Caddyfile protects apps and lets native-app paths through', () => {
  const out = caddyfile({
    portalUrl: 'https://example.com', portalUpstream: 'portal:3000', email: 'me@example.com',
    apps: [
      { kind: 'link', name: 'Nextcloud', url: 'https://cloud.example.com/', upstream: '10.0.0.5:8080', preset: 'nextcloud', protect: 'web' },
      { kind: 'link', name: 'Jellyfin', url: 'https://jellyfin.example.com/', upstream: '10.0.0.5:8096', preset: 'jellyfin', protect: 'web' },
      { kind: 'link', name: 'Wiki', url: 'https://wiki.example.com/', upstream: '10.0.0.6:3000', protect: 'full' },
      { kind: 'link', name: 'Calendar', url: 'https://cloud.example.com/apps/calendar/' },
    ],
  });
  assert.match(out, /example\.com \{\n\treverse_proxy portal:3000\n\}/);
  assert.match(out, new RegExp(`@native path ${PRESETS.nextcloud.nativePaths.map((p) => p.replace(/[*.]/g, '\\$&')).join(' ')}`));
  assert.match(out, /@web path \/ \/web \/web\/\*/);
  assert.match(out, /wiki\.example\.com \{\n\tforward_auth portal:3000 \{\n\t\turi \/api\/gateway\/verify/);
  assert.equal(out.match(/cloud\.example\.com \{/g).length, 1);
  // Calendar and contacts discovery is answered by Caddy (Nextcloud's own redirect behind a proxy says http://).
  assert.match(out, /cloud\.example\.com \{\n\tredir \/\.well-known\/caldav \/remote\.php\/dav\/ 301\n\tredir \/\.well-known\/carddav \/remote\.php\/dav\/ 301\n\t@native/);
  assert.doesNotMatch(out, /jellyfin\.example\.com \{\n\tredir/);
});

test('sessions from the phone apps are labelled as the app', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 HomelabPortalApp/1.0'), 'App on Android');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 HomelabPortalApp/1.0'), 'App on iOS');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iOS');
});
