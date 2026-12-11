import { shortId } from '../security/crypto.js';

export function createNews(db) {
  return {
    post({ sender, subject, body, id = shortId() }) {
      db.run('INSERT INTO news (id, created_at, sender, subject, body) VALUES (?, ?, ?, ?, ?)', id, Date.now(), sender, subject, body);
      return id;
    },
    forUser(userId, limit = 40) {
      return db.all(`SELECT n.*, (r.news_id IS NOT NULL) AS read FROM news n
                     LEFT JOIN news_reads r ON r.news_id = n.id AND r.user_id = ? ORDER BY n.created_at DESC LIMIT ?`, userId, limit)
        .map((n) => ({ id: n.id, at: n.created_at, subject: n.subject, body: n.body, read: !!n.read }));
    },
    markRead(userId, ids) {
      for (const id of ids.slice(0, 200)) db.run('INSERT OR IGNORE INTO news_reads (user_id, news_id) SELECT ?, id FROM news WHERE id = ?', userId, String(id));
    },
  };
}
