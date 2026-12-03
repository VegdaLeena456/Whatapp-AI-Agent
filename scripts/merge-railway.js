#!/usr/bin/env node
/**
 * Idempotent merge of a local SQLite database into a target (Railway) database.
 *
 * - Never deletes target rows.
 * - Remaps primary keys (users, conversations, messages) by natural keys.
 * - Preserves target-only data created on Railway.
 * - Runs inside a transaction; dry-run rolls back.
 *
 * Usage:
 *   node scripts/merge-railway.js --source ./data/agent.sqlite --target /data/agent.sqlite --dry-run
 *   node scripts/merge-railway.js --source ./data/agent.sqlite --target /data/agent.sqlite --apply
 *
 * Options:
 *   --source <path>   Source (local) SQLite file. Required.
 *   --target <path>   Target (Railway) SQLite file. Required.
 *   --dry-run         Plan changes, then roll back. Default.
 *   --apply           Commit changes.
 *   --backup <path>   Write an online backup of the target before applying.
 */
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

function parseArgs(argv) {
  const args = { dryRun: true, backup: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') args.source = argv[++i];
    else if (arg === '--target') args.target = argv[++i];
    else if (arg === '--backup') args.backup = argv[++i];
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--apply') args.dryRun = false;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function tableCounts(db) {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name)
    .filter((name) => !name.startsWith('sqlite_'))
    .sort();
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c;
  }
  return counts;
}

function countDelta(before, after) {
  const delta = {};
  for (const key of Object.keys(after)) {
    delta[key] = after[key] - (before[key] ?? 0);
  }
  return delta;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: node scripts/merge-railway.js --source <local.sqlite> --target <railway.sqlite> [--dry-run|--apply] [--backup <path>]'
    );
    return;
  }
  if (!args.source || !args.target) {
    throw new Error('Both --source and --target are required.');
  }

  const sourcePath = resolve(args.source);
  const targetPath = resolve(args.target);
  if (!existsSync(sourcePath)) throw new Error(`Source not found: ${sourcePath}`);
  if (!existsSync(targetPath)) throw new Error(`Target not found: ${targetPath}`);
  if (sourcePath === targetPath) throw new Error('Source and target must be different files.');

  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  const target = new Database(targetPath, { fileMustExist: true });
  target.pragma('foreign_keys = ON');
  target.pragma('busy_timeout = 5000');

  console.log(`mode        : ${args.dryRun ? 'DRY RUN (rollback)' : 'APPLY (commit)'}`);
  console.log(`source      : ${sourcePath}`);
  console.log(`target      : ${targetPath}`);
  console.log(`source check: ${source.pragma('integrity_check', { simple: true })}`);
  console.log(`target check: ${target.pragma('integrity_check', { simple: true })}`);

  if (!args.dryRun && args.backup) {
    const backupPath = resolve(args.backup);
    await target.backup(backupPath);
    console.log(`backup      : ${backupPath}`);
  }

  const before = tableCounts(target);
  const stats = {};
  const bump = (table, kind) => {
    stats[table] ??= { inserted: 0, matched: 0 };
    stats[table][kind] += 1;
  };

  const userMap = new Map();
  const conversationMap = new Map();
  const messageMap = new Map();
  const summaryRefs = [];

  target.exec('BEGIN IMMEDIATE');
  try {
    // ---------------- users ----------------
    const findUser = target.prepare('SELECT id FROM users WHERE wa_id = ?');
    const fillUser = target.prepare(
      `UPDATE users
       SET display_name = COALESCE(display_name, ?),
           preferred_language = COALESCE(preferred_language, ?)
       WHERE id = ?`
    );
    const insertUser = target.prepare(
      `INSERT INTO users (wa_id, phone_number_id, display_name, preferred_language, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM users ORDER BY id').all()) {
      const existing = findUser.get(row.wa_id);
      if (existing) {
        fillUser.run(row.display_name, row.preferred_language, existing.id);
        userMap.set(row.id, existing.id);
        bump('users', 'matched');
      } else {
        const info = insertUser.run(
          row.wa_id,
          row.phone_number_id,
          row.display_name,
          row.preferred_language,
          row.created_at,
          row.updated_at
        );
        userMap.set(row.id, Number(info.lastInsertRowid));
        bump('users', 'inserted');
      }
    }

    // ---------------- conversations ----------------
    const findConvByWa = target.prepare(
      'SELECT id, summary FROM conversations WHERE user_id = ? AND wa_conversation_id = ?'
    );
    const findConvByCreated = target.prepare(
      'SELECT id, summary FROM conversations WHERE user_id = ? AND wa_conversation_id IS NULL AND created_at = ?'
    );
    const fillConvSummary = target.prepare(
      'UPDATE conversations SET summary = ?, summary_through_message_id = NULL WHERE id = ?'
    );
    const insertConv = target.prepare(
      `INSERT INTO conversations
         (user_id, wa_conversation_id, status, created_at, updated_at, summary, summary_through_message_id)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`
    );
    for (const row of source.prepare('SELECT * FROM conversations ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for conversation ${row.id}`);
      const existing =
        row.wa_conversation_id != null
          ? findConvByWa.get(userId, row.wa_conversation_id)
          : findConvByCreated.get(userId, row.created_at);

      if (existing) {
        conversationMap.set(row.id, existing.id);
        bump('conversations', 'matched');
        if (existing.summary == null && row.summary != null) {
          fillConvSummary.run(row.summary, existing.id);
          if (row.summary_through_message_id != null) {
            summaryRefs.push({ conversationId: existing.id, sourceMessageId: row.summary_through_message_id });
          }
        }
      } else {
        const info = insertConv.run(
          userId,
          row.wa_conversation_id,
          row.status,
          row.created_at,
          row.updated_at,
          row.summary
        );
        conversationMap.set(row.id, Number(info.lastInsertRowid));
        bump('conversations', 'inserted');
        if (row.summary_through_message_id != null) {
          summaryRefs.push({
            conversationId: Number(info.lastInsertRowid),
            sourceMessageId: row.summary_through_message_id,
          });
        }
      }
    }

    // ---------------- messages ----------------
    const findMsgByWa = target.prepare('SELECT id FROM messages WHERE wa_message_id = ?');
    const findMsgHeuristic = target.prepare(
      `SELECT id FROM messages
       WHERE user_id = ? AND direction = ? AND created_at = ?
         AND IFNULL(content, '') = IFNULL(?, '') AND wa_message_id IS NULL
       LIMIT 1`
    );
    const insertMsg = target.prepare(
      `INSERT INTO messages
         (user_id, conversation_id, wa_message_id, direction, type, content,
          media_url, status, created_at, media_filename, media_content_type, media_byte_size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM messages ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for message ${row.id}`);
      const conversationId =
        row.conversation_id != null ? conversationMap.get(row.conversation_id) : null;

      const existing =
        row.wa_message_id != null
          ? findMsgByWa.get(row.wa_message_id)
          : findMsgHeuristic.get(userId, row.direction, row.created_at, row.content);

      if (existing) {
        messageMap.set(row.id, existing.id);
        bump('messages', 'matched');
      } else {
        const info = insertMsg.run(
          userId,
          conversationId ?? null,
          row.wa_message_id,
          row.direction,
          row.type,
          row.content,
          row.media_url,
          row.status,
          row.created_at,
          row.media_filename,
          row.media_content_type,
          row.media_byte_size
        );
        messageMap.set(row.id, Number(info.lastInsertRowid));
        bump('messages', 'inserted');
      }
    }

    // Resolve conversation summary references now that message ids are mapped.
    const updateSummaryRef = target.prepare(
      'UPDATE conversations SET summary_through_message_id = ? WHERE id = ?'
    );
    for (const ref of summaryRefs) {
      const mapped = messageMap.get(ref.sourceMessageId);
      if (mapped != null) updateSummaryRef.run(mapped, ref.conversationId);
    }

    // ---------------- user_memory ----------------
    const findMemory = target.prepare('SELECT id, value FROM user_memory WHERE user_id = ? AND key = ?');
    const fillMemory = target.prepare('UPDATE user_memory SET value = ? WHERE id = ?');
    const insertMemory = target.prepare(
      'INSERT INTO user_memory (user_id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const row of source.prepare('SELECT * FROM user_memory ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for memory ${row.id}`);
      const existing = findMemory.get(userId, row.key);
      if (existing) {
        if (existing.value == null && row.value != null) fillMemory.run(row.value, existing.id);
        bump('user_memory', 'matched');
      } else {
        insertMemory.run(userId, row.key, row.value, row.created_at, row.updated_at);
        bump('user_memory', 'inserted');
      }
    }

    // ---------------- tasks (incl. reminders) ----------------
    const findTask = target.prepare(
      `SELECT id FROM tasks
       WHERE user_id = ? AND kind = ? AND title = ?
         AND IFNULL(due_at, '') = IFNULL(?, '') AND created_at = ?
       LIMIT 1`
    );
    const insertTask = target.prepare(
      `INSERT INTO tasks
         (user_id, kind, title, details, due_at, status, created_at, updated_at,
          notified_at, delivery_attempts, last_delivery_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM tasks ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for task ${row.id}`);
      const existing = findTask.get(userId, row.kind, row.title, row.due_at, row.created_at);
      if (existing) {
        bump('tasks', 'matched');
      } else {
        insertTask.run(
          userId,
          row.kind,
          row.title,
          row.details,
          row.due_at,
          row.status,
          row.created_at,
          row.updated_at,
          row.notified_at,
          row.delivery_attempts ?? 0,
          row.last_delivery_error
        );
        bump('tasks', 'inserted');
      }
    }

    // ---------------- confirmations ----------------
    const findConfirmation = target.prepare(
      `SELECT id FROM confirmations
       WHERE user_id = ? AND action_type = ? AND created_at = ? AND payload_json = ?
       LIMIT 1`
    );
    const insertConfirmation = target.prepare(
      `INSERT INTO confirmations
         (user_id, conversation_id, action_type, payload_json, status, created_at, expires_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM confirmations ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for confirmation ${row.id}`);
      const conversationId =
        row.conversation_id != null ? conversationMap.get(row.conversation_id) : null;
      const existing = findConfirmation.get(userId, row.action_type, row.created_at, row.payload_json);
      if (existing) {
        bump('confirmations', 'matched');
      } else {
        insertConfirmation.run(
          userId,
          conversationId ?? null,
          row.action_type,
          row.payload_json,
          row.status,
          row.created_at,
          row.expires_at,
          row.resolved_at
        );
        bump('confirmations', 'inserted');
      }
    }

    // ---------------- tool_runs ----------------
    const findToolRun = target.prepare(
      `SELECT id FROM tool_runs
       WHERE user_id = ? AND tool_name = ? AND created_at = ? AND IFNULL(input_json, '') = IFNULL(?, '')
       LIMIT 1`
    );
    const insertToolRun = target.prepare(
      `INSERT INTO tool_runs
         (user_id, conversation_id, tool_name, input_json, output_json, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM tool_runs ORDER BY id').all()) {
      const userId = userMap.get(row.user_id);
      if (userId == null) throw new Error(`Unmapped user ${row.user_id} for tool run ${row.id}`);
      const conversationId =
        row.conversation_id != null ? conversationMap.get(row.conversation_id) : null;
      const existing = findToolRun.get(userId, row.tool_name, row.created_at, row.input_json);
      if (existing) {
        bump('tool_runs', 'matched');
      } else {
        insertToolRun.run(
          userId,
          conversationId ?? null,
          row.tool_name,
          row.input_json,
          row.output_json,
          row.status,
          row.error,
          row.created_at
        );
        bump('tool_runs', 'inserted');
      }
    }

    // ---------------- webhook_events ----------------
    const findEventByKey = target.prepare('SELECT id FROM webhook_events WHERE idempotency_key = ?');
    const findEventHeuristic = target.prepare(
      `SELECT id FROM webhook_events
       WHERE idempotency_key IS NULL AND event_type = ? AND IFNULL(wa_message_id, '') = IFNULL(?, '')
         AND received_at = ?
       LIMIT 1`
    );
    const insertEvent = target.prepare(
      `INSERT INTO webhook_events
         (idempotency_key, event_type, wa_message_id, status, received_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const row of source.prepare('SELECT * FROM webhook_events ORDER BY id').all()) {
      const existing =
        row.idempotency_key != null
          ? findEventByKey.get(row.idempotency_key)
          : findEventHeuristic.get(row.event_type, row.wa_message_id, row.received_at);
      if (existing) {
        bump('webhook_events', 'matched');
      } else {
        insertEvent.run(
          row.idempotency_key,
          row.event_type,
          row.wa_message_id,
          row.status,
          row.received_at,
          row.processed_at
        );
        bump('webhook_events', 'inserted');
      }
    }

    const fkViolations = target.pragma('foreign_key_check');
    if (fkViolations.length > 0) {
      throw new Error(`Foreign key violations after merge: ${JSON.stringify(fkViolations.slice(0, 5))}`);
    }

    const after = tableCounts(target);
    const delta = countDelta(before, after);

    if (args.dryRun) target.exec('ROLLBACK');
    else target.exec('COMMIT');

    console.log('\n--- per-table result ---');
    for (const table of Object.keys(stats).sort()) {
      const s = stats[table];
      console.log(
        `${table.padEnd(18)} inserted=${String(s.inserted).padStart(4)} matched=${String(s.matched).padStart(4)} delta=${delta[table] ?? 0}`
      );
    }
    console.log('\n--- target counts (would be) ---');
    for (const table of Object.keys(after).sort()) {
      console.log(`${table.padEnd(18)} ${String(before[table] ?? 0).padStart(6)} -> ${String(after[table]).padStart(6)}`);
    }
    console.log(`\n${args.dryRun ? 'Dry run rolled back; target unchanged.' : 'Merge committed.'}`);
  } catch (error) {
    try {
      target.exec('ROLLBACK');
    } catch {
      // already rolled back
    }
    throw error;
  } finally {
    source.close();
    target.close();
  }
}

main().catch((error) => {
  console.error(`\nMerge failed: ${error.message}`);
  process.exit(1);
});
