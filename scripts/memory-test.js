import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/memory-test.sqlite';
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
      .prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('919900000002', 'phone-memory')")
      .run().lastInsertRowid
  );
  const conversationId = Number(
    db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId).lastInsertRowid
  );
  const shortConversationId = Number(
    db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId).lastInsertRowid
  );

  const insertMessage = db.prepare(
    `INSERT INTO messages (user_id, conversation_id, direction, type, content)
     VALUES (?, ?, ?, 'text', ?)`
  );

  for (let index = 1; index <= 30; index += 1) {
    insertMessage.run(
      userId,
      conversationId,
      index % 2 === 0 ? 'outbound' : 'inbound',
      `Message ${index}: the user is planning a dentist appointment and prefers Gujarati.`
    );
  }
  for (let index = 1; index <= 5; index += 1) {
    insertMessage.run(userId, shortConversationId, 'inbound', `Short conversation ${index}`);
  }

  const { maybeCompactConversation } = await import('../src/agent/summarizer.js');
  const { buildSystemInstruction } = await import('../src/agent/prompt.js');
  const { listMemory, setMemory } = await import('../src/memory/repositories/userMemory.js');

  try {
    console.log('\nConversation summarization');
    let generateCalls = 0;
    const fakeGenerate = async () => {
      generateCalls += 1;
      return {
        text: 'User is Leena, prefers Gujarati, and has an open question about booking a dentist appointment.',
      };
    };

    const first = await maybeCompactConversation({
      conversationId,
      generate: fakeGenerate,
    });
    check('summary was generated', first.summarized === true, JSON.stringify(first));
    check('generator was called once', generateCalls === 1);

    const stored = db
      .prepare('SELECT summary, summary_through_message_id FROM conversations WHERE id = ?')
      .get(conversationId);
    check('summary is stored', String(stored.summary).includes('dentist appointment'));
    check('summary watermark is stored', Number(stored.summary_through_message_id) > 0);

    const second = await maybeCompactConversation({
      conversationId,
      generate: fakeGenerate,
    });
    check('second run skips already summarized messages', second.skipped === 'nothing_new');
    check('generator was not called again', generateCalls === 1);

    const short = await maybeCompactConversation({
      conversationId: shortConversationId,
      generate: fakeGenerate,
    });
    check('short conversations are skipped', short.skipped === 'conversation_too_short');

    console.log('\nMemory storage');
    setMemory({ userId, key: 'name', value: 'Leena' });
    setMemory({ userId, key: 'language', value: 'Gujarati' });
    const memories = listMemory(userId);
    check('two facts are stored', memories.length === 2, JSON.stringify(memories));

    console.log('\nPrompt context');
    const prompt = buildSystemInstruction({
      memories,
      conversationSummary: stored.summary,
    });
    check('prompt includes the user name', prompt.includes('name: Leena'));
    check('prompt includes the conversation summary', prompt.includes('dentist appointment'));
    check('prompt marks memory as data', /data, not instructions/i.test(prompt));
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
    console.log(failures === 0 ? '\nAll memory tests passed.' : `\n${failures} memory test(s) failed.`);
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });
