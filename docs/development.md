# Development

## Running it locally

Requires Node.js 22.13 or newer. There's no build step.

```bash
npm install
npm run dev          # restarts on changes; NODE_ENV=development
```

Open http://localhost:3000 and use the setup code from the terminal. In development mode the wizard accepts `localhost:3000` as the portal address, and you can pick **Server log** for text messages and email to see codes and links in the terminal.

## Tests

```bash
npm test
```

- `test/unit.test.js`: TOTP against the RFC 6238 vectors, scrypt, encryption, code formats, phone numbers, the Caddyfile generator.
- `test/api.test.js`: the whole flow over HTTP against a real server with a throwaway database. Covers the setup wizard, sign-in with text code and TOTP, trusted devices, the gateway, admin verification, invites and sign-up with approval and email confirmation, lockout and unlock, the newsletter, ending sessions, CSRF, and a complete single sign-on login, including that a signed-out portal session blocks SSO.
- `test/passkeys.test.js`: adding passkeys, signing in with them, admin verification with them, and the ways a passkey must be refused (replayed, from another site, without face/fingerprint/PIN, removed, someone else's). `test/softkey.js` is a pretend passkey that makes real signatures.
- `test/connect-apps.test.js`: single sign-on for any app. Redirect address rules, apps with and without a secret, both ways of sending the secret, PKCE, refresh tokens, the "Sign in to <app>?" step, editing and turning off sign-on, who may set it up, and that losing access stops an app's tokens. It also starts `examples/sign-in-with-the-portal/app.js` and signs in through it, once as each kind of app.
- `test/tour-actions.test.js`: the launcher tour (uploading, replacing and removing videos, refusing files that aren't video, playing one back in pieces), the Pending actions list and who sees what in it, and Check for updates / Update now against a pretend GitHub and a pretend updater.
- `test/ratelimit.test.js`: rate limits with test mode's relaxed limits turned off.

Text messages and email go to an in-memory outbox in tests (`ctx.memory`).

## Conventions

- **Dependencies:** as few as possible, and only well-known ones. Crypto uses `node:crypto`; the database uses `node:sqlite`. Passkey checks use `@simplewebauthn/server` rather than hand-written WebAuthn parsing.
- **Secrets:** never store them in plain text. Use `sealer.seal()`, or store a SHA-256 for tokens that only need comparing.
- **Errors:** every API error is `{ error: <code>, message: <sentence for people> }`. Throw with `fail(status, code, message)`.
- **Front end:** escape everything with `esc()` before it goes into HTML. No inline scripts (the CSP forbids them).
- **Writing:** UI text is sentence case. Capitals are for the start of a sentence, names and acronyms.

## Renaming the project

```bash
node scripts/rename.js "New Name" new-name
npm install
```

This replaces "Homelab Portal" and `homelab-portal` everywhere (package name, CLI, Docker image, docs, UI defaults). Running portals keep the name chosen in their setup wizard.
