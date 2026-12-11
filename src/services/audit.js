export function createAudit(db) {
  return {
    log(event, details = {}, { actor = null, ip = null } = {}) {
      db.run('INSERT INTO audit (at, actor, event, details, ip) VALUES (?, ?, ?, ?, ?)', Date.now(), actor, event, JSON.stringify(details), ip);
    },
    list(limit = 300) {
      return db.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', limit).map((r) => ({ ...r, details: JSON.parse(r.details) }));
    },
    csv() {
      const cell = (x) => { let t = String(x ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
      const rows = db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 10000');
      return [['time_utc', 'actor', 'event', 'details', 'ip'].map(cell).join(',')]
        .concat(rows.map((r) => [new Date(r.at).toISOString(), r.actor, r.event, r.details, r.ip].map(cell).join(','))).join('\r\n');
    },
    prune(days = 365) { db.run('DELETE FROM audit WHERE at < ?', Date.now() - days * 86400e3); },
  };
}
