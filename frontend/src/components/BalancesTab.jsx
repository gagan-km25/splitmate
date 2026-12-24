import { useCallback, useEffect, useState } from 'react';
import { Trash2, ArrowRight } from 'lucide-react';
import { api } from '../api.js';
import { formatPaiseINR, paiseToRupeeString, parseRupeesToPaise } from '../utils/money.js';
import { Avatar, Modal, Spinner, EmptyState, ErrorBanner } from './ui.jsx';

export default function BalancesTab({ groupId, members, me, isAdmin, onChanged }) {
  const [data, setData] = useState(null);
  const [settlements, setSettlements] = useState(null);
  const [error, setError] = useState('');
  const [settling, setSettling] = useState(null); // {from_user_id, to_user_id, amount_str}
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([
        api(`/groups/${groupId}/balances`),
        api(`/groups/${groupId}/settlements`),
      ]);
      setData(b);
      setSettlements(s.settlements);
      setError('');
      onChanged();
    } catch (err) {
      setError(err.message);
    }
  }, [groupId, onChanged]);

  useEffect(() => {
    load();
  }, [load]);

  const maxAbs = Math.max(1, ...(data?.balances ?? []).map((b) => Math.abs(b.balance_paise)));

  return (
    <section>
      <ErrorBanner message={error} />
      {!data && !error && <Spinner />}

      {data && (
        <>
          <h2 className="section-title">Per-member balances</h2>
          <div className="balance-list">
            {data.balances.map((b) => (
              <div key={b.user_id} className="balance-row">
                <span className="balance-name">
                  <Avatar name={b.name} size={28} />
                  {b.name}
                </span>
                {b.balance_paise === 0 ? (
                  <span className="balance-zero"><span className="zero-dot" /> settled up</span>
                ) : (
                  <div className="bar-track">
                    <div
                      className={`bar-fill ${b.balance_paise > 0 ? 'pos' : 'neg'}`}
                      style={{ width: `${Math.max(2, (Math.abs(b.balance_paise) / maxAbs) * 100)}%` }}
                    />
                  </div>
                )}
                <span className={`num ${b.balance_paise > 0 ? 'pos-text' : b.balance_paise < 0 ? 'neg-text' : 'muted'}`}>
                  {formatPaiseINR(b.balance_paise)}
                </span>
              </div>
            ))}
          </div>

          <h2 className="section-title">Suggested transfers</h2>
          {data.suggested_transfers.length === 0 ? (
            <EmptyState title="Everyone is settled up" hint="No transfers needed right now." />
          ) : (
            <div className="transfer-list">
              {data.suggested_transfers.map((t, i) => (
                <div key={i} className="transfer-row">
                  <span className="transfer-flow">
                    <strong>{t.from_name}</strong>
                    <ArrowRight size={15} className="transfer-arrow" />
                    <strong>{t.to_name}</strong>
                  </span>
                  <span className="strong">{formatPaiseINR(t.amount_paise)}</span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      setSettling({
                        from_user_id: t.from_user_id,
                        to_user_id: t.to_user_id,
                        amount_str: paiseToRupeeString(t.amount_paise),
                      })
                    }
                  >
                    Settle up
                  </button>
                </div>
              ))}
            </div>
          )}

          <h2 className="section-title">Recorded settlements</h2>
          {!settlements && <Spinner />}
          {settlements && settlements.length === 0 && (
            <EmptyState title="No settlements recorded yet" hint="Use “Settle up” to log a real transfer." />
          )}
          {settlements && settlements.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>From → To</th>
                    <th className="num">Amount</th>
                    <th>Description</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {settlements.map((s) => {
                    const canDelete = isAdmin || s.created_by === me.id;
                    return (
                      <tr key={s.id}>
                        <td className="nowrap">{s.settled_at.slice(0, 10)}</td>
                        <td className="nowrap">
                          <span className="transfer-flow">
                            {s.from_name}
                            <ArrowRight size={13} className="transfer-arrow" />
                            {s.to_name}
                          </span>
                        </td>
                        <td className="num strong">{formatPaiseINR(s.amount_paise)}</td>
                        <td className="muted">{s.note || '—'}</td>
                        <td>
                          {canDelete && (
                            <button type="button" className="icon-btn danger" onClick={() => setDeleting(s)} aria-label="Delete settlement">
                              <Trash2 size={15} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {settling && (
        <SettleModal
          groupId={groupId}
          members={members}
          prefill={settling}
          onClose={() => setSettling(null)}
          onSaved={() => {
            setSettling(null);
            load();
          }}
        />
      )}

      {deleting && (
        <Modal title="Delete settlement?" onClose={() => setDeleting(null)}>
          <p>
            Delete the {formatPaiseINR(deleting.amount_paise)} transfer from <strong>{deleting.from_name}</strong> to{' '}
            <strong>{deleting.to_name}</strong>? Balances will reflect the reversal immediately.
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => setDeleting(null)}>Cancel</button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={async () => {
                try {
                  await api(`/groups/${groupId}/settlements/${deleting.id}`, { method: 'DELETE' });
                  setDeleting(null);
                  load();
                } catch (err) {
                  setError(err.message);
                  setDeleting(null);
                }
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function SettleModal({ groupId, members, prefill, onClose, onSaved }) {
  const [fromUserId, setFromUserId] = useState(prefill.from_user_id);
  const [toUserId, setToUserId] = useState(prefill.to_user_id);
  const [amountStr, setAmountStr] = useState(prefill.amount_str);
  const [note, setNote] = useState('');
  const [noteTouched, setNoteTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  let amountPaise = null;
  let amountError = '';
  try {
    amountPaise = parseRupeesToPaise(amountStr || '0');
  } catch (err) {
    amountError = amountStr ? err.message : 'Enter an amount.';
  }
  if (fromUserId === toUserId) {
    amountError = 'Payer and receiver must be different people.';
  }
  const noteError = note.trim() ? '' : 'Description is required.';
  const showNoteError = noteTouched || submitted;

  async function submit(e) {
    e.preventDefault();
    setSubmitted(true);
    setNoteTouched(true);
    if (amountPaise == null || amountError || noteError) return;
    setBusy(true);
    setError('');
    try {
      await api(`/groups/${groupId}/settlements`, {
        method: 'POST',
        body: { from_user_id: fromUserId, to_user_id: toUserId, amount_paise: amountPaise, note: note.trim() },
      });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Settle up" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <label>
          Paid by (debtor)
          <select value={fromUserId} onChange={(e) => setFromUserId(Number(e.target.value))}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </label>
        <label>
          Received by (creditor)
          <select value={toUserId} onChange={(e) => setToUserId(Number(e.target.value))}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </label>
        <label>
          Amount (₹)
          <input value={amountStr} onChange={(e) => setAmountStr(e.target.value)} inputMode="decimal" autoFocus />
        </label>
        <label>
          Description
          <input
            value={note}
            required
            maxLength={200}
            placeholder="UPI / cash / GPay…"
            onChange={(e) => {
              setNote(e.target.value);
              setNoteTouched(true);
            }}
            onBlur={() => setNoteTouched(true)}
          />
        </label>
        {showNoteError && noteError && <ErrorBanner message={noteError} />}
        {amountError && <ErrorBanner message={amountError} />}
        {amountPaise != null && !amountError && (
          <p className="muted">Recording {formatPaiseINR(amountPaise)}.</p>
        )}
        <ErrorBanner message={error} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={amountPaise == null || Boolean(amountError) || Boolean(noteError) || busy}
          >
            {busy ? 'Recording…' : 'Record settlement'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
