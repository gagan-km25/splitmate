import { useCallback, useEffect, useState } from 'react';
import { Plus, TrendingUp, TrendingDown, Users, LogOut, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { formatPaiseINR } from '../utils/money.js';
import { Avatar, ErrorBanner, Modal, Spinner, EmptyState, ThemeToggle, RoleBadge } from './ui.jsx';
import ChangePasswordButton from './ChangePasswordButton.jsx';

export default function Dashboard() {
  const { user, logout } = useAuth();
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api('/groups');
      setGroups(data.groups);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const owedToMe = (groups ?? []).reduce((s, g) => (g.my_balance_paise > 0 ? s + g.my_balance_paise : s), 0);
  const iOwe = (groups ?? []).reduce((s, g) => (g.my_balance_paise < 0 ? s - g.my_balance_paise : s), 0);

  return (
    <div className="page">
      <header className="topbar">
        <span className="logo">₹</span>
        <span className="app-name">SplitMate</span>
        <span className="spacer" />
        <span className="muted user-name">{user.name}</span>
        <ChangePasswordButton />
        <ThemeToggle />
        <button type="button" className="icon-btn" onClick={logout} aria-label="Log out" title="Log out">
          <LogOut size={18} />
        </button>
      </header>

      <main className="container">
        <div className="page-head">
          <h1>Your groups</h1>
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            <Plus size={16} /> New group
          </button>
        </div>

        <div className="kpi-row">
          <div className="kpi kpi-positive">
            <div className="kpi-head">
              <span className="kpi-icon kpi-icon-ok"><TrendingUp size={16} /></span>
              <span className="kpi-label">You are owed</span>
            </div>
            <span className="kpi-value">{formatPaiseINR(owedToMe)}</span>
          </div>
          <div className="kpi kpi-negative">
            <div className="kpi-head">
              <span className="kpi-icon kpi-icon-danger"><TrendingDown size={16} /></span>
              <span className="kpi-label">You owe</span>
            </div>
            <span className="kpi-value">{formatPaiseINR(iOwe)}</span>
          </div>
          <div className="kpi">
            <div className="kpi-head">
              <span className="kpi-icon"><Users size={16} /></span>
              <span className="kpi-label">Groups</span>
            </div>
            <span className="kpi-value">{groups ? groups.length : '…'}</span>
          </div>
        </div>

        <ErrorBanner message={error} />
        {!groups && !error && <Spinner />}
        {groups && groups.length === 0 && (
          <EmptyState title="No groups yet" hint='Create one with the "New group" button — trips, flats, anything.' />
        )}

        <div className="card-grid">
          {(groups ?? []).map((g) => (
            <a key={g.id} className="group-card" href={`#/group/${g.id}`}>
              <div className="group-card-head">
                <span className="payer-cell">
                  <Avatar name={g.name} size={34} />
                  <h3>{g.name}</h3>
                </span>
                <RoleBadge role={g.my_role} />
              </div>
              {g.description && <p className="muted clamp">{g.description}</p>}
              <div className="group-card-foot">
                <span className="chip">
                  <Users size={13} /> {g.member_count}
                </span>
                <span
                  className={`status-pill ${
                    g.my_balance_paise > 0 ? 'pos' : g.my_balance_paise < 0 ? 'neg' : 'neutral'
                  }`}
                >
                  {g.my_balance_paise === 0
                    ? 'Settled up'
                    : g.my_balance_paise > 0
                      ? `owed ${formatPaiseINR(g.my_balance_paise)}`
                      : `owe ${formatPaiseINR(-g.my_balance_paise)}`}
                </span>
                <ChevronRight size={16} className="muted" />
              </div>
            </a>
          ))}
        </div>
      </main>

      {showCreate && (
        <CreateGroupModal
          onClose={() => setShowCreate(false)}
          onCreated={(group) => {
            setShowCreate(false);
            window.location.hash = `#/group/${group.id}`;
          }}
        />
      )}
    </div>
  );
}

function CreateGroupModal({ onClose, onCreated }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (!name.trim()) return setError('Give the group a name.');
    setBusy(true);
    try {
      const data = await api('/groups', { method: 'POST', body: { name: name.trim(), description: description.trim() || undefined } });
      onCreated(data.group);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Create a group" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Goa Trip Dec 2026" autoFocus />
        </label>
        <label>
          Description (optional)
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What's this for?" />
        </label>
        <ErrorBanner message={error} />
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create group'}
        </button>
      </form>
    </Modal>
  );
}
