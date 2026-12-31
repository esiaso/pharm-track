'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { Badge, Empty, ErrorBox, Field } from '../../components/ui';
import { api } from '../../lib/api';
import { date, dateTime } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { ReturnableLine } from '../../lib/types';
import { patientName } from '../../components/PatientName';

/** Unused medicine coming back from a ward: several lines at once, back to stock and off the bill. */
export default function ReturnsPage() {
  const { session } = useSession();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; lines: ReturnableLine[] } | null>(null);
  const [back, setBack] = useState<Record<string, string>>({});
  const [ward, setWard] = useState('');
  const [reason, setReason] = useState('');
  const [witness, setWitness] = useState('');
  const [fit, setFit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());

  const load = async (term: string) => {
    setFound({ q: term, lines: await api<ReturnableLine[]>(`/dispensing/returnable?q=${encodeURIComponent(term)}&facilityId=${encodeURIComponent(session.facilityId)}`) });
    setBack({});
    setFit(false);
  };

  async function search(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setFound(null);
    try {
      await load(q.trim());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const chosen = (found?.lines ?? []).filter((l) => Number(back[l.dispenseLineId]) > 0);
  const wrong = (l: ReturnableLine) => {
    const v = back[l.dispenseLineId];
    return !!v && !(Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= l.returnable);
  };
  const controlled = chosen.some((l) => l.controlled);
  const byHand = chosen.filter((l) => !l.restocks);
  const missing = !chosen.length
    ? 'Enter how many units came back.'
    : found!.lines.some(wrong)
      ? 'Correct the quantities marked below.'
      : !ward.trim()
        ? 'Say which ward they came from.'
        : reason.trim().length < 3
          ? 'Give a reason.'
          : controlled && !witness.trim()
            ? 'A controlled drug needs a witness.'
            : !fit
              ? 'Confirm the medicines were checked.'
              : null;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api('/dispensing/returns', {
        idempotencyKey: key,
        body: {
          source: 'WARD',
          ward: ward.trim(),
          reason: reason.trim(),
          ...(controlled ? { witnessedBy: witness.trim() } : {}),
          lines: chosen.map((l) => ({ dispenseLineId: l.dispenseLineId, quantity: Number(back[l.dispenseLineId]) })),
        },
      });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      return;
    }
    setNotice(`${chosen.length === 1 ? '1 medicine' : `${chosen.length} medicines`} returned from ${ward.trim()}. The stock goes back in SupplyTrack and the bill is credited in CliniTrack.`);
    setKey(crypto.randomUUID());
    setReason('');
    setWitness('');
    // The return is saved: failing to refresh the list must not look like it was not.
    await load(found!.q).catch(() => setFound(null));
    setBusy(false);
  }

  return (
    <section className="stack">
      <h1>Ward returns</h1>
      <p className="muted small">Medicine a ward sends back unused. It goes back on its batch in SupplyTrack, and CliniTrack credits the bill and marks the item as returned.</p>
      <form className="row" onSubmit={search} style={{ alignItems: 'flex-end' }}>
        <Field label="File or prescription number"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Full number" size={26} /></Field>
        <button className="primary" disabled={busy || q.trim().length < 2}>Find medicines</button>
      </form>
      <ErrorBox error={error} />
      {notice && <div className="notice" role="status">{notice}</div>}

      {found && found.lines.length === 0 && <div className="card"><Empty>Nothing left to return for “{found.q}” at this facility. The full number is needed.</Empty></div>}
      {found && found.lines.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Medicine</th><th>Prescription</th><th>Batch</th><th>Dispensed</th><th className="right">Can come back</th><th>Units back</th></tr>
              </thead>
              <tbody>
                {found.lines.map((l) => {
                  const name = `${l.genericName} ${l.strength}`;
                  return (
                    <tr key={l.dispenseLineId}>
                      <td>
                        {name} {l.controlled && <Badge value="CONTROLLED" />}
                        <div className="mono small muted">{l.hptCode}</div>
                      </td>
                      <td>
                        <Link href={`/dispensing/${l.dispenseOrderId}`} className="mono">{l.prescriptionExternalId}</Link>
                        <div className="small muted">{patientName(l)}{l.patientName && l.patientFileNumber && ` · File ${l.patientFileNumber}`}</div>
                      </td>
                      <td><span className="mono">{l.batchNumber}</span><div className="small muted">Exp {date(l.expiryDate)}</div></td>
                      <td>{dateTime(l.dispensedAt)}</td>
                      <td className="right">
                        {l.returnable} {l.unitOfIssue.toLowerCase()}
                        {l.quantityReturned > 0 && <div className="small muted">{l.quantityReturned} of {l.quantity} already returned</div>}
                      </td>
                      <td>
                        <div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
                          <input type="number" min={0} max={l.returnable} step={1} style={{ width: 90 }} aria-label={`Units back: ${name}, batch ${l.batchNumber}`} aria-invalid={wrong(l)}
                            value={back[l.dispenseLineId] ?? ''} onChange={(e) => setBack({ ...back, [l.dispenseLineId]: e.target.value })} />
                          <button type="button" className="link" onClick={() => setBack({ ...back, [l.dispenseLineId]: String(Math.floor(l.returnable)) })}>All</button>
                        </div>
                        {wrong(l) && <div className="small" style={{ color: 'var(--danger-fg)' }}>Whole units, up to {l.returnable}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="card stack">
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <Field label="Ward"><input value={ward} maxLength={80} onChange={(e) => setWard(e.target.value)} /></Field>
              <Field label="Reason"><input value={reason} maxLength={300} size={36} onChange={(e) => setReason(e.target.value)} placeholder="Discharged, treatment stopped…" /></Field>
              {controlled && <Field label="Witness (controlled drug)"><input value={witness} maxLength={120} placeholder={`Not ${session.userId}`} onChange={(e) => setWitness(e.target.value)} /></Field>}
            </div>
            {byHand.length > 0 && (
              <div className="alert warn small">SupplyTrack chose the batch for {byHand.map((l) => l.genericName).join(', ')}, so the stock must be put back there by hand. The bill is still credited.</div>
            )}
            <label className="row">
              <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
              <span>Checked: sealed, in date and fit to dispense again. Anything else is written off, not returned here.</span>
            </label>
            <div className="row">
              <button className="primary" onClick={() => void save()} disabled={busy || !!missing}>{busy ? 'Saving…' : 'Record return'}</button>
              {missing && <span className="small muted">{missing}</span>}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
