import { getDb } from '../db.js';

export function insertInboundMessage({
  userId,
  conversationId,
  waMessageId,
  type,
  content,
  mediaUrl,
  mediaFilename = null,
  mediaContentType = null,
  mediaByteSize = null,
}) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO messages
         (user_id, conversation_id, wa_message_id, direction, type, content, media_url,
          media_filename, media_content_type, media_byte_size, status)
       VALUES (?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, 'received')`
    )
    .run(
      userId,
      conversationId ?? null,
      waMessageId ?? null,
      type,
      content ?? null,
      mediaUrl ?? null,
      mediaFilename ?? null,
      mediaContentType ?? null,
      mediaByteSize ?? null
    );

  return { inserted: info.changes > 0 };
}

export function insertOutboundMessage({
  userId,
  conversationId,
  waMessageId,
  type = 'text',
  content,
  status = 'sent',
}) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT OR IGNORE INTO messages
         (user_id, conversation_id, wa_message_id, direction, type, content, status)
       VALUES (?, ?, ?, 'outbound', ?, ?, ?)`
    )
    .run(userId, conversationId ?? null, waMessageId ?? null, type, content ?? null, status);

  return { inserted: info.changes > 0 };
}

/** Returns the most recent messages for a conversation, oldest first. */
export function getRecentMessages({ conversationId, limit = 20 }) {
  const rows = getDb()
    .prepare(
      `SELECT id, direction, type, content, created_at,
              media_url, media_filename, media_content_type, media_byte_size
       FROM messages
       WHERE conversation_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(conversationId, limit);
  return rows.reverse();
}

/** Ids of the most recent messages, newest first. */
export function getRecentMessageIds({ conversationId, limit = 20 }) {
  return getDb()
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(conversationId, limit);
}

/** Messages eligible for summarization: after `afterId`, up to and including `beforeId`. */
export function getMessageWindowForSummary({ conversationId, afterId = 0, beforeId, limit = 60 }) {
  return getDb()
    .prepare(
      `SELECT id, direction, type, content, created_at
       FROM messages
       WHERE conversation_id = ?
         AND id > ?
         AND id <= ?
         AND content IS NOT NULL
         AND TRIM(content) != ''
       ORDER BY id ASC
       LIMIT ?`
    )
    .all(conversationId, afterId, beforeId, limit);
}

export function countMessages() {
  return getDb().prepare('SELECT COUNT(*) AS count FROM messages').get().count;
}
