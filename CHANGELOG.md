# Changelog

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
