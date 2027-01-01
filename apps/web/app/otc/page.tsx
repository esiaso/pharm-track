'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { patientLine } from '../../components/PatientName';
import { Badge, Empty, ErrorBox, Field } from '../../components/ui';
import { api, ApiError, useApi } from '../../lib/api';
import { date, dateTime, kes } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { Drug, OtcSale } from '../../lib/types';

type Customer = { patientId: string; fileNumber: string; name: string; sex: string; dateOfBirth: string };
type Duplicate = { id: string; fileNumber: string; name: string; dateOfBirth: string; sex: string; reason?: string };
type Line = { drug: Drug; quantity: string; dose: string; doseUnit: string; frequency: string; durationDays: string; instructions: string };

const NEW = { firstName: '', lastName: '', sex: '', ageYears: '', phone: '' };
const FREQUENCIES = [['OD', 'Once a day'], ['BD', 'Twice a day'], ['TDS', 'Three times a day'], ['QDS', 'Four times a day'], ['NOCTE', 'At night'], ['PRN', 'When needed']];
const nameOf = (d: Drug) => `${d.genericName} ${d.strength}`;
const whole = (v: string, max: number) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max;
const OPEN = ['PENDING', 'IN_VERIFICATION', 'VERIFIED', 'PARTIALLY_DISPENSED'];

/** Medicines sold without a prescription: billed in CliniTrack, paid at its cashier, then dispensed here. */
export default function OtcPage() {
  const { session } = useSession();
  const sales = useApi<{ date: string; sales: OtcSale[] }>(`/otc/sales?storeId=${encodeURIComponent(session.storeId)}`);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState(NEW);
  const [lookup, setLookup] = useState('');
  const [matches, setMatches] = useState<{ q: string; list: Customer[] } | null>(null);
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [pregnant, setPregnant] = useState(false);
  const [lactating, setLactating] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; drugs: Drug[] } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sold, setSold] = useState<OtcSale | null>(null);
  // Kept until the sale succeeds, so pressing again after a lost answer never bills twice.
  const [saleId, setSaleId] = useState(() => crypto.randomUUID());

  const reload = sales.reload;
  const waiting = !!sales.data?.sales.some((s) => OPEN.includes(s.status) && !s.billing?.paid);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => document.visibilityState === 'visible' && void reload(), 20_000);
    return () => clearInterval(t);
  }, [waiting, reload]);

  const setLine = (i: number, patch: Partial<Line>) => setLines(lines.map((l, x) => (x === i ? { ...l, ...patch } : l)));
  const sex = customer?.sex ?? form.sex;

  function choose(c: Customer | null) {
    setCustomer(c);
    setMatches(null);
    setDuplicates([]);
    setIsNew(false);
    setForm(NEW);
    setPregnant(false);
    setLactating(false);
    setError(null);
  }

  async function work(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const findCustomer = (e: FormEvent) => {
    e.preventDefault();
    void work(async () => setMatches({ q: lookup.trim(), list: await api<Customer[]>(`/otc/customers?facilityId=${encodeURIComponent(session.facilityId)}&q=${encodeURIComponent(lookup.trim())}`) }));
  };
  const findMedicine = (e: FormEvent) => {
    e.preventDefault();
    void work(async () => setFound({ q: q.trim(), drugs: await api<Drug[]>(`/formulary/drugs?overTheCounter=true&q=${encodeURIComponent(q.trim())}`) }));
  };
  function add(d: Drug) {
    setLines([...lines, { drug: d, quantity: '', dose: d.strengthValue ? String(Number(d.strengthValue)) : '1', doseUnit: d.strengthValue && d.strengthUnit ? d.strengthUnit : d.unitOfIssue.toLowerCase(), frequency: 'TDS', durationDays: '3', instructions: '' }]);
    setFound(null);
    setQ('');
    setError(null);
  }

  const badAge = form.ageYears !== '' && !(Number.isInteger(Number(form.ageYears)) && Number(form.ageYears) >= 0 && Number(form.ageYears) <= 120);
  const missing = !customer && !isNew
    ? 'Choose the customer.'
    : isNew && (!form.firstName.trim() || !form.lastName.trim())
      ? 'Enter the customer’s names.'
      : isNew && !form.sex
        ? 'Choose the customer’s sex.'
        : isNew && (form.ageYears === '' || badAge)
          ? 'Enter the customer’s age in years.'
          : lines.length === 0
            ? 'Add a medicine.'
            : lines.some((l) => !whole(l.quantity, 1000))
              ? 'Enter each quantity in whole units.'
              : lines.some((l) => !(Number(l.dose) > 0) || !whole(l.durationDays, 90))
                ? 'Check the dose and the days of each medicine.'
                : null;

  const sell = (notDuplicate = false) =>
    work(async () => {
      setSold(null);
      try {
        const r = await api<OtcSale>('/otc/sales', {
          body: {
            saleId,
            facilityId: session.facilityId,
            storeId: session.storeId,
            ...(customer
              ? { patientId: customer.patientId }
              : { newCustomer: { firstName: form.firstName.trim(), lastName: form.lastName.trim(), sex: form.sex, ageYears: Number(form.ageYears), ...(form.phone.trim() ? { phone: form.phone.trim() } : {}), ...(notDuplicate ? { confirmNotDuplicate: true } : {}) } }),
            ...(sex !== 'MALE' && pregnant ? { pregnant } : {}),
            ...(sex !== 'MALE' && lactating ? { lactating } : {}),
            items: lines.map((l) => ({ hptCode: l.drug.hptCode, quantity: Number(l.quantity), dose: Number(l.dose), doseUnit: l.doseUnit, frequency: l.frequency, durationDays: Number(l.durationDays), ...(l.instructions.trim() ? { instructions: l.instructions.trim() } : {}) })),
          },
        });
        setSold(r);
        setSaleId(crypto.randomUUID());
        setLines([]);
        setLookup('');
        choose(null);
        void reload();
      } catch (e) {
        const body = e instanceof ApiError ? e.body : undefined;
        if (body?.code === 'POSSIBLE_DUPLICATE' && Array.isArray(body.duplicates)) return setDuplicates(body.duplicates);
        // The customer was registered even though the sale was refused: the next try uses that file.
        if (typeof body?.patientId === 'string' && isNew) {
          setCustomer({ patientId: body.patientId, fileNumber: '', name: `${form.firstName} ${form.lastName}`.trim(), sex: form.sex, dateOfBirth: '' });
          setIsNew(false);
        }
        throw e;
      }
    });

  return (
    <section className="stack">
      <h1>Over the counter</h1>
      <p className="muted small">Sell a medicine without a prescription at {session.pharmacyName ?? session.storeId}. CliniTrack bills it, the customer pays at the cashier, and it is dispensed here once it is paid.</p>

      {sold && (
        <div className="notice" role="status">
          Sale {sold.orderNumber} is billed in CliniTrack{sold.billing && sold.billing.dueKes > 0 ? <>: <strong>{kes(sold.billing.dueKes)}</strong> to pay</> : ''}.
          {sold.cashierTicket && <> Send {sold.patient?.name ?? 'the customer'} to the cashier with ticket <strong>{sold.cashierTicket}</strong>.</>}
          {sold.dispenseOrderId && <> <Link href={`/dispensing/${sold.dispenseOrderId}`}>Open the sale</Link></>}
        </div>
      )}

      <div className="card stack">
        <h2 style={{ margin: 0 }}>Customer</h2>
        {customer ? (
          <div className="row">
            <strong>{customer.name}</strong>
            <span className="muted small">{[customer.fileNumber, customer.sex.toLowerCase(), customer.dateOfBirth && `born ${date(customer.dateOfBirth)}`].filter(Boolean).join(' · ')}</span>
            <button type="button" className="link" onClick={() => choose(null)}>Change</button>
          </div>
        ) : isNew ? (
          <>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <Field label="First name"><input value={form.firstName} maxLength={100} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></Field>
              <Field label="Last name"><input value={form.lastName} maxLength={100} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></Field>
              <Field label="Sex">
                <select value={form.sex} onChange={(e) => setForm({ ...form, sex: e.target.value })}>
                  <option value="">Choose…</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="INTERSEX">Intersex</option><option value="UNKNOWN">Not stated</option>
                </select>
              </Field>
              <Field label="Age (years)"><input type="number" min={0} max={120} step={1} style={{ width: 90 }} value={form.ageYears} aria-invalid={badAge} onChange={(e) => setForm({ ...form, ageYears: e.target.value })} /></Field>
              <Field label="Phone (optional)"><input type="tel" value={form.phone} maxLength={20} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            </div>
            <div><button type="button" className="link" onClick={() => choose(null)}>Look for a customer on file instead</button></div>
          </>
        ) : (
          <>
            <form className="row" onSubmit={findCustomer} style={{ alignItems: 'flex-end' }}>
              <Field label="File or phone number"><input value={lookup} maxLength={40} onChange={(e) => setLookup(e.target.value)} /></Field>
              <button disabled={busy || lookup.trim().length < 4}>Find customer</button>
              <button type="button" onClick={() => { choose(null); setIsNew(true); }}>New customer</button>
            </form>
            {matches && (matches.list.length === 0
              ? <p className="small muted" style={{ margin: 0 }}>No customer has the file or phone number “{matches.q}”.</p>
              : matches.list.map((c) => (
                  <div key={c.patientId} className="row">
                    <strong>{c.name}</strong><span className="muted small">{c.fileNumber} · {c.sex.toLowerCase()} · born {date(c.dateOfBirth)}</span>
                    <button type="button" aria-label={`Choose ${c.name}`} onClick={() => choose(c)}>Choose</button>
                  </div>
                )))}
          </>
        )}
        {(customer || isNew) && sex && sex !== 'MALE' && (
          <div className="row small">
            <label className="row"><input type="checkbox" checked={pregnant} onChange={(e) => setPregnant(e.target.checked)} /> Pregnant</label>
            <label className="row"><input type="checkbox" checked={lactating} onChange={(e) => setLactating(e.target.checked)} /> Breastfeeding</label>
          </div>
        )}
        {duplicates.length > 0 && (
          <div className="alert warn stack" role="alert">
            <span>CliniTrack already has a customer like this one. Is it the same person?</span>
            {duplicates.map((d) => (
              <div key={d.id} className="row">
                <strong>{d.name}</strong><span className="small">{d.fileNumber} · born {date(d.dateOfBirth)}{d.reason ? ` · ${d.reason}` : ''}</span>
                <button type="button" onClick={() => choose({ patientId: d.id, fileNumber: d.fileNumber, name: d.name, sex: d.sex, dateOfBirth: d.dateOfBirth })}>Use this file</button>
              </div>
            ))}
            <div><button type="button" disabled={busy || !!missing} onClick={() => { setDuplicates([]); void sell(true); }}>It is someone else: bill as a new customer</button></div>
          </div>
        )}
      </div>

      <div className="card stack">
        <h2 style={{ margin: 0 }}>Medicines</h2>
        {lines.map((l, i) => (
          <fieldset key={l.drug.id} className="card item-card" style={{ margin: 0 }}>
            <div className="row">
              <strong>{nameOf(l.drug)}</strong><span className="muted small">{l.drug.dosageForm.toLowerCase()}</span>
              <span className="spacer" />
              <button type="button" className="link" aria-label={`Remove ${nameOf(l.drug)}`} onClick={() => setLines(lines.filter((_, x) => x !== i))}>Remove</button>
            </div>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <Field label={`Quantity (${l.drug.unitOfIssue.toLowerCase()})`}><input type="number" min={1} max={1000} step={1} style={{ width: 110 }} value={l.quantity} aria-invalid={!!l.quantity && !whole(l.quantity, 1000)} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Field>
              <Field label={`Dose (${l.doseUnit})`}><input type="number" min={0} step="any" style={{ width: 90 }} value={l.dose} onChange={(e) => setLine(i, { dose: e.target.value })} /></Field>
              <Field label="How often"><select value={l.frequency} onChange={(e) => setLine(i, { frequency: e.target.value })}>{FREQUENCIES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
              <Field label="Days"><input type="number" min={1} max={90} step={1} style={{ width: 80 }} value={l.durationDays} onChange={(e) => setLine(i, { durationDays: e.target.value })} /></Field>
              <Field label="Instructions (optional)"><input value={l.instructions} maxLength={300} placeholder="After food" onChange={(e) => setLine(i, { instructions: e.target.value })} /></Field>
            </div>
          </fieldset>
        ))}
        <form className="row" onSubmit={findMedicine} style={{ alignItems: 'flex-end' }}>
          <Field label="Medicine"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, brand or HPT code" size={30} /></Field>
          <button disabled={busy || q.trim().length < 2}>Find medicine</button>
        </form>
        {found && (found.drugs.length === 0
          ? <p className="small muted" style={{ margin: 0 }}>No medicine that may be sold over the counter matches “{found.q}”. A pharmacist marks them on the medicine’s page in the <Link href="/formulary">formulary</Link>.</p>
          : found.drugs.map((d) => (
              <div key={d.id} className="row">
                <strong>{nameOf(d)}</strong><span className="muted small">{d.dosageForm.toLowerCase()}{d.brandNames.length > 0 ? ` · ${d.brandNames.join(', ')}` : ''}</span>
                <button type="button" aria-label={`Add ${nameOf(d)}`} disabled={lines.some((l) => l.drug.id === d.id)} onClick={() => add(d)}>{lines.some((l) => l.drug.id === d.id) ? 'Added' : 'Add'}</button>
              </div>
            )))}
      </div>

      <ErrorBox error={error} />
      <div className="row">
        <button type="button" className="primary" disabled={busy || !!missing || duplicates.length > 0} onClick={() => void sell()}>{busy ? 'Working…' : 'Bill in CliniTrack'}</button>
        {missing && <span className="small muted">{missing}</span>}
      </div>

      <div className="row">
        <h2>Today’s sales</h2>
        <span className="spacer" />
        <button type="button" onClick={() => void reload()} disabled={sales.loading}>{sales.loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      <ErrorBox error={sales.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Sale</th><th>Customer</th><th>Medicines</th><th>Billing</th><th>Status</th><th>Sold</th></tr></thead>
          <tbody>
            {sales.data?.sales.map((s) => (
              <tr key={s.saleId}>
                <td>{s.dispenseOrderId ? <Link href={`/dispensing/${s.dispenseOrderId}`}>{s.orderNumber}</Link> : s.orderNumber}{s.cashierTicket && <div className="small muted">Ticket {s.cashierTicket}</div>}</td>
                <td>{patientLine(s)}</td>
                <td className="small">{s.items.map((i) => <div key={i.id}>{i.quantity} {i.unitOfIssue.toLowerCase()} {i.name}</div>)}</td>
                <td>
                  {s.billing
                    ? <>{s.billing.paid ? <Badge value="PAID" /> : s.billing.unpriced ? <Badge value="UNPRICED" /> : <><Badge value="UNPAID" /><div className="small muted">{kes(s.billing.dueKes)} to pay</div></>}{s.billing.receipts.map((r) => <div key={r.number ?? r.at} className="small muted">{r.number}</div>)}</>
                    : <span className="muted small">{OPEN.includes(s.status) ? 'Could not be read' : '–'}</span>}
                </td>
                <td><Badge value={s.status} /></td>
                <td>{dateTime(s.soldAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {sales.data?.sales.length === 0 && <Empty>No over-the-counter sales today.</Empty>}
      </div>
    </section>
  );
}
