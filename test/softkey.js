// A pretend passkey for the tests: a P-256 key that answers WebAuthn requests the way a password manager
// would, with real signatures, so the portal's checks run for real.
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');

// Just enough CBOR for an attestation object and a COSE key: maps, text, bytes and small integers.
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const t = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, t.length), t]); }
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  return cbor(new Map(Object.entries(v)));
}

const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 };

/**
 * origin: the page the browser says it's on. userVerified: false acts like a key that skipped Face ID / PIN.
 * synced: reports itself as backed up, like iCloud Keychain.
 */
export function softKey({ origin = 'https://portal.example.com', rpId = 'portal.example.com', aaguid = '00000000-0000-0000-0000-000000000000', synced = true } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credId = crypto.randomBytes(16);
  let userHandle = null;
  let counter = 0;
  const rpHash = (id) => crypto.createHash('sha256').update(id).digest();
  const flags = (uv, extra = 0) => FLAG.UP | (uv ? FLAG.UV : 0) | (synced ? FLAG.BE | FLAG.BS : 0) | extra;
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const clientData = (type, challenge, o) => Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));

  return {
    id: b64u(credId),
    /** Answers navigator.credentials.create(). */
    create(options, { origin: o = origin, rp = rpId, userVerified = true } = {}) {
      if ((options.excludeCredentials || []).some((c) => c.id === b64u(credId))) throw Object.assign(new Error('already registered'), { name: 'InvalidStateError' });
      userHandle = options.user.id;
      const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, fromB64u(jwk.x)], [-3, fromB64u(jwk.y)]]));
      const aag = Buffer.from(aaguid.replace(/-/g, ''), 'hex');
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([rpHash(rp), Buffer.from([flags(userVerified, FLAG.AT)]), u32(counter), aag, len, credId, cose]);
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
        response: {
          clientDataJSON: b64u(clientData('webauthn.create', options.challenge, o)),
          attestationObject: b64u(cbor({ fmt: 'none', attStmt: new Map(), authData })),
          transports: ['internal', 'hybrid'],
        },
      };
    },
    /** Answers navigator.credentials.get(). */
    get(options, { origin: o = origin, rp = rpId, userVerified = true, handle = userHandle } = {}) {
      const authData = Buffer.concat([rpHash(rp), Buffer.from([flags(userVerified)]), u32(counter)]);
      const cd = clientData('webauthn.get', options.challenge, o);
      const sig = crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(cd).digest()]), privateKey);
      return {
        id: b64u(credId), rawId: b64u(credId), type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: handle || undefined },
      };
    },
  };
}
