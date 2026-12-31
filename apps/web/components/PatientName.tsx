import type { Patient } from '../lib/types';

/** Who a row is about: the name, else the file number, else the id for a patient CliniTrack never named. */
export function patientTitle(p: { patientId: string; patient?: Patient | null }) {
  return p.patient?.name || p.patient?.fileNumber || p.patientId;
}

/** "Akinyi Otieno · F-000123" on one line, for headings and labels. */
export function patientLine(p: { patientId: string; patient?: Patient | null }) {
  const title = patientTitle(p);
  return p.patient?.name && p.patient.fileNumber ? `${title} · ${p.patient.fileNumber}` : title;
}

/** The file number under a patient's name in a table. */
export function FileNumber({ patient }: { patient?: Patient | null }) {
  if (!patient?.name || !patient.fileNumber) return null;
  return <div className="mono small muted">{patient.fileNumber}</div>;
}
