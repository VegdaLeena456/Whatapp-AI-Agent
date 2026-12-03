import { getDb } from '../db.js';

/**
 * Finds or creates the conversation for a user. Uses Kapso's conversation id
 * when available; otherwise reuses the newest active conversation.
 */
export function upsertConversation({ userId, waConversationId }) {
  const db = getDb();

  if (waConversationId) {
    db.prepare(
      `INSERT INTO conversations (user_id, wa_conversation_id)
       VALUES (?, ?)
       ON CONFLICT(user_id, wa_conversation_id) DO UPDATE SET
         status = 'active',
         updated_at = datetime('now')`
    ).run(userId, waConversationId);

    return db
      .prepare('SELECT * FROM conversations WHERE user_id = ? AND wa_conversation_id = ?')
      .get(userId, waConversationId);
  }

  const existing = db
    .prepare("SELECT * FROM conversations WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1")
    .get(userId);
  if (existing) return existing;

  const info = db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId);
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(info.lastInsertRowid);
}

export function getConversation(conversationId) {
  return getDb().prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId) ?? null;
}

export function getLatestConversationId(userId) {
  return (
    getDb()
      .prepare('SELECT id FROM conversations WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(userId)?.id ?? null
  );
}

export function saveConversationSummary({ conversationId, summary, throughMessageId }) {
  return (
    getDb()
      .prepare(
        `UPDATE conversations
         SET summary = ?, summary_through_message_id = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(summary, throughMessageId, conversationId).changes > 0
  );
}
