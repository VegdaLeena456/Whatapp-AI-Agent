-- Stage 5: reminder delivery + long-term conversation context

ALTER TABLE tasks ADD COLUMN notified_at TEXT;
ALTER TABLE tasks ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN last_delivery_error TEXT;

ALTER TABLE conversations ADD COLUMN summary TEXT;
ALTER TABLE conversations ADD COLUMN summary_through_message_id INTEGER;

CREATE INDEX IF NOT EXISTS idx_tasks_due_pending ON tasks(kind, status, due_at);
