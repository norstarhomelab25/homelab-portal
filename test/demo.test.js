// The public demo: served only on DEMO_HOST, isolated from the API, and shows the portal's own name safely.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.js';
import { loadConfig } from '../src/config.js';
import { caddyfile } from '../src/services/apps.js';

let P;
before(async () => { P = await startPortal({ DEMO_HOST: 'Demo.Example.com' }); });
after(async () => { await P.stop(); });

const onDemo = (path, init = {}) => fetch(P.base + path, { redirect: 'manual', ...init, headers: { 'x-forwarded-host': 'demo.example.com', ...(init.headers || {}) } });

test('the demo host serves the demo page with a no-network policy', async () => {
  const r = await onDemo('/');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Demo controls/);
  assert.match(html, /const SITE = "Homelab Portal";/);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('nothing else of the portal is reachable on the demo host', async () => {
  const api = await onDemo('/api/setup/state');
  assert.equal(api.status, 302);
  assert.equal(api.headers.get('location'), '/');
  const post = await onDemo('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'portal' }, body: '{}' });
  assert.equal(post.status, 405);
  const oidc = await onDemo('/oidc/.well-known/openid-configuration');
  assert.equal(oidc.status, 302);
});

test('the real portal keeps working and links to the demo', async () => {
  const page = await (await fetch(P.base + '/')).text();
  assert.match(page, /assets\/v-[0-9a-f]{12}\/js\/main\.js/);
  assert.doesNotMatch(page, /Demo controls/);
  const state = await (await fetch(P.base + '/api/setup/state')).json();
  assert.equal(state.demoUrl, 'https://demo.example.com/');
});

test('the site name and domain are injected as safe JavaScript strings', async () => {
  P.ctx.settings.set('site', { ...P.ctx.settings.site(), name: 'Bob’s $& </script><b>"Lab"', domain: 'lab.example.org' });
  const html = await (await onDemo('/')).text();
  assert.ok(html.includes('const SITE = "Bob’s $& \\u003c/script>\\u003cb>\\"Lab\\"";'));
  assert.ok(html.includes('const DOMAIN = "lab.example.org";'));
  assert.ok(!html.includes('</script><b>'));
});

test('DEMO_HOST is checked and added to the generated Caddyfile', () => {
  assert.throws(() => loadConfig({ DATA_DIR: P.ctx.config.dataDir, SECRET_KEY: 'x', DEMO_HOST: 'not a host' }), /DEMO_HOST/);
  assert.equal(loadConfig({ DATA_DIR: P.ctx.config.dataDir, SECRET_KEY: 'x', DEMO_HOST: 'https://demo.example.com/' }).demoHost, 'demo.example.com');
  const cf = caddyfile({ portalUrl: 'https://example.com', portalUpstream: 'portal:3000', email: 'a@example.com', apps: [], demoHost: 'demo.example.com' });
  assert.match(cf, /demo\.example\.com \{\n\treverse_proxy portal:3000\n\}/);
});
