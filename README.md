# Homelab Portal

A private, invite-only front door for a home server. People sign in once, with a passkey or with a password, an authenticator code and (on new devices) a text code, and every app they're allowed to use is one click away. Apps sit behind the portal, so a stranger who finds `cloud.your-domain.com` sees a "you need to sign in" page instead of a login form to attack.

> **Status: early (0.1).** Everything below works end to end and has automated tests, but it hasn't had an outside security review yet. Read [SECURITY.md](SECURITY.md) before you put it in front of anything important.

## What it does

- **One careful sign-in.** Password, then a 6-digit text code the first time someone uses a device, then a TOTP code from any authenticator app. Devices can be remembered so the text step is skipped next time.
- **Passkeys.** Once signed in, people can add a passkey from their account menu and from then on sign in with their face, fingerprint or device PIN: no password, no codes. Passkeys only work on the portal's own address, so a look-alike site can't collect them. The password and authenticator stay as the backup.
- **A launcher.** A home screen of app tiles with a news feed, the person's quotas and AI credits, and their preferences. **Take a tour** in its bottom corner walks new people through the basics (opening an app, their menu, passkeys, news, Messages, signing out), with a short video for each step that an admin records and uploads.
- **A gateway for your apps.** Caddy asks the portal "is this person signed in?" before passing a request to Nextcloud, Immich, Jellyfin or anything else. Paths that phone and desktop apps need can be let through.
- **Single sign-on for any app.** A built-in OpenID Connect provider (using the certified [oidc-provider](https://github.com/panva/node-oidc-provider) library) signs people into Nextcloud, Immich, Jellyfin and any other app that supports OpenID Connect, with their portal account. The owner connects an app in the admin console and pastes the client ID and secret into it. Your own websites, phone apps and scripts can use it too: [docs/connect-apps.md](docs/connect-apps.md) explains how it works and how to add it, with a small example app.
- **Invite-only accounts.** An admin makes a short-lived sign-up code. The new person fills in their details while an admin approves them, then sets up their authenticator and confirms their email. Or an admin starts the account with just a username and a temporary password, and the person signs in with those once to add their details, choose their own password and set up their authenticator.
- **Messages.** Private one-to-one chat between people who have it turned on, either themselves or by an admin. Admins can switch it on or off for someone but can't read anyone's messages.
- **An admin console.** Users, approvals, sign-up codes, apps, sessions, an audit log with CSV export, and settings. Admin pages ask for a fresh authenticator code or passkey every 15 minutes. Its first tab, **Pending actions**, lists what needs doing (sign-ups to approve, people locked out, an update to install, settings left half done), each with a button that does it, and is where the tour videos are uploaded.
- **One-click updates.** The owner can check for a new version and install it from the admin console, once a small updater container is added next to the portal ([docs/updating.md](docs/updating.md)).
- **News.** A News Sender for emailing the newsletter, which also posts to the bell on everyone's launcher.
- **Local AI chat** through Ollama, with monthly credits per person.
- **A setup wizard** that walks through your domain, apps, owner account, text messages and email, then hands you a ready-made Caddyfile.

## What you need

- A domain name you control, and a machine at home running Docker.
- Ports 80 and 443 forwarded to that machine (for HTTPS through Caddy).
- An authenticator app on your phone (Nextcloud Authenticator, iCloud Passwords, Aegis, Google Authenticator…).
- Optional: a [VoIP.ms](https://voip.ms) number for text codes, and an SMTP mail account (Proton Mail works) for email.

## Quick start

```bash
git clone <this repository> homelab-portal
cd homelab-portal
cp .env.example .env
docker compose up -d
docker compose logs portal        # the setup code is printed here
```

Open `http://<the machine's LAN IP>:3000` in a browser. The setup wizard asks for the setup code, then:

1. **Your portal.** A name, your domain, and where the portal lives (e.g. `example.com` or `portal.example.com`).
2. **Apps.** Tick the ones you run and give their LAN addresses. Each gets a subdomain.
3. **Your account.** You become the owner. Scan the QR code with your authenticator app.
4. **Text messages.** VoIP.ms, a webhook, or off. There's a "send a test text" button.
5. **Email.** SMTP with presets for Proton Mail. There's a "send a test email" button.
6. **Security.** Lockout rules and the idle timeout, with sensible defaults.

When it's done, the wizard shows your Caddyfile and the DNS records to add. Save the Caddyfile next to `docker-compose.yml`, then:

```bash
docker compose --profile caddy up -d
```

Sign in at `https://your-domain`. Once that works, remove the `ports:` lines from the `portal` service in `docker-compose.yml` so the portal is only reachable through Caddy.

## How it fits together

```
                          ┌──────────────────────────────┐
  browser ── HTTPS ──►  Caddy  ── portal.example.com ──►  portal   (sign-in, launcher, admin, SSO)
                          │                                  ▲
                          │  cloud.example.com               │ forward_auth: "signed in?"
                          └── asks the portal first ─────────┘
                              then ──► Nextcloud / Immich / Jellyfin / …
```

The portal never sits in the data path for your apps. Caddy proxies app traffic directly; it only asks the portal whether each request may go through. More in [docs/architecture.md](docs/architecture.md).

## Connecting your apps

- [docs/connect-apps.md](docs/connect-apps.md): letting any app, or your own, sign people in with their portal account. How it works, what to copy where, recipes for Grafana, Portainer, Gitea and Audiobookshelf, and a guide for developers.
- [docs/sso.md](docs/sso.md): signing in to Nextcloud, Immich, Jellyfin and Guacamole with portal accounts.
- [docs/reverse-proxy.md](docs/reverse-proxy.md): the generated Caddyfile, the three protection levels, and Traefik and nginx examples.
- [docs/sms-and-email.md](docs/sms-and-email.md): VoIP.ms, webhooks, Proton Mail and deliverability.

## Phone apps

[mobile/](mobile/README.md) has small Android and iOS apps that show the portal full-screen, with a bar at the bottom whose Launcher button brings you back from any app. Both build on GitHub with one click. Android installs the file directly; iPhones install it with Sideloadly or Xcode and your Apple ID.

## Public demo

The portal can also show a demo: the same sign-in pages, launcher and admin console, running entirely in the visitor's browser with made-up accounts and simulated text codes. It never touches your real accounts or apps, and it can't send anything to the server.

1. Pick a host name, like `demo.example.com`, and point it at your server like your other subdomains.
2. Set `DEMO_HOST=demo.example.com` in `.env` (or in your Portainer stack's environment variables) and restart the portal.
3. Add the host to your Caddyfile. It goes to the portal like the main site, with no gateway check:

   ```
   demo.example.com {
   	reverse_proxy portal:3000
   }
   ```

The sign-in page and About page then show a "Try the demo" link. The demo uses your portal's name and domain. Its source is [demo/index.html](demo/index.html), a single file you can also open straight from disk.

## Locked out?

Maintenance commands work from the server even when nobody can sign in:

```bash
docker compose exec portal homelab-portal unlock <username>
docker compose exec portal homelab-portal reset-totp <username>
docker compose exec portal homelab-portal set-password <username>
docker compose exec portal homelab-portal end-sessions <username>
docker compose exec portal homelab-portal list-users
docker compose exec portal homelab-portal caddyfile
docker compose exec portal homelab-portal setup-code     # before setup is finished
```

With Portainer, open the portal's container, choose **Console**, pick `/bin/sh` as the command (the image has no bash), connect, and type the same commands without `docker compose exec portal`.

**Authenticator codes keep being refused?** Codes only work when the server's clock is right. The sign-in page says so when your device's clock and the server's differ by more than a minute, and `unlock` prints the server's time. On a Linux host, `timedatectl` shows whether automatic time is on, and `sudo timedatectl set-ntp true` turns it on. If the clock is right and codes still fail, the authenticator app probably holds an old entry: `reset-totp` prints a new key to add, which replaces the old one.

## Backups and updates

Everything lives in `./data`: the SQLite database (`portal.db`), the encryption key (`secret.key`, unless you set `SECRET_KEY` in `.env`) and the tour videos (`tour/`). Back up both together; the database's secrets can't be read without the key.

To update, use the ready-made image. Every push to `main` is tested and published to GitHub's container registry by `.github/workflows/docker.yml`. Use it instead of building:

```yaml
  portal:
    image: ghcr.io/<owner>/<repo>:latest
```

Then update with:

```bash
docker compose pull portal
docker compose up -d
```

In Portainer: open the stack, click **Update the stack**, turn on **Re-pull image**, and click **Update**. To build it yourself instead, run `git pull`, `docker compose build portal` and `docker compose up -d`.

Or add the small updater container, and the admin console's **Update now** button does it for you: [docs/updating.md](docs/updating.md) walks you through it.

The database upgrades itself on start, and your data in `./data` (or the volume) is kept. Browsers pick up the new version the next time a portal page loads: the page points at scripts and styles under an address that changes with every release, so nobody has to clear their cache.

## More

- [docs/configuration.md](docs/configuration.md): environment variables and every setting.
- [docs/sharing.md](docs/sharing.md): sharing a Nextcloud folder or Immich photos between two people.
- [docs/updating.md](docs/updating.md): updating from the admin console.
- [docs/development.md](docs/development.md): running it locally, tests, and how the code is organised.
- [SECURITY.md](SECURITY.md): the security model, and how to report a problem.
- [CONTRIBUTING.md](CONTRIBUTING.md)

## Built with AI

Much of this project, including the code and these docs, was written with Claude, an AI model made by Anthropic, from a written spec and with human review. Treat it like any young security-sensitive project: read it, test it, and keep it updated.

## Credits

- [oidc-provider](https://github.com/panva/node-oidc-provider), [Express](https://expressjs.com), [Nodemailer](https://nodemailer.com) and [node-qrcode](https://github.com/soldair/node-qrcode).
- The interface font is [M PLUS Rounded 1c](https://fonts.google.com/specimen/M+PLUS+Rounded+1c), © The Rounded M+ Project Authors, under the SIL Open Font License (see `public/assets/fonts/OFL.txt`).
- Nextcloud, Immich, Jellyfin, Ollama, Guacamole, Caddy, VoIP.ms and Proton are trademarks of their owners. This project isn't affiliated with any of them.

## License

[MIT](LICENSE). Use it, change it, share it. The bundled font has its own license (SIL Open Font License, in `public/assets/fonts/OFL.txt`).
