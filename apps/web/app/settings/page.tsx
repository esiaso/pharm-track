'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ErrorBox, Field } from '../../components/ui';
import { api, useApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { hasRole, useSession } from '../../lib/session';
import type { QueueSettings } from '../../lib/types';

type Profile = { facilityId: string; name: string; phone: string | null; allowHardStopOverride: boolean; allergyGrading: 'CONFIRMED_SEVERE' | 'ANY_MATCH'; billingRule: 'REQUIRE_REASON' | 'BLOCK' | 'SHOW'; updatedAt: string } | null;
type Template = {
  purpose: string;
  language: 'en' | 'sw';
  body: string;
  source: 'facility' | 'suite' | 'default';
  updatedAt: string | null;
  namesMedicine: boolean;
  defaultBody: string;
  privateBody: string;
};
type Templates = { placeholders: string[]; templates: Template[] };

const PURPOSE: Record<string, [string, string]> = {
  REFILL_REMINDER: ['Refill reminder', 'Sent a few days before a refill is due.'],
  REFILL_DUE: ['Refill due today', 'Sent on the day a refill is due.'],
  REFILL_OVERDUE: ['Refill overdue', 'Sent when a refill has not been collected after the grace period.'],
  READY_FOR_COLLECTION: ['Ready for collection', 'Sent from the dispense screen when medicine is ready.'],
};
const LANGS: [Template['language'], string][] = [['en', 'English'], ['sw', 'Kiswahili']];
const SOURCE: Record<Template['source'], string> = { facility: 'This facility', suite: 'SynergyOne default', default: 'Built-in' };

/** Fills placeholders with sample values so the preview reads like a real message. */
function preview(body: string, facility: { name?: string; phone?: string | null }) {
  const vars: Record<string, string> = {
    patientFirstName: 'Amina',
    drugName: 'Metformin 500 mg',
    dueDate: '28 Nov 2026',
    facilityName: facility.name || 'the pharmacy',
    facilityPhone: facility.phone || '',
  };
  // Same clean-up as the API (tidySms): a label left empty, such as "Enquiries: ." without a phone, is dropped.
  return body
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k] ?? `{{${k}}}`)
    .replace(/\s*[A-Za-z][\w ]{0,30}:\s*(?:[.!?]|$)/g, '')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** SMS parts: 160 characters in one message, 153 per part after that (GSM 7-bit). */
const parts = (len: number) => (len <= 160 ? 1 : Math.ceil(len / 153));

export default function SettingsPage() {
  const { session } = useSession();
  const admin = hasRole(session, 'ADMINISTRATOR');
  const fid = session.facilityId;
  const profile = useApi<Profile>(`/facilities/${encodeURIComponent(fid)}/profile`);
  const templates = useApi<Templates>(`/facilities/${encodeURIComponent(fid)}/sms-templates`);
  const facility = { name: profile.data?.name, phone: profile.data?.phone };

  return (
    <section className="stack">
      <div>
        <h1>Settings</h1>
        <p className="muted small" style={{ margin: 0 }}>
          Facility {fid}. The name and phone print on dispensing labels and appear in SMS.
          {!admin && ' Only an administrator can change these.'}
          {admin && <> Facilities, their HMIS connectors and pharmacies are set up under <Link href="/facilities">Facilities</Link>, and the CliniTrack and SupplyTrack connections under <Link href="/connectors">Connectors</Link>.</>}
        </p>
      </div>
      <ProfileCard fid={fid} profile={profile.data} error={profile.error} admin={admin} onSaved={(p) => profile.setData(p)} />
      <SafetyPolicyCard fid={fid} profile={profile.data} admin={admin} onSaved={(p) => profile.setData(p)} />
      <BillingRuleCard fid={fid} profile={profile.data} admin={admin} onSaved={(p) => profile.setData(p)} />
      <QueueCard fid={fid} admin={admin} />
      <SmsSection fid={fid} data={templates.data} error={templates.error} admin={admin} facility={facility} reload={templates.reload} />
    </section>
  );
}

function ProfileCard({ fid, profile, error, admin, onSaved }: { fid: string; profile: Profile; error: string | null; admin: boolean; onSaved: (p: Profile) => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setName(profile?.name ?? '');
    setPhone(profile?.phone ?? '');
  }, [profile]);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const p = await api<Profile>(`/facilities/${encodeURIComponent(fid)}/profile`, { method: 'PUT', body: { name, phone: phone || undefined } });
      onSaved(p);
      setMsg('Saved.');
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="card stack" onSubmit={save}>
      <div className="row" style={{ alignItems: 'baseline' }}>
        <h3>Facility profile</h3>
        <span className="spacer" />
        {profile ? <span className="small muted">Updated {dateTime(profile.updatedAt)}</span> : <span className="badge warn">Not set</span>}
      </div>
      {!profile && !error && <p className="small muted">Not set yet. Labels and SMS say &ldquo;the pharmacy&rdquo; until a name is saved.</p>}
      <ErrorBox error={error ?? err} />
      <div className="grid2">
        <Field label="Facility name"><input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} disabled={!admin} /></Field>
        <Field label="Phone for enquiries"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} placeholder="e.g. 0700 000 000" disabled={!admin} /></Field>
      </div>
      {admin && (
        <div className="row" style={{ alignItems: 'center' }}>
          <button className="primary" disabled={busy || name.trim().length < 2}>Save profile</button>
          {msg && <span className="small muted">{msg}</span>}
        </div>
      )}
    </form>
  );
}

function SafetyPolicyCard({ fid, profile, admin, onSaved }: { fid: string; profile: Profile; admin: boolean; onSaved: (p: Profile) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const on = !!profile?.allowHardStopOverride;
  const grading = profile?.allergyGrading ?? 'CONFIRMED_SEVERE';
  async function save(change: { allowHardStopOverride?: boolean; allergyGrading?: string }) {
    if (!profile) return;
    setBusy(true);
    setErr(null);
    try {
      onSaved(await api<Profile>(`/facilities/${encodeURIComponent(fid)}/profile`, { method: 'PUT', body: { name: profile.name, phone: profile.phone ?? undefined, ...change } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card stack">
      <div className="row" style={{ alignItems: 'baseline' }}>
        <h3>Safety policy</h3>
        <span className="spacer" />
        <span className={`badge ${on ? 'warn' : 'neutral'}`}>{on ? 'Consultant override on' : 'Hard stops always block'}</span>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Hard-stop alerts (for example a confirmed severe allergy, a contraindicated diagnosis or a contraindicated interaction) normally
        block prescribing and dispensing. If this facility&apos;s policy allows it, a consultant can authorise an override: the pharmacist or
        prescriber records the consultant and a clinical reason, and each override is written to the audit log. Discontinued drugs can never be overridden.
      </p>
      <ErrorBox error={err} />
      <label className="row small" style={{ alignItems: 'center' }}>
        <input type="checkbox" checked={on} disabled={!admin || !profile || busy} onChange={(e) => void save({ allowHardStopOverride: e.target.checked })} />
        Let a consultant authorise overriding a hard stop at this facility
      </label>
      <label className="stack small" style={{ gap: 4 }}>
        <span>Allergy alerts</span>
        <select value={grading} disabled={!admin || !profile || busy} onChange={(e) => void save({ allergyGrading: e.target.value })}>
          <option value="CONFIRMED_SEVERE">Block only a confirmed severe allergy; warn for the rest</option>
          <option value="ANY_MATCH">Block any allergy to the drug or its class</option>
        </select>
      </label>
      <p className="small muted" style={{ margin: 0 }}>
        A drug in a class that may cross-react always gives a warning. CliniTrack follows this choice once it loads the next knowledge release.
      </p>
      {!profile && <p className="small muted" style={{ margin: 0 }}>Save the facility profile first.</p>}
    </div>
  );
}

/** What happens at dispensing when CliniTrack does not show a prescription's billing as clear. */
function BillingRuleCard({ fid, profile, admin, onSaved }: { fid: string; profile: Profile; admin: boolean; onSaved: (p: Profile) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save(billingRule: string) {
    if (!profile) return;
    setBusy(true);
    setErr(null);
    try {
      onSaved(await api<Profile>(`/facilities/${encodeURIComponent(fid)}/profile`, { method: 'PUT', body: { name: profile.name, phone: profile.phone ?? undefined, billingRule } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card stack">
      <h3>Billing before dispensing</h3>
      <p className="small muted" style={{ margin: 0 }}>
        PharmTrack asks CliniTrack whether a medicine is paid or covered before it is handed over. Over-the-counter sales always have to be paid first.
      </p>
      <ErrorBox error={err} />
      <label className="stack small" style={{ gap: 4 }}>
        <span>When a prescription is not paid or covered</span>
        <select value={profile?.billingRule ?? 'REQUIRE_REASON'} disabled={!admin || !profile || busy} onChange={(e) => void save(e.target.value)}>
          <option value="REQUIRE_REASON">Ask for a reason, and keep it with the bill</option>
          <option value="BLOCK">Do not dispense, except emergencies (STAT) with a reason</option>
          <option value="SHOW">Show it only</option>
        </select>
      </label>
      {!profile && <p className="small muted" style={{ margin: 0 }}>Save the facility profile first.</p>}
    </div>
  );
}

function SmsSection({ fid, data, error, admin, facility, reload }: { fid: string; data: Templates | null; error: string | null; admin: boolean; facility: { name?: string; phone?: string | null }; reload: () => Promise<void> }) {
  const [lang, setLang] = useState<Template['language']>('en');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const naming = data?.templates.filter((t) => t.namesMedicine) ?? [];

  async function hideAll() {
    setBusy(true);
    setErr(null);
    try {
      for (const t of naming) {
        await api('/sms-templates', { method: 'PUT', body: { facilityId: fid, purpose: t.purpose, language: t.language, body: t.privateBody } });
      }
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="row" style={{ alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0 }}>SMS wording</h2>
          <p className="small muted" style={{ margin: '2px 0 0' }}>Each patient gets messages in the language set in CliniTrack. Changes apply to messages queued from now on.</p>
        </div>
        <span className="spacer" />
        {admin && naming.length > 0 && (
          <button onClick={hideAll} disabled={busy}>Remove medicine names from all messages</button>
        )}
      </div>
      {naming.length > 0 ? (
        <div className="alert warn small">
          <strong>{naming.length} of {data?.templates.length} messages name the medicine.</strong> On a shared phone this tells others what the patient is treated for.
          The data protection review suggests wording without it.
        </div>
      ) : data ? (
        <div className="notice small">No message names the medicine.</div>
      ) : null}
      <ErrorBox error={error ?? err} />
      <div className="tabs" role="tablist">
        {LANGS.map(([l, title]) => (
          <button key={l} role="tab" aria-selected={lang === l} onClick={() => setLang(l)}>{title}</button>
        ))}
      </div>
      {data && (
        <p className="small muted" style={{ margin: 0 }}>
          Placeholders: {data.placeholders.map((p) => <code key={p} className="mono" style={{ marginRight: 8 }}>{`{{${p}}}`}</code>)}
        </p>
      )}
      {data?.templates.filter((t) => t.language === lang).map((t) => (
        <TemplateCard key={`${t.purpose}-${t.language}-${t.updatedAt}-${t.body}`} fid={fid} t={t} admin={admin} facility={facility} reload={reload} />
      ))}
    </div>
  );
}

function TemplateCard({ fid, t, admin, facility, reload }: { fid: string; t: Template; admin: boolean; facility: { name?: string; phone?: string | null }; reload: () => Promise<void> }) {
  const [body, setBody] = useState(t.body);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dirty = body.trim() !== t.body.trim();
  const text = preview(body, facility);
  const n = parts(text.length);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = (b: string) => run(() => api('/sms-templates', { method: 'PUT', body: { facilityId: fid, purpose: t.purpose, language: t.language, body: b } }));
  const reset = () => run(() => api(`/facilities/${encodeURIComponent(fid)}/sms-templates/${t.purpose}/${t.language}`, { method: 'DELETE' }));

  const [title, hint] = PURPOSE[t.purpose] ?? [t.purpose, ''];
  return (
    <div className="card stack">
      <div className="row" style={{ alignItems: 'center' }}>
        <div>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <p className="small muted" style={{ margin: 0 }}>{hint}</p>
        </div>
        <span className="spacer" />
        {/drugName/.test(body) && <span className="badge warn">Names the medicine</span>}
        <span className={`badge ${t.source === 'facility' ? 'info' : 'neutral'}`}>{SOURCE[t.source]}</span>
      </div>
      <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} maxLength={480} disabled={!admin} aria-label={`${title} wording`} />
      <div className="label-preview">
        <span className="small muted">Preview</span>
        <div>{text}</div>
        <span className={`small ${n > 1 ? '' : 'muted'}`}>{text.length} characters, {n} SMS{n > 1 ? ' (costs more)' : ''}</span>
      </div>
      <ErrorBox error={err} />
      {admin && (
        <div className="row">
          <button className="primary" disabled={busy || !dirty || body.trim().length < 10} onClick={() => save(body)}>Save</button>
          {dirty && <button disabled={busy} onClick={() => setBody(t.body)}>Undo changes</button>}
          {body.trim() !== t.privateBody && <button disabled={busy} onClick={() => setBody(t.privateBody)}>Use wording without the medicine</button>}
          {t.source === 'facility' && <button disabled={busy} onClick={reset}>Reset to default</button>}
        </div>
      )}
    </div>
  );
}

type Row = { a: string; b: string };

/** Marezi eQMS: the dispensing screen's queue panel, which calls Marezi through CliniTrack. */
function QueueCard({ fid, admin }: { fid: string; admin: boolean }) {
  const current = useApi<QueueSettings | null>(`/facilities/${encodeURIComponent(fid)}/queue-settings`);
  const [enabled, setEnabled] = useState(false);
  const [code, setCode] = useState('');
  const [poll, setPoll] = useState(8);
  const [counters, setCounters] = useState<Row[]>([]);
  const [points, setPoints] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const d = current.data;
    setEnabled(!!d?.enabled);
    setCode(d?.clinitrackCode ?? fid);
    setPoll(d?.pollSeconds ?? 8);
    setCounters(d?.counters.map((c) => ({ a: String(c.counterId), b: c.name })) ?? [{ a: '', b: '' }]);
    setPoints(d?.sendOnPoints.map((p) => ({ a: p.code, b: p.name })) ?? [{ a: 'CASH', b: 'Cashier' }]);
  }, [current.data, fid]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const saved = await api<QueueSettings>(`/facilities/${encodeURIComponent(fid)}/queue-settings`, {
        method: 'PUT',
        body: {
          enabled,
          clinitrackCode: code.trim(),
          pollSeconds: poll,
          counters: counters.filter((r) => r.a.trim()).map((r) => ({ counterId: Number(r.a), name: r.b.trim() || `Counter ${r.a.trim()}` })),
          sendOnPoints: points.filter((r) => r.a.trim()).map((r) => ({ code: r.a.trim(), name: r.b.trim() || r.a.trim() })),
        },
      });
      current.setData(saved);
      setMsg('Saved.');
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const rows = (list: Row[], set: (r: Row[]) => void, labels: [string, string], placeholder: [string, string], numeric: boolean) => (
    <div className="stack" style={{ gap: 8 }}>
      {list.map((r, i) => (
        <div className="row" key={i} style={{ alignItems: 'center' }}>
          <input aria-label={labels[0]} value={r.a} placeholder={placeholder[0]} inputMode={numeric ? 'numeric' : undefined} style={{ width: 110 }} disabled={!admin}
            onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, a: numeric ? e.target.value.replace(/\D/g, '') : e.target.value } : x)))} />
          <input aria-label={labels[1]} value={r.b} placeholder={placeholder[1]} style={{ flex: 1, minWidth: 160 }} maxLength={60} disabled={!admin}
            onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, b: e.target.value } : x)))} />
          {admin && <button type="button" className="link small" onClick={() => set(list.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      {admin && <button type="button" className="link small" style={{ justifySelf: 'start' }} onClick={() => set([...list, { a: '', b: '' }])}>Add another</button>}
    </div>
  );

  return (
    <form className="card stack" onSubmit={save} aria-label="Marezi queue">
      <div className="row" style={{ alignItems: 'baseline' }}>
        <h3>Marezi queue</h3>
        <span className="spacer" />
        {current.data ? <span className={`badge ${current.data.enabled ? 'ok' : 'neutral'}`}>{current.data.enabled ? 'Panel on' : 'Panel off'}</span> : <span className="badge neutral">Not set</span>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        When this facility&apos;s queues run on Marezi eQMS, the dispensing screen shows a queue panel: staff pick their counter, then call,
        recall, complete, park and send on Marezi tokens. PharmTrack never calls Marezi itself. Every call goes through CliniTrack with
        PharmTrack&apos;s CliniTrack token, and CliniTrack must route the pharmacy to PharmTrack and map these counters to it.
      </p>
      <ErrorBox error={current.error ?? err} />
      <label className="row small" style={{ alignItems: 'center' }}>
        <input type="checkbox" checked={enabled} disabled={!admin} onChange={(e) => setEnabled(e.target.checked)} />
        Show the Marezi queue panel on the dispensing screen
      </label>
      <div className="grid2">
        <Field label="Facility code at CliniTrack"><input value={code} onChange={(e) => setCode(e.target.value)} required maxLength={40} pattern="[A-Za-z0-9_-]+" disabled={!admin} /></Field>
        <Field label="Refresh every (seconds)"><input type="number" min={5} max={30} value={poll} onChange={(e) => setPoll(Number(e.target.value))} disabled={!admin} /></Field>
      </div>
      <div className="grid2">
        <div className="stack" style={{ gap: 6 }}>
          <span className="small muted">Pharmacy counters (Marezi counter number and the name staff see)</span>
          {rows(counters, setCounters, ['Marezi counter number', 'Counter name'], ['e.g. 21', 'e.g. Pharmacy window 1'], true)}
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="small muted">Send on to (CliniTrack service point code and name)</span>
          {rows(points, setPoints, ['Service point code', 'Service point name'], ['e.g. CASH', 'e.g. Cashier'], false)}
        </div>
      </div>
      {current.data && <p className="small muted" style={{ margin: 0 }}>Updated {dateTime(current.data.updatedAt)} by {current.data.updatedBy}.</p>}
      {admin ? (
        <div className="row" style={{ alignItems: 'center' }}>
          <button className="primary" disabled={busy || !code.trim()}>Save queue settings</button>
          {msg && <span className="small muted">{msg}</span>}
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>Only an administrator can change these.</p>
      )}
    </form>
  );
}
