'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Empty, ErrorBox } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { dateTime, label } from '../../lib/format';
import { hasRole, useSession } from '../../lib/session';

type Show = 'IN_FORMULARY' | 'INCOMPLETE' | 'UNMATCHED' | 'LEFT_OUT' | 'INACTIVE';
type Medicine = { code: string; name: string; hptCode: string | null; atcCode: string | null };
type Item = {
  internalCode: string;
  name: string;
  brandName: string | null;
  genericName: string | null;
  strength: string | null;
  dosageForm: string | null;
  unit: string | null;
  listed: boolean;
  status: Show;
  matchedBy: 'PERSON' | 'LINK' | 'CODE' | 'HPT' | 'ATC' | null;
  chosenBy: string | null;
  hptCode: string | null;
  atcCode: string | null;
  note: string | null;
  drug: { id: string; atcCode: string } | null;
  medicine: Medicine | null;
  suggestions: Medicine[];
};
type Items = {
  notReady: string | null;
  pull: { status: 'RUNNING' | 'DONE' | 'FAILED'; error: string | null } | null;
  lastPulledAt: string | null;
  counts: Record<Show, number>;
  total: number;
  page: number;
  pageSize: number;
  items: Item[];
};

const FILTERS: [Show | '', string][] = [['', 'All'], ['IN_FORMULARY', 'In formulary'], ['INCOMPLETE', 'Incomplete'], ['UNMATCHED', 'Unmatched'], ['LEFT_OUT', 'Left out'], ['INACTIVE', 'Inactive in SupplyTrack']];
const MATCHED: Record<NonNullable<Item['matchedBy']>, string> = { PERSON: 'chosen by', LINK: 'linked at CliniTrack’s Check Point', CODE: 'same item code', HPT: 'same HPT code', ATC: 'same ATC code, strength and form' };

/** SupplyTrack's pharmaceutical items, matched to CliniTrack's medicines for their HPT and ATC codes. */
export function ItemsTab() {
  const { session } = useSession();
  const canEdit = hasRole(session, 'PHARMACIST');
  const [show, setShow] = useState<Show | ''>('');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { data, error, loading, reload } = useApi<Items>(`/formulary/items?page=${page}${show ? `&show=${show}` : ''}${term ? `&q=${encodeURIComponent(term)}` : ''}`);
  const pulling = data?.pull?.status === 'RUNNING';

  useEffect(() => {
    if (!pulling) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [pulling, reload]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const set = (i: Item, body: { clinitrackCode?: string; leftOut?: boolean }) => act(() => api(`/formulary/items/${encodeURIComponent(i.internalCode)}`, { method: 'PUT', body }));
  const useAtc = (i: Item) => act(() => api(`/formulary/drugs/${i.drug!.id}`, { method: 'PATCH', body: { atcCode: i.atcCode, reason: 'ATC code as in CliniTrack' } }));

  const all = data ? data.counts.IN_FORMULARY + data.counts.INCOMPLETE + data.counts.UNMATCHED + data.counts.LEFT_OUT : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="stack">
      <div className="row">
        <p className="muted small" style={{ margin: 0, flex: '1 1 320px' }}>
          Every pharmaceutical item in SupplyTrack. Its item code is the internal code; the HPT and ATC codes come from the medicine it is matched to in CliniTrack.
          {data && <> {data.lastPulledAt ? `Last pulled ${dateTime(data.lastPulledAt)}, and every hour.` : 'Not pulled yet.'}</>}
        </p>
        {canEdit && <button className="primary" disabled={busy || pulling || !data || !!data.notReady} onClick={() => void act(() => api('/formulary/items/pull', { body: {} }))}>{pulling ? 'Pulling…' : 'Pull from SupplyTrack'}</button>}
      </div>
      {data?.notReady && <div className="alert warn small">{data.notReady}</div>}
      <ErrorBox error={err ?? error ?? (data?.pull?.status === 'FAILED' ? `The last pull failed. ${data.pull.error ?? ''}` : null)} />

      <div className="row">
        <div className="row" role="group" aria-label="Show">
          {FILTERS.map(([f, l]) => (
            <button key={f} aria-pressed={show === f} className={show === f ? 'primary' : undefined} onClick={() => { setShow(f); setPage(1); }}>
              {l}{data ? ` (${f ? data.counts[f] : all})` : ''}
            </button>
          ))}
        </div>
        <form className="row" style={{ flex: '1 1 260px' }} onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); setPage(1); }}>
          <input aria-label="Search items" placeholder="Internal code, name, HPT or ATC code" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: '1 1 180px' }} />
          <button>{loading && !pulling ? 'Searching…' : 'Search'}</button>
        </form>
      </div>

      <div className="table-wrap">
        <table>
          <thead><tr><th>Internal code</th><th>Item</th><th>CliniTrack medicine</th><th>PPB HPT</th><th>WHO ATC</th><th>Status</th></tr></thead>
          <tbody>
            {data?.items.map((i) => (
              <tr key={i.internalCode}>
                <td className="mono">{i.internalCode}</td>
                <td>
                  {i.drug ? <Link href={`/formulary/${i.drug.id}`}>{i.name}</Link> : i.name}
                  <div className="small muted">{[[i.genericName, i.strength].filter(Boolean).join(' '), i.dosageForm?.toLowerCase(), i.brandName].filter(Boolean).join(' · ')}</div>
                </td>
                <td>
                  {i.medicine && (
                    <>
                      {i.medicine.name}
                      <div className="small muted">{i.medicine.code} · {i.matchedBy && MATCHED[i.matchedBy]}{i.matchedBy === 'PERSON' && ` ${i.chosenBy}`}</div>
                    </>
                  )}
                  {canEdit && i.status !== 'LEFT_OUT' && <Choose item={i} disabled={busy || pulling} onChoose={(code) => void set(i, { clinitrackCode: code })} />}
                </td>
                <td className="mono">{i.hptCode ?? <span className="muted">–</span>}</td>
                <td className="mono">{i.atcCode ?? <span className="muted">–</span>}</td>
                <td>
                  <Badge value={i.status} />
                  {!i.listed && <div className="small muted">No longer listed in SupplyTrack</div>}
                  {i.note && <div className="small" style={{ maxWidth: 300 }}>{i.note}</div>}
                  {canEdit && (
                    <div className="row small">
                      {i.drug && i.atcCode && i.drug.atcCode !== i.atcCode && <button className="link" disabled={busy || pulling} onClick={() => void useAtc(i)}>Use {i.atcCode}</button>}
                      {i.status === 'UNMATCHED' && <button className="link" disabled={busy || pulling} aria-label={`Leave out ${i.internalCode}`} onClick={() => void set(i, { leftOut: true })}>Leave out</button>}
                      {(i.status === 'LEFT_OUT' || i.matchedBy === 'PERSON') && <button className="link" disabled={busy || pulling} aria-label={`Undo for ${i.internalCode}`} onClick={() => void set(i, {})}>{i.status === 'LEFT_OUT' ? 'Put back' : 'Undo the choice'}</button>}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.items.length === 0 && <Empty>{all + data.counts.INACTIVE === 0 ? 'No items yet. Pull them from SupplyTrack.' : `No ${show ? `${label(show).toLowerCase()} ` : ''}items${term ? ' match' : ''}.`}</Empty>}
      </div>
      {pages > 1 && (
        <div className="row small">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

/** Suggestions for an unmatched item, and a search of CliniTrack's medicines for any. */
function Choose({ item, disabled, onChoose }: { item: Item; disabled: boolean; onChoose: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const found = useApi<Medicine[]>(open && term.length > 1 ? `/formulary/items/medicines?q=${encodeURIComponent(term)}` : null);
  const options = open && term.length > 1 ? (found.data ?? []) : item.suggestions;
  const pick = (m: Medicine) => { setOpen(false); setQ(''); onChoose(m.code); };
  return (
    <div className="stack small" style={{ gap: 4 }}>
      {!open && item.suggestions.length > 0 && <span className="muted">Could be:</span>}
      {open && <input autoFocus aria-label={`Find a medicine for ${item.internalCode}`} placeholder="Name, code or HPT code" value={q} onChange={(e) => setQ(e.target.value)} />}
      {options.map((m) => (
        <button key={m.code} type="button" disabled={disabled} onClick={() => pick(m)} style={{ textAlign: 'left' }}>
          {m.name} <span className="muted">{[m.code, m.hptCode ?? 'no HPT code', m.atcCode ?? 'no ATC code'].join(' · ')}</span>
        </button>
      ))}
      {open && term.length > 1 && found.data?.length === 0 && <span className="muted">No active medicine in CliniTrack matches.</span>}
      <ErrorBox error={found.error} />
      <button type="button" className="link" style={{ justifySelf: 'start' }} disabled={disabled} aria-label={`${open ? 'Close the search for' : 'Choose a medicine for'} ${item.internalCode}`} onClick={() => { setOpen(!open); setQ(''); setTerm(''); }}>
        {open ? 'Cancel' : item.medicine ? 'Change' : 'Choose a medicine'}
      </button>
    </div>
  );
}
