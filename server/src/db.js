import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { config } from './config.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const dbFile = path.resolve(config.dbPath);
if (dbFile !== ':memory:') {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
}

export const db = dbFile === ':memory:' ? new Database(':memory:') : new Database(dbFile);

db.pragma('foreign_keys = ON');
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

db.exec(fs.readFileSync(path.join(moduleDir, 'schema.sql'), 'utf8'));

export function closeDb() {
  db.close();
}
