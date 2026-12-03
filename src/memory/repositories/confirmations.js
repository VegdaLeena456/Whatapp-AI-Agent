import { getDb } from '../db.js';

const ALLOWED_RESOLUTIONS = new Set(['approved', 'rejected', 'expired']);

export function createConfirmation({
  userId,
  conversationId = null,
  actionType,
  payload,
  ttlSeconds = 600,
}) {
  const ttl = Math.min(Math.max(Number(ttlSeconds) || 600, 30), 86400);

  const info = getDb()
    .prepare(
      `INSERT INTO confirmations
         (user_id, conversation_id, action_type, payload_json, status, expires_at)
       VALUES (?, ?, ?, ?, 'pending', datetime('now', ?))`
    )
    .run(
      userId,
      conversationId,
      actionType,
      JSON.stringify(payload ?? {}),
      `+${ttl} seconds`
    );

  return {
    id: Number(info.lastInsertRowid),
    actionType,
    payload,
    expiresInSeconds: ttl,
  };
}

export function expireOldConfirmations() {
  return getDb()
    .prepare(
      `UPDATE confirmations
       SET status = 'expired', resolved_at = datetime('now')
       WHERE status = 'pending'
         AND expires_at IS NOT NULL
         AND expires_at < datetime('now')`
    )
    .run().changes;
}

export function getPendingConfirmation({ userId, conversationId = null }) {
  expireOldConfirmations();
  const db = getDb();

  if (conversationId == null) {
    return (
      db
        .prepare(
          `SELECT * FROM confirmations
           WHERE user_id = ? AND conversation_id IS NULL AND status = 'pending'
           ORDER BY id DESC LIMIT 1`
        )
        .get(userId) ?? null
    );
  }

  return (
    db
      .prepare(
        `SELECT * FROM confirmations
         WHERE user_id = ? AND conversation_id = ? AND status = 'pending'
         ORDER BY id DESC LIMIT 1`
      )
      .get(userId, conversationId) ?? null
  );
}

export function resolveConfirmation(id, status) {
  if (!ALLOWED_RESOLUTIONS.has(status)) {
    throw new Error(`Invalid confirmation resolution: ${status}`);
  }

  return (
    getDb()
      .prepare(
        `UPDATE confirmations
         SET status = ?, resolved_at = datetime('now')
         WHERE id = ? AND status = 'pending'`
      )
      .run(status, id).changes > 0
  );
}
