import { getDb } from '../db.js';

export function upsertUser({ waId, phoneNumberId, displayName }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO users (wa_id, phone_number_id, display_name)
     VALUES (?, ?, ?)
     ON CONFLICT(wa_id) DO UPDATE SET
       phone_number_id = excluded.phone_number_id,
       display_name = COALESCE(excluded.display_name, users.display_name),
       updated_at = datetime('now')`
  ).run(waId, phoneNumberId, displayName ?? null);

  return db.prepare('SELECT * FROM users WHERE wa_id = ?').get(waId);
}

export function findUserByWaId(waId) {
  return getDb().prepare('SELECT * FROM users WHERE wa_id = ?').get(waId);
}

export function getUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function updateUserLanguage({ userId, language }) {
  if (!userId || !language) return false;
  return (
    getDb()
      .prepare(
        `UPDATE users
         SET preferred_language = ?, updated_at = datetime('now')
         WHERE id = ? AND (preferred_language IS NULL OR preferred_language != ?)`
      )
      .run(language, userId, language).changes > 0
  );
}
