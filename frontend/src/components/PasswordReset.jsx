import { useState } from 'react';
import { api } from '../api.js';
import { ErrorBanner, ThemeToggle } from './ui.jsx';

// Forgot-password form shown inside the sign-in card.
export function ForgotPasswordForm({ onBack }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }
    setBusy(true);
    try {
      const data = await api('/auth/forgot-password', { method: 'POST', body: { email: email.trim() } });
      setSent(data.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-top">
          <span className="brand-lockup">
            <span className="logo">₹</span>
            <span className="brand-name">SplitMate</span>
          </span>
          <ThemeToggle />
        </div>
        <h1>Forgot password</h1>
        {sent ? (
          <>
            <p className="info-banner" role="status">{sent}</p>
            <p className="muted center-text">
              <button type="button" className="link-btn" onClick={onBack}>Back to sign in</button>
            </p>
          </>
        ) : (
          <>
            <p className="muted">We'll email you a link to set a new password.</p>
            <form onSubmit={submit} noValidate>
              <label>
                Email
                <input
                  type="email"
                  value={email}
                  autoComplete="email"
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoFocus
                />
              </label>
              <ErrorBanner message={error} />
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Sending…' : 'Send reset link'}
              </button>
            </form>
            <p className="muted center-text">
              <button type="button" className="link-btn" onClick={onBack}>Back to sign in</button>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

// Standalone view for /reset-password?token=... (works via the SPA fallback in
// production and Vite's fallback in dev).
export function ResetPasswordPage() {
  const token = new URLSearchParams(window.location.search).get('token') ?? '';
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  function validate() {
    if (next.length < 8) return 'New password must be at least 8 characters.';
    if (next.length > 200) return 'New password must be at most 200 characters.';
    if (confirm !== next) return 'Passwords do not match.';
    return '';
  }

  async function submit(e) {
    e.preventDefault();
    const problem = validate();
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, new_password: next } });
      // Scrub the secret token from the URL before anything can leak it.
      window.history.replaceState({}, '', '/reset-password');
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const inputType = show ? 'text' : 'password';

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-top">
          <span className="brand-lockup">
            <span className="logo">₹</span>
            <span className="brand-name">SplitMate</span>
          </span>
          <ThemeToggle />
        </div>
        <h1>Set a new password</h1>
        {!token ? (
          <>
            <ErrorBanner message="This reset link is invalid or has expired." />
            <p className="muted center-text">
              <button type="button" className="link-btn" onClick={() => window.location.assign('/')}>
                Request a new reset link
              </button>
            </p>
          </>
        ) : done ? (
          <>
            <p className="info-banner" role="status">Password has been reset. You can now sign in.</p>
            <button type="button" className="btn btn-primary" onClick={() => window.location.assign('/')}>
              Sign in
            </button>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <label>
              New password
              <input
                type={inputType}
                value={next}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                onChange={(e) => setNext(e.target.value)}
                autoFocus
              />
            </label>
            <label>
              Confirm new password
              <input
                type={inputType}
                value={confirm}
                autoComplete="new-password"
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            <div className="password-toggle">
              <button type="button" className="btn btn-sm" onClick={() => setShow((s) => !s)}>
                {show ? 'Hide passwords' : 'Show passwords'}
              </button>
            </div>
            <ErrorBanner message={error} />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Resetting…' : 'Reset password'}
            </button>
            {error && /invalid or has expired/i.test(error) && (
              <p className="muted center-text">
                <button type="button" className="link-btn" onClick={() => window.location.assign('/')}>
                  Request a new reset link
                </button>
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
