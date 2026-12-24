import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createContext, createApp } from '../src/app.js';
import { newSetupCode } from '../src/routes/setup.js';
import { totpAt, currentStep } from '../src/security/totp.js';

const quiet = { log() {}, warn() {}, error: console.error };

export async function startPortal(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-test-'));
  const config = loadConfig({ DATA_DIR: dir, NODE_ENV: 'test', SECRET_KEY: crypto.randomBytes(32).toString('base64'), PORTAL_UPSTREAM: 'portal:3000', ...extraEnv });
  const ctx = createContext(config, { log: quiet });
  ctx.startOidc();
  const app = createApp(ctx);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    ctx, base, setupCode: newSetupCode(ctx.settings),
    async stop() { await new Promise((r) => server.close(r)); ctx.db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** fetch with a cookie jar. `publicOrigin` lets OIDC redirects to https://portal.example.com come back here. */
export function client(base, { publicOrigin } = {}) {
  const jar = new Map();
  const httpsBase = base.replace(/^http:/, 'https:');
  const local = (url) => {
    if (publicOrigin && url.startsWith(publicOrigin)) return base + url.slice(publicOrigin.length);
    if (url.startsWith(httpsBase)) return base + url.slice(httpsBase.length);
    return url.startsWith('/') ? base + url : url;
  };
  const isLocal = (url) => url.startsWith(base) || url.startsWith(httpsBase) || (publicOrigin && url.startsWith(publicOrigin));
  async function req(method, url, { body, form, raw, headers = {} } = {}) {
    const h = { 'x-requested-with': 'portal', 'x-forwarded-proto': 'https', ...headers };
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let payload;
    if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    if (raw !== undefined) payload = raw;   // sent as is, with the content-type from headers
    const res = await fetch(local(url), { method, headers: h, body: payload, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim(); const v = pair.slice(i + 1).trim();
      if (!v || attrs.some((a) => /expires=Thu, 01 Jan 1970/i.test(a) || /max-age=0/i.test(a))) jar.delete(k); else jar.set(k, v);
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text, headers: res.headers, location: res.headers.get('location') };
  }
  return {
    jar, req,
    cookieHeader: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
    get: (u, o) => req('GET', u, o),
    post: (u, body, o) => req('POST', u, { ...o, body }),
    put: (u, body, o) => req('PUT', u, { ...o, body }),
    patch: (u, body, o) => req('PATCH', u, { ...o, body }),
    del: (u, o) => req('DELETE', u, o),
    /** Follows redirects until one leaves this server (or `stop` matches). */
    async follow(url, { stop } = {}) {
      let r = await req('GET', url);
      for (let i = 0; i < 12 && r.status >= 300 && r.status < 400; i++) {
        const next = new URL(r.location, publicOrigin || base).href;
        if (stop && stop(next)) return { ...r, location: next };
        if (!isLocal(next)) return { ...r, location: next };
        r = await req('GET', next);
      }
      return r;
    },
  };
}

/** A TOTP code that hasn't been used yet for this account (tests run faster than 30 s steps). */
export function freshCode(ctx, username, secret) {
  ctx.db.run('UPDATE users SET totp_last_step = 0 WHERE username = ?', username);
  return totpAt(secret, currentStep());
}
