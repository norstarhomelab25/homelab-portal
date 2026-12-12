// The extra Nextcloud tiles (Calendar, Contacts, Tasks, Passwords) open the right Nextcloud app.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startPortal } from './helpers.js';

let P;
before(async () => { P = await startPortal(); });
after(async () => { await P.stop(); });

const urls = () => Object.fromEntries(P.ctx.apps.all().filter((a) => a.id.startsWith('nextcloud')).map((a) => [a.id, a.url]));

test('Nextcloud tiles use addresses that work with or without pretty URLs', () => {
  P.ctx.apps.addPreset('nextcloud', { domain: 'example.com', upstream: '10.0.0.5:8080' });
  assert.deepEqual(urls(), {
    nextcloud: 'https://cloud.example.com/',
    'nextcloud-calendar': 'https://cloud.example.com/index.php/apps/calendar/',
    'nextcloud-contacts': 'https://cloud.example.com/index.php/apps/contacts/',
    'nextcloud-tasks': 'https://cloud.example.com/index.php/apps/tasks/',
    'nextcloud-passwords': 'https://cloud.example.com/index.php/apps/passwords/',
  });
});

test('older installs and moved Nextclouds are repaired on start', () => {
  // what version 0.1 stored, and a Nextcloud that has since moved
  P.ctx.db.run("UPDATE apps SET url = 'https://cloud.old.example/apps/calendar/' WHERE id = 'nextcloud-calendar'");
  P.ctx.db.run("UPDATE apps SET url = 'https://files.example.org/' WHERE id = 'nextcloud'");
  P.ctx.apps.repairExtras();
  const u = urls();
  assert.equal(u['nextcloud-calendar'], 'https://files.example.org/index.php/apps/calendar/');
  assert.equal(u['nextcloud-passwords'], 'https://files.example.org/index.php/apps/passwords/');
  // without the main Nextcloud tile, the extras are left alone
  P.ctx.apps.remove('nextcloud');
  P.ctx.apps.repairExtras();
  assert.equal(urls()['nextcloud-tasks'], 'https://files.example.org/index.php/apps/tasks/');
});
