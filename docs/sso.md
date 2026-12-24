# Single sign-on

The portal is an OpenID Connect provider. Apps that support "Sign in with OpenID Connect" (or OAuth) can use portal accounts, so people sign in once and every app knows who they are.

**Discovery address:** `https://<your portal>/oidc/.well-known/openid-configuration`
**Issuer:** `https://<your portal>/oidc`

Apps added from a preset already have a client ID, secret and redirect addresses. As the owner, open the admin console → **Applications** → **Details…** in the app's **Single sign-on** column.

This page covers Nextcloud, Immich and Jellyfin. To connect any other app, or your own, see [connect-apps.md](connect-apps.md).

## What apps receive

| Claim | Scope | Value |
|---|---|---|
| `sub`, `preferred_username` | `openid`, `profile` | The portal username (stable, never reused) |
| `name` | `profile` | Full name |
| `email`, `email_verified` | `email` | Email address (verified by the portal) |
| `groups` | `groups` | `users`, plus `admins` for administrators, plus `owners` for the owner |
| `quota` | `quota` | Nextcloud quota, e.g. `20 GB`, or `none` for unlimited |
| `immich_quota` | `quota` | Immich quota in GiB (left out for unlimited) |

Claims are included in the ID token and from the userinfo endpoint. Apps get the claims for the scopes they ask for, so ask for `quota` and `groups` if you want those.

Apps can send their client secret to the token endpoint either way, **client_secret_post** (in the request body) or **client_secret_basic** (HTTP Basic), so if an app asks, either is fine.

A person whose role doesn't include an app is refused at sign-on, not only at the gateway. And after someone signs out of the portal, apps can't quietly sign them in again.

The steps below were written against current versions of each app or plugin. Setting names move around between releases, so check the app's own docs if something doesn't match.

## Nextcloud

Install the **OpenID Connect user backend** app (`user_oidc`), then go to *Administration settings → OpenID Connect* and register a provider:

- **Identifier:** anything, e.g. `portal`
- **Client ID / Client secret:** from the admin console
- **Discovery endpoint:** the discovery address above
- **Scope:** `openid email profile groups quota`, separated by spaces, not commas
- **Attribute mapping:** leave **User ID** empty: Nextcloud then uses `sub`, which is the portal username and is always sent. Display name `name`, email `email`, quota `quota`, groups `groups`.
- Turn off **Use unique user ID** if you want Nextcloud usernames to match portal usernames rather than a hash.

**"Failed to provision the user"** means Nextcloud didn't find the user ID in what the portal sent. Almost always the User ID mapping names a claim that isn't there: a typo, a stray space after it, or `preferred_username` while the Scope lacks `profile`. Empty the field and try again. If it still fails, check `config.php` for `'disable_account_creation' => true` or `'auto_provision' => false` under `user_oidc`. Nextcloud slows sign-ins down after a few failures; `occ security:bruteforce:reset <your IP>` clears that while you test.

**Calendars and contacts on phones.** People who sign in through the portal have no Nextcloud password, so the phone's own Calendar and Contacts settings need an app password (*Settings → Security → Devices & sessions → Create new app password*, or open `https://cloud.<domain>/index.php/settings/user/security`; on a phone the Security link is behind the menu button at the top left). The user name must be the **Login** that box shows, exactly. With **Use unique user ID** on that's a long hash, not the portal username, and an email address doesn't work either, so use **Copy login name**. On Android, DAVx⁵ started from the Nextcloud app's *Sync calendars & contacts* signs in through the browser and needs neither. A wrong try counts against Nextcloud's sign-in limit: after about ten in half an hour it refuses that address for a while, even with the right details. The Caddy redirects in [reverse-proxy.md](reverse-proxy.md) are needed for the phone to find the calendars when given just the host name.

The redirect addresses `https://cloud.<domain>/apps/user_oidc/code` and `/index.php/apps/user_oidc/code` are already registered. To make the portal the default login, set `'user_oidc' => ['allow_multiple_user_backends' => 0]` in `config.php` once you've checked an admin can still sign in.

## Immich

*Administration → Settings → Authentication Settings → OAuth*:

- **Issuer URL:** the issuer above
- **Client ID / Client secret:** from the admin console
- **Scope:** `openid email profile quota`
- **Token endpoint auth method:** `client_secret_post`
- **Storage quota claim:** `immich_quota`
- **Auto register:** on. **Auto launch:** on, if you want the login screen skipped.
- **Mobile redirect URI override:** on, set to `https://photos.<domain>/api/oauth/mobile-redirect`. The portal only accepts web addresses as redirects, and this Immich page passes the sign-in on to the phone app.

Registered redirects: `https://photos.<domain>/auth/login`, `/user-settings` and `/api/oauth/mobile-redirect`.

## Jellyfin

Install the **SSO Authentication** plugin (`9p4/jellyfin-plugin-sso`) and add an OpenID provider:

- **Name of the provider:** `portal` (the registered redirects use this name)
- **OpenID Endpoint:** the full issuer address, `https://<your portal>/oidc`, the same one Immich uses. Anything else, such as just `portal`, crashes the plugin with "Error processing request."
- **Client ID / Secret:** Jellyfin's own pair from the admin console (the ID starts with `jellyfin-`)
- **Scheme Override:** `https`. Caddy talks to Jellyfin over plain http, so without this the plugin sends an `http://` address, and the portal refuses it with "redirect_uri did not match".
- **Enabled:** ticked. A new provider starts switched off.
- **Roles:** `users`; **Admin roles:** `admins`; **Role claim:** `groups`
- **Request additional scopes:** `groups`
- **Enable All Folders:** ticked, or tick the libraries under **Enabled Folders**. With neither, people sign in to an empty Jellyfin.
- Leave **Default username claim** empty (it then uses `preferred_username`, the portal username) and **Enable Role-Based Folder Access** off unless you add folder mappings.

If the portal still says "redirect_uri did not match", try once more while signed in to the portal as an admin: the error page then shows the address Jellyfin sent, the ones registered for that client ID, and which setting to change. The same details go to the portal's log.

**"Error processing request."** is Jellyfin's message for a crash inside the plugin; Jellyfin's log (*Dashboard → Logs*) has the details under "Error processing request. URL …". The address bar says which step failed:

- **…/sso/OID/start/portal:** it never reached the portal. The **OpenID Endpoint** isn't the full issuer address, the provider isn't **Enabled**, or the name in the link doesn't match the provider's name exactly (`Portal` and `portal` are different).
- **…/sso/OID/redirect/portal:** the portal signed you in, then the plugin failed. Usually **Enable Role-Based Folder Access** is on with no folder mappings: turn it off.

**Staying signed in.** Jellyfin's own sign-ins don't expire, so the phone apps stay signed in once Jellyfin isn't behind the gateway (its default; see [reverse-proxy.md](reverse-proxy.md)). TV apps such as Roku can't use single sign-on: make sure **Quick Connect** is on (*Dashboard → General*), choose Quick Connect on the TV, and approve the code it shows from the Jellyfin website or phone app (your profile menu → *Quick Connect*).

People sign in at `https://jellyfin.<domain>/sso/OID/start/portal`; the plugin's README shows how to add a button to the login page. Registered redirects: `/sso/OID/redirect/portal` and `/sso/OID/r/portal`.

## Guacamole (Virtual Desktop)

Guacamole's OpenID extension expects an older flow, so use the **header authentication** extension instead: the gateway already tells it who's signed in.

1. Add `guacamole-auth-header` to Guacamole's extensions.
2. In `guacamole.properties`: `http-auth-header: Remote-User`
3. Create Guacamole users whose usernames match portal usernames, and give them connections.

The Guacamole preset uses "full" gateway protection and is admin-only. Guacamole must not be reachable except through Caddy, or the header could be forged.

## Other apps

Add the app in the admin console, then register it as an OIDC client. For now, SSO clients are created by presets; a form for custom OIDC clients is on the roadmap. Until then, apps that read a trusted header (like Guacamole above) can use the `Remote-User` / `Remote-Email` / `Remote-Groups` headers from the gateway.

## Getting back to the launcher

Apps open in a new tab by default, so the launcher stays open in the tab you started from. Each person can turn that off under Preferences in their account menu, and apps then open in the same tab.

The portal can't put a button inside other apps' pages, but two of them can show a link of their own:

- **Nextcloud:** install the **External sites** app, then in Administration settings → External sites add a site named "Launcher" with the URL `https://example.com/launch`. Open its options (the three dots) and tick **Redirect**. The portal doesn't allow itself to be embedded in a frame, so without Redirect you'd get a blank page. The link then appears in Nextcloud's top bar.
- **Jellyfin:** add a `menuLinks` entry to the web client's `config.json`. It shows up in the side menu of Jellyfin's web page (not in the phone apps):

  ```json
  "menuLinks": [
    { "name": "Launcher", "icon": "home", "url": "https://example.com/launch" }
  ]
  ```

  Where the file lives depends on the install: `C:\Program Files\Jellyfin\Server\jellyfin-web\config.json` on Windows, `/usr/share/jellyfin/web/config.json` for Linux packages. In Docker, copy the file out of the container first and mount your copy over it. If the file doesn't exist when the container starts, Docker makes a folder in its place. Jellyfin's web page is cached hard, so reload with the cache cleared to see the link. Jellyfin updates can replace the file, so keep a copy.

Immich has no setting for custom links, so it relies on the new-tab behaviour.

The [phone apps](../mobile/README.md) have a Launcher button of their own at the bottom of the screen, in every app.
