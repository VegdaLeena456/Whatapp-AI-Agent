import 'dotenv/config';
import { closeDb } from '../src/memory/db.js';
import { processDueReminders } from '../src/reminders/scheduler.js';

async function main() {
  const result = await processDueReminders();
  console.log('Reminder run result:', result);
}

main()
  .catch((error) => {
    console.error('Reminder run failed:', error);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
