import { config } from '../config/index.js';
import { getDb } from '../memory/db.js';
import { getLatestConversationId } from '../memory/repositories/conversations.js';
import { insertOutboundMessage } from '../memory/repositories/messages.js';
import { detectLanguage } from '../utils/language.js';
import { logger } from '../utils/logger.js';
import { sendTextInChunks } from '../whatsapp/kapsoClient.js';

const MAX_DELIVERY_ATTEMPTS = 3;
const RETRY_BACKOFF_MINUTES = 2;

const LABELS = {
  en: { label: 'Reminder' },
  hi: { label: 'रिमाइंडर' },
  gu: { label: 'રિમાઇન્ડર' },
};

let timer = null;
let running = false;

/** Reminders that are due, still pending, and not in a retry backoff. */
export function getDueReminders({ limit = 10 } = {}) {
  return getDb()
    .prepare(
      `SELECT t.*, u.wa_id, u.phone_number_id, u.preferred_language
       FROM tasks t
       JOIN users u ON u.id = t.user_id
       WHERE t.kind = 'reminder'
         AND t.status = 'pending'
         AND t.due_at IS NOT NULL
         AND datetime(t.due_at) <= datetime('now')
         AND t.delivery_attempts < ?
         AND (
           t.delivery_attempts = 0
           OR t.updated_at <= datetime('now', ?)
         )
       ORDER BY datetime(t.due_at) ASC
       LIMIT ?`
    )
    .all(MAX_DELIVERY_ATTEMPTS, `-${RETRY_BACKOFF_MINUTES} minutes`, limit);
}

export function buildReminderText(task, language = 'en') {
  const labels = LABELS[language] ?? LABELS.en;
  const details = task.details ? `\n${task.details}` : '';
  return `⏰ *${labels.label}:* ${task.title}${details}`;
}

export function markReminderSent(taskId) {
  return (
    getDb()
      .prepare(
        `UPDATE tasks
         SET status = 'sent', notified_at = datetime('now'),
             last_delivery_error = NULL, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(taskId).changes > 0
  );
}

export function markReminderFailed(taskId, error) {
  const db = getDb();
  const task = db.prepare('SELECT delivery_attempts FROM tasks WHERE id = ?').get(taskId);
  if (!task) return false;

  const attempts = (task.delivery_attempts ?? 0) + 1;
  const status = attempts >= MAX_DELIVERY_ATTEMPTS ? 'failed' : 'pending';

  return (
    db
      .prepare(
        `UPDATE tasks
         SET delivery_attempts = ?, last_delivery_error = ?, status = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(attempts, String(error ?? '').slice(0, 500), status, taskId).changes > 0
  );
}

function getUserLanguage(task) {
  if (task.preferred_language) return task.preferred_language;

  const rows = getDb()
    .prepare(
      `SELECT content FROM messages
       WHERE user_id = ? AND direction = 'inbound' AND content IS NOT NULL
       ORDER BY id DESC LIMIT 6`
    )
    .all(task.user_id);

  return detectLanguage(rows.map((row) => row.content).join(' '));
}

/**
 * Sends every reminder that is due. `send` is injectable so tests can avoid
 * hitting WhatsApp.
 */
export async function processDueReminders({ send = sendTextInChunks, limit = 10 } = {}) {
  if (running) return { processed: 0, sent: 0, failed: 0, skipped: 'already_running' };
  running = true;

  try {
    const due = getDueReminders({ limit });
    let sent = 0;
    let failed = 0;

    for (const task of due) {
      try {
        if (!task.wa_id || !task.phone_number_id) {
          throw new Error('Reminder is missing a recipient or phone number id');
        }

        const language = getUserLanguage(task);
        const text = buildReminderText(task, language);
        const conversationId = getLatestConversationId(task.user_id);
        const messageIds = await send({
          to: task.wa_id,
          text,
          phoneNumberId: task.phone_number_id,
        });

        markReminderSent(task.id);

        if (conversationId) {
          try {
            insertOutboundMessage({
              userId: task.user_id,
              conversationId,
              waMessageId: messageIds?.[0] ?? null,
              content: text,
              status: 'sent',
            });
          } catch (recordError) {
            logger.warn('Could not record delivered reminder message', {
              taskId: task.id,
              message: recordError.message,
            });
          }
        }

        logger.info('Reminder delivered', {
          taskId: task.id,
          userId: task.user_id,
          language,
        });
        sent += 1;
      } catch (error) {
        markReminderFailed(task.id, error.message);
        logger.error('Reminder delivery failed', {
          taskId: task.id,
          message: error.message,
        });
        failed += 1;
      }
    }

    return { processed: due.length, sent, failed };
  } finally {
    running = false;
  }
}

export function startReminderScheduler() {
  if (timer) return timer;
  if (!config.reminders.enabled) {
    logger.info('Reminder scheduler is disabled');
    return null;
  }

  const tick = () => {
    processDueReminders().catch((error) => {
      logger.error('Reminder scheduler tick failed', { message: error.message });
    });
  };

  tick();
  timer = setInterval(tick, config.reminders.pollSeconds * 1000);
  timer.unref?.();
  logger.info('Reminder scheduler started', { pollSeconds: config.reminders.pollSeconds });
  return timer;
}

export function stopReminderScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
