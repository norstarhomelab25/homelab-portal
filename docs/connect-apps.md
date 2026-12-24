# Connecting any app to the portal

Any website, self-hosted app, script or phone app can use portal accounts to sign people in. People sign in once at the portal (password and code, or a passkey), and every connected app knows who they are without a password of its own.

This guide covers:

1. [Which way to connect an app](#which-way)
2. [How single sign-on works](#how-single-sign-on-works)
3. [Setting up an app in the admin console](#setting-up-an-app)
4. [Values to copy into an app](#values-to-copy-into-an-app)
5. [Adding "Sign in with the portal" to your own app](#adding-sign-in-with-the-portal-to-your-own-app)
6. [Recipes for some popular apps](#recipes)
7. [Apps that trust a header instead](#apps-that-trust-a-header-instead)
8. [Security notes](#security-notes)
9. [When it doesn't work](#when-it-doesnt-work)

Nextcloud, Immich and Jellyfin have their own steps in [sso.md](sso.md).

## Which way

| The app… | Use |
|---|---|
| has a setting for **OpenID Connect**, **OIDC**, **OAuth** or **SSO** | [Single sign-on](#setting-up-an-app). The best option: the app gets the person's name, email and groups and makes their account itself. |
| is something you're writing yourself | Single sign-on, using [the guide for developers](#adding-sign-in-with-the-portal-to-your-own-app) below. |
| can read the signed-in username from a header ("reverse proxy authentication", "auth proxy", "trusted header", "remote user") | [The gateway's headers](#apps-that-trust-a-header-instead). |
| has no sign-in at all, or none of the above | The gateway on its own: Caddy only lets signed-in people through to it. See [reverse-proxy.md](reverse-proxy.md). The app's own sign-in (if any) still shows up behind it. |

The gateway and single sign-on work together, too: with both, people need a portal session to reach the app at all, and then the app signs them in with no extra step.

## How single sign-on works

The portal is an **OpenID Connect provider**, the same standard behind "Sign in with Google" or "Sign in with Apple". The app never sees anyone's password. It only gets a short note from the portal saying who the person is.

```
  ┌────────┐ 1. "Sign in"    ┌─────────┐
  │ person ├────────────────►│   app   │
  └───┬────┘                 └────┬────┘
      │ 2. sent to the portal     │
      ▼                           │
  ┌─────────────────────────┐     │
  │ portal                  │     │
  │ · signed in? if not,    │     │
  │   password + code or    │     │
  │   passkey               │     │
  │ · allowed to use this   │     │
  │   app?                  │     │
  └───┬─────────────────────┘     │
      │ 3. back to the app with   │
      │    a one-time code ──────►│
      │                           │ 4. the app swaps the code for tokens,
      │                ◄──────────┤    server to server (with its secret,
      │                           │    or PKCE for apps that can't keep one)
      │ 5. ID token: "this is     │
      │    sam, Sam Lee,          │
      │    sam@example.com,       │
      │    groups: users" ───────►│ 6. the app signs Sam in
```

In words:

1. Someone clicks the app's sign-in button.
2. The app sends their browser to the portal. If they're already signed in to the portal, this is instant. If not, they sign in first.
3. The portal checks they're allowed to use the app (**Visible to** in the admin console). If they are, it sends them back to the app's **redirect address** with a code that works once, for about a minute.
4. The app's server sends that code back to the portal along with its own **client secret**, which proves it really is the app. (Apps that run on people's phones or computers can't keep a secret. They use **PKCE** instead: a random value the app made at step 2 and only it knows.)
5. The portal answers with tokens. The **ID token** says who the person is.
6. The app signs them in with its own session and goes from there.

Two things make this safe. The portal only ever sends codes to the redirect addresses you registered for that app. And a code is useless without the app's secret (or its PKCE value).

## Setting up an app

Only the portal's **owner** can set up single sign-on, because it gives an app people's names and email addresses. Administrators can still change who can use an app.

1. Open the admin console → **Applications**.
2. For an app already in the list, click **Set up…** in its **Single sign-on** column. For a new one, fill in **Add application**:
   - **Name** and **Address**, e.g. `https://wiki.example.com/`.
   - **Launcher:** untick "Show a tile on the launcher" for things people never open from the launcher, like an API or a phone app's back end. It still signs people in.
   - Tick **Single sign-on**.
3. Choose the **kind of app**:
   - **Website or server app (keeps a secret)** for almost everything: self-hosted apps (Grafana, Gitea, Portainer…) and any website with a server behind it. It gets a client secret.
   - **Phone, desktop or in-browser app (no secret)** when the code runs on people's own devices, where anyone could dig a secret out of it: phone apps, desktop apps, command-line tools, and websites with no server of their own (single-page apps). It gets no secret and has to use PKCE. It can use app links like `com.example.notes:/callback` and `http://127.0.0.1` addresses. When it comes back through one of those, people see **"Sign in to <app>?"** first, because another app on the same device could claim the same link.
4. Enter the **Redirect URIs**, one per line. This is the address the app sends people back to after they sign in. The app's settings page or docs say what it is (it often ends in `/callback`). It has to match exactly, so copy it rather than typing it.
5. Click **Add application** (or **Turn on single sign-on**). The panel that opens shows the **client ID**, the **client secret** and the portal's addresses, each with a **Copy** button. Paste them into the app.
6. Choose who can sign in with **Visible to → Change…**: everyone, or administrators only. Anyone else is turned away at the portal with "Your account doesn't have access to this app."
7. Try it in a private window.

Changes take effect straight away; nothing needs restarting. From the same panel you can:

- **Save** new redirect addresses, or change the kind of app.
- Make a **New secret…** if the old one leaked. The old one stops working at once, so paste the new one into the app straight away.
- **Turn off…** single sign-on. The client ID and secret stop working. Turning it on again makes a new client ID.

Removing the app (**Remove…**) does both: the tile goes and the app can no longer sign anyone in.

## Values to copy into an app

With your portal at `https://portal.example.com`:

| What the app calls it | Value |
|---|---|
| Issuer, issuer URL, provider URL | `https://portal.example.com/oidc` |
| Discovery URL, well-known URL, OpenID configuration | `https://portal.example.com/oidc/.well-known/openid-configuration` |
| Authorization URL / endpoint | `https://portal.example.com/oidc/auth` |
| Token URL / endpoint, access token URL | `https://portal.example.com/oidc/token` |
| Userinfo URL / endpoint, resource URL, API URL | `https://portal.example.com/oidc/me` |
| End session / logout URL | `https://portal.example.com/oidc/session/end` |
| JWKS / keys URL | `https://portal.example.com/oidc/jwks` |
| Token revocation | `https://portal.example.com/oidc/token/revocation` |
| Client ID, client secret | From the app's panel in the admin console |
| Scopes | `openid profile email groups` (space-separated) |

Most apps only need the issuer or the discovery URL and work out the rest. The issuer must be exact: `/oidc` at the end, and no `/` after it.

### What apps learn about people

| Claim | Scope | Value |
|---|---|---|
| `sub` | `openid` | The portal username. It never changes and is never reused, so use it to recognise people. |
| `preferred_username` | `profile` | The portal username again (many apps look here for a username) |
| `name` | `profile` | Full name |
| `email`, `email_verified` | `email` | Email address, checked by the portal |
| `groups` | `groups` | `users` for everyone, plus `admins` for administrators, plus `owners` for the owner |
| `quota`, `immich_quota` | `quota` | Storage quotas for Nextcloud and Immich |

Claims come in the ID token and from the userinfo endpoint. Apps only get the ones for the scopes they ask for. To make portal administrators into admins in an app, map the app's admin role to the group `admins`.

### The details

- **Flow:** authorization code (`response_type=code`). Signed ID tokens (RS256).
- **Client authentication:** apps with a secret can send it either way: HTTP Basic (`client_secret_basic`) or in the form (`client_secret_post`). If an app asks, either is fine. Apps without a secret send just their `client_id` (`none`).
- **PKCE** (`S256`): required for apps without a secret, and recommended for all.
- **Lifetimes:** the one-time code lasts 1 minute. Access and ID tokens last 1 hour.
- **Staying signed in:** an app that asks for the `offline_access` scope **and** `prompt=consent` also gets a refresh token. That keeps the sign-in going for up to 14 days without sending the person back to the portal. Without `prompt=consent` the portal leaves `offline_access` out, as the OpenID Connect standard says. Websites see no consent screen either way.
- **How they signed in:** the ID token's `amr` claim is `["pwd","otp"]` for a password and code, or `["hwk","mfa"]` for a passkey.
- **Redirect addresses** must start with `https://`. `http://` only works for `localhost`, `127.0.0.1` or `[::1]` (for testing, or for desktop apps). No `#`, no `*` wildcards, up to 10 per app. App links (`com.example.app:/callback`) only work for the "no secret" kind.
- **Signing out:** send people to the end session URL with `id_token_hint` and a `post_logout_redirect_uri`. The app's own address, ending in `/`, is registered for that automatically (for `https://wiki.example.com/something`, that's `https://wiki.example.com/`). They'll see **"Sign out of <app>?"**, then go back to the app. That ends the app's single sign-on and its refresh tokens. They stay signed in to the portal and other apps. **Sign out** on the launcher is how people sign out of everything.

Not offered: dynamic client registration, SAML, LDAP, the device flow and token introspection. To check an access token from an API, see [checking tokens in an API](#checking-tokens-in-an-api).

## Adding "Sign in with the portal" to your own app

Use an OpenID Connect library for your language rather than writing it yourself. It handles the checks for you, including the ID token's signature. Well-known ones:

| Language | Library |
|---|---|
| Node.js | [openid-client](https://github.com/panva/openid-client) (same author as the library behind the portal) |
| Python | [Authlib](https://docs.authlib.org/) (Flask, Django, FastAPI) |
| Go | [go-oidc](https://github.com/coreos/go-oidc) with `golang.org/x/oauth2` |
| Java | Spring Security's OAuth 2.0 Login |
| .NET | `Microsoft.AspNetCore.Authentication.OpenIdConnect` |
| iOS and Android | [AppAuth](https://appauth.io/) |

Every library asks for the same handful of settings: the **issuer** (or discovery URL), the **client ID**, the **client secret** (none for the no-secret kind), the **redirect URI** and the **scopes** (`openid profile email groups`).

### A worked example with openid-client

This is a whole Express app that signs people in. It needs `npm install express express-session openid-client`.

```js
import express from 'express';
import session from 'express-session';
import * as oidc from 'openid-client';

const APP_URL = 'https://myapp.example.com';
const REDIRECT_URI = `${APP_URL}/callback`;
// Looks up the portal's endpoints and keys. For an app without a secret:
// oidc.discovery(issuer, CLIENT_ID, undefined, oidc.None())
const portal = await oidc.discovery(new URL('https://portal.example.com/oidc'), process.env.CLIENT_ID, process.env.CLIENT_SECRET);

const app = express();
app.set('trust proxy', 1);   // behind Caddy
app.use(session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false, cookie: { secure: true, sameSite: 'lax' } }));

app.get('/login', async (req, res) => {
  // Random values for this one sign-in: the library checks them when the person comes back.
  const signin = { verifier: oidc.randomPKCECodeVerifier(), state: oidc.randomState(), nonce: oidc.randomNonce() };
  req.session.signin = signin;
  res.redirect(oidc.buildAuthorizationUrl(portal, {
    redirect_uri: REDIRECT_URI, scope: 'openid profile email groups', state: signin.state, nonce: signin.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(signin.verifier), code_challenge_method: 'S256',
  }).href);
});

app.get('/callback', async (req, res) => {
  const signin = req.session.signin;
  delete req.session.signin;
  if (!signin) return res.redirect('/login');
  try {
    // Swaps the code for tokens and checks the ID token: signature, issuer, audience, expiry, nonce.
    const tokens = await oidc.authorizationCodeGrant(portal, new URL(req.originalUrl, APP_URL), {
      pkceCodeVerifier: signin.verifier, expectedState: signin.state, expectedNonce: signin.nonce,
    });
    const me = tokens.claims();
    req.session.regenerate(() => {
      req.session.user = { username: me.sub, name: me.name, email: me.email, isAdmin: me.groups.includes('admins'), idToken: tokens.id_token };
      res.redirect('/');
    });
  } catch (err) {
    // The person said no or isn't allowed (access_denied), or the sign-in expired.
    res.status(403).send(`Couldn’t sign in: ${err.error_description || err.message}`);
  }
});

app.get('/logout', (req, res) => {
  const idToken = req.session.user?.idToken;
  req.session.destroy(() => res.redirect(oidc.buildEndSessionUrl(portal, { id_token_hint: idToken, post_logout_redirect_uri: `${APP_URL}/` }).href));
});

app.get('/', (req, res) => {
  const u = req.session.user;
  res.send(u ? `Hello ${u.name}! <a href="/logout">Sign out</a>` : '<a href="/login">Sign in with the portal</a>');
});

app.listen(4000);
```

Register `https://myapp.example.com/callback` as its redirect address. To try it on your own computer first, use `APP_URL = 'http://localhost:4000'`, register `http://localhost:4000/callback`, and drop `secure: true` from the cookie.

### The same thing without a library

[examples/sign-in-with-the-portal/app.js](../examples/sign-in-with-the-portal/app.js) does every step by hand, with nothing to install but Node.js. Read it to see exactly what goes back and forth, or start it to try the portal with a real app:

```bash
PORTAL_ISSUER=https://portal.example.com/oidc CLIENT_ID=… CLIENT_SECRET=… APP_URL=http://localhost:4000 node examples/sign-in-with-the-portal/app.js
```

The steps it takes:

1. **Find the endpoints:** `GET https://portal.example.com/oidc/.well-known/openid-configuration`. Check that the `issuer` in the answer is exactly the one you configured.
2. **Send the person to the portal:** redirect to the `authorization_endpoint` with `response_type=code`, `client_id`, `redirect_uri`, `scope=openid profile email groups`, a random `state` (kept in a cookie), a random `nonce`, and PKCE's `code_challenge` (the SHA-256 of a random `code_verifier`, base64url-encoded) with `code_challenge_method=S256`.
3. **They come back** to the redirect address with `?code=…&state=…`, or `?error=access_denied` if they aren't allowed to use the app. Check `state` matches the cookie.
4. **Swap the code for tokens**, from your server: `POST` to the `token_endpoint` with `grant_type=authorization_code`, `code`, `redirect_uri` and `code_verifier`, plus the client ID and secret as HTTP Basic auth. (No secret: put `client_id` in the form instead.)
5. **Check the ID token:** `iss` is the issuer, `aud` is your client ID, `nonce` is the one you sent, and `exp` is in the future. A library also checks the signature against the `jwks_uri`. Doing it by hand, you can skip that only because the token came straight from the portal over HTTPS (OpenID Connect Core 3.1.3.7).
6. **Use the claims:** `sub` is the username, plus `name`, `email` and `groups`. Or call the `userinfo_endpoint` with `Authorization: Bearer <access token>`.
7. **Start your own session.** The portal's tokens aren't needed after this unless the app calls the portal again.

### Checking tokens in an API

If your app has an API that people's browsers or phone apps call with the portal's access token, check each token by calling the userinfo endpoint with it. A `200` comes with the person's details. A `401` means the token has expired or been revoked, or the person no longer has access to the app. Cache the answer for a minute or so rather than asking on every request. Access tokens are opaque (not JWTs), so don't try to decode them.

### Phone and desktop apps

Choose the **no secret** kind and use PKCE. For the redirect, use one of these:

- An app link in reverse-domain form, like `com.example.notes:/oauth2redirect`. AppAuth does this on iOS and Android.
- A loopback address for desktop and command-line tools: `http://127.0.0.1:<port>/callback`, where the app listens just long enough to catch the code. Register the exact port.

People see **"Sign in to <app>?"** with their name each time such an app sends them to the portal. That way a different app on the same device can't quietly sign in as them. To keep people signed in between launches, ask for `offline_access` with `prompt=consent` and keep the refresh token in the device's keychain.

## Recipes

These were checked against each app's documentation. Setting names move between versions, so if something doesn't match, look for the same words in the app's own docs. In each one, replace `portal.example.com` and the app's address with yours.

### Grafana

Register the redirect address `https://grafana.example.com/login/generic_oauth`. Grafana must know its own address (`root_url`) to send that. In Grafana's config (or the matching `GF_…` environment variables):

```ini
[server]
root_url = https://grafana.example.com/

[auth.generic_oauth]
enabled = true
name = Portal
client_id = <client ID>
client_secret = <client secret>
scopes = openid profile email groups
auth_url = https://portal.example.com/oidc/auth
token_url = https://portal.example.com/oidc/token
api_url = https://portal.example.com/oidc/me
use_pkce = true
allow_sign_up = true
login_attribute_path = preferred_username
name_attribute_path = name
email_attribute_path = email
groups_attribute_path = groups
role_attribute_path = contains(groups[*], 'admins') && 'Admin' || 'Viewer'
```

As environment variables (in Portainer, for example), each line becomes `GF_<SECTION>_<KEY>` in capitals, with dots as underscores: `GF_SERVER_ROOT_URL`, `GF_AUTH_GENERIC_OAUTH_ENABLED`, `GF_AUTH_GENERIC_OAUTH_CLIENT_ID`, and so on. Portal administrators become Grafana admins, and everyone else becomes a viewer.

### Portainer

*Settings → Authentication → OAuth → Custom*:

- **Client ID / Client secret:** from the admin console
- **Authorization URL:** `https://portal.example.com/oidc/auth`
- **Access token URL:** `https://portal.example.com/oidc/token`
- **Resource URL:** `https://portal.example.com/oidc/me`
- **Redirect URL:** Portainer's own address, e.g. `https://portainer.example.com/`. Register exactly the same text in the portal, trailing `/` and all.
- **Logout URL:** `https://portal.example.com/oidc/session/end`
- **User identifier:** `preferred_username`
- **Scopes:** `openid profile email`
- **Auth Style:** either works.
- Turn on **Automatic user provisioning** so people get a Portainer account the first time.

### Gitea and Forgejo

*Site Administration → Identity & Access → Authentication Sources → Add Authentication Source*:

- **Authentication type:** OAuth2. **OAuth2 provider:** OpenID Connect.
- **Authentication name:** `portal`. It becomes part of the redirect address, so register `https://git.example.com/user/oauth2/portal/callback`.
- **Client ID / Client secret:** from the admin console
- **OpenID Connect Auto Discovery URL:** `https://portal.example.com/oidc/.well-known/openid-configuration`
- **Additional scopes:** `groups`
- **Claim name providing group names:** `groups`. **Group claim value for administrator users:** `admins`.

The first time someone signs in, Gitea asks them to pick a username or link an existing account. To skip that and create accounts automatically, set `ENABLE_AUTO_REGISTRATION = true` under `[oauth2_client]` in `app.ini`.

### Audiobookshelf

*Settings → Authentication → OpenID Connect Authentication*:

- **Issuer URL:** `https://portal.example.com/oidc`, then **Auto-populate** to fill in the rest
- **Client ID / Client secret:** from the admin console
- Register both `https://abs.example.com/auth/openid/callback` and `https://abs.example.com/auth/openid/mobile-redirect` in the portal.
- Leave **Allowed Mobile Redirect URIs** at `audiobookshelf://oauth`. The phone app uses that with Audiobookshelf itself, not with the portal, so don't add it to the portal.
- **Match existing users by:** username, if people already have Audiobookshelf accounts with the same names. Turn on **Auto Register** for new people.

If a setting goes wrong and sign-in stops working, `https://abs.example.com/login?autoLaunch=0` shows Audiobookshelf's own login.

### Anything else

Look for the words in [the values table](#values-to-copy-into-an-app). If the app asks for a "provider" or "OpenID Connect" (rather than plain "OAuth"), the discovery URL is usually all it needs besides the client ID and secret. To find the redirect address, try once without it: the portal's error page shows the address the app sent when you're signed in as an admin.

## Apps that trust a header instead

When Caddy lets someone through the gateway, it adds these headers to the request:

| Header | Value |
|---|---|
| `Remote-User` | The portal username |
| `Remote-Name` | Full name |
| `Remote-Email` | Email address |
| `Remote-Groups` | `users`, `admins`, `owners`, comma-separated |

Caddy always replaces them, so people can't send their own. An app that supports "reverse proxy authentication" (also called "auth proxy", "trusted header" or "remote user") can read `Remote-User` and sign people in automatically. Gitea's version, for example, is in `app.ini`:

```ini
[service]
ENABLE_REVERSE_PROXY_AUTHENTICATION = true

[security]
REVERSE_PROXY_AUTHENTICATION_USER = Remote-User
```

Two rules make this safe:

1. **The app must only be reachable through Caddy.** Bind it to localhost or a Docker network, or firewall its port. Anyone who can reach it directly can send a `Remote-User` header and be anyone they like.
2. **Use the gateway check "Every request"** for it (see [reverse-proxy.md](reverse-proxy.md)), so every request goes through the portal.

If the app also supports OpenID Connect, prefer that. It keeps working with the app's phone apps, and it doesn't depend on the app being unreachable directly.

## Security notes

- Only the owner can turn on single sign-on, see client secrets, make new ones or remove an app that uses sign-on. Every change goes in the audit log. Secrets are stored encrypted, like the rest of the portal's secrets.
- The portal only sends codes to redirect addresses registered for that app, matched exactly. Plain `http://` isn't allowed except to the same computer, so codes can't be read in transit.
- Apps without a secret must use PKCE, so a code caught on the way is useless. Phone and desktop apps also need the person's "Continue".
- **Who can sign in** is the app's **Visible to** setting. It's checked at every sign-in, and also whenever an app renews a sign-in or asks for someone's details. Taking someone's access away, locking them out, ending their sessions or deleting their account cuts off apps' tokens too, not just new sign-ins.
- After someone signs out of the portal, apps can't quietly sign them back in. But an app's own session lasts as long as that app decides. To cut someone off everywhere at once, use **End sessions** in the admin console's Users tab: that also ends their sign-ins in apps that renew them on their own.
- The client secret is a password for the app. Keep it in the app's settings or environment, never in code that ships to browsers or phones. If it leaks, make a **New secret…**.

## When it doesn't work

**"redirect_uri did not match any of the client's registered redirect_uris".** The app sent people back to an address that isn't registered. Try again while signed in to the portal as an admin: the error page shows the address the app sent and the ones registered, with a likely fix. Common causes: `http://` instead of `https://` (the app doesn't know it's behind Caddy, so set its "external", "public" or "root" URL to the `https://` address), a missing or extra `/` at the end, or a different port. Either fix the app's setting or add the address it sent under **Redirect URIs**.

**"invalid_client".** The client ID or secret is wrong. Copy them again with the **Copy** buttons (watch for a space at either end). If someone clicked **New secret…**, the old secret stopped working. If the app has a secret field but the app's kind is "no secret", switch the kind to **Website or server app**.

**"Your account doesn't have access to this app" / access_denied.** The app is visible to administrators only. Change **Visible to**.

**"PKCE" or "code_challenge" errors.** Apps of the "no secret" kind must use PKCE. If the app can't, but keeps a secret on a server, switch it to **Website or server app**.

**"issuer mismatch" or the app can't read the discovery document.** Use exactly `https://portal.example.com/oidc`: no `/` at the end, and the portal's real address, the one in its address bar.

**Signed out of the app, then "Sign in" goes straight back in without asking.** That's single sign-on working: you're still signed in to the portal. Sign out from the launcher to sign out of everything.

**The app signed in but the person isn't an admin there.** Map the app's admin role or group to the `groups` claim value `admins`, and make sure the app asks for the `groups` scope.
