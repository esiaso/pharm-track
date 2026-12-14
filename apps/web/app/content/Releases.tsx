'use client';

import { useState } from 'react';
import { Badge, Empty, ErrorBox, Field } from '../../components/ui';
import { api, download, useApi } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { hasRole, useSession } from '../../lib/session';
import { KIND_LABEL } from './ImportResult';

type Release = { id: string; version: string; createdAt: string; createdBy: string; reason: string; rowCounts: Record<string, number>; sha256: string; status: string; withdrawnBy: string | null; withdrawnAt: string | null };
type Preview = {
  version: string;
  rowCounts: Record<string, number>;
  superseded: { kind: string; key: string; ruleRef: string; keptRuleRefs: string[] }[];
  sources: { kind: string; name: string; source: string; version: string; tier: string }[];
  changedSinceLatest: boolean;
  latestVersion: string | null;
};

const counts = (c: Record<string, number>) =>
  Object.entries(c)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${KIND_LABEL[k]?.toLowerCase() ?? k}`)
    .join(', ') || 'no rules';

/**
 * Knowledge releases (DSS): a numbered, unchangeable copy of every active
 * safety rule. CliniTrack loads releases so both systems check prescriptions
 * against the same rules.
 */
export function ReleasesTab() {
  const { session } = useSession();
  const pharmacist = hasRole(session, 'PHARMACIST');
  const list = useApi<Release[]>('/dss/knowledge/releases');
  const preview = useApi<Preview>(pharmacist ? '/dss/knowledge/releases/preview' : null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [withdrawReason, setWithdrawReason] = useState('');

  async function act(fn: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(message);
      setReason('');
      await Promise.all([list.reload(), preview.reload()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const p = preview.data;
  return (
    <div className="stack">
      <p className="muted">
        A knowledge release is a numbered copy of every active safety rule, with a fingerprint (sha256). CliniTrack loads the latest release, so the prescription pad and the pharmacy check against the same rules. Where two sources hold the same rule, the release keeps the facility MTC rule, then the national one, then the licensed knowledge base.
      </p>
      {pharmacist && (
        <div className="card stack">
          <h3>Publish a release</h3>
          <ErrorBox error={preview.error} />
          {p && (
            <>
              <p>
                Release <strong className="mono">{p.version}</strong> would hold {counts(p.rowCounts)} from {p.sources.length} source{p.sources.length === 1 ? '' : 's'}.
                {p.superseded.length > 0 && <> {p.superseded.length} rule{p.superseded.length === 1 ? ' is' : 's are'} left out because a higher source holds the same rule.</>}
              </p>
              {!p.changedSinceLatest && <p className="small muted">Nothing has changed since release {p.latestVersion}.</p>}
            </>
          )}
          <Field label="Why this release (kept on the release and in the audit log)">
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. MTC interaction list December 2026 activated" />
          </Field>
          <div className="row">
            <button className="primary" disabled={busy || reason.trim().length < 5 || !p?.changedSinceLatest} onClick={() => void act(() => api('/dss/knowledge/releases', { body: { reason } }), 'Release published.')}>
              Publish release
            </button>
          </div>
          {done && <div className="notice">{done}</div>}
          <ErrorBox error={error} />
        </div>
      )}

      <div className="row">
        <h3>Releases</h3>
        <span className="spacer" />
        <button onClick={() => void list.reload()}>Refresh</button>
      </div>
      <ErrorBox error={list.error} />
      <div className="table-wrap">
        <table>
          <thead><tr><th>Version</th><th>Status</th><th>Rules</th><th>Why</th><th>Published</th><th>Fingerprint</th><th /></tr></thead>
          <tbody>
            {(list.data ?? []).map((r) => (
              <tr key={r.id}>
                <td className="mono">{r.version}</td>
                <td><Badge value={r.status} /></td>
                <td className="small">{counts(r.rowCounts)}</td>
                <td className="small">{r.reason}</td>
                <td className="small">{r.createdBy}<br />{dateTime(r.createdAt)}</td>
                <td className="mono small" title={r.sha256}>{r.sha256.slice(0, 12)}…</td>
                <td className="row">
                  <button className="link" onClick={() => download(`/dss/knowledge/releases/${r.version}`, `knowledge-release-${r.version}.json`).catch((e) => setError((e as Error).message))}>Download</button>
                  {pharmacist && r.status === 'PUBLISHED' && withdrawing !== r.version && (
                    <button className="link" disabled={busy} onClick={() => { setWithdrawing(r.version); setWithdrawReason(''); }}>Withdraw</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data && list.data.length === 0 && <Empty>No release published yet.</Empty>}
      </div>
      {withdrawing && (
        <div className="card stack">
          <h3>Withdraw release {withdrawing}</h3>
          <p className="small muted">CliniTrack will no longer be offered this release; the one before it becomes the latest. The release stays on record.</p>
          <Field label="Why withdraw it"><input value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} /></Field>
          <div className="row">
            <button
              className="danger"
              disabled={busy || withdrawReason.trim().length < 5}
              onClick={() => void act(() => api(`/dss/knowledge/releases/${withdrawing}/withdraw`, { body: { reason: withdrawReason.trim() } }), `Release ${withdrawing} withdrawn.`).then(() => setWithdrawing(null))}
            >
              Withdraw {withdrawing}
            </button>
            <button onClick={() => setWithdrawing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
