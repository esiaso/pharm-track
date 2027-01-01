import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ClinitrackClient } from '../clinitrack.client';
import { connection } from '../connectors/settings';
import { callJson, IntegrationError } from '../http';
import { allergyResource, OutgoingAllergy } from './allergy-messages';
import { ClinitrackBillingCalls, type SaleRequest } from './billing-calls';
import { adverseEventResource, dispensedResource, envelope, notDispensedResource, returnedResource, SynergyEnvelope } from './fhir-messages';

/** Events of PharmTrack's own contract that CliniTrack's companion protocol has no message for. */
export const NOT_IN_COMPANION_PROTOCOL = ['prescription.accepted', 'drug.upserted', 'price.updated', 'report.submitted'];

type Line = { dispenseLineId: string; quantity: number; batchNumber: string; expiryDate: string; hptCode: string; atcCode: string; genericName?: string; strength?: string };

/** The billing check of a dispense, as it goes with dispense.completed. */
export interface BillingCheckPayload {
  checkedAt: string;
  checkedBy: string;
  reason: string | null;
  items: { ref: string; state: string; clear: boolean }[];
}

/** What the pharmacist confirmed for one line. The reason goes only with the lines that needed it. */
function confirmationFor(check: BillingCheckPayload | undefined, ref: string) {
  const line = check?.items.find((i) => i.ref === ref);
  return check && line ? { state: line.state, checkedAt: check.checkedAt, checkedBy: check.checkedBy, reason: line.clear ? undefined : (check.reason ?? undefined) } : undefined;
}

/**
 * PharmTrack's outbox events, sent to CliniTrack as CliniTrack expects them
 * (CLINITRACK_PROTOCOL=synergyone): one MedicationDispense message per order
 * item at `{CLINITRACK_BASE_URL}/integration/inbound/pharmtrack`.
 *
 * Each message id is derived from the outbox key and the order item, so a
 * retry after a partial failure resends only duplicates CliniTrack ignores.
 * Every dispense of a CliniTrack line is sent: the first fill, a top-up after
 * a part fill, and each refill (marked with MedicationDispense.type RF). They
 * all name the CliniTrack order item the prescription line came from, and
 * CliniTrack bills each top-up and refill as its own charge. What CliniTrack
 * cannot take (part units) fails as not retryable: a dead letter on the
 * Integrations screen, with billing marked failed, rather than vanishing.
 * See docs/api/clinitrack-synergyone.md.
 */
@Injectable()
export class SynergyClinitrackClient extends ClinitrackClient {
  private readonly log = new Logger('CliniTrack');
  private readonly calls = new ClinitrackBillingCalls('/integration/inbound/pharmtrack');

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  billing(refs: string[]) {
    return this.calls.billing(refs);
  }
  customers(facilityCode: string, q: string) {
    return this.calls.customers(facilityCode, q);
  }
  sell(sale: SaleRequest) {
    return this.calls.sell(sale);
  }

  async deliverEvent(type: string, payload: unknown, idempotencyKey: string): Promise<{ reference?: string } | void> {
    const p = payload as Record<string, any>;
    switch (type) {
      case 'dispense.completed':
        return this.dispensed(p, idempotencyKey);
      case 'dispense.returned':
        return this.returned(p, idempotencyKey);
      case 'dispense.cancelled':
        return this.cancelled(p, idempotencyKey);
      case 'adr.reported':
      case 'adr.updated':
        return this.adverseReaction(p, idempotencyKey);
      case 'allergy.recorded':
        return this.allergy(p as OutgoingAllergy, idempotencyKey);
      default:
        if (NOT_IN_COMPANION_PROTOCOL.includes(type)) {
          this.log.debug(`${type} has no CliniTrack companion message; not sent.`);
          return;
        }
        throw new IntegrationError(`No CliniTrack companion message for ${type}`, undefined, false);
    }
  }

  private async dispensed(p: Record<string, any>, key: string) {
    const lines = (p.lines ?? []) as Line[];
    const refill = p.fillType === 'REFILL';
    const rows = await this.prisma.dispenseLine.findMany({
      where: { id: { in: lines.map((l) => l.dispenseLineId) } },
      select: { id: true, prescriptionItemId: true, prescriptionItem: { select: { externalRef: true } } },
    });
    const itemOf = new Map(rows.map((r) => [r.id, r]));
    const byItem = new Map<string, { ref: string | null; lines: Line[] }>();
    for (const l of lines) {
      const row = itemOf.get(l.dispenseLineId);
      if (!row) throw new IntegrationError(`Dispense line ${l.dispenseLineId} not found`, undefined, false);
      const g = byItem.get(row.prescriptionItemId) ?? { ref: row.prescriptionItem.externalRef, lines: [] };
      g.lines.push(l);
      byItem.set(row.prescriptionItemId, g);
    }
    // A refill names the same CliniTrack line as the first fill; CliniTrack tells a
    // first fill from a top-up by whether it already has the line as dispensed.
    // Every line is sent even when one is refused, so one bad line does not hold back
    // the bill for the rest. Accepted lines are marked billed at once; a retry resends
    // them under the same message id, which CliniTrack answers as a duplicate.
    const failures: { ref: string; error: unknown }[] = [];
    for (const g of byItem.values()) {
      if (!g.ref) continue; // not a CliniTrack order line
      try {
        await this.sendDispensed(g as { ref: string; lines: Line[] }, p, key, refill);
        await this.prisma.dispenseLine.updateMany({
          where: { id: { in: g.lines.map((l) => l.dispenseLineId) }, billingStatus: { in: ['PENDING', 'FAILED'] } },
          data: { billingStatus: 'SENT' },
        });
      } catch (e) {
        failures.push({ ref: g.ref, error: e });
      }
    }
    if (failures.length) {
      const retryable = failures.some((f) => !(f.error instanceof IntegrationError) || f.error.retryable);
      const status = failures.map((f) => (f.error instanceof IntegrationError ? f.error.status : undefined)).find((s) => s !== undefined);
      const msg = failures.map((f) => `line ${f.ref}: ${(f.error as Error).message}`).join('; ');
      throw new IntegrationError(`CliniTrack refused ${failures.length} of ${[...byItem.values()].filter((g) => g.ref).length} line(s): ${msg}`, status, retryable);
    }
  }

  private async sendDispensed(g: { ref: string; lines: Line[] }, p: Record<string, any>, key: string, refill: boolean) {
    const quantity = g.lines.reduce((s, l) => s + Number(l.quantity), 0);
    const sorted = [...g.lines].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
    const first = sorted[0];
    const others = sorted.slice(1).map((l) => `${l.batchNumber} (${l.quantity}, exp ${l.expiryDate})`);
    await this.send(
      'medication.dispensed',
      `${key}:${g.ref}`,
      dispensedResource({
        ref: g.ref,
        quantity: this.whole(quantity, g.ref),
        whenHandedOver: p.dispensedAt,
        batchNumber: first.batchNumber,
        expiryDate: first.expiryDate,
        performer: p.dispensedBy,
        medication: { hptCode: first.hptCode, atcCode: first.atcCode, name: [first.genericName, first.strength].filter(Boolean).join(' ') || undefined },
        note: others.length ? `Also from batch ${others.join(', ')}` : undefined,
        refill,
        billing: confirmationFor(p.billingCheck as BillingCheckPayload | undefined, g.ref),
      }),
      p,
    );
  }

  private async returned(p: Record<string, any>, key: string) {
    const line = await this.prisma.dispenseLine.findUnique({
      where: { id: p.dispenseLineId },
      select: { dispenseOrder: { select: { kind: true, prescription: { select: { externalId: true, patientId: true, encounterId: true } } } }, prescriptionItem: { select: { externalRef: true } }, drug: { select: { genericName: true, strength: true } } },
    });
    if (!line) throw new IntegrationError(`Dispense line ${p.dispenseLineId} not found`, undefined, false);
    const ref = line.prescriptionItem.externalRef;
    if (!ref) return;
    const rx = line.dispenseOrder.prescription;
    await this.send(
      'medication.returned',
      key,
      returnedResource(ref, this.whole(Number(p.quantity), ref), p.reason, { hptCode: p.hptCode, atcCode: p.atcCode, name: `${line.drug.genericName} ${line.drug.strength}` }),
      { prescriptionExternalId: rx.externalId, patientId: rx.patientId, encounterId: rx.encounterId },
    );
  }

  private async cancelled(p: Record<string, any>, key: string) {
    // CliniTrack has the line as dispensed by its first fill, so a refill not made changes nothing there.
    if (p.fillType === 'REFILL') return;
    const items = (p.items ?? []) as { prescriptionItemId: string; externalRef: string | null; hptCode: string; atcCode: string }[];
    const dispensed = await this.prisma.prescriptionItem.findMany({
      where: { id: { in: items.map((i) => i.prescriptionItemId) } },
      select: { id: true, quantityDispensed: true, cancelledAt: true },
    });
    const skip = new Set(dispensed.filter((d) => Number(d.quantityDispensed) > 0 || d.cancelledAt).map((d) => d.id));
    const rx = await this.prisma.prescription.findFirst({ where: { id: p.prescriptionId }, select: { patientId: true, encounterId: true } });
    for (const i of items) {
      if (!i.externalRef || skip.has(i.prescriptionItemId)) continue;
      await this.send('medication.not-dispensed', `${key}:${i.externalRef}`, notDispensedResource(i.externalRef, p.reason, { hptCode: i.hptCode, atcCode: i.atcCode }), {
        prescriptionExternalId: p.prescriptionExternalId,
        patientId: rx?.patientId,
        encounterId: rx?.encounterId,
      });
    }
  }

  /**
   * An adverse drug reaction, as `adverse-event.reported`, built from the
   * report as it stands now: CliniTrack keeps it as its own record and updates
   * it when the same report comes again (assessed, or filed with PPB). It names
   * the CliniTrack prescription line the drug was supplied on: the dispense
   * line's, or else the patient's latest CliniTrack line for that drug. A
   * reaction to a drug CliniTrack never prescribed has no line and is not sent.
   */
  private async adverseReaction(p: Record<string, any>, key: string) {
    const adr = await this.prisma.adverseDrugReaction.findUnique({ where: { id: p.adrId }, include: { drug: true } });
    if (!adr) throw new IntegrationError(`ADR ${p.adrId} not found`, undefined, false);
    const lineSelect = { prescriptionItem: { select: { externalRef: true } }, dispenseOrder: { select: { prescription: { select: { externalId: true } } } } } as const;
    const line =
      (adr.dispenseLineId ? await this.prisma.dispenseLine.findUnique({ where: { id: adr.dispenseLineId }, select: lineSelect }) : null) ??
      (await this.prisma.dispenseLine.findFirst({
        where: { drugId: adr.drugId, prescriptionItem: { externalRef: { not: null } }, dispenseOrder: { prescription: { patientId: adr.patientId } } },
        orderBy: { dispensedAt: 'desc' },
        select: lineSelect,
      }));
    const ref = line?.prescriptionItem.externalRef;
    if (!ref) {
      this.log.debug(`ADR ${adr.id}: no CliniTrack prescription line for ${adr.drug.genericName}; not sent.`);
      return;
    }
    await this.send(
      'adverse-event.reported',
      key,
      adverseEventResource({
        id: adr.id,
        ref,
        description: adr.description,
        onsetDate: adr.onsetDate.toISOString(),
        seriousness: adr.seriousness,
        outcome: adr.outcome,
        causality: adr.causality,
        actionTaken: adr.actionTaken,
        ppbReference: adr.ppbReference,
        reportedBy: adr.reportedBy,
        medication: { hptCode: adr.drug.hptCode, atcCode: adr.drug.atcCode ?? undefined, name: [adr.drug.genericName, adr.drug.strength].filter(Boolean).join(' ') },
      }),
      { prescriptionExternalId: line?.dispenseOrder.prescription.externalId, patientId: adr.patientId, encounterId: adr.encounterId },
    );
  }

  /**
   * An allergy recorded or changed by the pharmacy. CliniTrack takes it for a
   * patient it has sent an order for; no other patient is known there.
   */
  private async allergy(a: OutgoingAllergy, key: string) {
    const [rx, row] = await Promise.all([
      this.prisma.prescription.findFirst({ where: { patientId: a.patientId }, orderBy: { signedAt: 'desc' }, select: { externalId: true, encounterId: true } }),
      this.prisma.allergy.findUnique({ where: { id: a.allergyId }, select: { recordedBy: true } }),
    ]);
    if (!rx) {
      this.log.debug(`Allergy ${a.allergyId}: CliniTrack has sent no order for the patient; not sent.`);
      return;
    }
    const by = row ? await this.prisma.staffMember.findFirst({ where: { OR: [{ id: row.recordedBy }, { username: row.recordedBy }] }, select: { name: true } }) : null;
    await this.send('allergy.recorded', key, allergyResource(a, by?.name ?? row?.recordedBy), { prescriptionExternalId: rx.externalId, patientId: a.patientId, encounterId: rx.encounterId });
  }

  private whole(q: number, ref: string) {
    if (!Number.isInteger(q) || q < 1) throw new IntegrationError(`CliniTrack takes whole units only; line ${ref} has ${q}.`, undefined, false);
    return q;
  }

  private send(type: string, messageId: string, resource: Record<string, unknown>, p: Record<string, any>) {
    const env: SynergyEnvelope = envelope(type, messageId, resource, {
      orderId: p.prescriptionExternalId ?? null,
      encounterId: p.encounterId ?? null,
      patientId: p.patientId ?? null,
    });
    const { baseUrl, secret } = connection('CLINITRACK');
    return callJson<{ status?: string }>(baseUrl, 'POST', '/integration/inbound/pharmtrack', {
      idempotencyKey: messageId,
      token: secret,
      // CliniTrack's body parser reads application/json only; FHIR JSON sent as fhir+json arrives empty (422).
      headers: { 'content-type': 'application/json' },
      body: env,
    });
  }
}
