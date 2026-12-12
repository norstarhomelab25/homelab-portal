// Public demo: the portal's interface running entirely in the visitor's browser, with made-up
// accounts and simulated codes. Served only on the host name in DEMO_HOST. It never talks to the
// server, so the page gets a policy that blocks every network request.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo', 'index.html');

const CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:",
  "connect-src 'none'", "frame-ancestors 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'",
].join('; ');

// A value that is safe to drop into a <script> as a JavaScript string.
const jsString = (s) => JSON.stringify(String(s)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function demoHandler(ctx, publicDir) {
  let raw;
  let cached = { key: null, html: null };

  const page = () => {
    if (raw === undefined) { try { raw = fs.readFileSync(FILE, 'utf8'); } catch { raw = null; } }
    if (raw === null) return null;
    // Show the portal's own name and domain instead of the placeholders.
    const site = ctx.settings.site();
    const name = site.name || 'Homelab Portal', domain = site.domain || 'example.com';
    const key = `${name}\n${domain}`;
    if (cached.key !== key) {
      cached = {
        key,
        html: raw
          .replace("const SITE = 'Homelab Portal';", () => `const SITE = ${jsString(name)};`)
          .replace("const DOMAIN = 'example.com';", () => `const DOMAIN = ${jsString(domain)};`),
      };
    }
    return cached.html;
  };

  return (req, res) => {
    res.set('Cache-Control', 'no-cache');
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).set('Allow', 'GET, HEAD').type('text/plain').send('The demo is read-only.');
    if (req.path === '/favicon.svg') return res.sendFile(path.join(publicDir, 'favicon.svg'));
    if (req.path !== '/') return res.redirect(302, '/');
    const html = page();
    if (!html) return res.status(404).type('text/plain').send('The demo isn’t included in this install.');
    res.set('Content-Security-Policy', CSP).type('html').send(html);
  };
}
