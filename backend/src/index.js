import { config } from './config.js';
import { createApp } from './app.js';
import { db } from './db.js';

const app = createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(`SplitMate API listening on http://${config.host}:${config.port} (${config.env})`);
});

server.on('error', (err) => {
  console.error(`Server failed to start: ${err.message}`);
  process.exit(1);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received — closing server and database...`);
  server.close(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(0);
  });
  // Hard stop if connections refuse to drain.
  setTimeout(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
