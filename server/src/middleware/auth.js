import jwt from 'jsonwebtoken';
import { db } from '../db.js';
import { config } from '../config.js';
import { unauthorized } from '../utils/errors.js';

export function signToken(user) {
  return jwt.sign({ sub: user.id }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return next(unauthorized());
  }
  let payload;
  try {
    payload = jwt.verify(header.slice(7).trim(), config.jwtSecret);
  } catch {
    return next(unauthorized());
  }
  const userId = Number(payload?.sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    return next(unauthorized());
  }
  const user = db
    .prepare('SELECT id, name, email, created_at FROM users WHERE id = ?')
    .get(userId);
  if (!user) {
    return next(unauthorized());
  }
  req.user = user;
  next();
}
