import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/reminders-test.sqlite';
process.env.REMINDER_SCHEDULER_ENABLED = 'false';
process.env.LOG_LEVEL = 'error';

const dbPath = resolve(process.cwd(), process.env.SQLITE_PATH);
for (const suffix of ['', '-wal', '-shm']) {
  try {
    rmSync(dbPath + suffix, { force: true });
  } catch {
    // ignore cleanup errors
  }
}

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main() {
  const { getDb, closeDb } = await import('../src/memory/db.js');
  const { runMigrations } = await import('../src/memory/migrate.js');
  const db = getDb();
  runMigrations({ db });

  const userId = Number(
    db
      .prepare(
        "INSERT INTO users (wa_id, phone_number_id, preferred_language) VALUES ('919900000001', 'phone-test', 'gu')"
      )
      .run().lastInsertRowid
  );
  const conversationId = Number(
    db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId).lastInsertRowid
  );

  const insertTask = ({ title, details = null, dueAt, kind = 'reminder', attempts = 0 }) =>
    Number(
      db
        .prepare(
          `INSERT INTO tasks (user_id, kind, title, details, due_at, status, delivery_attempts)
           VALUES (?, ?, ?, ?, ?, 'pending', ?)`
        )
        .run(userId, kind, title, details, dueAt, attempts).lastInsertRowid
    );

  const { buildReminderText, getDueReminders, markReminderFailed, processDueReminders } =
    await import('../src/reminders/scheduler.js');

  try {
    const dueId = insertTask({
      title: 'Drink water',
      details: 'Stay hydrated',
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const futureId = insertTask({
      title: 'Future reminder',
      dueAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const todoId = insertTask({
      title: 'Todo item',
      kind: 'todo',
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const exhaustedId = insertTask({
      title: 'Exhausted reminder',
      dueAt: new Date(Date.now() - 60_000).toISOString(),
      attempts: 3,
    });

    console.log('\nDue reminder selection');
    const due = getDueReminders();
    check('only the due reminder is selected', due.length === 1 && due[0].id === dueId, `count=${due.length}`);
    check('future reminder is excluded', !due.some((task) => task.id === futureId));
    check('todo is excluded', !due.some((task) => task.id === todoId));
    check('exhausted reminder is excluded', !due.some((task) => task.id === exhaustedId));

    console.log('\nReminder language');
    check(
      'Gujarati reminder text is localized',
      buildReminderText({ title: 'પાણી પીવો', details: null }, 'gu').includes('રિમાઇન્ડર')
    );
    check(
      'Hindi reminder text is localized',
      buildReminderText({ title: 'पानी पिएं', details: null }, 'hi').includes('रिमाइंडर')
    );

    console.log('\nSuccessful delivery');
    const calls = [];
    const fakeSend = async (payload) => {
      calls.push(payload);
      return ['wamid.reminder.test'];
    };

    const result = await processDueReminders({ send: fakeSend });
    check('one reminder sent', result.processed === 1 && result.sent === 1, JSON.stringify(result));
    check('send was called once', calls.length === 1);
    check('recipient is correct', calls[0]?.to === '919900000001');
    check('phone number id is correct', calls[0]?.phoneNumberId === 'phone-test');
    check('message contains the title', calls[0]?.text.includes('Drink water'));
    check('message uses the preferred language', calls[0]?.text.includes('રિમાઇન્ડર'));

    const delivered = db.prepare('SELECT * FROM tasks WHERE id = ?').get(dueId);
    check('task is marked sent', delivered.status === 'sent');
    check('notified_at is set', Boolean(delivered.notified_at));

    const outbound = db
      .prepare(
        "SELECT * FROM messages WHERE user_id = ? AND direction = 'outbound' AND content LIKE '%Drink water%'"
      )
      .get(userId);
    check('delivered message is stored in history', Boolean(outbound));

    console.log('\nFailure and retry handling');
    const failingId = insertTask({
      title: 'Failing reminder',
      dueAt: new Date(Date.now() - 60_000).toISOString(),
    });

    const fakeFail = async () => {
      throw new Error('network down');
    };

    const firstFailure = await processDueReminders({ send: fakeFail });
    check('failed reminder is counted', firstFailure.failed === 1, JSON.stringify(firstFailure));

    const afterFailure = db.prepare('SELECT * FROM tasks WHERE id = ?').get(failingId);
    check('attempt count is 1', afterFailure.delivery_attempts === 1);
    check('task is still pending', afterFailure.status === 'pending');
    check('error is recorded', String(afterFailure.last_delivery_error).includes('network down'));

    const immediateRetry = await processDueReminders({ send: fakeFail });
    check('retry backoff prevents an immediate resend', immediateRetry.processed === 0);

    for (let attempt = 2; attempt <= 3; attempt += 1) {
      db.prepare("UPDATE tasks SET updated_at = datetime('now', '-3 minutes') WHERE id = ?").run(failingId);
      await processDueReminders({ send: fakeFail });
    }

    const exhausted = db.prepare('SELECT * FROM tasks WHERE id = ?').get(failingId);
    check('task is marked failed after 3 attempts', exhausted.status === 'failed');
    check('attempt count is 3', exhausted.delivery_attempts === 3);

    db.prepare("UPDATE tasks SET updated_at = datetime('now', '-3 minutes') WHERE id = ?").run(failingId);
    const afterExhaustion = await processDueReminders({ send: fakeFail });
    check(
      'failed reminder is no longer selected',
      !getDueReminders().some((task) => task.id === failingId) && afterExhaustion.processed === 0
    );
  } finally {
    closeDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(dbPath + suffix, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main()
  .then(() => {
    console.log(failures === 0 ? '\nAll reminder tests passed.' : `\n${failures} reminder test(s) failed.`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });
