import { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../api.js';
import {
  formatPaiseINR,
  parseRupeesToPaise,
  parsePercentToBasisPoints,
  paiseToRupeeString,
  splitEqualPaise,
  splitPercentPaise,
  MoneyError,
} from '../utils/money.js';
import { Modal, Spinner, EmptyState, ErrorBanner, DateInput, Avatar, CategoryChip, todayLocal } from './ui.jsx';

export const CATEGORIES = [
  'Food',
  'Groceries',
  'Rent',
  'Utilities',
  'Transport',
  'Travel',
  'Stay',
  'Shopping',
  'Entertainment',
  'Health',
  'Celebration',
  'Other',
];

// Client-side twin of backend requireDate + notFuture: strict YYYY-MM-DD
// grammar, real-calendar UTC round-trip, and a today (APP_TIMEZONE) cap.
function validateExpenseDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'Date must be in YYYY-MM-DD format.';
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return 'Date must be a real calendar date.';
  }
  if (v > todayLocal()) return 'Date must not be in the future.';
  return '';
}

export default function ExpensesTab({ groupId, members, myRole, me, onChanged }) {
  const [expenses, setExpenses] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ total: 0, total_pages: 1, limit: 20 });
  const [editing, setEditing] = useState(null); // expense detail object or 'new'
  const [deleting, setDeleting] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (debouncedQ) params.set('q', debouncedQ);
      if (category) params.set('category', category);
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      params.set('page', String(page));
      params.set('limit', '20');
      const data = await api(`/groups/${groupId}/expenses?${params.toString()}`);
      setExpenses(data.expenses);
      setMeta({ total: data.total, total_pages: data.total_pages, limit: data.limit });
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [groupId, debouncedQ, category, from, to, page]);

  useEffect(() => {
    load();
  }, [load]);

  async function openEdit(expenseId) {
    try {
      const data = await api(`/groups/${groupId}/expenses/${expenseId}`);
      setEditing(data.expense);
    } catch (err) {
      setError(err.message);
    }
  }

  async function confirmDelete() {
    try {
      await api(`/groups/${groupId}/expenses/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      load();
      onChanged();
    } catch (err) {
      setError(err.message);
      setDeleting(null);
    }
  }

  const canModify = (e) => e.paid_by === me.id || myRole === 'owner' || myRole === 'admin';

  const hasFilters = q !== '' || category !== '' || from !== '' || to !== '';

  function clearFilters() {
    setQ('');
    setCategory('');
    setFrom('');
    setTo('');
    setPage(1);
  }

  return (
    <section>
      <div className="toolbar">
        <div className="search-box">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search descriptions…"
            aria-label="Search expenses"
          />
        </div>
        <select value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} aria-label="Filter by category">
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <DateInput value={from} onChange={(v) => { setFrom(v); setPage(1); }} max={todayLocal()} ariaLabel="From date" title="From date" />
        <DateInput value={to} onChange={(v) => { setTo(v); setPage(1); }} max={todayLocal()} ariaLabel="To date" title="To date" />
        {hasFilters && (
          <button type="button" className="btn" onClick={clearFilters} title="Reset all filters">
            Clear
          </button>
        )}
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
          <Plus size={16} /> Add expense
        </button>
      </div>

      <ErrorBanner message={error} />
      {!expenses && !error && <Spinner />}
      {expenses && expenses.length === 0 && (
        <EmptyState title="No expenses found" hint="Adjust the filters or add the first expense." />
      )}

      {expenses && expenses.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th>Category</th>
                <th>Paid by</th>
                <th className="num">Amount</th>
                <th className="num">Your share</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {expenses.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{e.expense_date}</td>
                  <td>{e.description}</td>
                  <td><CategoryChip category={e.category} /></td>
                  <td className="nowrap">
                    <span className="payer-cell">
                      <Avatar name={e.payer_name} size={24} />
                      {e.payer_name}
                    </span>
                  </td>
                  <td className="num strong">{formatPaiseINR(e.amount_paise)}</td>
                  <td className="num muted">{e.my_share_paise == null ? '—' : formatPaiseINR(e.my_share_paise)}</td>
                  <td className="nowrap">
                    {canModify(e) && (
                      <>
                        <button type="button" className="icon-btn" onClick={() => openEdit(e.id)} aria-label={`Edit ${e.description}`}>
                          <Pencil size={15} />
                        </button>
                        <button type="button" className="icon-btn danger" onClick={() => setDeleting(e)} aria-label={`Delete ${e.description}`}>
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {meta.total > 0 && (
        <div className="pagination">
          <button type="button" className="icon-btn" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page">
            <ChevronLeft size={16} />
          </button>
          <span className="muted">
            Page {page} of {meta.total_pages} · {meta.total} expense{meta.total === 1 ? '' : 's'}
          </span>
          <button type="button" className="icon-btn" disabled={page >= meta.total_pages} onClick={() => setPage(page + 1)} aria-label="Next page">
            <ChevronRight size={16} />
          </button>
        </div>
      )}

      {editing && (
        <ExpenseModal
          groupId={groupId}
          members={members}
          me={me}
          expense={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
            onChanged();
          }}
        />
      )}

      {deleting && (
        <Modal title="Delete expense?" onClose={() => setDeleting(null)}>
          <p>
            Delete <strong>{deleting.description}</strong> ({formatPaiseINR(deleting.amount_paise)})? Balances update
            immediately and this cannot be undone.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => setDeleting(null)}>Cancel</button>
            <button type="button" className="btn btn-danger" onClick={confirmDelete}>Delete</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function ExpenseModal({ groupId, members, me, expense, onClose, onSaved }) {
  // Old expenses may reference members who have since left the group. Seeding
  // state with such an id makes <select> silently display the first option
  // while the stale id rides along in the payload, so both paidBy and the
  // participant set must be clamped to current members on init.
  const memberIds = new Set(members.map((m) => m.id));
  const [description, setDescription] = useState(expense?.description ?? '');
  const [amountStr, setAmountStr] = useState(expense ? paiseToRupeeString(expense.amount_paise) : '');
  const [category, setCategory] = useState(expense?.category ?? 'Food');
  const [dateStr, setDateStr] = useState(expense?.expense_date ?? todayLocal());
  const [paidBy, setPaidBy] = useState(() => {
    if (expense && memberIds.has(expense.paid_by)) return expense.paid_by;
    if (memberIds.has(me.id)) return me.id;
    return members[0]?.id;
  });
  const [splitType, setSplitType] = useState(expense?.split_type ?? 'equal');
  const [selectedIds, setSelectedIds] = useState(() => {
    if (!expense) return new Set(members.map((m) => m.id));
    const current = expense.splits.map((s) => s.user_id).filter((id) => memberIds.has(id));
    return new Set(current.length > 0 ? current : members.map((m) => m.id));
  });
  const [exactInputs, setExactInputs] = useState(() => {
    const m = {};
    for (const s of expense?.splits ?? []) m[s.user_id] = paiseToRupeeString(s.share_paise);
    return m;
  });
  const [percentInputs, setPercentInputs] = useState(() => {
    const m = {};
    for (const s of expense?.splits ?? []) if (s.percent_bp != null) m[s.user_id] = (s.percent_bp / 100).toFixed(2);
    return m;
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [amountTouched, setAmountTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const selected = members.filter((m) => selectedIds.has(m.id));

  // Live calculator: parse the amount string into paise and derive every share
  // exactly the way the server will, before anything is submitted.
  let amountPaise = null;
  let amountError = '';
  try {
    amountPaise = parseRupeesToPaise(amountStr || '0');
  } catch (err) {
    amountError = amountStr ? err.message : 'Enter an amount.';
  }
  // A pristine empty form must not scream red before the user does anything.
  const showAmountError = amountStr !== '' || amountTouched || submitted;
  const dateError = validateExpenseDate(dateStr);

  let shares = null; // Map<user_id, share_paise>
  let splitError = '';
  if (amountPaise != null && selected.length > 0) {
    if (splitType === 'equal') {
      shares = new Map(splitEqualPaise(amountPaise, selected.map((m) => m.id)).map((s) => [s.user_id, s.share_paise]));
    } else if (splitType === 'exact') {
      let sum = 0;
      let bad = '';
      shares = new Map();
      for (const m of selected) {
        try {
          const p = parseRupeesToPaise(exactInputs[m.id] ?? '', `Share for ${m.name}`);
          shares.set(m.id, p);
          sum += p;
        } catch (err) {
          bad ||= `${m.name}: ${err.message}`;
        }
      }
      if (bad) splitError = bad;
      else if (sum !== amountPaise) splitError = `Shares add up to ${formatPaiseINR(sum)}, expected ${formatPaiseINR(amountPaise)}.`;
    } else {
      try {
        shares = splitPercentPaise(amountPaise, selected.map((m) => ({ user_id: m.id, percent: percentInputs[m.id] ?? '' })));
      } catch (err) {
        splitError = err instanceof MoneyError ? err.message : 'Invalid percentages.';
        try {
          const bpSum = selected.reduce((acc, m) => acc + (parsePercentToBasisPoints(percentInputs[m.id] ?? '0', '') || 0), 0);
          if (!splitError && bpSum !== 10000) splitError = `Percentages sum to ${(bpSum / 100).toFixed(2)}%, expected 100%.`;
        } catch {
          // primary error already shown
        }
      }
    }
  } else if (selected.length === 0) {
    splitError = 'Select at least one participant.';
  }

  const valid = amountPaise != null && !amountError && !dateError && !splitError && shares != null && description.trim().length > 0;

  function toggleMember(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setSubmitted(true);
    setAmountTouched(true);
    if (!valid) return;
    const payload = {
      description: description.trim(),
      amount: amountStr.trim(),
      category,
      expense_date: dateStr,
      paid_by: Number(paidBy),
      split_type: splitType,
    };
    if (splitType === 'equal') {
      payload.participants = selected.map((m) => m.id);
    } else if (splitType === 'exact') {
      payload.shares = selected.map((m) => ({ user_id: m.id, amount_paise: shares.get(m.id) }));
    } else {
      payload.shares = selected.map((m) => ({ user_id: m.id, percent: percentInputs[m.id] ?? '' }));
    }
    setBusy(true);
    try {
      if (expense) {
        await api(`/groups/${groupId}/expenses/${expense.id}`, { method: 'PUT', body: payload });
      } else {
        await api(`/groups/${groupId}/expenses`, { method: 'POST', body: payload });
      }
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={expense ? 'Edit expense' : 'Add expense'} onClose={onClose} wide>
      <form onSubmit={submit} noValidate>
        <div className="form-grid">
          <label className="span-2">
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Dinner at Trapiche" autoFocus />
          </label>
          <label>
            Amount (₹)
            <input
              value={amountStr}
              onChange={(e) => {
                setAmountStr(e.target.value);
                setAmountTouched(true);
              }}
              onBlur={() => setAmountTouched(true)}
              placeholder="19.99"
              inputMode="decimal"
            />
          </label>
          <label>
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Date
            <DateInput value={dateStr} onChange={(v) => setDateStr(v)} max={todayLocal()} ariaLabel="Expense date" />
          </label>
          <label>
            Paid by
            <select value={paidBy} onChange={(e) => setPaidBy(Number(e.target.value))}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="segmented" role="tablist" aria-label="Split type">
          {['equal', 'exact', 'percent'].map((t) => (
            <button key={t} type="button" className={splitType === t ? 'active' : ''} onClick={() => setSplitType(t)}>
              {t === 'equal' ? 'Equal' : t === 'exact' ? 'Exact amounts' : 'Percent'}
            </button>
          ))}
        </div>

        <div className="split-members">
          {members.map((m) => (
            <div key={m.id} className="split-row">
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={selectedIds.has(m.id)}
                  onChange={() => toggleMember(m.id)}
                />
                {m.name}
              </label>
              {splitType === 'exact' && selectedIds.has(m.id) && (
                <input
                  className="split-input"
                  value={exactInputs[m.id] ?? ''}
                  onChange={(e) => setExactInputs((p) => ({ ...p, [m.id]: e.target.value }))}
                  placeholder="0.00"
                  inputMode="decimal"
                  aria-label={`Exact amount for ${m.name}`}
                />
              )}
              {splitType === 'percent' && selectedIds.has(m.id) && (
                <input
                  className="split-input"
                  value={percentInputs[m.id] ?? ''}
                  onChange={(e) => setPercentInputs((p) => ({ ...p, [m.id]: e.target.value }))}
                  placeholder="33.33"
                  inputMode="decimal"
                  aria-label={`Percent for ${m.name}`}
                />
              )}
              {shares?.has(m.id) && (
                <span className="share-preview muted">{formatPaiseINR(shares.get(m.id))}</span>
              )}
            </div>
          ))}
        </div>

        {showAmountError && amountError && <ErrorBanner message={amountError} />}
        {dateError && <ErrorBanner message={dateError} />}
        {splitError && <ErrorBanner message={splitError} />}
        {amountPaise != null && !splitError && shares && (
          <p className="muted split-summary">
            {formatPaiseINR(amountPaise)} ({amountPaise} paise) splits into{' '}
            {[...shares.entries()].map(([uid, p]) => `${members.find((m) => m.id === uid)?.name}: ${formatPaiseINR(p)} (${p} paise)`).join(', ')}
          </p>
        )}
        <ErrorBanner message={error} />

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
            {busy ? 'Saving…' : expense ? 'Save changes' : 'Add expense'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
