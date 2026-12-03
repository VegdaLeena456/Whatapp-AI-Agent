import { getDb } from '../db.js';

export function createTask({ userId, kind = 'reminder', title, details = null, dueAt = null }) {
  const info = getDb()
    .prepare(
      `INSERT INTO tasks (user_id, kind, title, details, due_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(userId, kind, title, details, dueAt);

  return getTask(Number(info.lastInsertRowid));
}

export function getTask(id) {
  return getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

export function listTasks({ userId, kind = null, status = 'pending', limit = 10 }) {
  const capped = Math.min(Math.max(Number(limit) || 10, 1), 50);
  const db = getDb();

  if (kind) {
    return db
      .prepare(
        `SELECT * FROM tasks
         WHERE user_id = ? AND kind = ? AND status = ?
         ORDER BY due_at IS NULL, due_at ASC, id ASC
         LIMIT ?`
      )
      .all(userId, kind, status, capped);
  }

  return db
    .prepare(
      `SELECT * FROM tasks
       WHERE user_id = ? AND status = ?
       ORDER BY due_at IS NULL, due_at ASC, id ASC
       LIMIT ?`
    )
    .all(userId, status, capped);
}

export function updateTaskStatus({ id, status }) {
  return (
    getDb()
      .prepare("UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ?")
      .run(status, id).changes > 0
  );
}

export function getTaskForUser({ id, userId }) {
  return getDb().prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(id, userId);
}

export function updateTaskStatusForUser({ id, userId, status }) {
  return (
    getDb()
      .prepare(
        "UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?"
      )
      .run(status, id, userId).changes > 0
  );
}

export function listTasksDueBetween({ userId, startIso, endIso, limit = 50 }) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 100);
  return getDb()
    .prepare(
      `SELECT * FROM tasks
       WHERE user_id = ? AND status = 'pending'
         AND due_at IS NOT NULL AND due_at >= ? AND due_at <= ?
       ORDER BY due_at ASC, id ASC
       LIMIT ?`
    )
    .all(userId, startIso, endIso, capped);
}
