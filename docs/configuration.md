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
| `UPDATE_URL` | *(empty)* | Where the updater container listens, normally `http://updater:8080`. Turns on **Update now** in the admin console. See [updating.md](updating.md). |
| `UPDATE_TOKEN` | *(empty)* | The shared secret between the portal and the updater (the updater's `WATCHTOWER_HTTP_API_TOKEN`). |
| `PORTAL_REVISION`, `PORTAL_REPOSITORY` | *(set in the image)* | The commit and GitHub repository the image was built from, filled in by the GitHub workflow. Used by **Check for updates**. Leave them alone. |
| `GITHUB_API_URL` | `https://api.github.com` | Where **Check for updates** asks. Only for tests. |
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
| Sign-up codes last | 10 minutes | The default for new codes. Each code can be given its own length, up to 30 days. |
| Admin verification lasts | 15 minutes | Fixed for now. A passkey works as well as a code. |

### Passkeys

There's nothing to turn on. Everyone can add passkeys from their account menu, and the sign-in page offers them. A few things to know:

- Passkeys belong to the portal's host name (`portal.example.com`). They work in up-to-date Safari, Chrome, Edge and Firefox on iPhone, iPad, Mac, Windows, Android and Linux. On a computer without the passkey, the browser shows a QR code to scan with the phone that has it.
- They don't work if the portal is opened at another address (its IP address, say), or inside the phone apps.
- If the portal moves to another host name, everyone's passkeys stop working: they sign in with their password and code and add new ones.
- Text codes and "trusted device" don't apply to passkey sign-ins. Session limits (idle, all pages closed, longest session) apply the same.

### Text messages and email

See [sms-and-email.md](sms-and-email.md). Saved secrets show as `••••••`; leave them like that to keep the saved value.

### Quotas

New accounts get 20 GB Nextcloud, 50 GB Immich and 1,000 AI credits a month (the owner is unlimited). Change the defaults in the setup wizard; change them per person in the admin console (Users → Select action → Set storage quotas / Set AI credit limit). Storage quotas reach apps through single sign-on claims; see [sso.md](sso.md).

## People

### New accounts

There are two ways to add someone:

- **Sign-up code** (Sign-up codes → Generate sign-up code…): a code the person enters on the sign-up page. They fill in everything, including their username, and an admin approves them. When you make a code you choose how long it works: the default from Settings (10 minutes unless changed), 1 hour, 1 day, 7 days or 30 days. Pick a long one to send by email or post; **Print** makes a one-page invitation with the sign-up address, the code, when it expires and what to do. A code works once whatever its length, and you can revoke it any time. Someone who has entered a code can close the page and come back to `/signup` on the same device for up to 14 days, for example while they wait for approval.
- **New account** (Users → New account…): you choose the username and get a temporary password, shown once. Give both to the person, or click **Print signup info** for a one-page slip with the sign-in address, username, temporary password, when it expires and what to do next (not offered inside the phone apps, which can't print). When they sign in with them, they go straight to the sign-up steps with the username fixed and no approval needed: their name, email and phone, a new password of their own (it can't be the temporary one), and their authenticator. The temporary password then stops working. Until they finish, nothing exists in the user list, so the temporary password can't open any app.

  Temporary passwords work for 7 days by default (the API takes 1–30). Wrong guesses count like a normal sign-in: after the usual number of failed attempts the new account locks, and you cancel it and make another. Only the owner can start an administrator account. Pending new accounts are listed under the user table, where you can cancel them.

### Messages

Messages is a built-in app for private one-to-one chat. Everyone starts with it off. Someone can turn it on from the Messages tile or their account menu, or an admin can do it for them (Users → Select action → Turn on Messages). Two people can message each other only while both have it on. Turning it off keeps earlier conversations but stops new messages both ways.

Administrators can't read messages. Nothing in the admin console or its API returns message text or shows who talks to whom; the audit log only records Messages being turned on or off. Message text is encrypted in the database with the server's key (see [SECURITY.md](../SECURITY.md)). Deleting an account deletes its messages.

To turn Messages off for everyone, remove the Messages app under Applications. Conversations are kept, and **Put back** under the table restores it.

## Apps

Apps added by the wizard come from presets (Nextcloud, Immich, Jellyfin, Guacamole) that know the right subdomain, port, gateway paths and SSO redirect addresses. Add others in the admin console under Applications:

- **Address:** where the tile goes, e.g. `https://wiki.example.com/`.
- **Server address** (owner only): the LAN address Caddy should proxy to. When set, the app gets its own block in the generated Caddyfile.
- **Gateway check:** every request, or off.
- **Visible to:** everyone, or administrators only. The gateway and SSO enforce this too.
