'use client';

import { FormEvent, useState } from 'react';
import { Empty, ErrorBox, Field } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { hasRole, roleName, ROLES, useSession } from '../../lib/session';

type Staff = {
  id: string;
  name: string;
  username: string | null;
  employeeNumber: string | null;
  ssoSubject: string | null;
  roles: string[];
  facilityIds: string[];
  storeId: string | null;
  hasPassword: boolean;
  active: boolean;
  lastSignInAt: string | null;
};
type Facility = { id: string; name: string; active: boolean; pharmacies: { id: string; name: string; active: boolean }[] };

/**
 * Users: who may use PharmTrack, with which roles, at which facility and in
 * which pharmacy. A system administrator manages everyone; a facility
 * administrator manages the people of their own facility. With PharmTrack
 * passwords (AUTH_MODE=local) the administrator sets each person's first
 * password; with SynergyOne ID the first sign-in is matched on the employee
 * number, then the username.
 */
export default function StaffPage() {
  const { session, mode } = useSession();
  const sysAdmin = hasRole(session, 'ADMINISTRATOR');
  const allowed = sysAdmin || session.roles.includes('FACILITY_ADMIN');
  const staff = useApi<Staff[]>(allowed ? '/staff' : null);
  const facilities = useApi<Facility[]>(allowed ? '/facilities' : null);
  const [editing, setEditing] = useState<Staff | 'new' | null>(null);

  if (!allowed) return <ErrorBox error="Only a system or facility administrator can manage users." />;
  const facilityName = (id: string) => facilities.data?.find((f) => f.id === id)?.name ?? id;
  const pharmacyName = (id: string | null) => (id ? (facilities.data?.flatMap((f) => f.pharmacies).find((p) => p.id === id)?.name ?? id) : '–');
  return (
    <section className="stack">
      <div className="row">
        <div>
          <h1>Users</h1>
          <p className="muted small" style={{ margin: 0 }}>
            {sysAdmin ? 'Everyone who can use PharmTrack.' : `The people of ${session.facilityName ?? session.facilityId}.`}{' '}
            {mode === 'local'
              ? 'Each person signs in with a username and password, and works at one facility and one pharmacy.'
              : 'People sign in with their SynergyOne ID account; the first sign-in is matched here on the employee number, then the username.'}
          </p>
        </div>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing('new')}>Add user</button>
      </div>
      <ErrorBox error={staff.error ?? facilities.error} />
      {editing && (
        <StaffForm
          key={editing === 'new' ? 'new' : editing.id}
          member={editing === 'new' ? null : editing}
          facilities={facilities.data ?? []}
          sysAdmin={sysAdmin}
          ownFacility={session.facilityId}
          passwords={mode === 'local'}
          onDone={() => { setEditing(null); void staff.reload(); }}
          onCancel={() => setEditing(null)}
        />
      )}
      {staff.data && staff.data.length === 0 && <Empty>No users yet. Add the people who will use PharmTrack.</Empty>}
      {staff.data && staff.data.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Username</th><th>Roles</th>{sysAdmin && <th>Facility</th>}<th>Pharmacy</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
            <tbody>
              {staff.data.map((m) => {
                const locked = !sysAdmin && (m.roles.includes('ADMINISTRATOR') || m.roles.includes('SYSTEM'));
                return (
                  <tr key={m.id} className={m.active ? undefined : 'muted'}>
                    <td>{m.name}{m.employeeNumber && <span className="muted small"> · {m.employeeNumber}</span>}</td>
                    <td className="mono">{m.username ?? '–'}</td>
                    <td>{m.roles.map(roleName).join(', ') || 'None'}</td>
                    {sysAdmin && <td>{m.facilityIds.length ? m.facilityIds.map(facilityName).join(', ') : 'Any'}</td>}
                    <td>{pharmacyName(m.storeId)}</td>
                    <td>{m.lastSignInAt ? dateTime(m.lastSignInAt) : m.ssoSubject ? 'Linked' : 'Not yet'}</td>
                    <td><span className={`badge ${m.active ? 'ok' : 'warn'}`}>{m.active ? 'Active' : 'Off'}</span></td>
                    <td>{!locked && <button onClick={() => setEditing(m)}>Edit</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function StaffForm({ member, facilities, sysAdmin, ownFacility, passwords, onDone, onCancel }: {
  member: Staff | null;
  facilities: Facility[];
  sysAdmin: boolean;
  ownFacility: string;
  passwords: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [roles, setRoles] = useState<string[]>(member?.roles ?? []);
  const [facilityId, setFacilityId] = useState<string>(member ? (member.facilityIds[0] ?? '') : sysAdmin ? (facilities[0]?.id ?? '') : ownFacility);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // A facility administrator gives only their facility, and not the system roles.
  const roleChoices = sysAdmin ? [...ROLES, 'SYSTEM'] : ROLES.filter((r) => r !== 'ADMINISTRATOR');
  const facility = facilities.find((f) => f.id === facilityId);
  const multi = !!member && member.facilityIds.length > 1; // set up for SynergyOne ID across facilities: kept as is

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get('password') ?? '');
    const body: Record<string, unknown> = {
      name: String(f.get('name')).trim(),
      username: String(f.get('username')).trim(),
      employeeNumber: String(f.get('employeeNumber') ?? '').trim(),
      roles,
      ...(multi ? {} : { facilityIds: facilityId ? [facilityId] : [] }),
      storeId: String(f.get('storeId') ?? ''),
      active: f.get('active') === 'on',
      ...(password ? { password } : {}),
      ...(member && f.get('unlink') === 'on' ? { unlink: true } : {}),
    };
    if (password && password !== f.get('confirm')) return setErr('The passwords do not match.');
    if (!body.username && !body.employeeNumber) return setErr('Give the username, the employee number, or both.');
    if (!member && passwords && !password) return setErr('Set a first password for this person.');
    setBusy(true);
    setErr(null);
    try {
      if (member) await api(`/staff/${member.id}`, { method: 'PATCH', body });
      else {
        for (const k of ['username', 'employeeNumber', 'storeId']) if (!body[k]) delete body[k];
        await api('/staff', { body });
      }
      onDone();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h3>{member ? `Edit ${member.name}` : 'Add user'}</h3>
      <ErrorBox error={err} />
      <div className="grid2">
        <Field label="Name"><input name="name" defaultValue={member?.name} required maxLength={200} autoFocus /></Field>
        <Field label={passwords ? 'Username' : 'SynergyOne ID username'}><input name="username" defaultValue={member?.username ?? ''} maxLength={200} autoComplete="off" required={passwords} /></Field>
        {multi ? (
          <Field label="Facilities"><input value={member!.facilityIds.join(', ')} disabled /></Field>
        ) : (
          <Field label="Facility">
            <select value={facilityId} onChange={(e) => setFacilityId(e.target.value)} disabled={!sysAdmin}>
              {sysAdmin && <option value="">{passwords ? 'Choose a facility' : 'Any facility'}</option>}
              {facilities.map((f) => <option key={f.id} value={f.id}>{f.name}{f.active ? '' : ' (off)'}</option>)}
              {facilityId && !facility && <option value={facilityId}>{facilityId}</option>}
            </select>
          </Field>
        )}
        <Field label="Pharmacy">
          <select name="storeId" defaultValue={member?.storeId ?? ''} key={facilityId}>
            <option value="">{roles.includes('ADMINISTRATOR') || roles.includes('FACILITY_ADMIN') ? 'None (administrator)' : 'Choose a pharmacy'}</option>
            {facility?.pharmacies.filter((p) => p.active || p.id === member?.storeId).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
            {member?.storeId && !facility?.pharmacies.some((p) => p.id === member.storeId) && <option value={member.storeId}>{member.storeId}</option>}
          </select>
        </Field>
        <Field label="Employee number (PeopleTrack, optional)"><input name="employeeNumber" defaultValue={member?.employeeNumber ?? ''} maxLength={100} /></Field>
      </div>
      {passwords && (
        <div className="grid2">
          <Field label={member ? (member.hasPassword ? 'New password (leave blank to keep)' : 'Password') : 'First password'}>
            <input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={200} />
          </Field>
          <Field label="Password again"><input name="confirm" type="password" autoComplete="new-password" minLength={10} maxLength={200} /></Field>
          <p className="muted small" style={{ margin: 0 }}>At least 10 characters, with a letter and a digit. Setting a new password ends the person's current sign-ins.</p>
        </div>
      )}
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small">Roles</legend>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {roleChoices.map((r) => (
            <label key={r} className="row small" style={{ gap: 6 }}>
              <input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />
              {roleName(r)}
            </label>
          ))}
        </div>
        {roles.includes('ADMINISTRATOR') && <p className="small muted">A system administrator can do everything, at every facility, and sets up facilities.</p>}
        {roles.includes('FACILITY_ADMIN') && <p className="small muted">A facility administrator manages this facility's users and reports.</p>}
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
