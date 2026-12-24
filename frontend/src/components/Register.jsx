import { useState } from 'react';
import { useAuth } from '../auth.jsx';
import { ErrorBanner, ThemeToggle } from './ui.jsx';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function Register() {
  const { register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    if (!name.trim()) return setError('Name is required.');
    if (!EMAIL_RE.test(email.trim())) return setError('Enter a valid email address.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirm) return setError('Passwords do not match.');
    setBusy(true);
    try {
      await register(name.trim(), email.trim(), password);
      window.location.hash = '#/dashboard';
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
        <h1>Create your account</h1>
        <p className="muted">One account, every group you split with.</p>
        <form onSubmit={onSubmit} noValidate>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Asha Menon" autoFocus />
          </label>
          <label>
            Email
            <input
              type="email"
              value={email}
              autoComplete="email"
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              autoComplete="new-password"
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              value={confirm}
              autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
          <ErrorBanner message={error} />
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create account'}
          </button>
        </form>
        <p className="muted center-text">
          Already have an account? <a href="#/login">Sign in</a>
        </p>
      </div>
    </div>
  );
}
