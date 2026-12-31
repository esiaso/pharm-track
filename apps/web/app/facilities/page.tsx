'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { Empty, ErrorBox, Field } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { hasRole, useSession } from '../../lib/session';

type Pharmacy = { id: string; name: string; isDefault: boolean; active: boolean };
type Connector = 'CLINITRACK_SYNERGYONE' | 'CLINITRACK_PHARMTRACK_V1' | 'NONE';
type Facility = {
  id: string;
  name: string;
  mflCode: string | null;
  hmisConnector: Connector;
  hmisFacilityCode: string | null;
  active: boolean;
  pharmacies: Pharmacy[];
};

const CONNECTORS: [Connector, string, string][] = [
  ['CLINITRACK_SYNERGYONE', 'CliniTrack (SynergyOne)', 'CliniTrack sends signed prescriptions as FHIR messages; PharmTrack answers with dispenses.'],
  ['CLINITRACK_PHARMTRACK_V1', 'CliniTrack (PharmTrack contract)', 'CliniTrack calls PharmTrack’s own prescription API.'],
  ['NONE', 'No HMIS', 'Prescriptions are not sent by an HMIS.'],
];
const connectorName = (c: Connector) => CONNECTORS.find(([k]) => k === c)?.[1] ?? c;

/**
 * Administration > Facilities (system administrator): the facilities
 * PharmTrack serves, the HMIS that sends each one its prescriptions, and its
 * pharmacies. Every user's sign-in is tied to one facility and pharmacy here.
 */
export default function FacilitiesPage() {
  const { session } = useSession();
  const sysAdmin = hasRole(session, 'ADMINISTRATOR');
  const list = useApi<Facility[]>(sysAdmin ? '/facilities' : null);
  const [editing, setEditing] = useState<Facility | 'new' | null>(null);

  if (!sysAdmin) return <ErrorBox error="Only a system administrator can set up facilities." />;
  return (
    <section className="stack">
      <div className="row">
        <div>
          <h1>Facilities</h1>
          <p className="muted small" style={{ margin: 0 }}>
            The facilities PharmTrack serves, the HMIS each one takes prescriptions from, and its pharmacies. A user works at one facility and one of its pharmacies.
          </p>
        </div>
        <span className="spacer" />
        <button className="primary" onClick={() => setEditing('new')}>Add facility</button>
      </div>
      <ErrorBox error={list.error} />
      {editing && (
        <FacilityForm
          key={editing === 'new' ? 'new' : editing.id}
          facility={editing === 'new' ? null : editing}
          onDone={() => { setEditing(null); void list.reload(); }}
          onCancel={() => setEditing(null)}
        />
      )}
      {list.data && list.data.length === 0 && <Empty>No facilities yet. Add the first one.</Empty>}
      {list.data?.map((f) => <FacilityCard key={f.id} f={f} onEdit={() => setEditing(f)} onChanged={(n) => list.setData(list.data!.map((x) => (x.id === n.id ? n : x)))} />)}
    </section>
  );
}

function FacilityCard({ f, onEdit, onChanged }: { f: Facility; onEdit: () => void; onChanged: (f: Facility) => void }) {
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const call = async (path: string, body: unknown, method = 'PATCH') => {
    setErr(null);
    try {
      onChanged(await api<Facility>(path, { method, body }));
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  const addPharmacy = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    if (await call(`/facilities/${encodeURIComponent(f.id)}/pharmacies`, { id: String(d.get('id')).trim(), name: String(d.get('name')).trim() }, 'POST')) setAdding(false);
  };
  const pharmacyPath = (p: Pharmacy) => `/facilities/${encodeURIComponent(f.id)}/pharmacies/${encodeURIComponent(p.id)}`;
  return (
    <div className={`card stack${f.active ? '' : ' muted'}`}>
      <div className="row">
        <div>
          <h2 style={{ margin: 0 }}>{f.name}</h2>
          <p className="muted small" style={{ margin: 0 }}>
            <span className="mono">{f.id}</span>
            {f.mflCode && <> · MFL {f.mflCode}</>} · {connectorName(f.hmisConnector)}
            {f.hmisFacilityCode && <> (code <span className="mono">{f.hmisFacilityCode}</span>)</>}
          </p>
        </div>
        <span className="spacer" />
        <span className={`badge ${f.active ? 'ok' : 'warn'}`}>{f.active ? 'Active' : 'Off'}</span>
        <button onClick={onEdit}>Edit</button>
      </div>
      <ErrorBox error={err} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Pharmacy</th><th>Store id</th><th>Fills HMIS orders</th><th>Status</th><th /></tr></thead>
          <tbody>
            {f.pharmacies.length === 0 && <tr><td colSpan={5} className="muted">No pharmacy yet. Add one so users can be placed here and HMIS orders have a store to fill from.</td></tr>}
            {f.pharmacies.map((p) => (
              <tr key={p.id} className={p.active ? undefined : 'muted'}>
                <td>{p.name}</td>
                <td className="mono">{p.id}</td>
                <td>{p.isDefault ? <span className="badge ok">Default</span> : p.active && <button className="small" onClick={() => void call(pharmacyPath(p), { isDefault: true })}>Make default</button>}</td>
                <td><span className={`badge ${p.active ? 'ok' : 'warn'}`}>{p.active ? 'Active' : 'Off'}</span></td>
                <td><button className="small" onClick={() => void call(pharmacyPath(p), { active: !p.active })}>{p.active ? 'Switch off' : 'Switch on'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding ? (
        <form className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }} onSubmit={addPharmacy}>
          <Field label="Pharmacy name"><input name="name" required maxLength={200} placeholder="e.g. Outpatient pharmacy" autoFocus /></Field>
          <Field label="Store id (as in SupplyTrack)"><input name="id" required maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="e.g. STORE-OPD" /></Field>
          <button className="primary">Add</button>
          <button type="button" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      ) : (
        <div className="row"><button onClick={() => setAdding(true)}>Add pharmacy</button></div>
      )}
    </div>
  );
}

function FacilityForm({ facility, onDone, onCancel }: { facility: Facility | null; onDone: () => void; onCancel: () => void }) {
  const [connector, setConnector] = useState<Connector>(facility?.hmisConnector ?? 'CLINITRACK_SYNERGYONE');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {
      name: String(d.get('name')).trim(),
      mflCode: String(d.get('mflCode')).trim(),
      hmisConnector: connector,
      hmisFacilityCode: connector === 'NONE' ? '' : String(d.get('hmisFacilityCode') ?? '').trim(),
      active: d.get('active') === 'on',
    };
    setBusy(true);
    setErr(null);
    try {
      if (facility) await api(`/facilities/${encodeURIComponent(facility.id)}`, { method: 'PATCH', body });
      else {
        for (const k of ['mflCode', 'hmisFacilityCode']) if (!body[k]) delete body[k];
        await api('/facilities', { body: { ...body, id: String(d.get('id')).trim() } });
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
      <h3>{facility ? `Edit ${facility.name}` : 'Add facility'}</h3>
      <ErrorBox error={err} />
      <div className="grid2">
        <Field label="Facility name"><input name="name" defaultValue={facility?.name} required maxLength={200} autoFocus /></Field>
        <Field label="PharmTrack facility id">
          <input name="id" defaultValue={facility?.id} disabled={!!facility} required maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="e.g. FAC-2" />
        </Field>
        <Field label="MFL code (Kenya Master Facility List)"><input name="mflCode" defaultValue={facility?.mflCode ?? ''} inputMode="numeric" pattern="\d{4,10}" placeholder="e.g. 13023" /></Field>
        <Field label="HMIS connector">
          <select value={connector} onChange={(e) => setConnector(e.target.value as Connector)}>
            {CONNECTORS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        {connector !== 'NONE' && (
          <Field label="Facility code in CliniTrack"><input name="hmisFacilityCode" defaultValue={facility?.hmisFacilityCode ?? ''} required maxLength={64} placeholder="e.g. DEMO" /></Field>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{CONNECTORS.find(([k]) => k === connector)?.[2]} The connection itself (CliniTrack&apos;s address and keys) is shared by all facilities: see <Link href="/connectors">Connectors</Link>.</p>
      <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="active" defaultChecked={facility?.active ?? true} /> Active</label>
      <div className="row">
        <button className="primary" disabled={busy}>{facility ? 'Save' : 'Add'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
