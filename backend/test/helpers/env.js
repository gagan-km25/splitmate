// MUST be the first import in every test file: it configures the environment
// before config.js/db.js are evaluated. node --test runs each file in its own
// process, so every suite gets a fresh throwaway SQLite DB in the OS temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';
process.env.JWT_SECRET = 'test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxx';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splitmate-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');

export function cleanupTestDb() {
  for (const f of fs.readdirSync(dir)) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      // best effort
    }
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    // best effort
  }
}
