import { getDb } from '../db.js';

/**
 * Records a webhook delivery for idempotency.
 * Returns { inserted, id } where inserted=false means we have seen it before.
 */
export function recordEvent({ idempotencyKey, eventType, waMessageId }) {
  const db = getDb();
  const key = idempotencyKey ?? null;

  const info = db
    .prepare(
      `INSERT OR IGNORE INTO webhook_events (idempotency_key, event_type, wa_message_id, status)
       VALUES (?, ?, ?, 'received')`
    )
    .run(key, eventType, waMessageId ?? null);

  if (info.changes > 0) {
    return { inserted: true, id: Number(info.lastInsertRowid) };
  }

  const existing = key
    ? db.prepare('SELECT id FROM webhook_events WHERE idempotency_key = ?').get(key)
    : undefined;

  return { inserted: false, id: existing?.id ?? null };
}

export function markEventProcessed(id) {
  if (id == null) return;
  getDb()
    .prepare("UPDATE webhook_events SET status = 'processed', processed_at = datetime('now') WHERE id = ?")
    .run(id);
}

export function markEventFailed(id, reason = 'failed') {
  if (id == null) return;
  getDb()
    .prepare("UPDATE webhook_events SET status = ? WHERE id = ?")
    .run(reason, id);
}
