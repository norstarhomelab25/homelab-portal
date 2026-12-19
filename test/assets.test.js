// After an update, browsers must load the new scripts, not yesterday's cached ones. The page points at
// /assets/v-<fingerprint>/…, which changes with every release, and only those addresses are cached for long.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPortal } from './helpers.js';
import { assetVersion } from '../src/app.js';

let P;
before(async () => { P = await startPortal({ NODE_ENV: 'production' }); });
after(async () => { await P.stop(); });

test('the page loads this release’s assets, and is never cached itself', async () => {
  const res = await fetch(`${P.base}/launch`);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  const html = await res.text();
  const v = html.match(/src="\/assets\/v-([0-9a-f]{12})\/js\/main\.js"/)?.[1];
  assert.ok(v, 'main.js comes from a versioned address');
  assert.match(html, new RegExp(`href="/assets/v-${v}/css/theme\\.css"`));
  assert.match(html, new RegExp(`href="/assets/v-${v}/fonts/m-plus-rounded-1c-latin-400-normal\\.woff2"`), 'the font preload matches the stylesheet’s font address');
  assert.ok(!/"\/assets\/(js|css|fonts)\//.test(html), 'no unversioned asset addresses left');

  const js = await fetch(`${P.base}/assets/v-${v}/js/main.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.equal(js.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const font = await fetch(`${P.base}/assets/v-${v}/fonts/m-plus-rounded-1c-latin-400-normal.woff2`);
  assert.equal(font.status, 200);
  assert.match(await (await fetch(`${P.base}/assets/v-${v}/css/theme.css`)).text(), /url\(\.\.\/fonts\//, 'fonts are relative, so they follow the version');
});

test('other asset addresses still work but must be checked again each time', async () => {
  for (const url of ['/assets/js/core.js', '/assets/v-000000000000/js/core.js']) {
    const r = await fetch(P.base + url);
    assert.equal(r.status, 200, url);
    assert.equal(r.headers.get('cache-control'), 'no-cache', url);
  }
  assert.equal((await fetch(`${P.base}/assets/v-000000000000/js/nope.js`)).status, 404);
  assert.ok(!(await (await fetch(`${P.base}/assets/%2e%2e/src/app.js`)).text()).includes('createApp'), 'no way out of the assets folder');
});

test('the fingerprint changes when any asset changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-'));
  fs.mkdirSync(path.join(dir, 'js'));
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'one');
  const v1 = assetVersion(dir);
  assert.match(v1, /^[0-9a-f]{12}$/);
  assert.equal(assetVersion(dir), v1, 'same files, same fingerprint');
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'two');
  assert.notEqual(assetVersion(dir), v1);
  fs.renameSync(path.join(dir, 'js', 'a.js'), path.join(dir, 'js', 'b.js'));
  assert.notEqual(assetVersion(dir), v1);
  fs.rmSync(dir, { recursive: true, force: true });
});
