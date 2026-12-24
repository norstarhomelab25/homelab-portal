# Architecture

## The pieces

| Piece | What it does |
|---|---|
| **Caddy** | Terminates HTTPS for every host name, gets certificates automatically, and for app hosts asks the portal whether each request may go through (`forward_auth`). |
| **Portal** (this project) | One Node.js process: the web UI, the JSON API, the gateway check Caddy calls, and the OpenID Connect provider. Stores everything in one SQLite file. |
| **Your apps** | Nextcloud, Immich, Jellyfin and so on. Caddy proxies to them directly; the portal is never in their data path. |
| **VoIP.ms / SMTP** | Optional. Send text codes and emails. |
| **Updater** | Optional. [Watchtower](https://watchtower.nickfedor.com/) in the same stack, with the Docker socket. It replaces the portal's container with the newest image when the portal asks it to (an owner clicked **Update now**), and does nothing otherwise. See [updating.md](updating.md). |

## Requests

### Signing in

```
browser                    portal
  │ POST /api/auth/login    │  password ok? new device?  → sets hp_login (10 min, Strict)
  │ POST /api/auth/sms      │  only on devices it hasn't seen
  │ POST /api/auth/totp     │  → sets hp_session (shared with app subdomains)
  │                         │    and hp_device if "remember this device" was ticked
```

Each step checks the lockout counter. The challenge between steps lives in `login_challenges`, keyed by the SHA-256 of the `hp_login` cookie.

Or with a passkey, in one step:

```
browser                              portal
  │ POST /api/auth/passkey/options    │  a fresh challenge  → sets hp_passkey (10 min, Strict)
  │ navigator.credentials.get()       │  (the device asks for face, fingerprint or PIN)
  │ POST /api/auth/passkey            │  signature, address and challenge ok? → sets hp_session
```

The sign-in page also offers saved passkeys in the username box's autofill list (`autocomplete="username webauthn"`), which runs the same requests. Adding a passkey (`/api/me/passkeys/options`, then `/api/me/passkeys`) and confirming it's you with one (`/api/auth/verify/options`, then `/api/auth/verify` or `/api/auth/elevate`) work the same way, with challenges tied to the session.

### Opening an app

```
browser ── GET https://cloud.example.com/ ──► Caddy
                                                │ GET /api/gateway/verify
                                                │   (Cookie, X-Forwarded-Host/Method/Uri)
                                                ▼
                                              portal: session valid? role allowed for this host?
                                                │ 200 + Remote-User…   or   302 → /blocked
                                                ▼
                                Caddy ──► Nextcloud (with Remote-* headers)
```

### Single sign-on

```
Nextcloud ── redirect ──► /oidc/auth?client_id=…            (oidc-provider)
                          → /oidc-interaction/:uid           (portal: is there a portal session?)
                             no  → /?next=/oidc-interaction/:uid → sign in → back here
                             yes → finish login as that user
                          → back to Nextcloud with ?code=…
Nextcloud ── POST /oidc/token ──► ID token with username, email, groups, quota
```

A custom check in the login prompt makes oidc-provider re-run the interaction whenever the portal session has ended or belongs to someone else, or the person's role no longer includes the app.

Every app with single sign-on turned on is a client, built from its row in `apps`: a "website or server app" gets a sealed client secret, and a "phone, desktop or in-browser app" gets none and must use PKCE. The provider is rebuilt whenever the owner changes an app (`ctx.startOidc()`); its state lives in `oidc_store`, so nothing in flight is lost. There's no consent screen, except that apps coming back through an app link or a loopback address (application type `native`) ask the person "Sign in to <app>?". `findAccount` checks the person's role against the app on every token refresh and userinfo request too, and ending someone's sessions deletes their grants in `oidc_store`, so apps' refresh tokens stop working. The steps for apps and developers are in [connect-apps.md](connect-apps.md).

## Data

One SQLite database, `data/portal.db`. Main tables:

| Table | Holds |
|---|---|
| `users` | Accounts: role, status, scrypt hash, sealed TOTP seed, lockout counters, quotas, credits, preferences |
| `sessions` | SHA-256 of each session token, activity and presence times, admin-verification expiry |
| `devices` | SHA-256 of trusted-device cookies |
| `login_challenges` | In-progress sign-ins between steps |
| `passkeys` | Public keys of people's passkeys, with name, provider, sign counter and last use |
| `passkey_challenges` | Outstanding passkey challenges, each usable once |
| `invites`, `signups` | Sign-up codes and in-progress sign-ups |
| `apps` | Launcher tiles (`on_launcher`), gateway settings, OIDC clients: client ID, sealed secret, redirect URIs, and `oidc_public` for apps without a secret |
| `news`, `news_reads`, `outbox` | The news feed, who read what, sent newsletters |
| `audit` | Who did what, when, from where |
| `settings` | Site, security, quotas, chat, and sealed SMS / email / OIDC-key settings; also the tour videos' details, pending actions put aside, the Caddyfile last applied, and the build that's running |
| `oidc_store` | oidc-provider's grants, codes, tokens and sessions |

"Sealed" means AES-256-GCM with the key from `SECRET_KEY` or `data/secret.key`.

Tour videos are files in `data/tour/`, one per step, named after the step. An upload is written to a temporary file there, checked (size, type, the first bytes really being MP4, WebM or QuickTime), then renamed into place, so a failed upload never replaces a good video.

### Updates

The GitHub workflow builds the image with the commit it came from (`PORTAL_REVISION`) and the repository (`PORTAL_REPOSITORY`). **Check for updates** asks GitHub's public API for the newest successful run of the Docker workflow on `main`, and compares its commit with the running one to list what's changed. The answer is kept for half an hour. **Update now** sends `POST /v1/update` to the updater with the shared token; the updater pulls the image, and if it's new, stops the portal and starts a new container with the same settings. When the portal starts as a different build, it writes `portal.updated` to the audit log. The admin console polls until the build changes, then reloads.

## Code layout

```
src/
  server.js          start-up, background sweeps, setup-code banner
  app.js             builds services and the Express app (headers, CSRF, routes)
  cli.js             maintenance commands
  config.js          environment variables
  db.js              SQLite + migrations
  cookies.js, http.js
  security/          crypto helpers, scrypt passwords, TOTP, rate limiting
  services/          settings, users, sessions, messaging, apps (+ Caddyfile), news, audit, validation,
                     starters (accounts an admin started), messages (Messages app), passkeys,
                     tour (launcher tour videos), updates (Check for updates / Update now)
  routes/            auth, signup, me, messages, admin, setup, gateway, guards
  oidc/provider.js   OpenID Connect provider, and its sign-in and sign-out pages
examples/
  sign-in-with-the-portal/   a dependency-free website that signs people in with the portal
public/
  index.html         the single page (background art + app container)
  assets/css/        theme
  assets/js/         core.js (helpers), main.js (routes), views/*
                     (served under /assets/v-<fingerprint of public/assets>/ and cached for a year; the page itself is never
                     cached, so a new release's files are always used. Scripts import each other by relative path.)
test/                node:test suites (unit + end-to-end API)
```

The front end is plain ES modules with no build step. Pages are rendered from template strings, and everything inserted is escaped with `esc()`.
