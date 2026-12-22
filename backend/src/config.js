import 'dotenv/config';

const nodeEnv = process.env.NODE_ENV || 'development';
const isTest = nodeEnv === 'test';

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new Error(`${name} must be an integer (got "${raw}")`);
  }
  return value;
}

let jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret && isTest) {
  jwtSecret = 'test-only-secret-not-valid-for-production-000000000000';
}
if (!jwtSecret) {
  throw new Error(
    'JWT_SECRET is required. Copy .env.example to .env and set a long random secret (32+ characters).'
  );
}
if (!isTest && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long.');
}

const passwordResetTtlMinutes = intEnv('PASSWORD_RESET_TTL_MINUTES', 30);
if (passwordResetTtlMinutes <= 0) {
  throw new Error('PASSWORD_RESET_TTL_MINUTES must be a positive integer');
}

export const config = {
  env: nodeEnv,
  isTest,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  port: intEnv('PORT', 3001),
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH || './data/splitmate.db',
  corsOrigins: (process.env.CORS_ORIGINS ||
    'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  bcryptRounds: intEnv('BCRYPT_ROUNDS', 12),
  appTimezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  // Public origin the frontend is served from — reset links point here.
  // Defaults to the Vite dev server; set it to your real domain in production.
  appUrl: process.env.APP_URL || 'http://localhost:5173',
  passwordResetTtlMinutes,
  // SMTP is entirely optional: without it, dev logs reset links to the
  // terminal, tests capture them in memory, and production warns.
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: intEnv('SMTP_PORT', 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || 'SplitMate <no-reply@splitmate.local>',
  },
};
