import { badRequest } from './errors.js';
import { config } from '../config.js';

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

// One password rule shared by signup and change-password: a string of
// 8..200 characters. Messages stay in the standard { error } shape.
export function requirePassword(value, name = 'password') {
  if (typeof value !== 'string' || value.length < 8) {
    throw badRequest(`${name} must be at least 8 characters`);
  }
  if (value.length > 200) {
    throw badRequest(`${name} must be at most 200 characters`);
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

// Date.parse alone is not enough: Node accepts "2026-02-30" by rolling it over
// to March 1. Round-trip the UTC components to reject impossible dates.
function isRealCalendarDate(v) {
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Today's calendar date in the app timezone as YYYY-MM-DD (integer-safe string
// comparison — no Date arithmetic, no floats).
export function todayInAppTimezone() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: config.appTimezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function requireDate(value, name, { notFuture = false } = {}) {
  const v = requireString(value, name, { min: 10, max: 10 });
  if (!DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw badRequest(`${name} must be a date in YYYY-MM-DD format`);
  }
  if (!isRealCalendarDate(v)) {
    throw badRequest(`${name} must be a real calendar date (${v} does not exist)`);
  }
  if (notFuture && v > todayInAppTimezone()) {
    throw badRequest(`${name} must not be in the future`);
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
