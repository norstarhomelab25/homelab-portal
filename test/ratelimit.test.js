import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal, client } from './helpers.js';

test('sign-in attempts are rate limited per address', async () => {
  const P = await startPortal({ STRICT_LIMITS: 'true' });
  try {
    P.ctx.settings.set('site', { name: 'T', setupComplete: true, portalUrl: 'https://example.com' });
    const c = client(P.base);
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await c.post('/api/auth/login', { username: `u${i}`, password: 'whatever password' })).status);
    assert.ok(codes.slice(0, 10).every((s) => s !== 429));
    assert.equal(codes.at(-1), 429);
  } finally { await P.stop(); }
});
