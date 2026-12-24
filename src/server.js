#!/usr/bin/env node
import { loadConfig } from './config.js';
import { createContext, createApp } from './app.js';
import { newSetupCode } from './routes/setup.js';

const config = loadConfig();
const ctx = createContext(config);
ctx.startOidc();
const app = createApp(ctx);

// After an update (the admin console's Update button, or a new image pulled any other way), say so in the audit log.
if (config.revision) {
  const before = ctx.settings.get('runningRevision');
  if (before && before !== config.revision) ctx.audit.log('portal.updated', { from: before.slice(0, 7), to: config.revision.slice(0, 7), version: config.version });
  if (before !== config.revision) ctx.settings.set('runningRevision', config.revision);
}
ctx.tour.sweep();

const sweeper = setInterval(() => { try { ctx.sessions.sweep(); } catch (e) { console.error(e); } }, 60_000);
const pruner = setInterval(() => ctx.audit.prune(365), 86400e3);

const server = app.listen(config.port, config.host, () => {
  const site = ctx.settings.site();
  console.log(`Homelab Portal listening on ${config.host}:${config.port}`);
  if (!site.setupComplete) {
    const code = newSetupCode(ctx.settings);
    console.log('\n  ┌─────────────────────────────────────────────────────────┐');
    console.log('  │  First run: open the portal in a browser to set it up.  │');
    console.log(`  │  Setup code: ${code}                                  │`);
    console.log('  └─────────────────────────────────────────────────────────┘\n');
  } else {
    console.log(`Portal address: ${site.portalUrl}`);
  }
});

// Tour videos can take a while to upload; the default (5 minutes for a whole request) is too short for those.
// Headers still have to arrive within a minute, which is what protects against connections left hanging.
server.requestTimeout = 60 * 60e3;

function shutdown() {
  clearInterval(sweeper); clearInterval(pruner);
  server.close(() => { ctx.db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
