// Cookie names and options in one place.
export const COOKIES = { session: 'hp_session', login: 'hp_login', device: 'hp_device', signup: 'hp_signup', passkey: 'hp_passkey' };

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) { try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore bad cookie */ } }
  }
  return out;
}

export function cookieOptions(config, settings, extra = {}) {
  const site = settings.site();
  const opts = { httpOnly: true, secure: !config.cookieInsecure, sameSite: 'lax', path: '/', ...extra };
  // The session cookie is shared with app subdomains so the gateway can check it.
  if (extra.shared && site.cookieDomain) opts.domain = site.cookieDomain;
  delete opts.shared;
  return opts;
}
