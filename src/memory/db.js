import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { config } from '../config/index.js';

let db;

function resolveDbPath() {
  return isAbsolute(config.db.path) ? config.db.path : resolve(process.cwd(), config.db.path);
}

/** Returns the shared SQLite connection, opening it on first use. */
export function getDb() {
  if (db) return db;

  const dbPath = resolveDbPath();
  mkdirSync(dirname(dbPath), { recursive: true });

  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  return db;
}

/** Lightweight connectivity check used by the health endpoint. */
export function pingDb() {
  try {
    getDb().prepare('SELECT 1 AS ok').get();
    return true;
  } catch {
    return false;
  }
}

export function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}
