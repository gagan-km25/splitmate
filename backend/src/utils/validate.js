import { badRequest } from './errors.js';

export function requireBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw badRequest('Request body must be a JSON object');
  }
  return req.body;
}

export function requireString(value, name, { min = 1, max = 255 } = {}) {
  if (typeof value !== 'string') {
    throw badRequest(`${name} must be a string`);
  }
  const v = value.trim();
  if (v.length < min) {
    throw badRequest(`${name} must be at least ${min} character${min === 1 ? '' : 's'}`);
  }
  if (v.length > max) {
    throw badRequest(`${name} must be at most ${max} characters`);
  }
  return v;
}

export function optionalString(value, name, { max = 280 } = {}) {
  if (value === undefined || value === null) return null;
  return requireString(value, name, { min: 1, max });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function requireEmail(value, name = 'email') {
  const v = requireString(value, name, { min: 3, max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(v)) {
    throw badRequest(`${name} must be a valid email address`);
  }
  return v;
}

export function requireInt(value, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw badRequest(`${name} must be an integer`);
  }
  if (value < min || value > max) {
    throw badRequest(`${name} must be between ${min} and ${max}`);
  }
  return value;
}

export function requireOneOf(value, name, allowed) {
  if (!allowed.includes(value)) {
    throw badRequest(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function requireDate(value, name) {
  const v = requireString(value, name, { min: 10, max: 10 });
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw badRequest(`${name} must be a date in YYYY-MM-DD format`);
  }
  return v;
}

export function requireQueryInt(req, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = req.query[name];
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw badRequest(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function escapeLike(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
