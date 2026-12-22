import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { badRequest, conflict, unauthorized } from '../utils/errors.js';
import { requireBody, requireString, requireEmail, requirePassword } from '../utils/validate.js';
import { sendPasswordResetEmail } from '../utils/mailer.js';

const router = Router();

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Lightweight in-memory cooldown for forgot-password: one request per IP+email
// per minute. Best-effort abuse blunting (in-process, per instance); bypassed
// in tests so suites never flake.
const FORGOT_COOLDOWN_MS = 60_000;
const forgotCooldowns = new Map();
function forgotAllowed(key) {
  if (config.isTest) return true;
  const now = Date.now();
  const last = forgotCooldowns.get(key) || 0;
  if (now - last < FORGOT_COOLDOWN_MS) return false;
  forgotCooldowns.set(key, now);
  return true;
}

function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, created_at: row.created_at };
}

router.post('/register', (req, res) => {
  const body = requireBody(req);
  const name = requireString(body.name, 'name', { min: 1, max: 80 });
  const email = requireEmail(body.email);
  const password = requirePassword(body.password);

  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    throw conflict('Email already registered');
  }
  const hash = bcrypt.hashSync(password, config.bcryptRounds);
  let info;
  try {
    info = db
      .prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
      .run(email, name, hash);
  } catch (err) {
    if (String(err?.message).includes('UNIQUE constraint failed: users.email')) {
      throw conflict('Email already registered');
    }
    throw err;
  }
  const user = db
    .prepare('SELECT id, name, email, created_at FROM users WHERE id = ?')
    .get(info.lastInsertRowid);
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

router.post('/login', (req, res) => {
  const body = requireBody(req);
  const email = requireEmail(body.email);
  if (typeof body.password !== 'string' || body.password.length === 0) {
    throw badRequest('password is required');
  }
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const ok = row ? bcrypt.compareSync(body.password, row.password_hash) : false;
  if (!ok) {
    // Same message and status for unknown email and wrong password: no enumeration.
    throw unauthorized('Invalid email or password');
  }
  res.json({ token: signToken(row), user: publicUser(row) });
});

// Verifies the token AND that the user still exists in the database.
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Identity comes only from the JWT (req.user.id); any user_id/email in the
// body is ignored. Stateless JWTs cannot be revoked, so existing tokens stay
// valid until expiry — this rotates the stored hash only.
router.post('/change-password', requireAuth, (req, res) => {
  const body = requireBody(req);
  const currentPassword = body.current_password;
  if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
    throw badRequest('current_password is required');
  }
  const newPassword = requirePassword(body.new_password, 'new_password');

  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!row) {
    throw unauthorized();
  }
  if (!bcrypt.compareSync(currentPassword, row.password_hash)) {
    throw unauthorized('Current password is incorrect.');
  }
  if (newPassword === currentPassword) {
    throw badRequest('New password must be different from your current password.');
  }
  const hash = bcrypt.hashSync(newPassword, config.bcryptRounds);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user.id);
  res.json({ message: 'Password updated successfully.' });
});

// Identical response for known and unknown emails — no account enumeration.
// The raw token exists only in the email/link; the DB stores its SHA-256 hash.
router.post('/forgot-password', (req, res) => {
  const body = requireBody(req);
  const email = requireEmail(body.email);

  if (forgotAllowed(`${req.ip}:${email}`)) {
    const user = db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email);
    if (user) {
      const rawToken = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + config.passwordResetTtlMinutes * 60_000).toISOString();
      db.transaction(() => {
        // Any earlier unused link becomes unusable the moment a new one is issued.
        db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
          .run(new Date().toISOString(), user.id);
        db.prepare('INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)')
          .run(user.id, sha256(rawToken), expiresAt);
      })();
      const resetUrl = `${config.appUrl}/reset-password?token=${rawToken}`;
      sendPasswordResetEmail({ to: user.email, name: user.name, resetUrl, expiresMinutes: config.passwordResetTtlMinutes })
        .catch((err) => console.error(`Password reset email failed to send: ${err.message}`));
    }
  }
  res.json({ message: 'If an account exists for that email, a password reset link has been sent.' });
});

router.post('/reset-password', (req, res) => {
  const body = requireBody(req);
  if (typeof body.token !== 'string' || body.token.trim().length === 0) {
    throw badRequest('token is required');
  }
  const newPassword = requirePassword(body.new_password, 'new_password');
  const tokenHash = sha256(body.token.trim());
  const now = new Date().toISOString();

  db.transaction(() => {
    // Atomic single-use claim: unknown, expired, and already-used links all
    // claim zero rows and receive the identical error.
    const claim = db
      .prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?')
      .run(now, tokenHash, now);
    if (claim.changes !== 1) {
      throw badRequest('This reset link is invalid or has expired.');
    }
    const { user_id } = db.prepare('SELECT user_id FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash);
    const hash = bcrypt.hashSync(newPassword, config.bcryptRounds);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user_id);
    // Rotating the password burns every other outstanding link for the user.
    db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL')
      .run(now, user_id);
  })();

  res.json({ message: 'Password has been reset. You can now sign in.' });
});

export default router;
