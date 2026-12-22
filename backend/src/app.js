import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { config } from './config.js';
import { ApiError } from './utils/errors.js';
import authRouter from './routes/auth.js';
import groupsRouter from './routes/groups.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(moduleDir, '../../frontend/dist');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());

  // Strict allowlist — origins not in CORS_ORIGINS never get headers through.
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.corsOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Not allowed by CORS'));
      },
    })
  );

  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', env: config.env, time: new Date().toISOString() });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/groups', groupsRouter);

  // Unknown API paths answer JSON (never an HTML 404 page).
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Serve the built client in production. Express 5 has no bare '*' routes —
  // a terminal app.use fallback that skips /api/* does the SPA rewrite.
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // Anything unhandled past this point (e.g. POST /unknown, or GET /unknown
  // without a built frontend) answers JSON — never an HTML error page.
  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Centralized error handler: no stack traces, no raw SQLite errors.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body too large' });
    }
    if (!config.isTest) {
      console.error(err);
    }
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
