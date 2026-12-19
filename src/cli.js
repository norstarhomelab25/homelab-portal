#!/usr/bin/env node
// Maintenance commands that work even when nobody can sign in, e.g. when the owner is locked out.
//   docker compose exec portal homelab-portal <command>
import readline from 'node:readline/promises';
import { loadConfig } from './config.js';
import { createContext } from './app.js';
import { newSetupCode } from './routes/setup.js';
import { newTotpSecret, otpauthUri, currentStep } from './security/totp.js';
import { hashPassword, passwordProblem } from './security/passwords.js';
import { caddyfile } from './services/apps.js';

const [cmd, arg] = process.argv.slice(2);
const ctx = createContext(loadConfig(), { log: console });
const { users, sessions, settings, audit, apps, config } = ctx;
const need = () => { const u = users.byUsername(arg); if (!u) { console.error(`No user called "${arg}".`); process.exit(1); } return u; };

const commands = {
  'setup-code'() {
    if (settings.site().setupComplete) return console.log('Setup is already finished.');
    console.log(`New setup code: ${newSetupCode(settings)}`);
  },
  'list-users'() {
    for (const u of users.all()) console.log(`${u.username.padEnd(24)} ${u.role.padEnd(6)} ${u.status.padEnd(12)} ${u.email}`);
  },
  unlock() {
    const u = need(); users.unlock(u.id); users.clearFailures(u.id);
    // a clock that went back leaves the last used code "in the future", and every code is refused until then
    if (u.totp_last_step > currentStep() + 1) users.update(u.id, { totp_last_step: 0 });
    audit.log('account.unlocked', { username: u.username, via: 'cli' }); console.log(`Unlocked ${u.username}.`);
    console.log(`Server time: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC. If that isn't the real time, authenticator codes won't work: fix the server's clock first.`);
  },
  'reset-totp'() {
    const u = need(); const secret = newTotpSecret();
    users.update(u.id, { totp_secret: ctx.sealer.seal(secret), totp_last_step: 0 });
    sessions.endForUser(u.id, 'revoked');
    audit.log('totp.reset', { username: u.username, via: 'cli' });
    console.log(`New authenticator key for ${u.username}: ${secret}\n${otpauthUri({ secret, account: u.username, issuer: settings.site().name })}`);
  },
  async 'set-password'() {
    const u = need();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const pw = await rl.question('New password: ');
    rl.close();
    const bad = passwordProblem(pw); if (bad) { console.error(bad); process.exit(1); }
    users.update(u.id, { password_hash: await hashPassword(pw) });
    sessions.endForUser(u.id, 'revoked');
    audit.log('password.reset', { username: u.username, via: 'cli' }); console.log('Password changed.');
  },
  'end-sessions'() { const u = need(); sessions.endForUser(u.id, 'revoked'); console.log(`Signed ${u.username} out everywhere.`); },
  caddyfile() {
    const site = settings.site();
    if (!site.setupComplete) return console.error('Finish setup first.');
    process.stdout.write(caddyfile({ portalUrl: site.portalUrl, portalUpstream: config.portalUpstream, email: site.acmeEmail, apps: apps.all(), demoHost: config.demoHost }));
  },
};

if (!commands[cmd]) {
  console.log(`Usage: homelab-portal <command> [username]

  setup-code              Print a new setup code (before setup is finished)
  list-users              List accounts
  unlock <user>           Unlock an account
  reset-totp <user>       Give an account a new authenticator key
  set-password <user>     Set a new password
  end-sessions <user>     Sign an account out everywhere
  caddyfile               Print the generated Caddyfile`);
  process.exit(cmd ? 1 : 0);
}
await commands[cmd]();
ctx.db.close();
