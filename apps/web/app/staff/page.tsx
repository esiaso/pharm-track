'use client';

import { FormEvent, useState } from 'react';
import { Empty, ErrorBox, Field } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { hasRole, ROLES, useSession } from '../../lib/session';

type Staff = {
  id: string;
  name: string;
  username: string | null;
  employeeNumber: string | null;
  ssoSubject: string | null;
  roles: string[];
  facilityIds: string[];
  active: boolean;
  lastSignInAt: string | null;
};

const ALL_ROLES = [...ROLES, 'SYSTEM'] as const;
const roleLabel = (r: string) => r.charAt(0) + r.slice(1).toLowerCase().replace(/_/g, ' ');
const splitList = (v: string) => [...new Set(v.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

/**
 * Who may use PharmTrack. People sign in with their SynergyOne ID account; the
 * first sign-in is matched here on the employee number (then the username),
 * and their roles and facilities come from this list.
 */
export default function StaffPage() {
  const { session } = useSession();
  const staff = useApi<Staff[]>(hasRole(session, 'ADMINISTRATOR') ? '/staff' : null);
  const [editing, setEditing] = useState<Staff | 'new' | null>(null);

  if (!hasRole(session, 'ADMINISTRATOR')) return <ErrorBox error="Only an administrator can manage staff." />;
  return (
    <section className="stack">
      <div className="row">
        <div>
          <h1>Staff</h1>
          <p className="muted small" style={{ margin: 0 }}>
            People sign in with their SynergyOne ID account. Their first sign-in is matched to this list on the employee number, then the username. Roles and facilities come from here.
          </p>
        </div>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing('new')}>Add staff member</button>
      </div>
      <ErrorBox error={staff.error} />
      {editing && (
        <StaffForm
          key={editing === 'new' ? 'new' : editing.id}
          member={editing === 'new' ? null : editing}
          onDone={() => { setEditing(null); void staff.reload(); }}
          onCancel={() => setEditing(null)}
        />
      )}
      {staff.data && staff.data.length === 0 && <Empty>No staff yet. Add the people who will use PharmTrack.</Empty>}
      {staff.data && staff.data.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Username</th><th>Employee no.</th><th>Roles</th><th>Facilities</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
            <tbody>
              {staff.data.map((m) => (
                <tr key={m.id} className={m.active ? undefined : 'muted'}>
                  <td>{m.name}</td>
                  <td className="mono">{m.username ?? '–'}</td>
                  <td className="mono">{m.employeeNumber ?? '–'}</td>
                  <td>{m.roles.map(roleLabel).join(', ') || 'None'}</td>
                  <td>{m.facilityIds.length ? m.facilityIds.join(', ') : 'Any'}</td>
                  <td>{m.lastSignInAt ? dateTime(m.lastSignInAt) : m.ssoSubject ? 'Linked' : 'Not yet'}</td>
                  <td><span className={`badge ${m.active ? 'ok' : 'warn'}`}>{m.active ? 'Active' : 'Off'}</span></td>
                  <td><button onClick={() => setEditing(m)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function StaffForm({ member, onDone, onCancel }: { member: Staff | null; onDone: () => void; onCancel: () => void }) {
  const [roles, setRoles] = useState<string[]>(member?.roles ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get('name')).trim(),
      username: String(f.get('username')).trim(),
      employeeNumber: String(f.get('employeeNumber')).trim(),
      roles,
      facilityIds: splitList(String(f.get('facilityIds'))),
      active: f.get('active') === 'on',
      ...(member && f.get('unlink') === 'on' ? { unlink: true } : {}),
    };
    if (!body.username && !body.employeeNumber) return setErr('Give the SynergyOne ID username, the employee number, or both.');
    setBusy(true);
    setErr(null);
    try {
      if (member) await api(`/staff/${member.id}`, { method: 'PATCH', body });
      else await api('/staff', { body: { ...body, username: body.username || undefined, employeeNumber: body.employeeNumber || undefined } });
      onDone();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h3>{member ? `Edit ${member.name}` : 'Add staff member'}</h3>
      <ErrorBox error={err} />
      <div className="grid2">
        <Field label="Name"><input name="name" defaultValue={member?.name} required maxLength={200} autoFocus /></Field>
        <Field label="Employee number (PeopleTrack)"><input name="employeeNumber" defaultValue={member?.employeeNumber ?? ''} maxLength={100} /></Field>
        <Field label="SynergyOne ID username"><input name="username" defaultValue={member?.username ?? ''} maxLength={200} autoComplete="off" /></Field>
        <Field label="Facilities (blank = any)"><input name="facilityIds" defaultValue={member?.facilityIds.join(', ') ?? ''} placeholder="e.g. FAC-1, FAC-2" /></Field>
      </div>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small">Roles</legend>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {ALL_ROLES.map((r) => (
            <label key={r} className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />
              {roleLabel(r)}
            </label>
          ))}
        </div>
        {roles.includes('SYSTEM') && <p className="small muted">System is for a sibling system's SynergyOne service account, not for people.</p>}
      </fieldset>
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="active" defaultChecked={member?.active ?? true} /> Can sign in</label>
      {member?.ssoSubject && (
        <label className="row small" style={{ gap: 6 }}>
          <input type="checkbox" name="unlink" /> Unlink the SynergyOne ID account matched at the first sign-in (the next sign-in matches again)
        </label>
      )}
      <div className="row">
        <button className="primary" disabled={busy}>{member ? 'Save' : 'Add'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
