import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import { ErrorBanner, ThemeToggle } from './ui.jsx';
import { ForgotPasswordForm } from './PasswordReset.jsx';

export default function Login() {
  const { login } = useAuth();
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      await login(email.trim(), password);
      window.location.hash = '#/dashboard';
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (forgot) {
    return <ForgotPasswordForm onBack={() => setForgot(false)} />;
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
        <h1>Sign in to SplitMate</h1>
        <p className="muted">Track shared expenses down to the last paise.</p>
        <form onSubmit={onSubmit} noValidate>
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
          <label>
            Password
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </label>
          <p className="muted">
            <button type="button" className="link-btn" onClick={() => setForgot(true)}>
              Forgot password?
            </button>
          </p>
          <ErrorBanner message={error} />
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <p className="muted center-text">
          New here? <a href="#/register">Create an account</a>
        </p>
        <div className="demo-box">
          <strong>Demo login</strong>
          <code>aarav@demo.in</code> · <code>Demo@1234!</code>
          <span className="demo-caption">(run <code>npm run seed</code>)</span>
        </div>
      </div>
    </div>
  );
}
