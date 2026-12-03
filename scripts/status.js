import 'dotenv/config';
import { closeDb, getDb } from '../src/memory/db.js';

const db = getDb();

function preview(value, max = 90) {
  return String(value ?? '').replace(/\s+/g, ' ').slice(0, max);
}

function main() {
  console.log('\nRecent messages');
  const messages = db
    .prepare(
      `SELECT m.id, m.direction, m.type, m.status, m.content, m.created_at, u.wa_id
       FROM messages m JOIN users u ON u.id = m.user_id
       ORDER BY m.id DESC LIMIT 12`
    )
    .all()
    .reverse();
  for (const message of messages) {
    console.log(
      `  #${message.id} ${message.created_at} ${message.direction.padEnd(8)} ${message.wa_id} [${message.status}] ${preview(message.content)}`
    );
  }

  console.log('\nRecent tool runs');
  const runs = db
    .prepare(
      `SELECT id, tool_name, status, input_json, output_json, error, created_at
       FROM tool_runs ORDER BY id DESC LIMIT 10`
    )
    .all()
    .reverse();
  if (runs.length === 0) console.log('  (none)');
  for (const run of runs) {
    const extra = run.error ? ` error=${preview(run.error, 60)}` : '';
    db.prepare('SELECT 1').get();
    console.log(
      `  #${run.id} ${run.created_at} ${run.tool_name} [${run.status}] in=${preview(run.input_json, 50)} out=${preview(run.output_json, 50)}${extra}`
    );
  }

  console.log('\nPending confirmations');
  const confirmations = db
    .prepare(
      `SELECT id, action_type, status, payload_json, created_at, expires_at
       FROM confirmations WHERE status = 'pending' ORDER BY id DESC LIMIT 10`
    )
    .all();
  if (confirmations.length === 0) console.log('  (none)');
  for (const item of confirmations) {
    console.log(
      `  #${item.id} ${item.action_type} expires=${item.expires_at} payload=${preview(item.payload_json, 90)}`
    );
  }

  console.log('\nPending tasks');
  const tasks = db
    .prepare(
      `SELECT id, kind, title, due_at, status FROM tasks WHERE status = 'pending' ORDER BY id DESC LIMIT 10`
    )
    .all();
  if (tasks.length === 0) console.log('  (none)');
  for (const task of tasks) {
    console.log(`  #${task.id} ${task.kind} "${task.title}" due=${task.due_at}`);
  }

  console.log('');
}

try {
  main();
} finally {
  closeDb();
}
