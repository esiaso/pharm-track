'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { ErrorBox, Field } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { hasRole, useSession } from '../../lib/session';

type System = 'CLINITRACK' | 'SUPPLYTRACK';
type Source = 'saved' | 'server' | null;
type Step = { name: string; ok: boolean | null; detail: string };
type Check = { status: 'OK' | 'PARTIAL' | 'FAILED'; steps: Step[]; checkedAt: string; checkedBy: string };
type Connector = {
  system: System;
  source: Source;
  protocol: string;
  baseUrl: string;
  batches: 'api' | 'untracked';
  secret: Source;
  inboundSecret: Source;
  problem: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  lastCheck: Check | null;
  traffic: { waiting: number; failed: number; lastSentAt: string | null; lastReceivedAt: string | null; lastError: { type: string; message: string } | null };
};
type Connectors = { canSaveKeys: boolean; saveKeysHelp: string | null; connectors: Connector[] };

const COPY: Record<System, {
  name: string;
  about: string;
  protocols: [string, string][];
  placeholder: string;
  key: (protocol: string) => [string, string];
  inbound: [string, string];
  there: (protocol: string) => string;
}> = {
  CLINITRACK: {
    name: 'CliniTrack',
    about: 'Sends signed prescriptions here, and takes dispenses for billing.',
    protocols: [['synergyone', 'CliniTrack (SynergyOne messages)'], ['pharmtrack-v1', 'PharmTrack’s own contract']],
    placeholder: 'https://clinitrack.example.org/api/v1',
    key: () => ['Key PharmTrack sends', 'PHARMTRACK_INBOUND_TOKEN in CliniTrack'],
    inbound: ['Token CliniTrack sends', 'PHARMTRACK_TOKEN in CliniTrack, 16 or more characters'],
    there: (p) => (p === 'synergyone' ? 'In CliniTrack, set PHARMTRACK_ADAPTER to http and PHARMTRACK_URL to this PharmTrack API followed by /api/v1/integrations/clinitrack, then route PHARMACY to pharmtrack on its Integration screen.' : 'CliniTrack calls PharmTrack’s own prescription API.'),
  },
  SUPPLYTRACK: {
    name: 'SupplyTrack',
    about: 'Holds the stock: batches for dispensing, stock taken out and returned, recalls.',
    protocols: [['hmis-api', 'SupplyTrack (HMIS API)'], ['pharmtrack-v1', 'PharmTrack’s own contract']],
    placeholder: 'https://supplytrack.example.org/api/v1',
    key: (p) => (p === 'hmis-api' ? ['API key PharmTrack sends', 'From SupplyTrack > API clients, with the hmis scope'] : ['Key PharmTrack sends', 'The bearer token SupplyTrack expects']),
    inbound: ['Token SupplyTrack sends (optional)', 'PHARMTRACK_TOKEN in SupplyTrack, 16 or more characters. Needed for recalls and stock alerts.'],
    there: (p) => (p === 'hmis-api' ? 'In SupplyTrack, set PHARMTRACK_BASE_URL to this PharmTrack API followed by /api/v1, and map store ids and HPT codes under HMIS integration > Mappings.' : 'SupplyTrack must serve PharmTrack’s own stock contract.'),
  },
};

const CHECK: Record<Check['status'], [string, string]> = { OK: ['ok', 'Connected'], PARTIAL: ['info', 'Reached'], FAILED: ['danger', 'Not working'] };
const FROM: Record<'saved' | 'server', string> = { saved: 'saved here', server: 'from the server settings' };

/** Administration > Connectors (system administrator): the connections to CliniTrack and SupplyTrack. */
export default function ConnectorsPage() {
  const { session } = useSession();
  const sysAdmin = hasRole(session, 'ADMINISTRATOR');
  const list = useApi<Connectors>(sysAdmin ? '/connectors' : null);
  if (!sysAdmin) return <ErrorBox error="Only a system administrator can set up connectors." />;
  return (
    <section className="stack">
      <div className="row">
        <div>
          <h1>Connectors</h1>
          <p className="muted small" style={{ margin: 0 }}>
            How PharmTrack reaches CliniTrack and SupplyTrack, for every facility. Changes apply within a few seconds, without a restart. Messages and failures are under <Link href="/integrations">Integrations</Link>.
          </p>
        </div>
        <span className="spacer" />
        <button onClick={() => void list.reload()}>Refresh</button>
      </div>
      <ErrorBox error={list.error} />
      {list.data && !list.data.canSaveKeys && <div className="alert warn small">Keys cannot be saved yet. {list.data.saveKeysHelp}</div>}
      {list.data?.connectors.map((c) => <ConnectorCard key={c.system} c={c} canSaveKeys={list.data!.canSaveKeys} onChanged={list.setData} reload={list.reload} />)}
    </section>
  );
}

function Steps({ check, label }: { check: Pick<Check, 'steps'>; label: string }) {
  return (
    <ul className="stack small" aria-label={label} style={{ gap: 6, listStyle: 'none', margin: 0, padding: 0 }}>
      {check.steps.map((s) => (
        <li key={s.name} className="row" style={{ alignItems: 'baseline', flexWrap: 'nowrap' }}>
          <span className={`badge ${s.ok === null ? 'neutral' : s.ok ? 'ok' : 'danger'}`}>{s.name}: {s.ok === null ? 'not checked' : s.ok ? 'OK' : 'problem'}</span>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{s.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function ConnectorCard({ c, canSaveKeys, onChanged, reload }: { c: Connector; canSaveKeys: boolean; onChanged: (d: Connectors) => void; reload: () => Promise<void> }) {
  const copy = COPY[c.system];
  const path = `/connectors/${c.system.toLowerCase()}`;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const test = () => run('test', async () => { await api(`${path}/test`, { body: {} }); await reload(); });
  const reset = () => run('reset', async () => onChanged(await api<Connectors>(path, { method: 'DELETE' })));
  const [tone, status] = !c.source ? ['neutral', 'Not set up'] : c.problem ? ['danger', 'Not working'] : c.lastCheck ? CHECK[c.lastCheck.status] : ['neutral', 'Not tested'];
  const t = c.traffic;
  const keyText = (s: Source) => (s ? `Set, ${FROM[s]}` : 'Not set');

  return (
    <div className="card stack" role="region" aria-label={copy.name}>
      <div className="row">
        <div>
          <h2 style={{ margin: 0 }}>{copy.name}</h2>
          <p className="muted small" style={{ margin: 0 }}>{copy.about}</p>
        </div>
        <span className="spacer" />
        <span className={`badge ${tone}`}>{status}</span>
        {!editing && c.source && <button onClick={() => void test()} disabled={!!busy}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>}
        {!editing && <button className={c.source ? undefined : 'primary'} onClick={() => setEditing(true)} disabled={!!busy}>{c.source ? 'Change' : 'Set up'}</button>}
      </div>
      <ErrorBox error={err ?? (c.problem ? `${copy.name}: ${c.problem}` : null)} />
      {editing ? (
        <ConnectorForm
          c={c}
          canSaveKeys={canSaveKeys}
          onCancel={() => setEditing(false)}
          onSaved={(d) => { onChanged(d); setEditing(false); void test(); }}
        />
      ) : (
        <>
          {c.source && (
            <dl className="dl">
              <div><dt>Address</dt><dd className="mono" style={{ overflowWrap: 'anywhere' }}>{c.baseUrl}</dd></div>
              <div><dt>Connection type</dt><dd>{copy.protocols.find(([k]) => k === c.protocol)?.[1] ?? c.protocol}</dd></div>
              <div><dt>{copy.key(c.protocol)[0]}</dt><dd>{keyText(c.secret)}</dd></div>
              <div><dt>{copy.inbound[0].replace(' (optional)', '')}</dt><dd>{keyText(c.inboundSecret)}</dd></div>
              <div><dt>Last sent</dt><dd>{t.lastSentAt ? dateTime(t.lastSentAt) : 'Nothing yet'}</dd></div>
              <div><dt>Last received</dt><dd>{t.lastReceivedAt ? dateTime(t.lastReceivedAt) : 'Nothing yet'}</dd></div>
              <div><dt>Messages</dt><dd><Link href="/integrations">{t.waiting} waiting, {t.failed} failed</Link></dd></div>
            </dl>
          )}
          {t.lastError && <p className="small" style={{ margin: 0, overflowWrap: 'anywhere' }}><strong>Last error</strong> on <span className="mono">{t.lastError.type}</span>: {t.lastError.message}</p>}
          {c.lastCheck && (
            <>
              <Steps check={c.lastCheck} label={`${copy.name} test result`} />
              <p className="muted small" style={{ margin: 0 }}>Tested {dateTime(c.lastCheck.checkedAt)} by {c.lastCheck.checkedBy}.</p>
            </>
          )}
          <p className="muted small" style={{ margin: 0 }}>
            {c.source === 'saved' && <>Saved here {dateTime(c.updatedAt!)} by {c.updatedBy}. <button className="link small" disabled={!!busy} onClick={() => void reset()}>Use the server settings instead</button></>}
            {c.source === 'server' && 'These come from the server settings. What you save here is used instead.'}
            {!c.source && 'Not set up here or in the server settings.'}
          </p>
        </>
      )}
    </div>
  );
}

function ConnectorForm({ c, canSaveKeys, onSaved, onCancel }: { c: Connector; canSaveKeys: boolean; onSaved: (d: Connectors) => void; onCancel: () => void }) {
  const copy = COPY[c.system];
  const path = `/connectors/${c.system.toLowerCase()}`;
  const [protocol, setProtocol] = useState(c.source ? c.protocol : copy.protocols[0][0]);
  const [baseUrl, setBaseUrl] = useState(c.baseUrl);
  const [secret, setSecret] = useState('');
  const [inboundSecret, setInbound] = useState('');
  const [batches, setBatches] = useState(c.batches);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tried, setTried] = useState<Check | null>(null);
  const [keyLabel, keyHint] = copy.key(protocol);
  const edit = <T,>(set: (v: T) => void) => (v: T) => { setTried(null); set(v); };
  const moved = !!c.source && (protocol !== c.protocol || baseUrl.trim().replace(/\/+$/, '') !== c.baseUrl);

  const send = async (what: 'try' | 'save') => {
    const body = {
      protocol,
      baseUrl: baseUrl.trim(),
      ...(secret ? { secret: secret.trim() } : {}),
      ...(inboundSecret ? { inboundSecret: inboundSecret.trim() } : {}),
      ...(protocol === 'hmis-api' ? { batches } : {}),
    };
    setBusy(what);
    setErr(null);
    try {
      if (what === 'try') setTried(await api<Check>(`${path}/try`, { body }));
      else onSaved(await api<Connectors>(path, { method: 'PUT', body }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void send('save'); };
  const kept = (s: Source) => (s ? 'Empty keeps the current one' : '');

  return (
    <form className="stack" onSubmit={submit} autoComplete="off">
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Field label="Connection type">
          <select value={protocol} onChange={(e) => edit(setProtocol)(e.target.value)}>
            {copy.protocols.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Address"><input type="url" value={baseUrl} onChange={(e) => edit(setBaseUrl)(e.target.value)} required maxLength={300} placeholder={copy.placeholder} /></Field>
        <Field label={keyLabel}>
          <input type="password" autoComplete="new-password" value={secret} onChange={(e) => edit(setSecret)(e.target.value)} maxLength={500} placeholder={kept(c.secret)} disabled={!canSaveKeys} />
          <span className="muted small">{keyHint}</span>
        </Field>
        <Field label={copy.inbound[0]}>
          <input type="password" autoComplete="new-password" value={inboundSecret} onChange={(e) => edit(setInbound)(e.target.value)} minLength={16} maxLength={500} placeholder={kept(c.inboundSecret)} disabled={!canSaveKeys} />
          <span className="muted small">{copy.inbound[1]}</span>
        </Field>
        {protocol === 'hmis-api' && (
          <Field label="Batches">
            <select value={batches} onChange={(e) => edit(setBatches)(e.target.value as 'api' | 'untracked')}>
              <option value="api">Read from SupplyTrack</option>
              <option value="untracked">SupplyTrack picks them (older versions only)</option>
            </select>
          </Field>
        )}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{copy.there(protocol)}</p>
      {http(baseUrl) && <div className="alert warn small">This address is not https. Patient data would travel unencrypted unless the network is private.</div>}
      {moved && c.traffic.waiting > 0 && <div className="alert warn small">{c.traffic.waiting} waiting {c.traffic.waiting === 1 ? 'message' : 'messages'} will go to the new connection. If this is a different {copy.name}, or another connection type, let them finish first.</div>}
      <ErrorBox error={err} />
      {tried && <Steps check={tried} label="Test result" />}
      <div className="row">
        <button className="primary" disabled={!!busy || !baseUrl.trim()}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        <button type="button" disabled={!!busy || !baseUrl.trim()} onClick={() => void send('try')}>{busy === 'try' ? 'Testing…' : 'Test before saving'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

const http = (url: string) => /^http:\/\//i.test(url.trim()) && !/^http:\/\/(localhost|127\.|host\.docker\.internal)/i.test(url.trim());
