// A tiny website that signs people in with the portal, as an example for your own apps.
//
// It uses OpenID Connect's authorization code flow with PKCE, the same thing every "Sign in with…" button
// does. No dependencies: only Node.js 22's built-in fetch, crypto and http.
//
// 1. In the portal's admin console → Applications, add the app with single sign-on turned on and the
//    redirect address  <APP_URL>/callback  (e.g. https://myapp.example.com/callback).
// 2. Run it with the values the admin console shows:
//      PORTAL_ISSUER=https://portal.example.com/oidc \
//      CLIENT_ID=myapp-AbCdEf12 CLIENT_SECRET=... \
//      APP_URL=https://myapp.example.com PORT=4000 node app.js
//    Leave CLIENT_SECRET out for an app of the kind "Phone, desktop or in-browser app".
//
// For a real app, keep pending sign-ins and sessions somewhere that survives a restart, and consider a
// certified library (see docs/connect-apps.md), which also checks the ID token's signature.
import http from 'node:http';
import crypto from 'node:crypto';

const ISSUER = String(process.env.PORTAL_ISSUER || '').replace(/\/$/, '');
const CLIENT_ID = process.env.CLIENT_ID;
const CLIENT_SECRET = process.env.CLIENT_SECRET || '';
const APP_URL = String(process.env.APP_URL || 'http://localhost:4000').replace(/\/$/, '');
const PORT = Number(process.env.PORT) || Number(new URL(APP_URL).port) || 4000;
const REDIRECT_URI = `${APP_URL}/callback`;
const SCOPES = 'openid profile email groups';
if (!ISSUER || !CLIENT_ID) { console.error('Set PORTAL_ISSUER and CLIENT_ID (and CLIENT_SECRET for a server app).'); process.exit(1); }

// Step 1: ask the portal where its endpoints are. The issuer it reports must be exactly the one configured.
const portal = await (await fetch(`${ISSUER}/.well-known/openid-configuration`)).json();
if (portal.issuer !== ISSUER) throw new Error(`The portal says its issuer is ${portal.issuer}, not ${ISSUER}.`);

const random = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const pending = new Map();    // state → { verifier, nonce, at }: sign-ins on their way through the portal
const sessions = new Map();   // session id → the person's details
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const secure = APP_URL.startsWith('https:') ? '; Secure' : '';

function page(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Example app</title><body style="font:16px system-ui;margin:40px">${body}`);
}
function cookie(req, name) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, APP_URL);
  try {
    if (url.pathname === '/') {
      const user = sessions.get(cookie(req, 'sid'));
      return user
        ? page(res, 200, `<p>Signed in as <b>${esc(user.name)}</b> (${esc(user.preferred_username)}, ${esc(user.email)}).</p>
            <p>Groups: ${esc((user.groups || []).join(', '))}</p><p><a href="/logout">Sign out</a></p>`)
        : page(res, 200, '<p><a href="/login">Sign in with the portal</a></p>');
    }

    if (url.pathname === '/login') {
      // Step 2: send the browser to the portal. state ties the answer to this browser, nonce ties the ID token
      // to this sign-in, and the PKCE verifier proves the code is being redeemed by whoever asked for it.
      const state = random(), nonce = random(), verifier = random();
      pending.set(state, { verifier, nonce, at: Date.now() });
      const to = new URL(portal.authorization_endpoint);
      to.search = new URLSearchParams({
        response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, scope: SCOPES,
        state, nonce, code_challenge: sha256(verifier), code_challenge_method: 'S256',
      });
      res.writeHead(302, { location: to.href, 'set-cookie': `signin=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}` });
      return res.end();
    }

    if (url.pathname === '/callback') {
      // Step 3: the portal sends the browser back here with ?code=…&state=… (or ?error=…).
      const state = url.searchParams.get('state');
      const p = state && state === cookie(req, 'signin') ? pending.get(state) : null;
      pending.delete(state);
      if (url.searchParams.get('error')) return page(res, 403, `<p>The portal said no: ${esc(url.searchParams.get('error_description') || url.searchParams.get('error'))}</p><p><a href="/">Back</a></p>`);
      if (!p || Date.now() - p.at > 10 * 60e3) return page(res, 400, '<p>That sign-in expired or didn’t start here. <a href="/login">Try again</a>.</p>');

      // Step 4: swap the one-time code for tokens, from this server straight to the portal.
      const body = new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: REDIRECT_URI, code_verifier: p.verifier });
      const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
      if (CLIENT_SECRET) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`).toString('base64')}`;
      else body.set('client_id', CLIENT_ID);   // an app without a secret just names itself; PKCE does the proving
      const tr = await fetch(portal.token_endpoint, { method: 'POST', headers, body });
      const tokens = await tr.json();
      if (!tr.ok) return page(res, 502, `<p>The portal refused the code: ${esc(tokens.error_description || tokens.error)}</p>`);

      // Step 5: check the ID token is from this portal, for this app and for this sign-in. It came straight from
      // the portal over HTTPS, which vouches for who sent it (OpenID Connect Core 3.1.3.7).
      const id = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url'));
      const aud = Array.isArray(id.aud) ? id.aud : [id.aud];
      if (id.iss !== ISSUER || !aud.includes(CLIENT_ID) || id.nonce !== p.nonce || id.exp * 1000 < Date.now()) {
        return page(res, 400, '<p>The ID token didn’t check out. <a href="/login">Try again</a>.</p>');
      }

      // Step 6: fetch the person's details (name, email, groups) with the access token.
      const user = await (await fetch(portal.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.access_token}` } })).json();
      if (user.sub !== id.sub) return page(res, 400, '<p>The details didn’t match the sign-in.</p>');

      // Step 7: from here on it's this app's own session. Use groups to decide what someone may do here.
      const sid = random();
      sessions.set(sid, { ...user, idToken: tokens.id_token });
      res.writeHead(302, { location: '/', 'set-cookie': [`sid=${sid}; HttpOnly; SameSite=Lax; Path=/${secure}`, `signin=; Max-Age=0; Path=/`] });
      return res.end();
    }

    if (url.pathname === '/logout') {
      // Sign out here, and end the app's single sign-on session at the portal. The portal sign-in itself stays.
      const sid = cookie(req, 'sid');
      const user = sessions.get(sid);
      sessions.delete(sid);
      const to = new URL(portal.end_session_endpoint);
      to.search = new URLSearchParams({ client_id: CLIENT_ID, post_logout_redirect_uri: `${new URL(APP_URL).origin}/`, ...(user ? { id_token_hint: user.idToken } : {}) });
      res.writeHead(302, { location: to.href, 'set-cookie': `sid=; Max-Age=0; Path=/${secure}` });
      return res.end();
    }

    page(res, 404, '<p>Not found.</p>');
  } catch (err) {
    console.error(err);
    page(res, 500, '<p>Something went wrong.</p>');
  }
}).listen(PORT, () => console.log(`Example app on ${APP_URL} (port ${PORT}), signing in with ${ISSUER}`));
