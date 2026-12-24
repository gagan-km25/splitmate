import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Receipt, Scale, BarChart3, Users } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Spinner, ErrorBanner, RoleBadge, ThemeToggle } from './ui.jsx';
import ChangePasswordButton from './ChangePasswordButton.jsx';
import ExpensesTab from './ExpensesTab.jsx';
import BalancesTab from './BalancesTab.jsx';
import AnalyticsTab from './AnalyticsTab.jsx';
import MembersTab from './MembersTab.jsx';

const TABS = [
  { key: 'expenses', label: 'Expenses', icon: Receipt },
  { key: 'balances', label: 'Balances & Settle Up', icon: Scale },
  { key: 'analytics', label: 'Analytics', icon: BarChart3 },
  { key: 'members', label: 'Members', icon: Users },
];

export default function GroupDetail({ groupId }) {
  const { user } = useAuth();
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('expenses');

  const load = useCallback(async () => {
    try {
      const data = await api(`/groups/${groupId}`);
      setDetail(data);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [groupId]);

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  const members = detail?.members ?? [];
  const isAdmin = detail?.group.my_role === 'owner' || detail?.group.my_role === 'admin';

  return (
    <div className="page">
      <header className="topbar">
        <a className="icon-btn" href="#/dashboard" aria-label="Back to dashboard">
          <ArrowLeft size={18} />
        </a>
        <span className="app-name">SplitMate</span>
        <span className="spacer" />
        <span className="muted user-name">{user.name}</span>
        <ChangePasswordButton />
        <ThemeToggle />
      </header>

      <main className="container">
        {!detail && !error && <Spinner />}
        <ErrorBanner message={error} />
        {detail && (
          <>
            <div className="page-head">
              <div>
                <h1>{detail.group.name}</h1>
                {detail.group.description && <p className="muted">{detail.group.description}</p>}
              </div>
              <RoleBadge role={detail.group.my_role} />
            </div>

            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  className={`tab ${tab === t.key ? 'active' : ''}`}
                  onClick={() => setTab(t.key)}
                >
                  <t.icon size={15} /> {t.label}
                </button>
              ))}
            </div>

            {tab === 'expenses' && (
              <ExpensesTab groupId={groupId} members={members} myRole={detail.group.my_role} me={user} onChanged={load} />
            )}
            {tab === 'balances' && (
              <BalancesTab groupId={groupId} members={members} me={user} isAdmin={isAdmin} onChanged={load} />
            )}
            {tab === 'analytics' && <AnalyticsTab groupId={groupId} />}
            {tab === 'members' && (
              <MembersTab groupId={groupId} members={members} me={user} myRole={detail.group.my_role} onChanged={load} />
            )}
          </>
        )}
      </main>
    </div>
  );
}
