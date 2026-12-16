/**
 * The facilities set up under Administration > Facilities, kept in memory so
 * the synchronous lookups (CliniTrack facility codes, default pharmacy, FHIR
 * MFL codes) can use them. Loaded at start-up and after every change, and
 * read again every minute so the jobs worker sees changes made in the API.
 * Environment settings (CLINITRACK_FACILITIES, CLINITRACK_STORES,
 * FHIR_FACILITIES) still win where they name a facility.
 */
export interface RegisteredFacility {
  id: string;
  name: string;
  mflCode: string | null;
  hmisConnector: string;
  hmisFacilityCode: string | null;
  active: boolean;
  /** The active pharmacy that fills HMIS orders by default. */
  defaultPharmacyId: string | null;
}

let facilities = new Map<string, RegisteredFacility>();

export function setRegisteredFacilities(list: RegisteredFacility[]) {
  facilities = new Map(list.map((f) => [f.id, f]));
}

export function registeredFacility(id: string): RegisteredFacility | undefined {
  return facilities.get(id);
}

/** The PharmTrack facility whose HMIS code is `code`, if one is set up. */
export function facilityByHmisCode(code: string): RegisteredFacility | undefined {
  for (const f of facilities.values()) if (f.active && f.hmisFacilityCode === code) return f;
  return undefined;
}
