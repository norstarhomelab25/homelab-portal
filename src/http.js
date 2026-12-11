export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const fail = (status, code, message, extra) => { throw new HttpError(status, code, message, extra); };
export const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;
export const userAgent = (req) => String(req.get('user-agent') || '').slice(0, 300);

/** "Chrome on macOS" style summary for session lists. */
export function deviceLabel(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'unknown OS';
  return `${b} on ${o}`;
}

export const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
