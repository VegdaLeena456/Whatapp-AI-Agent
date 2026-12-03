import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.SQLITE_PATH = './data/tasks-test.sqlite';
process.env.REMINDER_SCHEDULER_ENABLED = 'false';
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
  const { config } = await import('../src/config/index.js');
  const { getCurrentDatetime } = await import('../src/utils/datetime.js');
  const { initializeTools } = await import('../src/tools/index.js');
  const { runTool, executeConfirmedTool } = await import('../src/tools/registry.js');

  const db = getDb();
  runMigrations({ db });
  initializeTools();

  const insertUser = db.prepare(
    "INSERT INTO users (wa_id, phone_number_id) VALUES (?, 'phone-tasks')"
  );
  const userA = Number(insertUser.run('919900000101').lastInsertRowid);
  const userB = Number(insertUser.run('919900000102').lastInsertRowid);

  const contextA = { userId: userA, conversationId: null };
  const contextB = { userId: userB, conversationId: null };

  const now = getCurrentDatetime(config.agent.timezone);
  const today = now.localIso.slice(0, 10);
  const offset = now.localIso.slice(19);
  const todayNoon = new Date(`${today}T12:00:00${offset}`).toISOString();

  const [year, month, day] = today.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const tomorrowNoon = new Date(`${tomorrow}T12:00:00${offset}`).toISOString();

  try {
    console.log('\nCreating to-dos');
    const todayTodo = await runTool({
      name: 'create_todo',
      args: { title: 'Today task', due_at: todayNoon },
      context: contextA,
    });
    check(
      'create_todo creates a todo',
      todayTodo.status === 'ok' && todayTodo.result.kind === 'todo',
      JSON.stringify(todayTodo)
    );
    const todayId = todayTodo.result?.taskId;

    const tomorrowTodo = await runTool({
      name: 'create_todo',
      args: { title: 'Tomorrow task', due_at: tomorrowNoon, details: 'Bring documents' },
      context: contextA,
    });
    check('create_todo accepts details', tomorrowTodo.status === 'ok');
    const tomorrowId = tomorrowTodo.result?.taskId;

    const undatedTodo = await runTool({
      name: 'create_todo',
      args: { title: 'Undated task' },
      context: contextA,
    });
    check('create_todo works without a due date', undatedTodo.status === 'ok');
    const undatedId = undatedTodo.result?.taskId;

    const emptyTitle = await runTool({
      name: 'create_todo',
      args: { title: '   ' },
      context: contextA,
    });
    check('empty title is rejected', emptyTitle.status === 'error');

    const badDue = await runTool({
      name: 'create_todo',
      args: { title: 'Bad date', due_at: 'not-a-date' },
      context: contextA,
    });
    check('invalid due_at is rejected', badDue.status === 'error');

    console.log('\nListing tasks');
    const listed = await runTool({ name: 'list_tasks', args: {}, context: contextA });
    check('list_tasks returns three pending tasks', listed.result?.count === 3);
    check('list_tasks returns ids', listed.result?.tasks?.every((task) => task.id > 0));

    const filtered = await runTool({
      name: 'list_tasks',
      args: { kind: 'todo', limit: 2 },
      context: contextA,
    });
    check('list_tasks honors the limit', filtered.result?.count === 2);
    check('list_tasks honors the kind filter', filtered.result?.tasks?.every((t) => t.kind === 'todo'));

    const badKind = await runTool({
      name: 'list_tasks',
      args: { kind: 'meeting' },
      context: contextA,
    });
    check('invalid kind is rejected', badKind.status === 'error');

    const isolatedList = await runTool({ name: 'list_tasks', args: {}, context: contextB });
    check('tasks are isolated per user', isolatedList.result?.count === 0);

    console.log('\nDaily agenda');
    const agendaToday = await runTool({
      name: 'get_agenda',
      args: { date: today },
      context: contextA,
    });
    check(
      'agenda returns only today\'s task',
      agendaToday.result?.count === 1 && agendaToday.result.tasks[0].id === todayId,
      JSON.stringify(agendaToday)
    );

    const agendaTomorrow = await runTool({
      name: 'get_agenda',
      args: { date: tomorrow },
      context: contextA,
    });
    check(
      'agenda returns tomorrow\'s task',
      agendaTomorrow.result?.count === 1 && agendaTomorrow.result.tasks[0].id === tomorrowId
    );

    const defaultAgenda = await runTool({ name: 'get_agenda', args: {}, context: contextA });
    check('agenda defaults to today', defaultAgenda.result?.date === today);

    const badDate = await runTool({
      name: 'get_agenda',
      args: { date: '2026-02-30' },
      context: contextA,
    });
    check('invalid calendar date is rejected', badDate.status === 'error');

    const badTimezone = await runTool({
      name: 'get_agenda',
      args: { timezone: 'Not/AZone' },
      context: contextA,
    });
    check('invalid timezone is rejected', badTimezone.status === 'error');

    console.log('\nCompleting tasks');
    const completed = await runTool({
      name: 'complete_task',
      args: { task_id: todayId },
      context: contextA,
    });
    check('complete_task marks the task done', completed.result?.status === 'done');

    const afterComplete = await runTool({ name: 'list_tasks', args: {}, context: contextA });
    check(
      'completed task leaves the pending list',
      !afterComplete.result?.tasks?.some((task) => task.id === todayId)
    );

    const completedAgain = await runTool({
      name: 'complete_task',
      args: { task_id: todayId },
      context: contextA,
    });
    check('completing an already-done task is safe', completedAgain.result?.alreadyDone === true);

    const foreignComplete = await runTool({
      name: 'complete_task',
      args: { task_id: tomorrowId },
      context: contextB,
    });
    check('another user cannot complete the task', foreignComplete.status === 'error');

    const badId = await runTool({
      name: 'complete_task',
      args: { task_id: 0 },
      context: contextA,
    });
    check('invalid task id is rejected', badId.status === 'error');

    console.log('\nDeleting tasks');
    const pendingDelete = await runTool({
      name: 'delete_task',
      args: { task_id: tomorrowId },
      context: contextA,
    });
    check('delete_task asks for confirmation', pendingDelete.status === 'needs_confirmation');
    check('delete_task includes a summary', Boolean(pendingDelete.summary));

    const deleted = await executeConfirmedTool({
      name: 'delete_task',
      args: pendingDelete.args,
      context: contextA,
    });
    check('confirmed delete cancels the task', deleted.result?.status === 'cancelled');

    const stored = db.prepare('SELECT status FROM tasks WHERE id = ?').get(tomorrowId);
    check('delete is a soft cancel, not a hard delete', stored?.status === 'cancelled');

    const afterDelete = await runTool({ name: 'list_tasks', args: {}, context: contextA });
    check(
      'cancelled task leaves the pending list',
      !afterDelete.result?.tasks?.some((task) => task.id === tomorrowId)
    );

    const foreignDelete = await executeConfirmedTool({
      name: 'delete_task',
      args: { taskId: undatedId },
      context: contextB,
    });
    check('another user cannot delete the task', foreignDelete.status === 'error');

    const runs = db
      .prepare('SELECT COUNT(*) AS count FROM tool_runs WHERE user_id = ?')
      .get(userA).count;
    check('task tool runs are recorded', runs >= 8);
  } finally {
    closeDb();
  }

  console.log(`\n${failures === 0 ? 'All task checks passed.' : `${failures} task check(s) failed.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
