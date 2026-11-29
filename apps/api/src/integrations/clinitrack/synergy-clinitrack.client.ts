import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ClinitrackClient } from '../clinitrack.client';
import { callJson, IntegrationError } from '../http';
import { dispensedResource, envelope, notDispensedResource, returnedResource, SynergyEnvelope } from './fhir-messages';

/** Events of PharmTrack's own contract that CliniTrack's companion protocol has no message for. */
export const NOT_IN_COMPANION_PROTOCOL = ['prescription.accepted', 'drug.upserted', 'price.updated', 'allergy.recorded', 'adr.reported', 'report.submitted'];

type Line = { dispenseLineId: string; quantity: number; batchNumber: string; expiryDate: string; hptCode: string; atcCode: string; genericName?: string; strength?: string };

/**
 * PharmTrack's outbox events, sent to CliniTrack as CliniTrack expects them
 * (CLINITRACK_PROTOCOL=synergyone): one MedicationDispense message per order
 * item at `{CLINITRACK_BASE_URL}/integration/inbound/pharmtrack`.
 *
 * Each message id is derived from the outbox key and the order item, so a
 * retry after a partial failure resends only duplicates CliniTrack ignores.
 * What CliniTrack cannot take yet fails as not retryable (a dead letter on the
 * Integrations screen, with billing marked failed) rather than vanishing:
 * refill dispenses, and a top-up after a partial dispense (CliniTrack takes one
 * dispense per line). See docs/api/clinitrack-synergyone.md.
 */
@Injectable()
export class SynergyClinitrackClient extends ClinitrackClient {
  private readonly log = new Logger('CliniTrack');
  private readonly base = process.env.CLINITRACK_BASE_URL ?? 'http://localhost:4000/api/v1';
  private readonly token = process.env.CLINITRACK_TOKEN;

  constructor(private readonly prisma: PrismaService) {
    super();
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
    if (p.fillType === 'REFILL') {
      throw new IntegrationError('CliniTrack takes one dispense per prescription line, so a refill cannot be reported: bill it in CliniTrack.', undefined, false);
    }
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
    const topUps: string[] = [];
    for (const [itemId, g] of byItem) {
      if (!g.ref) continue; // not a CliniTrack order line
      // An earlier dispense of this line means CliniTrack already has it as dispensed.
      const earlier = await this.prisma.dispenseLine.count({ where: { prescriptionItemId: itemId, id: { notIn: g.lines.map((l) => l.dispenseLineId) } } });
      if (earlier > 0) {
        topUps.push(g.ref);
        continue;
      }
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
        }),
        p,
      );
    }
    if (topUps.length) {
      throw new IntegrationError(
        `CliniTrack already has line(s) ${topUps.join(', ')} as dispensed and takes no second dispense: bill the extra quantity in CliniTrack.`,
        undefined,
        false,
      );
    }
  }

  private async returned(p: Record<string, any>, key: string) {
    const line = await this.prisma.dispenseLine.findUnique({
      where: { id: p.dispenseLineId },
      select: { dispenseOrder: { select: { kind: true, prescription: { select: { externalId: true, patientId: true, encounterId: true } } } }, prescriptionItem: { select: { externalRef: true } }, drug: { select: { genericName: true, strength: true } } },
    });
    if (!line) throw new IntegrationError(`Dispense line ${p.dispenseLineId} not found`, undefined, false);
    const ref = line.prescriptionItem.externalRef;
    if (!ref) return;
    if (line.dispenseOrder.kind === 'REFILL') throw new IntegrationError('CliniTrack never had this refill, so its return cannot be reported: credit it in CliniTrack.', undefined, false);
    const rx = line.dispenseOrder.prescription;
    await this.send(
      'medication.returned',
      key,
      returnedResource(ref, this.whole(Number(p.quantity), ref), p.reason, { hptCode: p.hptCode, atcCode: p.atcCode, name: `${line.drug.genericName} ${line.drug.strength}` }),
      { prescriptionExternalId: rx.externalId, patientId: rx.patientId, encounterId: rx.encounterId },
    );
  }

  private async cancelled(p: Record<string, any>, key: string) {
    if (p.fillType === 'REFILL') return; // CliniTrack never had the refill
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
    return callJson<{ status?: string }>(this.base, 'POST', '/integration/inbound/pharmtrack', {
      idempotencyKey: messageId,
      token: this.token,
      headers: { 'content-type': 'application/fhir+json' },
      body: env,
    });
  }
}
