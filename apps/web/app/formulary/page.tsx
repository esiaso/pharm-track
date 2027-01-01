'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Empty, ErrorBox } from '../../components/ui';
import { useApi } from '../../lib/api';
import { hasRole, useSession } from '../../lib/session';
import type { Drug } from '../../lib/types';
import { ItemsTab } from './ItemsTab';

type Tab = 'medicines' | 'items';
const TABS: [Tab, string][] = [['medicines', 'Medicines'], ['items', 'SupplyTrack items']];

export default function FormularyPage() {
  const { session } = useSession();
  const canSeeItems = hasRole(session, 'PHARMACIST', 'PHARMACY_TECHNICIAN', 'STORE_KEEPER');
  const [tab, setTab] = useState<Tab>('medicines');
  useEffect(() => {
    if (window.location.hash === '#items') setTab('items');
  }, []);
  function choose(t: Tab) {
    setTab(t);
    history.replaceState(null, '', `#${t}`);
  }
  return (
    <section>
      <h1>Formulary</h1>
      {canSeeItems && (
        <div className="tabs" role="tablist" style={{ marginBottom: 12 }}>
          {TABS.map(([t, l]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => choose(t)}>{l}</button>)}
        </div>
      )}
      {tab === 'items' && canSeeItems ? <ItemsTab /> : <MedicinesTab />}
    </section>
  );
}

function MedicinesTab() {
  const { session } = useSession();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [inactive, setInactive] = useState(false);
  const { data, error, loading } = useApi<Drug[]>(
    `/formulary/drugs?q=${encodeURIComponent(term)}&facilityId=${encodeURIComponent(session.facilityId)}&limit=100${inactive ? '&includeInactive=true' : ''}`,
  );
  return (
    <>
      <form className="row" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); setTerm(q); }}>
        <input aria-label="Search" placeholder="Name, brand, internal code, ATC code or class, HPT code" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: '1 1 260px' }} />
        <button className="primary">{loading ? 'Searching…' : 'Search'}</button>
        <label className="row small muted"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Include discontinued</label>
      </form>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Internal code</th><th>Drug</th><th>Form / route</th><th>WHO ATC</th><th>PPB HPT</th><th>Suite status</th><th>At {session.facilityId}</th></tr>
          </thead>
          <tbody>
            {data?.map((d) => (
              <tr key={d.id}>
                <td className="mono">{d.internalCodes?.length ? d.internalCodes.map((c) => <div key={c}>{c}</div>) : <span className="muted">–</span>}</td>
                <td>
                  <Link href={`/formulary/${d.id}`}>{d.genericName} {d.strength}</Link>
                  {d.brandNames.length > 0 && <div className="small muted">{d.brandNames.join(', ')}</div>}
                  {d.controlledSchedule !== 'NONE' && <Badge value="CONTROLLED" />}
                </td>
                <td>{d.dosageForm.toLowerCase()} · {d.route.toLowerCase()}</td>
                <td className="mono">{d.atcCode}</td>
                <td className="mono">{d.hptCode}</td>
                <td><Badge value={d.formularyStatus} /></td>
                <td>{d.facilityStatus ? <Badge value={d.facilityStatus} /> : <span className="muted small">Suite default</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.length === 0 && <Empty>No drugs match.</Empty>}
      </div>
    </>
  );
}
