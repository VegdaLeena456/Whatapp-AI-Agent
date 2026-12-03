import { getDb } from '../db.js';

export function setMemory({ userId, key, value }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO user_memory (user_id, key, value)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET
       value = excluded.value,
       updated_at = datetime('now')`
  ).run(userId, key, value);

  return getMemory({ userId, key });
}

export function getMemory({ userId, key }) {
  return (
    getDb()
      .prepare('SELECT key, value, created_at, updated_at FROM user_memory WHERE user_id = ? AND key = ?')
      .get(userId, key) ?? null
  );
}

export function listMemory(userId, limit = 20) {
  const capped = Math.min(Math.max(Number(limit) || 20, 1), 50);
  return getDb()
    .prepare(
      `SELECT key, value, updated_at
       FROM user_memory
       WHERE user_id = ?
       ORDER BY updated_at DESC
       LIMIT ?`
    )
    .all(userId, capped);
}

export function deleteMemory({ userId, key }) {
  return (
    getDb()
      .prepare('DELETE FROM user_memory WHERE user_id = ? AND key = ?')
      .run(userId, key).changes > 0
  );
}
