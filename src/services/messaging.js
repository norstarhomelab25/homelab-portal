// Text messages and email. Providers are pluggable; secrets live sealed in settings.
import nodemailer from 'nodemailer';

export function normalizePhone(raw) {
  const d = String(raw || '').replace(/[^\d+]/g, '');
  if (!d) return null;
  if (d.startsWith('+')) return d;
  if (d.length === 10) return '+1' + d;          // NANP without country code
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return '+' + d;
}

export function createMessaging(settings, { log = console, memory = null } = {}) {
  return {
    smsEnabled() { const c = settings.getSecret('sms', { provider: 'none' }); return c.provider !== 'none'; },

    async sendSms(to, message, config = settings.getSecret('sms', { provider: 'none' })) {
      const phone = normalizePhone(to);
      if (!phone) throw new Error('No mobile number on file');
      switch (config.provider) {
        case 'voipms': {
          // VoIP.ms REST API. Enable the API, set an API password and whitelist this server's IP first.
          const digits = phone.replace(/\D/g, '');
          const dst = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
          const url = new URL('https://voip.ms/api/v1/rest.php');
          url.search = new URLSearchParams({ api_username: config.voipms.username, api_password: config.voipms.password, method: 'sendSMS', did: String(config.voipms.did).replace(/\D/g, ''), dst, message: message.slice(0, 160) });
          const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
          const body = await res.json().catch(() => ({}));
          if (body.status !== 'success') throw new Error(`VoIP.ms: ${body.status || res.status}`);
          return;
        }
        case 'webhook': {
          const headers = { 'content-type': 'application/json' };
          if (config.webhook.authorization) headers.authorization = config.webhook.authorization;
          const res = await fetch(config.webhook.url, { method: 'POST', headers, body: JSON.stringify({ to: phone, message }), signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`Webhook answered ${res.status}`);
          return;
        }
        case 'log':
          log.warn(`[sms:log] to ${phone}: ${message}`);
          return;
        case 'memory':
          memory?.sms.push({ to: phone, message });
          return;
        default:
          throw new Error('Text messages are turned off');
      }
    },

    mailEnabled() { const c = settings.getSecret('mail', { provider: 'none' }); return c.provider !== 'none'; },

    async sendMail({ to, subject, text, from }, config = settings.getSecret('mail', { provider: 'none' })) {
      const site = settings.site();
      const sender = from || config.from;
      const fromHeader = `"${(config.fromName || site.name || 'Homelab Portal').replace(/"/g, '')}" <${sender}>`;
      if (config.provider === 'memory') { memory?.mail.push({ to, subject, text, from: sender }); return; }
      if (config.provider === 'log') { log.warn(`[mail:log] to ${to}: ${subject}\n${text}`); return; }
      if (config.provider !== 'smtp') throw new Error('Email is turned off');
      const transport = nodemailer.createTransport({
        host: config.host, port: Number(config.port),
        secure: config.security === 'tls',
        requireTLS: config.security === 'starttls',
        ignoreTLS: config.security === 'none',
        auth: config.user ? { user: config.user, pass: config.pass } : undefined,
        tls: config.allowSelfSigned ? { rejectUnauthorized: false } : undefined,   // Proton Mail Bridge on localhost
        connectionTimeout: 15000,
      });
      await transport.sendMail({ from: fromHeader, to, subject, text });
    },
  };
}
