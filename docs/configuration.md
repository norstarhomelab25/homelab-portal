# Configuration

## Environment variables (`.env`)

| Variable | Default | What it's for |
|---|---|---|
| `PORT` | `3000` | Port the portal listens on. |
| `HOST` | `0.0.0.0` | Address it binds to. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where the database and key live. |
| `SECRET_KEY` | *(generated)* | 32 random bytes, base64. Encrypts secrets in the database. If empty, `data/secret.key` is created on first start. |
| `PORTAL_UPSTREAM` | `portal:3000` | How Caddy reaches the portal; written into the generated Caddyfile. |
| `TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Which proxies may set `X-Forwarded-*` headers (Express `trust proxy` syntax). |
| `DEMO_HOST` | *(empty)* | Host name that shows the public demo instead of the portal, e.g. `demo.example.com`. See "Public demo" in the README. |
| `COOKIE_INSECURE` | `false` | Lets cookies work over plain http. Only for trying things on a LAN. |
| `NODE_ENV` | `production` | `development` allows `localhost` portal addresses in the wizard. `test` is for the test suite. |

## Settings (admin console → Settings, owner only)

### Sign-in and sessions

| Setting | Default | Notes |
|---|---|---|
| Wrong answers before lock | 3 | Passwords, text codes and authenticator codes all count. |
| When locked | Admin unlock | Or a cooldown of N minutes that doubles each time. |
| Sign out after idle | 120 minutes | Activity = using portal pages or apps behind the gateway. |
| End session after all pages close | 5 minutes | 0 turns it off. |
| Longest session | 24 hours | |
| Text code on new devices | On | Off = password and TOTP only. |
| Trust a device for | 90 days | |
| Sign-up codes last | 10 minutes | |
| Admin verification lasts | 15 minutes | Fixed for now. |

### Text messages and email

See [sms-and-email.md](sms-and-email.md). Saved secrets show as `••••••`; leave them like that to keep the saved value.

### Quotas

New accounts get 20 GB Nextcloud, 50 GB Immich and 1,000 AI credits a month (the owner is unlimited). Change the defaults in the setup wizard; change them per person in the admin console (Users → Select action → Set storage quotas / Set AI credit limit). Storage quotas reach apps through single sign-on claims; see [sso.md](sso.md).

## Apps

Apps added by the wizard come from presets (Nextcloud, Immich, Jellyfin, Guacamole) that know the right subdomain, port, gateway paths and SSO redirect addresses. Add others in the admin console under Applications:

- **Address:** where the tile goes, e.g. `https://wiki.example.com/`.
- **Server address** (owner only): the LAN address Caddy should proxy to. When set, the app gets its own block in the generated Caddyfile.
- **Gateway check:** every request, or off.
- **Visible to:** everyone, or administrators only. The gateway and SSO enforce this too.
