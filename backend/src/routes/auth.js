import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth, signToken } from '../middleware/auth.js';
import { badRequest, conflict, unauthorized } from '../utils/errors.js';
import { requireBody, requireString, requireEmail, requirePassword } from '../utils/validate.js';

const router = Router();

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

export default router;
