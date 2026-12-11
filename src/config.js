// Environment configuration. Everything else is set in the setup wizard and stored in the database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function loadOrCreateKey(dataDir) {
  const file = path.join(dataDir, 'secret.key');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const key = crypto.randomBytes(32).toString('base64');
  fs.writeFileSync(file, key + '\n', { mode: 0o600 });
  return key;
}

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '0.0.0.0',
    dataDir,
    env: env.NODE_ENV || 'production',
    trustProxy: env.TRUST_PROXY || 'loopback, linklocal, uniquelocal',
    secretKey: env.SECRET_KEY || loadOrCreateKey(dataDir),
    // Only for trying the portal over plain http on a LAN. Never in production.
    cookieInsecure: env.COOKIE_INSECURE === 'true',
    // Address the reverse proxy uses to reach this container, for the generated Caddyfile.
    portalUpstream: env.PORTAL_UPSTREAM || 'portal:3000',
    quiet: env.QUIET === 'true',
    strictLimits: env.STRICT_LIMITS === 'true',
  };
}
