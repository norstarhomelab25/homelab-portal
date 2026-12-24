// Environment configuration. Everything else is set in the setup wizard and stored in the database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function loadOrCreateKey(dataDir) {
  const file = path.join(dataDir, 'secret.key');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const key = crypto.randomBytes(32).toString('base64');
  fs.writeFileSync(file, key + '\n', { mode: 0o600 });
  return key;
}

function demoHost(value) {
  const host = String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!host) return null;
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) throw new Error(`DEMO_HOST isn’t a valid host name: ${value}`);
  return host;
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
    // Host name that serves the public, in-browser demo instead of the portal (e.g. demo.example.com).
    demoHost: demoHost(env.DEMO_HOST),
    // Which build this is, baked into the published image (Dockerfile build args), for "Check for updates".
    version: VERSION,
    revision: /^[0-9a-f]{7,40}$/.test(env.PORTAL_REVISION || '') ? env.PORTAL_REVISION : null,
    repository: /^[\w.-]+\/[\w.-]+$/.test(env.PORTAL_REPOSITORY || '') ? env.PORTAL_REPOSITORY : null,
    githubApi: String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
    // The updater container that pulls the new image and restarts the portal (docs/updating.md).
    updateUrl: String(env.UPDATE_URL || '').trim().replace(/\/$/, '') || null,
    updateToken: String(env.UPDATE_TOKEN || '').trim() || null,
    quiet: env.QUIET === 'true',
    strictLimits: env.STRICT_LIMITS === 'true',
  };
}
