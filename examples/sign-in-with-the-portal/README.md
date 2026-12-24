# Sign in with the portal: example app

A tiny website that signs people in with the portal's single sign-on. It's one file, [app.js](app.js), with no dependencies, so you can read exactly what goes back and forth. The full guide is [docs/connect-apps.md](../../docs/connect-apps.md).

## Try it

1. In the portal's admin console → **Applications**, add an app:
   - **Name:** Example, **Address:** `http://localhost:4000/`
   - Untick **Show a tile on the launcher** if you like.
   - Tick **Single sign-on**, kind **Website or server app**, redirect URI `http://localhost:4000/callback`
2. Copy the client ID and secret from the panel that opens, and start the app on your computer (Node.js 22 or later):

   ```bash
   PORTAL_ISSUER=https://portal.example.com/oidc CLIENT_ID=example-AbCd1234 CLIENT_SECRET=… APP_URL=http://localhost:4000 node app.js
   ```

3. Open http://localhost:4000 and click **Sign in with the portal**. You go to the portal (signing in if you aren't already), come straight back, and see your name, username, email and groups.

To try the kind without a secret, choose **Phone, desktop or in-browser app** instead and leave out `CLIENT_SECRET`. The portal will ask "Sign in to Example?" first, because the redirect goes to your own computer.

## What it shows

- Sending people to the portal with `state`, `nonce` and PKCE.
- Swapping the one-time code for tokens, with the secret (HTTP Basic) or without one.
- Checking the ID token's issuer, audience, nonce and expiry, then fetching the person's details.
- Signing out of the app and ending its single sign-on at the portal.

It keeps pending sign-ins and sessions in memory, so they're lost on restart. For a real app, use a library such as [openid-client](https://github.com/panva/openid-client), which also checks the ID token's signature. The guide has a worked example.
