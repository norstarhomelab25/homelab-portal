// Private one-to-one messages. Bodies are sealed (AES-GCM with the server's key), so a copy of the database
// alone doesn't reveal them, and nothing in the admin console or its API reads them. This isn't end-to-end
// encryption: whoever runs the server and holds its key could decrypt them, as with any server-side chat.
export const MAX_MESSAGE = 2000;

export function createMessages(db, sealer) {
  const view = (m, me) => ({ id: m.id, mine: m.sender_id === me, text: sealer.open(m.body), at: m.created_at, read: !!m.read_at });
  const between = '((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))';
  return {
    send(from, to, text) {
      const res = db.run('INSERT INTO messages (sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?)', from, to, sealer.seal(text), Date.now());
      return view(db.get('SELECT * FROM messages WHERE id = ?', Number(res.lastInsertRowid)), from);
    },
    /** The newest messages between two people (or only those after `after`), oldest first. */
    thread(me, other, { after = 0, limit = 200 } = {}) {
      return db.all(`SELECT * FROM messages WHERE ${between} AND id > ? ORDER BY id DESC LIMIT ?`, me, other, other, me, after, limit)
        .reverse().map((m) => view(m, me));
    },
    /** Read receipts for my messages in a thread, so an open conversation can show "Seen". */
    lastRead(me, other) {
      return db.get('SELECT MAX(id) AS id FROM messages WHERE sender_id = ? AND recipient_id = ? AND read_at IS NOT NULL', me, other).id || 0;
    },
    markRead: (me, other) => db.run('UPDATE messages SET read_at = ? WHERE recipient_id = ? AND sender_id = ? AND read_at IS NULL', Date.now(), me, other),
    unread: (me) => db.get('SELECT COUNT(*) AS n FROM messages WHERE recipient_id = ? AND read_at IS NULL', me).n,
    /** One entry per person I've talked to: the latest message and how many of theirs I haven't read. */
    conversations(me) {
      return db.all(`
        SELECT m.*, c.other, (SELECT COUNT(*) FROM messages u WHERE u.recipient_id = ? AND u.sender_id = c.other AND u.read_at IS NULL) AS unread
        FROM messages m JOIN (
          SELECT CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS other, MAX(id) AS last
          FROM messages WHERE sender_id = ? OR recipient_id = ? GROUP BY other
        ) c ON m.id = c.last ORDER BY m.id DESC`, me, me, me, me)
        .map((m) => ({ other: m.other, last: view(m, me), unread: m.unread }));
    },
  };
}
