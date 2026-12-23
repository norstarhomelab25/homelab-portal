import { $, esc, api, svg, EMBLEM, app } from '../core.js';
import { site } from '../site.js';

export async function viewAbout() {
  let signedIn = false;
  try { signedIn = !!(await api('GET', '/api/auth/session')).user; } catch { /* public page */ }
  const home = signedIn ? '/launch' : '/';
  app().innerHTML = `
    <div class="about">
      <div class="about-top"><a class="brand" href="${home}">${EMBLEM}<span>${esc(site.name)}</span></a><a class="btn ghost" href="${home}">${signedIn ? 'Back to launcher' : 'Sign in'}</a></div>
      <section class="hero">
        <p class="eyebrow">About</p>
        <h1>A private <span class="hl">front door</span> for a home server.</h1>
        <p>${esc(site.name)} replaces a pile of bookmarks and separate logins. You sign in once, and everything you’re allowed to use, from files and photos to movies, calendars and a local AI, is one click away.</p>
      </section>
      <div class="feats">
        <div class="card frame feat"><div class="tile-icon">${svg('shieldOk')}</div><h3>One careful sign-in</h3><p>A password and an authenticator code, plus a text code on devices it hasn’t seen. Or a passkey: your face, fingerprint or device PIN. Single sign-on carries you into each app from there.</p></div>
        <div class="card frame feat"><div class="tile-icon">${svg('home')}</div><h3>Runs at home</h3><p>The apps run on machines in the house. Files, photos and chats aren’t sitting on someone else’s servers.</p></div>
        <div class="card frame feat"><div class="tile-icon">${svg('key')}</div><h3>Invite only</h3><p>New accounts need a sign-up code from an administrator, and the administrator has to approve them. Nobody just wanders in.</p></div>
      </div>
      <section class="card frame ai">
        <div class="ai-badge">${svg('spark')}</div>
        <div>
          <p class="eyebrow">Made with AI</p>
          <h2>Built with an AI</h2>
          <p>The portal’s interface and server were designed and written with Claude, an AI model made by Anthropic, working from a written spec by the person who runs it. They review it and decide what gets deployed.</p>
          <p class="fine">Like any software that guards your files, it should be kept up to date and reviewed.</p>
        </div>
      </section>
      ${site.demoUrl ? `<p class="about-demo">Want to look around without an account? <a class="lnk" href="${esc(site.demoUrl)}" rel="noopener">Try the demo</a>. It runs in your browser with made-up accounts.</p>` : ''}
      <p class="fineprint">Powered by Homelab Portal. Set in M PLUS Rounded 1c (SIL Open Font License). Nextcloud, Immich, Jellyfin, Ollama and other apps belong to their respective owners.</p>
    </div>`;
}

export function viewBlocked(q) {
  const host = q.get('host');
  const E = {
    'signed-out': { icon: 'shieldX', title: 'You need to sign in first', body: host ? `The request to <span class="host">${esc(host)}</span> didn’t come with a valid sign-in, so it was stopped before it reached the app.` : 'This page needs a valid sign-in.', hint: 'Sign in and open the app from your launcher.' },
    expired: { icon: 'clock', title: 'Your session has ended', body: 'You were signed out after a while without activity, or because every portal page was closed. That way an unattended session can’t stay open.', hint: 'Sign in again to carry on.' },
    revoked: { icon: 'shieldX', title: 'Your session was ended', body: 'An administrator signed this session out, or your account changed.', hint: 'If you weren’t expecting that, contact an administrator.' },
    locked: { icon: 'lock', title: 'This account is locked', body: 'There were too many unsuccessful sign-in attempts, so sign-in is paused to protect the account.', hint: 'An administrator can unlock it for you.' },
    forbidden: { icon: 'shield', title: 'Not available to your account', body: host ? `Your account doesn’t have access to <span class="host">${esc(host)}</span>.` : 'Your account doesn’t have access to this page.', hint: '' },
    'unknown-app': { icon: 'alert', title: 'This address isn’t set up', body: host ? `<span class="host">${esc(host)}</span> isn’t one of the portal’s apps.` : 'This address isn’t one of the portal’s apps.', hint: 'An administrator can add it in the admin console.' },
    'sso-expired': { icon: 'clock', title: 'That sign-in took too long', body: 'The app’s sign-in request expired before it finished.', hint: 'Open the app again from your launcher.' },
  };
  const reason = E[q.get('reason')] ? q.get('reason') : 'signed-out';
  const e = E[reason];
  const label = { 'signed-out': 'Not signed in', expired: 'Session expired', revoked: 'Session ended', locked: 'Account locked', forbidden: 'Access denied', 'unknown-app': 'Unknown app', 'sso-expired': 'Sign-in expired' }[reason];
  app().innerHTML = `
    <div class="err"><div class="card frame" role="alert">
      <div class="err-icon">${svg(e.icon)}</div>
      <h1>${e.title}</h1><p>${e.body}</p>${e.hint ? `<p>${e.hint}</p>` : ''}
      <a class="btn primary" href="${reason === 'forbidden' || reason === 'unknown-app' ? '/launch' : '/'}">${reason === 'forbidden' || reason === 'unknown-app' ? 'Back to launcher' : 'Go to sign in'}</a>
      <div class="meta">${label} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC</div>
    </div></div>`;
  $('.btn', app()).focus();
}
