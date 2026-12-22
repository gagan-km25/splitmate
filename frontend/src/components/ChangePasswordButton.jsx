import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api } from '../api.js';
import { Modal, ErrorBanner } from './ui.jsx';

// Trigger + modal in one piece so any authenticated top bar can drop it in
// next to the logout button.
export default function ChangePasswordButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        onClick={() => setOpen(true)}
        aria-label="Change password"
        title="Change password"
      >
        <KeyRound size={18} />
      </button>
      {open && <ChangePasswordModal onClose={() => setOpen(false)} />}
    </>
  );
}

function ChangePasswordModal({ onClose }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  function validate() {
    if (!current) return 'Enter your current password.';
    if (!next) return 'Enter a new password.';
    if (next.length < 8) return 'New password must be at least 8 characters.';
    if (next.length > 200) return 'New password must be at most 200 characters.';
    if (next === current) return 'New password must be different from your current password.';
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
      await api('/auth/change-password', {
        method: 'POST',
        body: { current_password: current, new_password: next },
      });
      setCurrent('');
      setNext('');
      setConfirm('');
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const inputType = show ? 'text' : 'password';

  return (
    <Modal title="Change password" onClose={onClose}>
      {done ? (
        <>
          <p className="info-banner" role="status">
            Password updated successfully. Use your new password next time you log in.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <label>
            Current password
            <input
              type={inputType}
              value={current}
              autoComplete="current-password"
              onChange={(e) => setCurrent(e.target.value)}
              autoFocus
            />
          </label>
          <label>
            New password
            <input
              type={inputType}
              value={next}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              onChange={(e) => setNext(e.target.value)}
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
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Updating…' : 'Update password'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
