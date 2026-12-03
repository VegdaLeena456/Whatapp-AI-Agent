import { closeDb, getDb } from '../src/memory/db.js';
import { runMigrations } from '../src/memory/migrate.js';

function main() {
  const db = getDb();
  const result = runMigrations({ db, log: true });

  if (result.applied.length === 0) {
    console.log('No new migrations to apply.');
  }

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);

  console.log(`\nDatabase ready with ${tables.length} tables:`);
  console.log(`  ${tables.join(', ')}`);
}

try {
  main();
  console.log('\nMigrations applied successfully.');
} catch (error) {
  console.error('\nMigration failed:', error.message);
  process.exitCode = 1;
} finally {
  closeDb();
}
