# Architecture

## The pieces

| Piece | What it does |
|---|---|
| **Caddy** | Terminates HTTPS for every host name, gets certificates automatically, and for app hosts asks the portal whether each request may go through (`forward_auth`). |
| **Portal** (this project) | One Node.js process: the web UI, the JSON API, the gateway check Caddy calls, and the OpenID Connect provider. Stores everything in one SQLite file. |
| **Your apps** | Nextcloud, Immich, Jellyfin and so on. Caddy proxies to them directly; the portal is never in their data path. |
| **VoIP.ms / SMTP** | Optional. Send text codes and emails. |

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

A custom check in the login prompt makes oidc-provider re-run the interaction whenever the portal session has ended or belongs to someone else.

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
| `apps` | Launcher tiles, gateway settings, OIDC clients (sealed secrets) |
| `news`, `news_reads`, `outbox` | The news feed, who read what, sent newsletters |
| `audit` | Who did what, when, from where |
| `settings` | Site, security, quotas, chat, and sealed SMS / email / OIDC-key settings |
| `oidc_store` | oidc-provider's grants, codes, tokens and sessions |

"Sealed" means AES-256-GCM with the key from `SECRET_KEY` or `data/secret.key`.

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
                     starters (accounts an admin started), messages (Messages app), passkeys
  routes/            auth, signup, me, messages, admin, setup, gateway, guards
  oidc/provider.js   OpenID Connect provider
public/
  index.html         the single page (background art + app container)
  assets/css/        theme
  assets/js/         core.js (helpers), main.js (routes), views/*
                     (served under /assets/v-<fingerprint of public/assets>/ and cached for a year; the page itself is never
                     cached, so a new release's files are always used. Scripts import each other by relative path.)
test/                node:test suites (unit + end-to-end API)
```

The front end is plain ES modules with no build step. Pages are rendered from template strings, and everything inserted is escaped with `esc()`.
