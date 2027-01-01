'use client';

import { KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useApi } from '../lib/api';
import type { Drug } from '../lib/types';

export type PickedCode = { code: string; name: string };
type Kind = 'hpt' | 'atc' | 'atc-substance';

const PATH: Record<Kind, string> = { hpt: '/formulary/drugs?limit=20&includeInactive=true&q=', atc: '/formulary/atc?q=', 'atc-substance': '/formulary/atc?level=5&q=' };
const nameOf = (r: Partial<Drug> & { name?: string }) => r.name ?? [r.genericName, r.strength, r.dosageForm?.toLowerCase()].filter(Boolean).join(' ');

/**
 * A code field that is searched by name: HPT codes of the medicines in the
 * formulary, or WHO ATC codes (classes and substances, or substances only).
 * A code typed by hand is taken as it is; the API checks it.
 */
export function CodeLookup({ kind, label, name, defaultValue = '', required, placeholder, onPick }: {
  kind: Kind;
  label: string;
  name: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
  onPick?: (p: PickedCode) => void;
}) {
  const id = useId();
  const [text, setText] = useState(defaultValue);
  const [picked, setPicked] = useState<PickedCode | null>(null);
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const wanted = open && term.length > 1 && term === text.trim();
  const found = useApi<(Partial<Drug> & { code?: string; name?: string })[]>(wanted ? PATH[kind] + encodeURIComponent(term) : null);
  const hits = (wanted && !found.loading && found.data ? found.data : []).map((r) => ({ code: (r.code ?? r.hptCode)!, name: nameOf(r), brands: r.brandNames?.join(', ') }));

  function pick(h: PickedCode) {
    setText(h.code);
    setPicked({ code: h.code, name: h.name });
    setOpen(false);
    setAt(-1);
    onPick?.({ code: h.code, name: h.name });
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') setOpen(false);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (!hits.length) return;
      const next = e.key === 'ArrowDown' ? (at + 1) % hits.length : (at <= 0 ? hits.length : at) - 1;
      setAt(next);
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && open && hits[at]) {
      e.preventDefault();
      pick(hits[at]);
    }
  }

  return (
    <div className="field code-lookup">
      <label htmlFor={id}>{label}</label>
      <input
        id={id} name={name} required={required} value={text} autoComplete="off" role="combobox" aria-expanded={open && term.length > 1} aria-controls={`${id}-list`} aria-autocomplete="list"
        aria-activedescendant={open && hits[at] ? `${id}-${at}` : undefined} aria-describedby={picked ? `${id}-name` : undefined}
        placeholder={placeholder ?? 'Search by name or code'}
        onChange={(e) => { setText(e.target.value); setPicked(null); setOpen(true); setAt(-1); }}
        onBlur={() => setOpen(false)} onKeyDown={onKey}
      />
      {picked && <span id={`${id}-name`} className="small">{picked.name}</span>}
      {open && term.length > 1 && (
        <ul id={`${id}-list`} ref={list} role="listbox" aria-label={`${label}: matches`} className="code-lookup-list card" onMouseDown={(e) => e.preventDefault()}>
          {hits.map((h, i) => (
            <li key={h.code} id={`${id}-${i}`} role="option" aria-selected={i === at} onClick={() => pick(h)}>
              <span className="mono">{h.code}</span> {h.name}{h.brands && <span className="muted"> ({h.brands})</span>}
            </li>
          ))}
          {wanted && found.error && <li className="muted">Could not search: {found.error}</li>}
          {wanted && !found.loading && found.data?.length === 0 && <li className="muted">{kind === 'hpt' ? 'No medicine in the formulary matches.' : 'No loaded ATC code matches.'}</li>}
        </ul>
      )}
    </div>
  );
}
