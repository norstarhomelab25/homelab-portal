// Validation for text-message and email settings, shared by the setup wizard and the admin console.
import { fail, str } from '../http.js';
import { EMAIL_RE } from '../routes/signup.js';

const KEEP = '••••••';   // what the UI shows for a saved secret; sending it back keeps the old value

export function smsConfig(b = {}, { env, previous = {} } = {}) {
  const allowed = ['voipms', 'webhook', 'log', 'none'].concat(env === 'test' ? ['memory'] : []);
  const provider = allowed.includes(b.provider) ? b.provider : 'none';
  if (provider === 'voipms') {
    const v = b.voipms || {};
    const password = v.password === KEEP ? previous.voipms?.password : v.password;
    if (!str(v.username) || !password || String(v.did || '').replace(/\D/g, '').length < 10) fail(400, 'invalid', 'Fill in your VoIP.ms API username, API password and the phone number (DID) texts come from.', { step: 'sms' });
    return { provider, voipms: { username: str(v.username), password: String(password), did: String(v.did).replace(/\D/g, '') } };
  }
  if (provider === 'webhook') {
    let u; try { u = new URL(str(b.webhook?.url, 500)); } catch { fail(400, 'invalid', 'Enter the full webhook address.', { step: 'sms' }); }
    const auth = b.webhook?.authorization === KEEP ? previous.webhook?.authorization : str(b.webhook?.authorization, 500);
    return { provider, webhook: { url: u.href, authorization: auth || null } };
  }
  return { provider };
}

export function mailConfig(b = {}, { env, previous = {} } = {}) {
  const allowed = ['smtp', 'log', 'none'].concat(env === 'test' ? ['memory'] : []);
  const provider = allowed.includes(b.provider) ? b.provider : 'none';
  if (provider === 'none') return { provider };
  const from = str(b.from, 200).toLowerCase();
  if (!EMAIL_RE.test(from)) fail(400, 'invalid', 'Enter the address emails are sent from.', { step: 'mail' });
  if (provider !== 'smtp') return { provider, from, fromName: str(b.fromName, 80) };
  if (!str(b.host) || !(Number(b.port) > 0)) fail(400, 'invalid', 'Fill in the mail server and port.', { step: 'mail' });
  return {
    provider, host: str(b.host, 200), port: Number(b.port), security: ['tls', 'starttls', 'none'].includes(b.security) ? b.security : 'starttls',
    user: str(b.user, 200), pass: b.pass === KEEP ? previous.pass || '' : (typeof b.pass === 'string' ? b.pass : ''),
    from, fromName: str(b.fromName, 80), allowSelfSigned: !!b.allowSelfSigned,
  };
}
export const MASK = KEEP;
