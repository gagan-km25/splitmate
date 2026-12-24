import { useState } from 'react';
import { Trash2, UserPlus } from 'lucide-react';
import { api } from '../api.js';
import { Avatar, RoleBadge, ErrorBanner } from './ui.jsx';

export default function MembersTab({ groupId, members, me, myRole, onChanged }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(null);

  const isAdmin = myRole === 'owner' || myRole === 'admin';
  const owners = members.filter((m) => m.role === 'owner');
  const iAmSoleOwner = myRole === 'owner' && owners.length === 1;

  async function addMember(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!email.trim()) return setError('Enter the person’s email.');
    setBusy(true);
    try {
      const data = await api(`/groups/${groupId}/members`, { method: 'POST', body: { email: email.trim() } });
      setInfo(`Added ${data.member.name}.`);
      setEmail('');
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(m) {
    setError('');
    setInfo('');
    try {
      await api(`/groups/${groupId}/members/${m.id}`, { method: 'DELETE' });
      setInfo(m.id === me.id ? 'You left the group.' : `Removed ${m.name}.`);
      setRemoving(null);
      onChanged();
    } catch (err) {
      setError(err.message);
      setRemoving(null);
    }
  }

  function canRemove(m) {
    if (m.id === me.id) return !iAmSoleOwner; // self-leave
    if (!isAdmin) return false;
    if (m.role === 'owner') return myRole === 'owner' && owners.length > 1;
    if (m.role === 'admin') return myRole === 'owner';
    return true;
  }

  return (
    <section>
      {isAdmin && (
        <form className="toolbar" onSubmit={addMember}>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Add a member by email…"
            type="email"
            aria-label="Member email"
          />
          <button type="submit" className="btn btn-primary" disabled={busy}>
            <UserPlus size={16} /> Add member
          </button>
        </form>
      )}
      {!isAdmin && (
        <p className="muted">Only group admins can add members. You can leave the group below if you’re not the sole owner.</p>
      )}

      <ErrorBanner message={error} />
      {info && (
        <div className="info-banner" role="status">
          {info}
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Joined</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td className="strong">
                  <span className="payer-cell">
                    <Avatar name={m.name} size={28} />
                    {m.name}
                    {m.id === me.id && <span className="muted"> (you)</span>}
                  </span>
                </td>
                <td className="muted">{m.email}</td>
                <td><RoleBadge role={m.role} /></td>
                <td className="nowrap muted">{m.joined_at.slice(0, 10)}</td>
                <td>
                  {canRemove(m) && (
                    <button
                      type="button"
                      className="icon-btn danger"
                      onClick={() => setRemoving(m)}
                      aria-label={m.id === me.id ? 'Leave group' : `Remove ${m.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {removing && (
        <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && setRemoving(null)}>
          <div className="modal" role="dialog" aria-modal="true">
            <div className="modal-head">
              <h2>{removing.id === me.id ? 'Leave this group?' : `Remove ${removing.name}?`}</h2>
            </div>
            <p>
              {removing.id === me.id
                ? 'Your past shares stay in the group history, but you lose access immediately.'
                : 'Their past shares stay in the group history, but they lose access immediately.'}
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setRemoving(null)}>Cancel</button>
              <button type="button" className="btn btn-danger" onClick={() => removeMember(removing)}>
                {removing.id === me.id ? 'Leave group' : 'Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
