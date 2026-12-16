export enum Role {
  PRESCRIBER = 'PRESCRIBER',
  PHARMACIST = 'PHARMACIST',
  PHARMACY_TECHNICIAN = 'PHARMACY_TECHNICIAN',
  STORE_KEEPER = 'STORE_KEEPER',
  /** Facility administrator: manages the users and reports of their own facility. */
  FACILITY_ADMIN = 'FACILITY_ADMIN',
  /** System administrator: every permission, at every facility, and Administration > Facilities. */
  ADMINISTRATOR = 'ADMINISTRATOR',
  /** Service-to-service calls from CliniTrack / SupplyTrack. */
  SYSTEM = 'SYSTEM',
}

export interface Actor {
  id: string;
  roles: Role[];
  facilityId?: string;
  /** Signed in through SynergyOne ID or a PharmTrack password, and matched to PharmTrack's staff list. */
  staff?: { id: string; name: string; facilityIds: string[]; storeId?: string | null };
}
