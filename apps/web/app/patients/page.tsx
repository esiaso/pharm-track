'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';

export default function PatientLookup() {
  const router = useRouter();
  const { session } = useSession();
  const [number, setNumber] = useState('');
  const [busy, setBusy] = useState(false);

  async function open(term: string) {
    setBusy(true);
    // Not found (or the role may not search): open what was typed as a CliniTrack patient id.
    const id = await api<{ patients: { patientId: string }[] }>(`/search?q=${encodeURIComponent(term)}&facilityId=${encodeURIComponent(session.facilityId)}`)
      .then((r) => r.patients[0]?.patientId ?? term)
      .catch(() => term);
    router.push(`/patients/${encodeURIComponent(id)}`);
  }

  return (
    <section className="stack">
      <h1>Patients</h1>
      <p className="muted">Patients are registered in CliniTrack. Enter the patient’s file number to see allergies, medicines and adverse reactions.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (number.trim()) void open(number.trim()); }}>
        <input aria-label="File number" placeholder="Full file number" value={number} onChange={(e) => setNumber(e.target.value)} />
        <button className="primary" disabled={busy}>Open</button>
      </form>
    </section>
  );
}
