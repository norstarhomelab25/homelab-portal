import { api, registerRoutes, render, go } from './core.js';
import { site } from './site.js';
import { viewSignin } from './views/signin.js';
import { viewSignup, viewConfirm } from './views/signup.js';
import { viewLaunch } from './views/launcher.js';
import { viewAdmin } from './views/admin.js';
import { viewAbout, viewBlocked } from './views/pages.js';
import { viewSetup } from './views/setup.js';

registerRoutes({
  '/': viewSignin,
  '/signup': viewSignup,
  '/confirm-email': viewConfirm,
  '/launch': viewLaunch,
  '/admin': (q) => viewAdmin(q, 'portal'),
  '/news-sender': (q) => viewAdmin(q, 'news'),
  '/about': viewAbout,
  '/blocked': viewBlocked,
  '/setup': viewSetup,
  '*': () => go('/', { replace: true }),
});

let state = { needed: false };
try { state = await api('GET', '/api/setup/state'); } catch { /* server unreachable: show sign-in, which explains */ }
site.name = state.siteName || site.name;
site.demoUrl = state.demoUrl || null;
document.title = site.name;
if (state.needed && location.pathname !== '/setup') history.replaceState(null, '', '/setup');
render();
