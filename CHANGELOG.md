# Changelog

## Unreleased

- Android and iOS apps (`mobile/`): the portal full-screen with a Launcher button at the bottom. Both build on GitHub Actions; the iOS build installs with Sideloadly, or build it in Xcode. Inside the apps, launcher tiles open in the same view, and sessions are labelled as the app.
- The setup wizard's last page no longer runs off the side of a phone screen.
- Apps open from the launcher in a new tab, so the launcher stays open. A switch in the account menu turns it off. docs/sso.md shows how to add a link back to the launcher inside Nextcloud and Jellyfin.
- Optional public demo on its own host name (`DEMO_HOST`): the interface runs in the visitor's browser with made-up accounts, and the sign-in and About pages link to it.

## 0.1.0: first working version

- Sign-in with password, a text code on new devices and TOTP; trusted devices; lockout with admin-unlock or cooldown modes; rate limits.
- Server-side sessions with idle, presence and maximum-age limits; admin verification for admin pages.
- Launcher with app tiles, news feed, quotas, AI credits and preferences.
- Gateway check for Caddy (`forward_auth`), plus Traefik and nginx support.
- OpenID Connect provider for single sign-on, with presets for Nextcloud, Immich and Jellyfin.
- Invite-only sign-up with admin approval, TOTP setup and email confirmation.
- Admin console: users, sign-ups, codes, apps, sessions, audit log with CSV export, settings, generated Caddyfile.
- News Sender for newsletters and the news feed.
- Local AI chat through Ollama with monthly credits.
- First-run setup wizard; maintenance CLI; Docker image and Compose file.
