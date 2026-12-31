'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ErrorBox } from '../../components/ui';
import { api } from '../../lib/api';
import type { PatientRef } from '../../lib/types';

export default function PatientLookup() {
  const router = useRouter();
  const [id, setId] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function open() {
    const typed = id.trim();
    if (!typed) return;
    setError(null);
    try {
      const { patients } = await api<{ patients: PatientRef[] }>(`/search?q=${encodeURIComponent(typed)}`);
      // Not dispensed to here yet: open what was typed, which may be a CliniTrack id with allergies only.
      router.push(`/patients/${encodeURIComponent(patients[0]?.patientId ?? typed)}`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="stack">
      <h1>Patients</h1>
      <p className="muted">Patients are registered in CliniTrack. Enter the full file number to see allergies, medicines and adverse reactions.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); void open(); }}>
        <input aria-label="File number" placeholder="e.g. DEMO/2026/000092" value={id} onChange={(e) => setId(e.target.value)} />
        <button className="primary">Open</button>
      </form>
      <ErrorBox error={error} />
    </section>
  );
}
