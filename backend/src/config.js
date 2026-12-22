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
};
