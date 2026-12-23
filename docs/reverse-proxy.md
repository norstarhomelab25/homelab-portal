# Reverse proxy

The portal is designed to sit behind **Caddy**, which gets HTTPS certificates by itself and has a built-in `forward_auth` directive. The setup wizard and the admin console (Settings) generate a complete Caddyfile from your apps.

## The generated Caddyfile

For the portal itself:

```caddy
portal.example.com {
	reverse_proxy portal:3000
}
```

For each app, Caddy first asks the portal at `/api/gateway/verify`. A `200` lets the request through, with `Remote-User`, `Remote-Name`, `Remote-Email` and `Remote-Groups` headers added. Anything else goes back to the browser (normally a redirect to the portal's "you need to sign in" page).

## Protection levels

**full**: every request needs a portal session.

```caddy
wiki.example.com {
	forward_auth portal:3000 {
		uri /api/gateway/verify
		copy_headers Remote-User Remote-Name Remote-Email Remote-Groups
	}
	reverse_proxy 192.168.1.20:3000
}
```

**web**: the web UI needs a portal session, but paths that phone and desktop apps use are let through, because those apps can't carry the portal's cookie. They still need the app's own login.

```caddy
cloud.example.com {
	redir /.well-known/caldav /remote.php/dav/ 301
	redir /.well-known/carddav /remote.php/dav/ 301
	@native path /remote.php/* /ocs/* /status.php /index.php/login/v2* /login/v2* /.well-known/*
	handle @native {
		reverse_proxy 192.168.1.20:8080
	}
	handle {
		forward_auth portal:3000 { … }
		reverse_proxy 192.168.1.20:8080
	}
}
```

The two `redir` lines are for phone calendars and contacts, which ask `/.well-known/caldav` and `/.well-known/carddav` where to go. Behind a proxy, Nextcloud answers with an `http://` address, and iPhones give up with "verification failed", so Caddy answers instead. The generated Caddyfile includes them.

The presets use these "native" paths:

| App | Let through in "web" mode |
|---|---|
| Nextcloud | `/remote.php/*` `/ocs/*` `/status.php` `/index.php/login/v2*` `/login/v2*` `/.well-known/*` (desktop/mobile sync and Login Flow v2) |
| Immich | `/api/*` `/.well-known/immich` (mobile app) |
| Jellyfin | everything except the web client (`/`, `/web`, `/web/*`), because its apps use the whole API. Not the default, see below. |

**off**: no gateway check, just a proxy. This is Jellyfin's default: its Android and iPhone apps load the web client from the server, so a check on `/web` signs them out every time the portal session ends, while the API every app uses has to stay open anyway. Jellyfin's own sign-in (through single sign-on) protects it and doesn't expire.

The owner can change an app's mode in the admin console (*Applications → Gateway check → Change…*). Caddy is what applies it, so copy the new Caddyfile from *Settings* and reload Caddy afterwards.

If something doesn't work in an app's phone or desktop client, check the browser's network tab or Caddy's log for the path it uses, and add it to the matcher.

## Traefik

```yaml
http:
  middlewares:
    portal-auth:
      forwardAuth:
        address: "http://portal:3000/api/gateway/verify"
        authResponseHeaders: ["Remote-User", "Remote-Name", "Remote-Email", "Remote-Groups"]
```

Attach `portal-auth` to each app's router. Traefik sends `X-Forwarded-Host`, `X-Forwarded-Method` and `X-Forwarded-Uri`, which is what the portal needs.

## nginx

nginx's `auth_request` treats a redirect from the auth endpoint as an error, so ask for plain status codes with `?redirect=false` and redirect in nginx:

```nginx
location = /_portal {
    internal;
    proxy_pass http://portal:3000/api/gateway/verify?redirect=false;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Method $request_method;
    proxy_set_header X-Forwarded-Uri $request_uri;
}

location / {
    auth_request /_portal;
    auth_request_set $portal_user $upstream_http_remote_user;
    proxy_set_header Remote-User $portal_user;
    error_page 401 = @signin;
    error_page 403 = @forbidden;
    proxy_pass http://192.168.1.20:8080;
}
location @signin    { return 302 https://portal.example.com/blocked?reason=signed-out&host=$host; }
location @forbidden { return 302 https://portal.example.com/blocked?reason=forbidden&host=$host; }
```

## Important

- The session cookie is set for your whole domain so app subdomains can carry it. Every app must live under that domain.
- If an app trusts the `Remote-User` header (Guacamole's header extension, for example), make sure it's **only** reachable through the proxy. Otherwise anyone who can reach it directly could send that header themselves.
