// Shapes returned by the PharmTrack API (only the fields the web app uses).
export type Severity = 'INFO' | 'WARNING' | 'HARD_STOP';

export interface Drug {
  id: string;
  hptCode: string;
  atcCode: string;
  genericName: string;
  brandNames: string[];
  strength: string;
  strengthValue: string | null;
  strengthUnit: string | null;
  dosageForm: string;
  route: string;
  packSize: number;
  unitOfIssue: string;
  controlledSchedule: string;
  formularyStatus: string;
  pregnancyRisk: string;
  lactationRisk: string;
  substitutionGroupId: string | null;
  /** May be sold without a prescription. */
  overTheCounter: boolean;
  version: number;
  facilityStatus?: string | null;
  /** SupplyTrack's item codes of this drug. */
  internalCodes?: string[];
}

export interface Alert {
  key: string;
  itemRef: string;
  type: string;
  severity: Severity;
  message: string;
}

export interface StoredAlert {
  id: string;
  stage: 'PRESCRIBING' | 'VERIFICATION';
  alertKey: string;
  type: string;
  severity: Severity;
  message: string;
  overriddenBy: string | null;
  overrideReason: string | null;
  overrideAuthorisedBy?: string | null;
  raisedAt: string;
}

export interface PrescriptionItem {
  id: string;
  drugId: string;
  drug: Drug;
  atcCode: string;
  hptCode: string;
  dose: string;
  doseUnit: string;
  frequency: string;
  route: string;
  durationDays: number;
  quantity: string;
  refillsAuthorised: number;
  instructions: string | null;
  safetyAlerts: StoredAlert[];
}

export interface DispenseLine {
  id: string;
  prescriptionItemId: string;
  drugId: string;
  hptCode: string;
  atcCode: string;
  quantity: string;
  quantityReturned: string;
  batchNumber: string;
  expiryDate: string;
  unitPrice: string;
  currency: string;
  labelText: string | null;
  counsellingNotes: string | null;
  substitutionNote: string | null;
  dispensedBy: string;
  dispensedAt: string;
  billingRef: string | null;
  billingStatus: string;
  controlledEntry: { witnessedBy: string; dispensedBy: string } | null;
}

/** A patient's name and file number, as CliniTrack sent them; null when it never did. */
export interface Patient {
  name: string | null;
  fileNumber: string | null;
}

export interface DispenseOrder {
  id: string;
  prescriptionId: string;
  kind: 'INITIAL' | 'REFILL';
  fillSequence: number;
  facilityId: string;
  storeId: string;
  priority: 'STAT' | 'URGENT' | 'ROUTINE';
  status: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  refillSchedule: RefillSchedule | null;
  prescription: {
    id: string;
    externalId: string;
    patientId: string;
    patient?: Patient | null;
    encounterId: string;
    prescriberId: string;
    facilityId: string;
    status: string;
    signedAt: string;
    clinicalContext: Record<string, unknown> | null;
    channel: 'PRESCRIBED' | 'OTC';
    orderNumber: string | null;
    cashierTicket: string | null;
    items: PrescriptionItem[];
  };
  lines: DispenseLine[];
  billingChecks: { id: string; outcome: string; reason: string | null; checkedBy: string; checkedByName: string | null; checkedAt: string }[];
}

export interface Receipt {
  number: string | null;
  method: string;
  at: string;
}

/** Live billing in CliniTrack of what is left to dispense (GET /dispensing/orders/:id/billing). */
export interface OrderBilling {
  outcome: 'CLEAR' | 'NOT_CLEAR' | 'UNKNOWN' | 'NOT_SUPPORTED';
  checkedAt: string;
  rule: 'REQUIRE_REASON' | 'BLOCK' | 'SHOW';
  reasonAllowed: boolean;
  lines: { prescriptionItemId: string; state: string; clear: boolean; message: string; patientKes: number; dueKes: number; receipts: Receipt[] }[];
}

/** A medicine sale without a prescription (GET /otc/sales). */
export interface OtcSale {
  saleId: string;
  dispenseOrderId: string | null;
  status: string;
  orderNumber: string | null;
  cashierTicket: string | null;
  soldAt: string;
  patientId: string;
  patient?: Patient | null;
  items: { id: string; name: string; quantity: number; unitOfIssue: string }[];
  billing: { paid: boolean; patientKes: number; dueKes: number; unpriced: boolean; receipts: Receipt[] } | null;
}

/** Live SupplyTrack stock of a medicine in the order's store (GET /dispensing/orders/:id/stock). */
export interface StockOption {
  hptCode: string;
  drugId: string;
  substitute: boolean;
  status: 'OK' | 'LOW' | 'OUT' | 'UNTRACKED' | 'UNKNOWN';
  available: number | null;
  usable: number | null;
  nearestExpiry: string | null;
  message?: string;
}

export interface OrderStock {
  storeId: string;
  checkedAt: string;
  items: { prescriptionItemId: string; needed: number; options: StockOption[] }[];
}

/** What a pharmacy store holds of a medicine (GET /dispensing/stock). Null when SupplyTrack does not say. */
export interface StoreStock {
  available: number | null;
  batches: { batchNumber: string; expiryDate: string; quantity: number }[] | null;
}

/** A dispensed line that can still come back (GET /dispensing/returnable). */
export interface ReturnableLine {
  dispenseLineId: string;
  dispenseOrderId: string;
  patientId: string;
  patient?: Patient | null;
  prescriptionExternalId: string;
  storeId: string;
  genericName: string;
  strength: string;
  unitOfIssue: string;
  hptCode: string;
  batchNumber: string;
  expiryDate: string;
  dispensedAt: string;
  quantity: number;
  quantityReturned: number;
  returnable: number;
  controlled: boolean;
  restocks: boolean;
}

export interface QueueOrder {
  id: string;
  kind: 'INITIAL' | 'REFILL';
  fillSequence: number;
  priority: string;
  status: string;
  createdAt: string;
  prescription: { patientId: string; patient?: Patient | null; externalId: string; prescriberId: string; queueTokenNumber?: string | null; channel?: 'PRESCRIBED' | 'OTC'; orderNumber?: string | null };
}

/** An open fill a Marezi token is matched to. */
export interface QueueOrderRef {
  orderId: string;
  externalId: string;
  patientId: string;
  patient?: Patient | null;
  status: string;
  kind: 'INITIAL' | 'REFILL';
  fillSequence: number;
  storeId: string;
}

export interface QueueCounter {
  counterId: number;
  name: string;
}

/** The Marezi eQMS panel on the dispensing screen (GET /queue). */
export type QueuePanelData =
  | { on: false }
  | {
      on: true;
      pollSeconds: number;
      counters: QueueCounter[];
      sendOnPoints: Array<{ code: string; name: string }>;
      counter: QueueCounter | null;
      servicePoint: { code: string; name: string } | null;
      serving: {
        tokenId: number;
        tokenNumber: string | null;
        fileNumber: string | null;
        ticket: string | null;
        encounterId: string | null;
        since: string;
        calledBy: string;
        patientId: string | null;
        orders: QueueOrderRef[];
      } | null;
      waiting: Array<{ tokenId: number | null; tokenNumber: string; waitMinutes: number | null; fileNumber: string | null; ticket: string | null; orders: QueueOrderRef[] }>;
      held: Array<{ tokenId: number; tokenNumber: string; state: string; ticket: string | null; orders: QueueOrderRef[] }>;
      error: string | null;
    };

export interface QueueSettings {
  facilityId: string;
  enabled: boolean;
  clinitrackCode: string;
  counters: QueueCounter[];
  sendOnPoints: Array<{ code: string; name: string }>;
  pollSeconds: number;
  updatedBy: string;
  updatedAt: string;
}

export interface RefillSchedule {
  id: string;
  prescriptionItemId: string;
  patientId: string;
  patient?: Patient | null;
  facilityId: string;
  refillsAuthorised: number;
  refillsUsed: number;
  lastDispensedAt: string | null;
  nextDueDate: string | null;
  earliestRefillDate: string | null;
  graceDays: number;
  expiresAt: string;
  status: string;
  prescriptionItem?: PrescriptionItem & { prescription?: { externalId: string; storeId: string } };
}

export interface Notification {
  id: string;
  purpose: string;
  status: string;
  body: string;
  toAddress: string | null;
  createdAt: string;
  sentAt: string | null;
  lastError: string | null;
}

export interface Allergy {
  id: string;
  agentType: string;
  agentText: string;
  drugId: string | null;
  atcPrefix: string | null;
  reaction: string | null;
  severity: string;
  verificationStatus: string;
  status: string;
  source: string;
  recordedAt: string;
}

export interface RefillSummary {
  facilityId: string | null;
  counts: Record<'UPCOMING' | 'DUE' | 'OVERDUE' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED', number>;
  /** Upcoming, due and overdue together. */
  open: number;
}
