import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Trash2, Receipt, Scale, BarChart3, Users } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { formatPaiseINR } from '../utils/money.js';
import { Spinner, ErrorBanner, Modal, RoleBadge, ThemeToggle } from './ui.jsx';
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
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api(`/groups/${groupId}`);
      setDetail(data);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [groupId]);

  async function confirmDeleteGroup() {
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await api(`/groups/${groupId}`, { method: 'DELETE' });
      setDeleting(false);
      window.location.hash = '#/dashboard';
    } catch (err) {
      setDeleteError(err.message);
      setDeleteBusy(false);
    }
  }

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  const members = detail?.members ?? [];
  const isAdmin = detail?.group.my_role === 'owner' || detail?.group.my_role === 'admin';
  const hasPendingSettlements = Boolean(detail?.group.has_pending_settlements);
  const openDebtPaise = detail?.group.open_debt_paise ?? 0;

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
              <div className="page-head-actions">
                <RoleBadge role={detail.group.my_role} />
                {isAdmin && (
                  <button
                    type="button"
                    className="btn btn-danger-outline"
                    disabled={hasPendingSettlements}
                    aria-disabled={hasPendingSettlements}
                    title={
                      hasPendingSettlements
                        ? 'Settlements are pending — settle all balances to zero before deleting this group'
                        : 'Delete group'
                    }
                    aria-label="Delete group"
                    onClick={() => {
                      if (hasPendingSettlements) return;
                      setDeleteError('');
                      setDeleting(true);
                    }}
                  >
                    <Trash2 size={15} /> Delete group
                  </button>
                )}
              </div>
            </div>

            {isAdmin && hasPendingSettlements && (
              <div className="pending-settlement-note" role="status">
                <AlertCircle size={15} />
                <span>
                  <strong>Settlements are pending.</strong> Settle all balances (
                  {formatPaiseINR(openDebtPaise)} unsettled) before deleting this group.
                </span>
                <button type="button" className="link-btn" onClick={() => setTab('balances')}>
                  Go to Balances &amp; Settle Up
                </button>
              </div>
            )}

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

        {deleting && detail && (
          <Modal title="Delete group?" onClose={() => setDeleting(false)}>
            <p>
              Deleting <strong>{detail.group.name}</strong> permanently removes all of its expenses, splits,
              settlements, and member records. This cannot be undone.
            </p>
            {deleteError && <ErrorBanner message={deleteError} />}
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setDeleting(false)} disabled={deleteBusy}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger" onClick={confirmDeleteGroup} disabled={deleteBusy}>
                {deleteBusy ? 'Deleting…' : 'Delete group'}
              </button>
            </div>
          </Modal>
        )}
      </main>
    </div>
  );
}
