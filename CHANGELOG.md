# Changelog

## Unreleased

- Android and iOS apps (`mobile/`): the portal full-screen with a Launcher button at the bottom. Both build on GitHub Actions; the iOS build installs with Sideloadly, or build it in Xcode. Inside the apps, launcher tiles open in the same view, and sessions are labelled as the app.
- The setup wizard's last page no longer runs off the side of a phone screen.
- Apps open from the launcher in a new tab, so the launcher stays open. A switch in the account menu turns it off. docs/sso.md shows how to add a link back to the launcher inside Nextcloud and Jellyfin.
- When an app's sign-in fails with "redirect_uri did not match", the error page shows a signed-in admin the address the app sent, the ones registered for its client ID, and the likely fix (wrong app's client ID, http instead of https, renamed Jellyfin provider). The details also go to the log. docs/sso.md now has the Nextcloud user ID mapping that always works and explains "Failed to provision the user" and Jellyfin's "Error processing request."
- When an authenticator code fails because the server's clock is wrong, sign-in and admin verification say so instead of "That code isn't right" (the page sends its own clock; the code isn't used for this). `homelab-portal unlock` now prints the server's time and clears codes left blocked by a clock that went back. The README covers running the commands from Portainer.
- Jellyfin is no longer behind the gateway by default. Its phone apps load the web client from the server, so the check on `/web` signed them out whenever the portal session ended (2 hours idle), while its API was always open. The owner can now change any app's gateway check in the admin console (Applications → Change…); existing installs keep their setting until changed. docs/sso.md covers staying signed in and Quick Connect for TVs.
- Optional public demo on its own host name (`DEMO_HOST`): the interface runs in the visitor's browser with made-up accounts, and the sign-in and About pages link to it.
- Admins can start an account with just a username and a temporary password (Users → New account…). The person signs in with them once and finishes the account themselves: their details, their own password and their authenticator, with no approval step. Only the owner can start administrator accounts. **Print signup info** prints a slip with the sign-in address, username, temporary password and next steps to hand to the person.
- Messages: a new built-in app for private one-to-one chat. It's off until someone turns it on (or an admin does it for them), both people need it on, and admins can't read messages. Message text is encrypted in the database. Existing installs get the tile on upgrade. A removed Messages or News tile can be put back under Applications.
- docs/sharing.md: how to share a Nextcloud folder or Immich photos between two people, and Team folders for groups.
- Sign-up codes can last longer: when making one, choose the default, 1 hour, 1 day, 7 days or 30 days, for sending it by email or post. **Print** makes a one-page invitation with the address and code. Codes still work once and need approval. The codes list shows time left in hours and days.
- The sign-up page now picks up where someone left off instead of asking for their code again, and a sign-up started with a code is kept on that device for 14 days instead of 2 hours, so people can close the page while they wait for approval.
- Fixed: after an update, browsers could keep running the previous version's scripts for up to a day (new tiles did nothing, new admin features were missing). Scripts and styles are now served from an address that changes with every release and cached for a year; the page itself is never cached. A missing asset now returns 404 instead of the page.
- Typing an authenticator code that was already used (say, the same code for sign-in and then the admin console) no longer counts toward locking the account. The message says the code was already used and to wait for the next one. Wrong codes still count.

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
