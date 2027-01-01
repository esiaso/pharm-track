'use client';

import { dateTime, kes } from '../lib/format';
import type { OrderBilling } from '../lib/types';
import { Badge } from './ui';

/** Where each medicine still to be dispensed stands with billing in CliniTrack. */
export function BillingCard({ billing, loading, error, otc, cashierTicket, itemName, onCheck }: {
  billing: OrderBilling | null;
  loading: boolean;
  error: string | null;
  otc: boolean;
  cashierTicket?: string | null;
  itemName: (id: string) => string;
  onCheck: () => void;
}) {
  const due = billing?.lines.reduce((s, l) => s + l.dueKes, 0) ?? 0;
  const receipts = [...new Map((billing?.lines ?? []).flatMap((l) => l.receipts).map((r) => [r.number ?? r.at, r])).values()];
  const old = billing?.outcome === 'NOT_SUPPORTED';
  return (
    <section className="card stack" aria-label="Billing">
      <div className="row">
        <h2 style={{ margin: 0 }}>Billing</h2>
        {billing && !old && <span className={`badge ${billing.outcome === 'CLEAR' ? 'ok' : billing.outcome === 'NOT_CLEAR' ? 'danger' : 'warn'}`}>{billing.outcome === 'CLEAR' ? 'Clear to dispense' : billing.outcome === 'NOT_CLEAR' ? 'Not clear' : 'Could not be checked'}</span>}
        <span className="spacer" />
        <span className="muted small" role="status">{loading ? 'Checking CliniTrack…' : billing ? `CliniTrack at ${dateTime(billing.checkedAt)}` : ''}</span>
        <button type="button" className="no-print" onClick={onCheck} disabled={loading}>Check billing again</button>
      </div>
      {error && <p className="small muted" style={{ margin: 0 }}>The billing could not be read: {error}</p>}
      {old && <p className="small muted" style={{ margin: 0 }}>{otc ? 'CliniTrack cannot confirm payments for this order.' : 'CliniTrack does not share billing yet. Dispensing goes on as before.'}</p>}
      {billing?.outcome === 'UNKNOWN' && <p className="small" style={{ margin: 0 }}>CliniTrack did not answer. {billing.reasonAllowed ? 'Check again, or dispense with a reason.' : 'Check again before dispensing.'}</p>}
      {!!billing?.lines.length && billing.outcome !== 'UNKNOWN' && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Medicine</th><th>Billing</th><th className="right">Patient pays</th><th className="right">Still to pay</th></tr></thead>
            <tbody>
              {billing.lines.map((l) => (
                <tr key={l.prescriptionItemId}>
                  <td>{itemName(l.prescriptionItemId)}</td>
                  <td><Badge value={l.state} /><div className="small muted">{l.message}</div></td>
                  <td className="right">{kes(l.patientKes)}</td>
                  <td className="right">{l.dueKes > 0 ? <strong>{kes(l.dueKes)}</strong> : kes(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {due > 0 && <p style={{ margin: 0 }}><strong>{kes(due)}</strong> to pay at the cashier{cashierTicket ? <> with ticket <strong>{cashierTicket}</strong></> : ''}.{otc ? ' This page shows the payment as soon as the cashier takes it.' : ''}</p>}
      {receipts.length > 0 && <p className="small muted" style={{ margin: 0 }}>{receipts.map((r) => `${r.number ? `Receipt ${r.number}` : 'Payment'}, ${r.method.replace(/_/g, ' ').toLowerCase()}, ${dateTime(r.at)}`).join(' · ')}</p>}
    </section>
  );
}
