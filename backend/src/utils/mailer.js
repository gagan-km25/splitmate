import nodemailer from 'nodemailer';
import { config } from '../config.js';

// Test-only capture hook: when set, every outgoing email is pushed here
// (in memory) instead of touching SMTP — keeps `npm test` network-free.
let testOutbox = null;
export function setTestOutbox(capture) {
  testOutbox = capture;
}

function smtpConfigured() {
  return Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
}

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
  }
  return transporter;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

export function sendPasswordResetEmail({ to, name, resetUrl, expiresMinutes }) {
  const subject = 'Reset your SplitMate password';
  const safeName = escapeHtml(name);
  const text = [
    `Hi ${name},`,
    '',
    'We received a request to reset your SplitMate password.',
    `This link is valid for ${expiresMinutes} minutes:`,
    '',
    resetUrl,
    '',
    "If you didn't request this, you can ignore this email — your password is unchanged.",
    '',
    '— SplitMate',
  ].join('\n');
  const html = [
    `<p>Hi ${safeName},</p>`,
    '<p>We received a request to reset your SplitMate password.</p>',
    `<p>This link is valid for <strong>${expiresMinutes} minutes</strong>:</p>`,
    `<p><a href="${resetUrl}">${resetUrl}</a></p>`,
    "<p>If you didn't request this, you can ignore this email — your password is unchanged.</p>",
    '<p>— SplitMate</p>',
  ].join('');

  if (testOutbox) {
    testOutbox({ to, subject, text, html, resetUrl, expiresMinutes });
    return Promise.resolve();
  }
  if (smtpConfigured()) {
    return getTransporter().sendMail({ from: config.smtp.from, to, subject, text, html });
  }
  if (config.isTest) {
    // Tests without the hook: stay silent, never touch the network.
    return Promise.resolve();
  }
  if (config.env === 'production') {
    console.warn('SMTP is not configured — password reset email was NOT sent.');
    return Promise.resolve();
  }
  console.log(`[dev] Password reset link for ${to} (valid ${expiresMinutes} min): ${resetUrl}`);
  return Promise.resolve();
}
