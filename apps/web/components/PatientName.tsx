import Link from 'next/link';
import type { PatientRef } from '../lib/types';

/** The patient's full name; the file number, then CliniTrack's id, stand in when CliniTrack has not sent one. */
export const patientName = (p: PatientRef) => p.patientName || p.patientFileNumber || p.patientId;

/** Name with the file number under it. Links to the patient unless `href` says otherwise. */
export function PatientLink({ p, href }: { p: PatientRef; href?: string }) {
  return (
    <>
      <Link href={href ?? `/patients/${encodeURIComponent(p.patientId)}`}>{patientName(p)}</Link>
      {p.patientName && p.patientFileNumber && <div className="small muted">File {p.patientFileNumber}</div>}
    </>
  );
}
