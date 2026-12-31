'use client';

import { FormEvent, useState } from 'react';
import { Badge, Empty, ErrorBox, Field } from '../../components/ui';
import { api, ApiError, useApi } from '../../lib/api';
import { date } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Drug, StoreStock } from '../../lib/types';

type Added = { batchNumber: string; quantity: number; receiptNumber: string | null; onHand: number | null };
type Candidate = { itemCode: string; name: string };
const BLANK = { batch: '', expiry: '', quantity: '', cost: '', source: '', witness: '', itemCode: '' };
const nameOf = (d: Drug) => `${d.genericName} ${d.strength}`;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

/** Medicine that reached the pharmacy: added to its stock in SupplyTrack straight away. */
export default function AddStockPage() {
  const { session } = useSession();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; drugs: Drug[] } | null>(null);
  const [drug, setDrug] = useState<Drug | null>(null);
  const [form, setForm] = useState(BLANK);
  const [checked, setChecked] = useState(false);
  const [products, setProducts] = useState<Candidate[]>([]);
  const [needsWitness, setNeedsWitness] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<(Added & { key: string; name: string })[]>([]);
  // Kept until SupplyTrack has clearly answered, so pressing again after a lost answer never adds twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const stock = useApi<StoreStock>(drug ? `/dispensing/stock?storeId=${encodeURIComponent(session.storeId)}&hptCode=${encodeURIComponent(drug.hptCode)}` : null);

  const set = (patch: Partial<typeof BLANK>) => setForm({ ...form, ...patch });

  function choose(d: Drug | null) {
    setDrug(d);
    stock.setData(null);
    setForm(BLANK);
    setChecked(false);
    setProducts([]);
    setNeedsWitness(false);
    setError(null);
    setKey(crypto.randomUUID());
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    choose(null);
    try {
      setFound({ q: q.trim(), drugs: await api<Drug[]>(`/formulary/drugs?q=${encodeURIComponent(q.trim())}&facilityId=${encodeURIComponent(session.facilityId)}&limit=25`) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const controlled = needsWitness || (!!drug && drug.controlledSchedule !== 'NONE');
  const quantity = Number(form.quantity);
  const whole = Number.isInteger(quantity) && quantity > 0;
  const expired = !!form.expiry && form.expiry <= today();
  const badCost = !!form.cost && !(Number(form.cost) > 0);
  const missing = !form.batch.trim()
    ? 'Enter the batch number on the pack.'
    : !form.expiry
      ? 'Enter the expiry date.'
      : expired
        ? 'This batch has expired.'
        : !whole
          ? 'Enter the quantity in whole units.'
          : form.source.trim().length < 3
            ? 'Say where it came from.'
            : badCost
              ? 'Correct the unit cost, or leave it empty.'
              : products.length > 0 && !form.itemCode
                ? 'Choose the product.'
                : controlled && !form.witness.trim()
                  ? 'A controlled drug needs a witness.'
                  : !checked
                    ? 'Confirm it is not already in SupplyTrack.'
                    : null;

  async function save() {
    if (!drug) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<Added>('/dispensing/stock', {
        idempotencyKey: key,
        body: {
          storeId: session.storeId,
          hptCode: drug.hptCode,
          batchNumber: form.batch.trim(),
          expiryDate: form.expiry,
          quantity,
          source: form.source.trim(),
          ...(form.itemCode ? { itemCode: form.itemCode } : {}),
          ...(form.cost ? { unitCost: Number(form.cost) } : {}),
          ...(controlled ? { witnessedBy: form.witness.trim() } : {}),
        },
      });
      setDone([{ ...r, key, name: nameOf(drug) }, ...done]);
      setNotice(`${quantity.toLocaleString('en-KE')} ${drug.unitOfIssue.toLowerCase()} of ${nameOf(drug)} added to batch ${r.batchNumber}${r.receiptNumber ? ` (SupplyTrack receipt ${r.receiptNumber})` : ''}.`);
      setKey(crypto.randomUUID());
      // The next box is often from the same delivery.
      setForm({ ...BLANK, source: form.source });
      setChecked(false);
      setProducts([]);
      void stock.reload();
    } catch (err) {
      const body = err instanceof ApiError ? err.body : undefined;
      if (body?.code === 'ITEM_CHOICE_REQUIRED' && Array.isArray(body.candidates)) setProducts(body.candidates);
      if (body?.code === 'SECOND_SIGNATURE_REQUIRED') setNeedsWitness(true);
      // The first try did go through after all: what is on the form now would be a new addition.
      if (body?.code === 'ALREADY_ADDED') {
        setKey(crypto.randomUUID());
        setChecked(false);
        void stock.reload();
      }
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack">
      <h1>Add stock</h1>
      <p className="muted small">Medicine that reached {session.pharmacyName ?? session.storeId} another way than a SupplyTrack delivery or transfer. It is added in SupplyTrack straight away and can be dispensed at once.</p>
      <form className="row" onSubmit={search} style={{ alignItems: 'flex-end' }}>
        <Field label="Medicine"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, brand or HPT code" size={30} /></Field>
        <button className={drug ? undefined : 'primary'} disabled={busy || q.trim().length < 2}>Find medicine</button>
      </form>
      {!drug && <ErrorBox error={error} />}
      {notice && <div className="notice" role="status">{notice}</div>}

      {found && !drug && (
        <div className="table-wrap">
          {found.drugs.length === 0 ? <Empty>No medicine matches “{found.q}”.</Empty> : (
            <table>
              <thead><tr><th>Medicine</th><th>Form</th><th>PPB HPT</th><th /></tr></thead>
              <tbody>
                {found.drugs.map((d) => (
                  <tr key={d.id}>
                    <td>{nameOf(d)} {d.controlledSchedule !== 'NONE' && <Badge value="CONTROLLED" />}{d.brandNames.length > 0 && <div className="small muted">{d.brandNames.join(', ')}</div>}</td>
                    <td>{d.dosageForm.toLowerCase()}</td>
                    <td className="mono">{d.hptCode}</td>
                    <td className="right"><button type="button" aria-label={`Choose ${nameOf(d)}`} onClick={() => { setNotice(null); choose(d); }}>Choose</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {drug && (
        <div className="card stack">
          <div>
            <h2 style={{ margin: 0 }}>{nameOf(drug)} {controlled && <Badge value="CONTROLLED" />}</h2>
            <div className="small muted">
              <span className="mono">{drug.hptCode}</span> · {drug.dosageForm.toLowerCase()} · <button type="button" className="link" onClick={() => choose(null)}>Choose another</button>
            </div>
          </div>
          <div className="small">
            {stock.error
              ? <span className="muted">Current stock could not be read: {stock.error}</span>
              : !stock.data
                ? <span className="muted">Reading current stock…</span>
                : stock.data.batches === null
                  ? <span className="muted">SupplyTrack does not share current stock.</span>
                  : <><strong>{stock.data.available!.toLocaleString('en-KE')}</strong> {drug.unitOfIssue.toLowerCase()} in this pharmacy now{stock.data.batches.length > 0 && <span className="muted">. Same batch as one here? Pick it:</span>}</>}
            {!!stock.data?.batches?.length && (
              <div className="row" style={{ marginTop: 6 }}>
                {stock.data.batches.map((b) => (
                  <button key={b.batchNumber} type="button" className="small" onClick={() => set({ batch: b.batchNumber, expiry: b.expiryDate })}>
                    <span className="mono">{b.batchNumber}</span> · exp {date(b.expiryDate)} · {b.quantity.toLocaleString('en-KE')}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="Batch number"><input value={form.batch} maxLength={60} onChange={(e) => set({ batch: e.target.value })} /></Field>
            <Field label="Expiry date"><input type="date" value={form.expiry} aria-invalid={expired} onChange={(e) => set({ expiry: e.target.value })} /></Field>
            <Field label={`Quantity (${drug.unitOfIssue.toLowerCase()})`}><input type="number" min={1} step={1} style={{ width: 110 }} value={form.quantity} aria-invalid={!!form.quantity && !whole} onChange={(e) => set({ quantity: e.target.value })} /></Field>
            <Field label="Unit cost, KES (optional)"><input type="number" min={0} step="any" style={{ width: 130 }} value={form.cost} aria-invalid={badCost} onChange={(e) => set({ cost: e.target.value })} /></Field>
          </div>
          {drug.packSize > 1 && whole && <div className="small muted">{(quantity / drug.packSize).toLocaleString('en-KE', { maximumFractionDigits: 2 })} packs of {drug.packSize}. Count units, not packs.</div>}
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="Where it came from"><input value={form.source} maxLength={300} size={36} placeholder="Loan, donation, stock found in a count…" onChange={(e) => set({ source: e.target.value })} /></Field>
            {products.length > 0 && (
              <Field label="Product">
                <select value={form.itemCode} onChange={(e) => set({ itemCode: e.target.value })}>
                  <option value="">Choose…</option>
                  {products.map((p) => <option key={p.itemCode} value={p.itemCode}>{p.name} ({p.itemCode})</option>)}
                </select>
              </Field>
            )}
            {controlled && <Field label="Witness (controlled drug)"><input value={form.witness} maxLength={120} placeholder={`Not ${session.userId}`} onChange={(e) => set({ witness: e.target.value })} /></Field>}
          </div>
          <label className="row">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>This is not from a delivery or transfer received in SupplyTrack. Adding that here would count it twice.</span>
          </label>
          <ErrorBox error={error} />
          <div className="row">
            <button className="primary" onClick={() => void save()} disabled={busy || !!missing}>{busy ? 'Adding…' : 'Add stock'}</button>
            {missing && <span className="small muted">{missing}</span>}
          </div>
        </div>
      )}

      {done.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Added just now</th><th>Batch</th><th className="right">Quantity</th><th>SupplyTrack receipt</th></tr></thead>
            <tbody>
              {done.map((d) => (
                <tr key={d.key}><td>{d.name}</td><td className="mono">{d.batchNumber}</td><td className="right">{d.quantity.toLocaleString('en-KE')}</td><td className="mono">{d.receiptNumber ?? '–'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
