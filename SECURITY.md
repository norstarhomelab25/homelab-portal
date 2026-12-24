# Security

Homelab Portal decides who gets into your home server, so security problems in it matter. This page covers how to report one, what the portal is designed to protect against, how each part works, and what it doesn't do (yet).

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's **private vulnerability reporting** (the "Report a vulnerability" button on the Security tab of this repository) and include:

- what you found and where (file, endpoint or screen),
- how to reproduce it,
- what an attacker could do with it.

You'll get a reply within a week. Once a fix is out, you'll be credited in the changelog unless you'd rather not be.

## Supported versions

Only the latest release gets security fixes while the project is at 0.x.

## What it's designed to protect against

**In scope**

- Strangers on the internet finding your apps and attacking their login pages.
- Guessed, reused or phished passwords. A password alone never gets anyone in.
- Brute-forcing passwords, text codes, authenticator codes and sign-up codes.
- Stolen or leaked links. Links never contain anything secret.
- Cross-site request forgery, clickjacking and script injection against portal pages.
- A stolen copy of the database. Session tokens are stored hashed, and secrets are encrypted with a key kept outside the database.
- Someone claiming a fresh install before you do.

**Assumed trusted**

- The machine the portal runs on, and anyone with a shell on it.
- Your LAN, as far as apps' own ports go: apps should only be reachable through Caddy (see the operator checklist).
- Administrators. They can approve accounts, unlock people and change apps. Only the owner can change roles, routing and secrets.

## How it works

### Passwords

Hashed with **scrypt** (N=2¹⁵, r=8, p=1, 16-byte random salt), built into Node and on OWASP's list of recommended password hashes. Minimum length is 12 characters. A sign-in for a username that doesn't exist still runs a full hash, so response times don't reveal which usernames are real.

### Authenticator codes (TOTP)

RFC 6238: SHA-1, 6 digits, 30-second steps, which is what common authenticator apps use. Secrets are 160 random bits, stored encrypted. A code is accepted for one step either side of the current one to allow for clock drift, and **each code works only once**: the last used step is recorded, and older or equal steps are refused.

### Text codes

Six random digits from the OS's secure random generator. Only a salted SHA-256 of the code is stored. It expires after 5 minutes, and a new one can be requested every 30 seconds. Text codes are only ever asked for **as well as** TOTP, never instead of it, because SMS can be intercepted (SIM swapping). They're skipped on devices the person chose to remember.

### Trusted devices

After a successful sign-in with a text code, "Remember this device" sets a separate random cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, 90 days by default). Only its SHA-256 is stored. People can forget their device from their account menu, and admins can clear anyone's devices.

### Passkeys

A passkey is a key pair made by the person's device or password manager (iCloud Keychain, Google Password Manager, Windows Hello, 1Password, a security key…). The private half never leaves it; the portal stores only the public half (`passkeys` table) and checks signatures with [@simplewebauthn/server](https://github.com/MasterKale/SimpleWebAuthn). A stolen database can't be used to sign in.

- **Instead of the password and both codes.** A passkey sign-in is one step. It's accepted only with *user verification* (face, fingerprint or device PIN), so it is two factors in one: something you have (the device or password-manager account) and something you are or know. Passkeys without user verification are refused.
- **Bound to the portal's address.** Passkeys belong to the portal's host name (`portal.example.com`), and every answer must come from a page at exactly the portal's address (`https://portal.example.com`). Browsers enforce this, and the server checks it too, so a look-alike site gets nothing it can use. This is the main reason passkeys are safer than a password plus a code, which can be typed into a fake page. If the portal ever moves to a different host name, existing passkeys stop working: people sign in with their password and code and add new ones.
- **Challenges.** Every passkey request uses a fresh random challenge that works once and expires (10 minutes on the sign-in page, 5 minutes otherwise). Sign-in challenges are tied to a `hp_passkey` cookie (`HttpOnly`, `SameSite=Strict`, path `/api/auth/passkey`); the others to the session.
- **Adding one** needs a recent proof that it's really the account holder: a sign-in in the last 10 minutes, or a fresh authenticator code (or another passkey of theirs). So someone who finds an unlocked computer can't quietly add their own passkey. Wrong codes here count toward the lockout like anywhere else. The browser is told which passkeys the account already has, so the same device isn't added twice. Up to 20 per account.
- **Lockout.** A passkey can't be guessed, so a failed passkey doesn't count toward the lockout; the endpoints are rate limited (30 a minute per IP). A locked or unconfirmed account stays shut whether or not the person has a passkey.
- **Removing.** People remove their own passkeys from the account menu; admins can remove all of someone's (Users → Remove passkeys…), for example when a phone is lost. Deleting an account deletes its passkeys. Where the browser supports it, the portal then tells the password manager which passkeys it no longer accepts, so they stop being offered.
- **Sign counters** are checked when the authenticator reports one. Synced passkeys always report 0, which is normal.
- **Not in the phone apps.** The apps' built-in web views can't reach the phone's passkeys, so the apps keep to the password and codes.

### Lockout

Wrong passwords, text codes and authenticator codes (including the admin verification code) all count toward the same limit, 3 by default. Passkeys don't (see above). An authenticator code that was **already used** is refused but doesn't count: it's a right code typed twice (easy to do when signing in and then opening the admin console), the person is told to wait for the next one, and the audit log records `login.code_reused`. Only a code that matches a step from the last two minutes, at or before the last step used, is treated this way, so the answer can only come back for a code someone already had, and it says nothing about the next code. The rate limit still applies to these requests. When it's reached, the account locks and its sessions end. Two modes:

- **Admin unlock** (default, as originally specified): locked until an admin unlocks it.
- **Cooldown:** unlocks after 15 minutes, doubling each time it happens again.

Admin-unlock mode means anyone who knows a username can lock that person out on purpose. Cooldown mode is harder to abuse. Usernames that don't exist "lock" the same way, so lockout behaviour can't be used to find real accounts. On top of this, sign-in endpoints are rate limited per IP address (10 attempts a minute for passwords).

### Sessions

On sign-in the server makes a 256-bit random token, sends it in a cookie and stores only its SHA-256. The cookie is:

- `HttpOnly`: page scripts can't read it.
- `Secure`: sent over HTTPS only.
- `SameSite=Lax`: other sites can't use it in the background.
- `Domain=<your domain>`: so app subdomains carry it to the gateway check.
- No expiry: the browser drops it when it closes.

A session ends when any of these happen:

- no activity for 2 hours (configurable),
- no open portal page has checked in for 5 minutes, meaning every page was closed (configurable, 0 turns it off),
- it reaches 24 hours old,
- the person signs out, or an admin ends it,
- the account is locked or deleted.

Heartbeats from open pages count as presence, not activity, so a forgotten tab doesn't keep a session alive past the idle limit.

### Admin verification

The admin console and News Sender need a fresh authenticator code, or one of the admin's own passkeys, even for a signed-in admin, and that lasts 15 minutes. Every admin action is written to the audit log with who, what, when and from which IP.

### The gateway

Caddy's `forward_auth` sends each app request's cookies to `/api/gateway/verify` first. The portal looks up the session and checks that the person's role may use that app, matched by host name. If they may, Caddy passes the request on with `Remote-User`, `Remote-Email`, `Remote-Name` and `Remote-Groups` headers. If not, the browser is sent to a "you need to sign in" page and the app never sees the request.

Per app, the gateway check can be:

- **full**: every request,
- **web**: the web UI only, with the paths that phone and desktop apps use let through, because those apps can't carry the portal cookie,
- **off**.

See [docs/reverse-proxy.md](docs/reverse-proxy.md).

### Single sign-on

The OpenID Connect provider is [oidc-provider](https://github.com/panva/node-oidc-provider), an OpenID Certified implementation. Authorization codes last 60 seconds. Signing keys (RSA-2048) and cookie keys are generated on first use and stored encrypted. Each app has its own client ID and secret, and can only use its registered redirect URIs.

An app can only reuse a single sign-on session while the portal session behind it is still alive. After signing out of the portal, apps have to send the person back through a full portal sign-in. People whose role doesn't include an app are refused at the SSO step as well as at the gateway.

Only the owner can turn on single sign-on for an app, see its secret or make a new one, since it hands the app people's names and email addresses. Redirect addresses must match exactly, use `https://` (plain `http://` only to the same computer: `localhost`, `127.0.0.1`, `[::1]`), and can't contain `#`, `*` or a user name. App links like `com.example.app:/callback` are only accepted for apps without a secret. Apps without a secret (phone, desktop and in-browser apps) must use PKCE. When one comes back through an app link or a loopback address, which another app on the same device could claim, the person is asked "Sign in to <app>?" first. Refresh tokens need `offline_access` with `prompt=consent`, and last at most 14 days from sign-in.

The person's access is checked again whenever an app renews a sign-in or asks for their details. A role change, a lock, ending their sessions or deleting their account stops apps' tokens, not only new sign-ins. Signing out of one browser doesn't: it would sign their TV and phone apps out too.

### Requests from the browser

- **CSRF:** every state-changing API call must carry an `X-Requested-With: portal` header (which other sites can't send without a CORS preflight the portal never allows) and, if the browser sends an `Origin`, it must be the portal's own.
- **Headers:** a strict Content-Security-Policy (`script-src 'self'`, no inline scripts, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, a restrictive `Permissions-Policy`, and HSTS over HTTPS.
- **Output:** everything shown in the browser is HTML-escaped. The only HTML inserted as-is is the QR code SVG the server generates.

### The public demo

If `DEMO_HOST` is set, requests for that host name get one static page and nothing else: no API, no sign-in, no single sign-on. Its demo accounts, codes and admin actions live in the visitor's own browser storage. The page has its own Content-Security-Policy with `connect-src 'none'` and `form-action 'none'`, so it can't send anything anywhere. The demo usually sits under the same domain as the portal, so browsers send it the portal's session cookie. That cookie is `HttpOnly`, so the demo's scripts can't read it, and the demo host never acts on it.

### Secrets at rest

Authenticator seeds, SMS and SMTP credentials, OIDC client secrets and signing keys are encrypted with **AES-256-GCM**. The key comes from `SECRET_KEY` or `data/secret.key` (created with mode 600), never from the database.

### Messages

Message text is encrypted in the database with the same AES-256-GCM key, so a copy of the database alone doesn't reveal it, and no admin page or API returns it. This is **not end-to-end encryption**: the server decrypts messages to deliver them, so whoever runs the server and holds its key could read them. Both people have to turn Messages on before either can send.

### Sign-up codes and setup

- **Sign-up codes:** 16 random letters (about 75 bits), valid for 10 minutes by default or as long as the admin chooses for that code (up to 30 days, for sending one by email or post), claimed by the first person to enter one, and spent when the account is created. Any active code can be revoked. A sign-up started with a code is kept in that browser for 14 days (an `HttpOnly` cookie limited to the sign-up API), so the person can wait for approval and come back. New accounts need admin approval, a TOTP setup, and (if email is configured) a confirmed email address before they can sign in.
- **New accounts started by an admin:** the temporary password (16 random characters, about 79 bits) is stored only as a hash and shown once. It only opens the sign-up steps for that username, expires after 7 days by default, locks after the usual number of wrong attempts, and stops working when the account is finished or cancelled.
- **Setup:** until setup is finished, every API except the setup wizard's is closed, and the wizard only works with the one-time setup code printed in the server log. When setup finishes, the setup API turns itself off.

## Operator checklist

- [ ] Run it behind Caddy (or another proxy) with HTTPS. Sign in through `https://`, never the LAN port.
- [ ] After setup, remove the `3000:3000` port mapping so the portal is only reachable through the proxy.
- [ ] Make sure your apps' own ports aren't reachable from the internet, only through Caddy. If an app trusts the `Remote-User` header, it must not be reachable any other way, or that header could be forged.
- [ ] Give each app its own single sign-on client, and keep client secrets out of anything that ships to browsers or phones. Turn off sign-on (or remove the app) for apps you stop using.
- [ ] Keep Ollama, Guacamole and the like LAN-only. Ollama has no login of its own.
- [ ] Back up `data/` (database and key together) and keep the backup somewhere safe.
- [ ] Set up SPF, DKIM and DMARC for your sending domain (see [docs/sms-and-email.md](docs/sms-and-email.md)).
- [ ] Keep the portal, Caddy and your apps updated.
- [ ] Glance at the audit log now and then, especially failed sign-ins and lockouts.

### Tour videos

Admins can upload one video per tour step, up to 1 GB each. Any signed-in person can watch them (they're for teaching people the portal), and nobody who isn't signed in can. The portal checks each file's first bytes as well as its type, so only real MP4, WebM and QuickTime files are kept, and it always serves them with their video type, which browsers won't run as a page.

### Updates

**Check for updates** sends GitHub's public API the repository name and two commit IDs, and nothing else. **Update now** is for the owner only, behind admin verification, and logged.

The optional updater container has the Docker socket, which gives it full control of Docker on the host. That's why it's a separate container and not part of the portal: the portal, the part that faces the internet, never has the socket. The updater has no published port, so only containers in the same stack can reach it; it acts only on a request carrying `UPDATE_TOKEN`; with its HTTP API on it never updates on a schedule; and `WATCHTOWER_LABEL_ENABLE` limits it to the containers labelled for it, which is only the portal. Keep it that way: don't publish its port or label other containers unless you mean to. What it installs is whatever the image tag (normally `latest`) points to, so the protections on the image's repository and its GitHub workflow are what decide what runs.

## Known limitations

- **Passkeys don't work inside the phone apps yet.** People sign in there with their password and codes.
- **SMS is the weakest factor.** That's why it's only ever extra, on top of a password and TOTP.
- **Admin-unlock lockout can be abused** to lock someone out (see Lockout). Cooldown mode avoids that.
- **"web" protection lets native-app paths through.** Those requests are protected by each app's own login, not by the portal.
- **App traffic counts as activity.** Requests through the gateway reset the idle timer, so an app that polls in the background (Nextcloud does) keeps the session active while it's open.
- **Rate limits live in memory,** per portal process. That's fine for one home server, but they reset when the portal restarts.
- **Messages aren't end-to-end encrypted.** See Messages above.
- **Deleting a portal account doesn't delete the person's accounts inside apps.** Single sign-on stops working for them, but remove their app accounts too.
- **The setup code travels over plain HTTP** if you run the wizard over the LAN port. Do setup on a network you trust.
- **Quotas are passed to apps through SSO claims.** They take effect when the person next signs in to that app, and only if the app is set up to read them.
