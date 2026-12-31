'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { dateTime } from '../lib/format';
import { hasRole, useSession } from '../lib/session';
import type { QueueOrderRef, QueuePanelData } from '../lib/types';
import { IconMegaphone, IconPause, IconQueue, IconUserX } from './Icons';
import { Badge } from './ui';
import { patientName } from './PatientName';

type On = Extract<QueuePanelData, { on: true }>;

/**
 * Marezi eQMS at this counter. When the facility's queues run on Marezi, staff pick the counter they are at,
 * then call tokens here (next, out of turn, or back from On hold) and finish them with Complete, Send on,
 * Standby or No-show. Every call goes through CliniTrack, which holds the facility's Marezi connection.
 * Hidden when the panel is off at the facility, or for users who don't work the dispensing counter.
 */
export function MareziQueuePanel() {
  const { session } = useSession();
  const canWork = hasRole(session, 'PHARMACIST', 'PHARMACY_TECHNICIAN');
  const [panel, setPanel] = useState<QueuePanelData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendTo, setSendTo] = useState('');

  const reload = useCallback(async () => {
    if (!canWork) return;
    try {
      setPanel(await api<QueuePanelData>('/queue'));
    } catch {
      /* the panel stays as it was; the dispensing queue below still works */
    }
  }, [canWork, session.userId, session.facilityId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setPanel(null);
    void reload();
  }, [reload]);

  // Poll Marezi's queue while this tab is in view, as often as set under Settings.
  const poll = panel?.on ? panel.pollSeconds : null;
  useEffect(() => {
    if (!poll) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    const t = setInterval(tick, Math.max(poll, 3) * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [poll, reload]);

  // Pre-select the first place to send a patient on to; the user confirms with Send on.
  const servingId = panel?.on ? panel.serving?.tokenId : undefined;
  const firstPoint = panel?.on ? (panel.sendOnPoints[0]?.code ?? '') : '';
  useEffect(() => setSendTo(firstPoint), [servingId, firstPoint]);

  async function run(path: string, body: unknown = {}, after?: (r: any) => void, method = 'POST') {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<any>(`/queue/${path}`, { method, body });
      after?.(r);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'CliniTrack did not answer');
    } finally {
      await reload();
      setBusy(false);
    }
  }
  const called = (r: { message: string | null }) => r.message && setNotice(r.message);

  if (!panel?.on) return null;
  const p: On = panel;
  const s = p.serving;
  return (
    <section className="card eq-panel" aria-label="Marezi queue">
      <div className="row eq-head">
        <h2>
          <IconQueue /> Marezi queue
        </h2>
        {p.servicePoint && <span className="badge neutral">{p.servicePoint.name}</span>}
        <span className="spacer" />
        <label className="row eq-counter">
          <span className="muted small">My counter</span>
          <select
            aria-label="My counter"
            value={p.counter?.counterId ?? ''}
            disabled={!!s || busy}
            onChange={(e) => e.target.value && void run('counter', { counterId: Number(e.target.value) }, undefined, 'PUT')}
          >
            <option value="">Choose…</option>
            {p.counters.map((c) => (
              <option key={c.counterId} value={c.counterId}>{c.name}</option>
            ))}
          </select>
        </label>
        {p.counter && (
          <button className="primary" onClick={() => void run('call-next', {}, called)} disabled={busy || !!s}>
            <IconMegaphone width={16} height={16} /> Call next
          </button>
        )}
      </div>

      {p.error && <div className="alert warn" role="status">Marezi cannot be reached through CliniTrack ({p.error}). Carry on with the dispensing queue below; the panel catches up when it answers.</div>}
      {error && <div className="error" role="alert">{error}</div>}
      {notice && <div className="alert warn" role="status">{notice}</div>}

      {!p.counter ? (
        <p className="muted" style={{ margin: 0 }}>Choose the counter you are at to call Marezi tokens here.</p>
      ) : (
        <div className="eq-grid">
          <div className="eq-serving">
            <div className="muted small">Now serving at {p.counter.name}</div>
            {s ? (
              <>
                <div className="eq-token mono">{s.tokenNumber ?? `#${s.tokenId}`}</div>
                <div className="small">
                  {s.fileNumber ? <>File {s.fileNumber}</> : <span className="muted">No file number on the token yet</span>}
                  {s.ticket && <span className="muted"> · ticket {s.ticket}</span>}
                  <span className="muted"> · called {dateTime(s.since)}</span>
                </div>
                <Orders orders={s.orders} empty="No open prescription for this visit here yet. Check the visit at CliniTrack." />
                <div className="row eq-actions">
                  <button onClick={() => void run('call-again')} disabled={busy}>Call again</button>
                  <button className="primary" onClick={() => void run('complete', {}, (r: { completed: string | number }) => setNotice(`Token ${r.completed} completed.`))} disabled={busy}>Complete</button>
                  <select aria-label="Send on to" value={sendTo} onChange={(e) => setSendTo(e.target.value)}>
                    <option value="">Send on to…</option>
                    {p.sendOnPoints.map((x) => (
                      <option key={x.code} value={x.code}>{x.name}</option>
                    ))}
                  </select>
                  <button
                    disabled={busy || !sendTo}
                    onClick={() =>
                      void run('send-on', { servicePointCode: sendTo }, (r: { sentTo: { name: string; ticket: string | null }; marezi: string }) =>
                        setNotice(`Sent on to ${r.sentTo.name}${r.sentTo.ticket ? ` as ${r.sentTo.ticket}` : ''}; Marezi ${r.marezi === 'transferred' ? 'moved the token there' : 'completed the token (that queue is not on Marezi)'}.`),
                      )
                    }
                  >
                    Send on
                  </button>
                  <button onClick={() => void run('standby')} disabled={busy} title="Stepped out, will come back">
                    <IconPause width={16} height={16} /> Standby
                  </button>
                  <button onClick={() => void run('no-show')} disabled={busy} title="Did not respond to the call">
                    <IconUserX width={16} height={16} /> No-show
                  </button>
                </div>
                <button className="link small eq-release" disabled={busy} onClick={() => void run('release', {}, () => setNotice('Cleared from this counter. Marezi was not told.'))} title="Use when the token was already finished elsewhere, for example when the visit was closed at CliniTrack">
                  Already finished elsewhere? Clear it from this counter
                </button>
              </>
            ) : (
              <p className="muted">Nobody. Call the next token, or call one from the list.</p>
            )}
          </div>

          <div>
            <h3>Waiting ({p.waiting.length})</h3>
            {p.waiting.length === 0 ? (
              <p className="muted small">No tokens waiting.</p>
            ) : (
              <ul className="eq-list">
                {p.waiting.map((w) => (
                  <li key={w.tokenId ?? w.tokenNumber}>
                    <span className="mono eq-num">{w.tokenNumber}</span>
                    <span className="small">{w.orders[0] ? <Link href={`/dispensing/${w.orders[0].orderId}`}>{patientName(w.orders[0])}</Link> : w.fileNumber ? `File ${w.fileNumber}` : <span className="muted">No file number yet</span>}</span>
                    <span className="muted small">{w.waitMinutes != null ? `${w.waitMinutes} min` : ''}</span>
                    {w.tokenId != null ? (
                      <button onClick={() => void run(`tokens/${w.tokenId}/call`, {}, called)} disabled={busy || !!s} title="Call out of turn">Call</button>
                    ) : (
                      <span />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {p.held.length > 0 && (
              <>
                <h3>On hold ({p.held.length})</h3>
                <ul className="eq-list">
                  {p.held.map((h) => (
                    <li key={h.tokenId}>
                      <span className="mono eq-num">{h.tokenNumber}</span>
                      <span><span className={`badge ${h.state === 'noshow' ? 'danger' : 'warn'}`}>{h.state === 'noshow' ? 'No-show' : 'Standby'}</span></span>
                      <span className="muted small">{h.ticket ? `ticket ${h.ticket}` : ''}</span>
                      <button onClick={() => void run(`tokens/${h.tokenId}/call`, {}, called)} disabled={busy || !!s}>Recall</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function Orders({ orders, empty }: { orders: QueueOrderRef[]; empty: string }) {
  if (orders.length === 0) return <p className="muted small" style={{ margin: '8px 0 0' }}>{empty}</p>;
  return (
    <ul className="eq-orders">
      {orders.map((o) => (
        <li key={o.orderId}>
          <Link href={`/dispensing/${o.orderId}`}>{patientName(o)}</Link>
          <span className="mono">{o.externalId}</span>
          <span className="small muted">{o.kind === 'REFILL' ? `Refill ${o.fillSequence}` : 'First fill'} · {o.storeId}</span>
          <Badge value={o.status} />
        </li>
      ))}
    </ul>
  );
}
