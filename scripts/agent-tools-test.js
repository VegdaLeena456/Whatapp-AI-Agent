import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/agent-tools-test.sqlite';
process.env.WEB_SEARCH_ENABLED = 'false';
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
      .prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('agent-tools-user', 'agent-tools-phone')")
      .run().lastInsertRowid
  );
  const conversationId = Number(
    db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId).lastInsertRowid
  );

  const { generateAgentReply } = await import('../src/agent/orchestrator.js');
  const { executeConfirmedTool } = await import('../src/tools/registry.js');

  try {
    console.log('\nCalculator through Gemini function calling');
    const calc = await generateAgentReply({
      userId,
      conversationId,
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Use the calculate tool to compute 4837*291+sqrt(14400).' }],
        },
      ],
      lang: 'en',
    });
    console.log(`  reply: ${calc.text.slice(0, 160).replace(/\n/g, ' ')}`);
    check('reply contains the correct result', /1[,\s]?407[,\s]?687/.test(calc.text), calc.text);

    const calcRun = db
      .prepare(
        "SELECT * FROM tool_runs WHERE user_id = ? AND tool_name = 'calculate' ORDER BY id DESC LIMIT 1"
      )
      .get(userId);
    check('calculate tool run was recorded', Boolean(calcRun));
    check(
      'calculate tool output is correct',
      Boolean(calcRun) && String(calcRun.output_json).includes('1407687'),
      calcRun?.output_json
    );

    console.log('\nReminder confirmation through Gemini function calling');
    const reminder = await generateAgentReply({
      userId,
      conversationId,
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Remind me in 2 hours to call mom. Use the create_reminder tool.' }],
        },
      ],
      lang: 'en',
    });
    console.log(`  reply: ${reminder.text.slice(0, 180).replace(/\n/g, ' ')}`);
    check('a pending confirmation was created', Boolean(reminder.pending));
    check('reply asks the user to confirm', /yes|confirm|हाँ|હા/i.test(reminder.text), reminder.text);

    const confirmation = db
      .prepare(
        "SELECT * FROM confirmations WHERE user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1"
      )
      .get(userId);
    check('confirmation row is stored', Boolean(confirmation));
    check('confirmation is for create_reminder', confirmation?.action_type === 'create_reminder');

    if (confirmation) {
      const payload = JSON.parse(confirmation.payload_json);
      const executed = await executeConfirmedTool({
        name: confirmation.action_type,
        args: payload,
        context: { userId, conversationId },
      });
      check('confirmed reminder saves a task', executed.status === 'ok', JSON.stringify(executed));

      db.prepare("UPDATE confirmations SET status = 'approved' WHERE id = ?").run(confirmation.id);
      const task = db
        .prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'reminder' ORDER BY id DESC LIMIT 1")
        .get(userId);
      check('task row exists', Boolean(task));
      check('task title is present', Boolean(task?.title), task?.title);
      check('task due date is present', Boolean(task?.due_at), task?.due_at);
    }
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
    console.log(
      failures === 0 ? '\nAgent tool integration tests passed.' : `\n${failures} test(s) failed.`
    );
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });
