import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const useWeb = process.argv.includes('--web');
process.env.SQLITE_PATH = './data/tools-test.sqlite';
process.env.WEB_SEARCH_ENABLED = useWeb ? 'true' : 'false';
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
      .prepare("INSERT INTO users (wa_id, phone_number_id) VALUES ('tools-test-user', 'tools-test-phone')")
      .run().lastInsertRowid
  );
  const conversationId = Number(
    db.prepare('INSERT INTO conversations (user_id) VALUES (?)').run(userId).lastInsertRowid
  );

  const { initializeTools } = await import('../src/tools/index.js');
  initializeTools();

  const { executeConfirmedTool, listFunctionDeclarations, runTool } = await import(
    '../src/tools/registry.js'
  );
  const { createConfirmation, getPendingConfirmation, resolveConfirmation } = await import(
    '../src/memory/repositories/confirmations.js'
  );
  const { evaluateExpression } = await import('../src/tools/calculator.js');
  const { formatDateTime, getCurrentDatetime } = await import('../src/utils/datetime.js');

  try {
    console.log('\nCalculator');
    check('2 + 2 * 3 = 8', evaluateExpression('2 + 2 * 3') === 8);
    check('(1200*0.18)+50 = 266', evaluateExpression('(1200*0.18)+50') === 266);
    check('sqrt(144) = 12', evaluateExpression('sqrt(144)') === 12);
    check('2^10 = 1024', evaluateExpression('2^10') === 1024);
    check('abs(-5)+pow(2,3) = 13', evaluateExpression('abs(-5)+pow(2,3)') === 13);
    check('division by zero throws', throws(() => evaluateExpression('1/0')));
    check('code injection is rejected', throws(() => evaluateExpression('process.exit()')));

    console.log('\nDatetime');
    const now = getCurrentDatetime('Asia/Kolkata');
    check('local ISO has a timezone offset', /[+-]\d{2}:\d{2}$/.test(now.localIso), now.localIso);
    check('human date is present', Boolean(now.human));
    check('formatDateTime handles ISO', typeof formatDateTime(now.isoUtc) === 'string');
    check('invalid timezone throws', throws(() => getCurrentDatetime('Not/AZone')));

    console.log('\nTool registry');
    const names = listFunctionDeclarations().map((tool) => tool.name);
    check('calculate registered', names.includes('calculate'));
    check('get_current_datetime registered', names.includes('get_current_datetime'));
    check('create_reminder registered', names.includes('create_reminder'));
    check('list_reminders registered', names.includes('list_reminders'));
    check('remember_fact registered', names.includes('remember_fact'));
    check('list_memory registered', names.includes('list_memory'));
    check('forget_fact registered', names.includes('forget_fact'));
    check('web_search advertised only when enabled', names.includes('web_search') === useWeb);

    const calc = await runTool({
      name: 'calculate',
      args: { expression: '(1200*0.18)+50' },
      context: { userId, conversationId },
    });
    check('calculate tool returns 266', calc.status === 'ok' && calc.result.result === 266);

    const badCalc = await runTool({
      name: 'calculate',
      args: { expression: '1/0' },
      context: { userId, conversationId },
    });
    check('calculate tool reports errors', badCalc.status === 'error');

    const unknown = await runTool({
      name: 'does_not_exist',
      args: {},
      context: { userId, conversationId },
    });
    check('unknown tool is rejected', unknown.status === 'error');

    console.log('\nConfirmation flow');
    const dueAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const pending = await runTool({
      name: 'create_reminder',
      args: { title: 'Tools test reminder', due_at: dueAt },
      context: { userId, conversationId },
    });
    check('create_reminder asks for confirmation', pending.status === 'needs_confirmation');
    check('confirmation summary is produced', Boolean(pending.summary));

    const record = createConfirmation({
      userId,
      conversationId,
      actionType: pending.tool,
      payload: pending.args,
      ttlSeconds: 600,
    });
    const found = getPendingConfirmation({ userId, conversationId });
    check('pending confirmation is stored', found?.id === record.id);

    const executed = await executeConfirmedTool({
      name: record.actionType,
      args: JSON.parse(found.payload_json),
      context: { userId, conversationId },
    });
    check(
      'approved reminder is saved',
      executed.status === 'ok' && executed.result.title === 'Tools test reminder',
      JSON.stringify(executed)
    );

    check('confirmation can be resolved', resolveConfirmation(record.id, 'approved'));
    check('no pending confirmation remains', getPendingConfirmation({ userId, conversationId }) === null);

    const list = await runTool({
      name: 'list_reminders',
      args: {},
      context: { userId, conversationId },
    });
    check(
      'list_reminders returns the reminder',
      list.status === 'ok' && list.result.count === 1,
      JSON.stringify(list)
    );

    const past = await runTool({
      name: 'create_reminder',
      args: { title: 'Past reminder', due_at: new Date(Date.now() - 86400_000).toISOString() },
      context: { userId, conversationId },
    });
    check('past due reminders are rejected', past.status === 'error');

    console.log('\nMemory tools');
    const remember = await runTool({
      name: 'remember_fact',
      args: { key: 'name', value: 'Leena' },
      context: { userId, conversationId },
    });
    check('remember_fact saves a fact', remember.status === 'ok' && remember.result.saved === true);

    const memoryList = await runTool({
      name: 'list_memory',
      args: {},
      context: { userId, conversationId },
    });
    check(
      'list_memory returns the fact',
      memoryList.status === 'ok' && memoryList.result.count === 1,
      JSON.stringify(memoryList)
    );

    const sensitive = await runTool({
      name: 'remember_fact',
      args: { key: 'password', value: 'hunter2' },
      context: { userId, conversationId },
    });
    check('sensitive memory is rejected', sensitive.status === 'error');

    const forget = await runTool({
      name: 'forget_fact',
      args: { key: 'name' },
      context: { userId, conversationId },
    });
    check('forget_fact asks for confirmation', forget.status === 'needs_confirmation');

    const forgotten = await executeConfirmedTool({
      name: 'forget_fact',
      args: { key: 'name' },
      context: { userId, conversationId },
    });
    check(
      'forget_fact deletes the fact',
      forgotten.status === 'ok' && forgotten.result.deleted === true
    );

    console.log('\nTool run logging');
    const runs = db
      .prepare('SELECT COUNT(*) AS count FROM tool_runs WHERE user_id = ?')
      .get(userId).count;
    check('tool runs are recorded', runs >= 8, `count=${runs}`);

    if (useWeb) {
      console.log('\nWeb search (network)');
      const search = await runTool({
        name: 'web_search',
        args: { query: 'What is the capital of France?' },
        context: { userId, conversationId },
      });
      check(
        'web_search returns an answer',
        search.status === 'ok' && Boolean(search.result.answer),
        search.status === 'error' ? search.error : ''
      );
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

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

main()
  .then(() => {
    console.log(
      failures === 0 ? '\nAll tool tests passed.' : `\n${failures} tool test(s) failed.`
    );
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error) => {
    console.error('\nTest run crashed:', error);
    process.exitCode = 1;
  });
