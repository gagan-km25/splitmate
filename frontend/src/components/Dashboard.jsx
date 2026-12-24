import { useCallback, useEffect, useState } from 'react';
import {
  Plus,
  TrendingUp,
  TrendingDown,
  ShieldCheck,
  Users,
  LogOut,
  ChevronRight,
  Search,
  X,
  Bell,
  ArrowRight,
} from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { formatPaiseINR, paiseToRupeeString } from '../utils/money.js';
import { Avatar, ErrorBanner, Modal, Spinner, EmptyState, ThemeToggle, todayLocal } from './ui.jsx';
import ChangePasswordButton from './ChangePasswordButton.jsx';
import { SettleModal } from './BalancesTab.jsx';

// Pure integer/ISO math — no floats, no locale-dependent parsing.
function relativeTime(iso) {
  if (!iso) return '';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return String(iso).slice(0, 10);
  const diffMinutes = Math.floor((Date.now() - then) / 60000);
  if (diffMinutes < 1) return 'Just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const hours = Math.floor(diffMinutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return String(iso).slice(0, 10);
}

function formatDateIST() {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());
}

export default function Dashboard() {
  const { user, logout } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [showCreate, setShowCreate] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [settle, setSettle] = useState(null); // { item, members }

  const load = useCallback(async () => {
    try {
      const d = await api('/groups/dashboard');
      setData(d);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && setBellOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const totals = data?.totals ?? { owed_to_me_paise: 0, i_owe_paise: 0, group_count: 0, unique_member_count: 0, total_expense_count: 0 };
  const groups = data?.groups ?? [];
  const suggested = data?.suggested_settlements ?? [];
  const activity = data?.recent_activity ?? [];
  const pendingForMe = suggested.filter((s) => s.to_user_id === user.id).length;
  const owingGroups = groups.filter((g) => g.my_balance_paise < 0).length;

  const query = q.trim().toLowerCase();
  const visibleGroups = groups.filter((g) => {
    if (filter === 'owed' && g.my_balance_paise <= 0) return false;
    if (filter === 'owe' && g.my_balance_paise >= 0) return false;
    if (filter === 'settled' && g.my_balance_paise !== 0) return false;
    if (query && !`${g.name} ${g.description ?? ''}`.toLowerCase().includes(query)) return false;
    return true;
  });
  const visibleSettlements = suggested.filter(
    (s) => !query || `${s.group_name} ${s.from_name} ${s.to_name}`.toLowerCase().includes(query)
  );
  const visibleActivity = activity.filter(
    (a) => !query || `${a.title} ${a.group_name} ${a.actor_name}`.toLowerCase().includes(query)
  );

  async function openSettle(item) {
    setBellOpen(false);
    try {
      const g = await api(`/groups/${item.group_id}`);
      setSettle({ item, members: g.members });
    } catch (err) {
      setError(err.message);
    }
  }

  const owedPill = pendingForMe > 0 ? { cls: 'pos', text: `${pendingForMe} pending` } : { cls: 'neutral', text: 'All settled' };
  const oweGroups = owingGroups;

  return (
    <div className="page">
      <header className="topbar">
        <span className="brand-lockup">
          <span className="logo">₹</span>
          <span className="brand-name">SplitMate</span>
        </span>
        <div className="topbar-search">
          <Search size={15} className="muted" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search groups, expenses, settlements…"
            aria-label="Search dashboard"
          />
          {q && (
            <button type="button" className="icon-btn" onClick={() => setQ('')} aria-label="Clear search">
              <X size={14} />
            </button>
          )}
        </div>
        <span className="spacer" />
        <div className="bell-wrap">
          <button
            type="button"
            className="icon-btn bell-btn"
            onClick={() => setBellOpen((o) => !o)}
            aria-label="Pending settlements"
          >
            <Bell size={18} />
            {suggested.length > 0 && <span className="bell-badge">{suggested.length}</span>}
          </button>
          {bellOpen && (
            <>
              <div className="popover-backdrop" onMouseDown={() => setBellOpen(false)} />
              <div className="bell-popover">
                <div className="bell-popover-head">Pending settlements</div>
                {suggested.length === 0 ? (
                  <p className="muted bell-empty">Nothing pending — everyone is settled up.</p>
                ) : (
                  suggested.map((s, i) => {
                    const iOwe = s.from_user_id === user.id;
                    const other = iOwe ? s.to_name : s.from_name;
                    return (
                      <div key={`${s.group_id}-${s.from_user_id}-${s.to_user_id}-${i}`} className="bell-item">
                        <button type="button" className="bell-item-main" onClick={() => openSettle(s)}>
                          <Avatar name={other} size={24} />
                          <span>
                            {iOwe ? (
                              <>
                                You owe <strong>{s.to_name}</strong>
                              </>
                            ) : (
                              <>
                                <strong>{s.from_name}</strong> owes you
                              </>
                            )}{' '}
                            · {formatPaiseINR(s.amount_paise)}
                            <span className="muted side-sub">{s.group_name}</span>
                          </span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
        <ChangePasswordButton />
        <ThemeToggle />
        <span className="user-pill">
          <Avatar name={user.name} size={24} />
          <span className="muted user-name">{user.name}</span>
        </span>
        <button type="button" className="icon-btn" onClick={logout} aria-label="Log out" title="Log out">
          <LogOut size={18} />
        </button>
      </header>

      <main className="container">
        <div className="page-head">
          <div>
            <p className="welcome-eyebrow">
              Welcome back, {user.name} · {formatDateIST()}
            </p>
            <h1>
              Your groups <span className="count-pill">{totals.group_count} groups</span>
            </h1>
          </div>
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
            <span className="kpi-value">{formatPaiseINR(totals.owed_to_me_paise)}</span>
            <span className="kpi-sub">
              {totals.owed_to_me_paise === 0
                ? 'No pending credits'
                : owingGroups === 0
                  ? 'From your groups'
                  : `From ${groups.filter((g) => g.my_balance_paise > 0).length} group${groups.filter((g) => g.my_balance_paise > 0).length === 1 ? '' : 's'}`}
            </span>
            <span className={`status-pill ${owedPill.cls} kpi-pill`}>{owedPill.text}</span>
          </div>
          <div className={`kpi ${totals.i_owe_paise > 0 ? 'kpi-negative' : 'kpi-positive'}`}>
            <div className="kpi-head">
              <span className={`kpi-icon ${totals.i_owe_paise > 0 ? 'kpi-icon-danger' : 'kpi-icon-ok'}`}>
                {totals.i_owe_paise > 0 ? <TrendingDown size={16} /> : <ShieldCheck size={16} />}
              </span>
              <span className="kpi-label">You owe</span>
            </div>
            <span className="kpi-value">{formatPaiseINR(totals.i_owe_paise)}</span>
            <span className="kpi-sub">
              {totals.i_owe_paise === 0 ? 'No outstanding debts' : `Across ${oweGroups} group${oweGroups === 1 ? '' : 's'}`}
            </span>
            <span className={`status-pill ${totals.i_owe_paise > 0 ? 'neg' : 'pos'} kpi-pill`}>
              {totals.i_owe_paise > 0 ? 'Action needed' : 'All settled'}
            </span>
          </div>
          <div className="kpi kpi-primary">
            <div className="kpi-head">
              <span className="kpi-icon"><Users size={16} /></span>
              <span className="kpi-label">Groups</span>
            </div>
            <span className="kpi-value">{totals.group_count}</span>
            <span className="kpi-sub">Active groups</span>
            <span className="kpi-sub">
              {totals.unique_member_count} members total · {totals.total_expense_count} expenses
            </span>
          </div>
        </div>

        <ErrorBanner message={error} />
        {!data && !error && <Spinner />}

        {data && (
          <div className="dash-grid">
            <section className="dash-main">
              <div className="tabs" role="tablist" aria-label="Filter groups">
                {[
                  ['all', 'All groups'],
                  ['owed', 'You are owed'],
                  ['owe', 'You owe'],
                  ['settled', 'Settled'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={filter === key}
                    className={`tab ${filter === key ? 'active' : ''}`}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {visibleGroups.length === 0 ? (
                <>
                  <EmptyState title="No groups match" hint="Try a different filter or clear the search." />
                  {(q || filter !== 'all') && (
                    <p className="center-text">
                      <button type="button" className="btn" onClick={() => { setQ(''); setFilter('all'); }}>
                        Clear search &amp; filters
                      </button>
                    </p>
                  )}
                </>
              ) : (
                <div className="card-grid">
                  {visibleGroups.map((g) => {
                    const pill =
                      g.my_balance_paise === 0
                        ? { cls: 'neutral', text: '✓ Settled up' }
                        : g.my_balance_paise > 0
                          ? { cls: 'pos', text: `You are owed ${formatPaiseINR(g.my_balance_paise)}` }
                          : { cls: 'neg', text: `You owe ${formatPaiseINR(-g.my_balance_paise)}` };
                    const pct =
                      g.total_spend_paise > 0
                        ? Math.max(0, Math.min(100, Math.round(((g.total_spend_paise - g.open_debt_paise) * 100) / g.total_spend_paise)))
                        : 100;
                    return (
                      <a key={g.id} className="group-card" href={`#/group/${g.id}`}>
                        <div className="group-card-head">
                          <span className="payer-cell">
                            <Avatar name={g.name} size={34} />
                            <h3>{g.name}</h3>
                          </span>
                          <RoleBadge role={g.my_role} />
                        </div>
                        {g.description && <p className="muted clamp">{g.description}</p>}
                        <div className="avatar-stack-row">
                          <span className="avatar-stack">
                            {g.members_preview.map((m) => (
                              <Avatar key={m.id} name={m.name} size={22} />
                            ))}
                          </span>
                          <span className="muted">{g.member_count} members</span>
                          <span className={`status-pill ${pill.cls}`}>{pill.text}</span>
                        </div>
                        <div className="settled-bar-row">
                          <div className="settled-bar">
                            <div className={`settled-bar-fill ${pct < 100 ? 'partial' : ''}`} style={{ width: `${pct}%` }} />
                          </div>
                          <span className="muted">{pct}% settled</span>
                        </div>
                        <div className="group-meta muted">
                          {g.expense_count} expenses · Total {formatPaiseINR(g.total_spend_paise)}
                        </div>
                        <div className="group-card-foot">
                          <span className="muted">Last activity {relativeTime(g.last_activity_at)}</span>
                          <span className="view-group">
                            View group <ChevronRight size={14} />
                          </span>
                        </div>
                      </a>
                    );
                  })}
                  <button type="button" className="group-card create-card" onClick={() => setShowCreate(true)}>
                    <Plus size={22} />
                    <strong>Create new group</strong>
                    <span className="muted">Start sharing expenses with friends</span>
                  </button>
                </div>
              )}
            </section>

            <aside className="dash-side">
              <div className="side-card">
                <h3>Suggested settlements</h3>
                {visibleSettlements.length === 0 ? (
                  <EmptyState title="All settled up" hint="No pending transfers right now." />
                ) : (
                  visibleSettlements.map((s, i) => {
                    const iOwe = s.from_user_id === user.id;
                    const other = iOwe ? s.to_name : s.from_name;
                    return (
                      <div key={`${s.group_id}-${s.from_user_id}-${s.to_user_id}-${i}`} className="side-row">
                        <Avatar name={other} size={26} />
                        <span className="side-row-main">
                          <span>
                            {iOwe ? (
                              <>
                                You owe <strong>{s.to_name}</strong>
                              </>
                            ) : (
                              <>
                                <strong>{s.from_name}</strong> owes you
                              </>
                            )}{' '}
                            · {formatPaiseINR(s.amount_paise)}
                          </span>
                          <span className="muted side-sub">{s.group_name}</span>
                        </span>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => openSettle(s)}>
                          Settle
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="side-card">
                <h3>Recent activity</h3>
                {visibleActivity.length === 0 ? (
                  <EmptyState title="No activity yet" hint="Expenses and settlements will appear here." />
                ) : (
                  visibleActivity.map((a) => (
                    <a key={`${a.type}-${a.id}`} className="side-row activity-row" href={`#/group/${a.group_id}`}>
                      <Avatar name={a.actor_name} size={26} />
                      <span className="side-row-main">
                        <span className="clamp">{a.title}</span>
                        <span className="muted side-sub">
                          {a.group_name} ·{' '}
                          {a.type === 'expense' ? `Paid by ${a.actor_name}` : `${a.actor_name} → ${a.counterparty_name}`}
                        </span>
                      </span>
                      <span className="side-amount">{formatPaiseINR(a.amount_paise)}</span>
                      <span className="muted side-time">{relativeTime(a.timestamp)}</span>
                    </a>
                  ))
                )}
              </div>
            </aside>
          </div>
        )}
      </main>

      {settle && (
        <SettleModal
          groupId={settle.item.group_id}
          members={settle.members}
          prefill={{
            from_user_id: settle.item.from_user_id,
            to_user_id: settle.item.to_user_id,
            amount_str: paiseToRupeeString(settle.item.amount_paise),
          }}
          onClose={() => setSettle(null)}
          onSaved={() => {
            setSettle(null);
            load();
          }}
        />
      )}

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
