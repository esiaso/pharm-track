import { SynergyClinitrackClient } from './synergy-clinitrack.client';

describe('SynergyClinitrackClient', () => {
  const realFetch = global.fetch;
  let sent: any[];
  beforeEach(() => {
    sent = [];
    global.fetch = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('{"status":"processed"}', { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => {
    global.fetch = realFetch;
  });

  const line = (id: string, quantity: number, batchNumber: string, expiryDate: string) => ({ dispenseLineId: id, quantity, batchNumber, expiryDate, hptCode: 'GE10002', atcCode: 'A10BA02' });
  const prisma = (earlier = 0) =>
    ({
      dispenseLine: {
        findMany: async () => [
          { id: 'l1', prescriptionItemId: 'pi-1', prescriptionItem: { externalRef: 'ct-item-1' } },
          { id: 'l2', prescriptionItemId: 'pi-1', prescriptionItem: { externalRef: 'ct-item-1' } },
        ],
        count: async () => earlier,
        updateMany: async () => ({ count: 0 }),
      },
    }) as any;
  const payload = { fillType: 'INITIAL', prescriptionExternalId: 'ct-order-1', patientId: 'p', encounterId: 'e', dispensedAt: '2026-11-29T08:00:00Z', dispensedBy: 'u-1', lines: [line('l2', 10, 'LATE', '2028-01-31'), line('l1', 50, 'SOON', '2027-02-28')] };

  it('sends one message per CliniTrack line, with the total and the earliest batch', async () => {
    await new SynergyClinitrackClient(prisma()).deliverEvent('dispense.completed', payload, 'dispense.completed:ev-1');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ messageId: 'dispense.completed:ev-1:ct-item-1', type: 'medication.dispensed', correlation: { orderId: 'ct-order-1' } });
    expect(sent[0].resource.quantity.value).toBe(60);
    expect(sent[0].resource.contained[0].batch).toEqual({ lotNumber: 'SOON', expirationDate: '2027-02-28' });
    expect(sent[0].resource.note[0].text).toMatch(/LATE \(10/);
  });

  it('carries what the pharmacist saw of the bill, with the reason only when the line was not clear', async () => {
    const check = (clear: boolean) => ({ ...payload, billingCheck: { checkedAt: '2026-11-29T07:59:00Z', checkedBy: 'Akinyi', reason: 'Pays on discharge', items: [{ ref: 'ct-item-1', state: clear ? 'PAID' : 'UNPAID', clear }] } });
    await new SynergyClinitrackClient(prisma()).deliverEvent('dispense.completed', check(false), 'k1');
    await new SynergyClinitrackClient(prisma()).deliverEvent('dispense.completed', check(true), 'k2');
    const at = [{ url: 'checkedAt', valueDateTime: '2026-11-29T07:59:00Z' }, { url: 'checkedBy', valueString: 'Akinyi' }];
    expect(sent[0].resource.extension).toEqual([
      { url: 'https://pharmtrack.synergyone.ke/fhir/StructureDefinition/billing-confirmation', extension: [{ url: 'state', valueCode: 'UNPAID' }, ...at, { url: 'reason', valueString: 'Pays on discharge' }] },
    ]);
    expect(sent[1].resource.extension[0].extension).toEqual([{ url: 'state', valueCode: 'PAID' }, ...at]);
  });

  it('bills every line it can when CliniTrack refuses one, then fails with the refused line only', async () => {
    global.fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      return body.messageId.endsWith(':ct-item-1')
        ? new Response('{"message":"only 14 still to be dispensed"}', { status: 422 })
        : new Response('{"status":"processed"}', { status: 200 });
    }) as typeof fetch;
    const billed: string[][] = [];
    const db = {
      dispenseLine: {
        findMany: async () => [
          { id: 'l1', prescriptionItemId: 'pi-1', prescriptionItem: { externalRef: 'ct-item-1' } },
          { id: 'l3', prescriptionItemId: 'pi-2', prescriptionItem: { externalRef: 'ct-item-2' } },
        ],
        updateMany: async (q: any) => {
          billed.push(q.where.id.in);
          return { count: 1 };
        },
      },
    } as any;
    const two = { ...payload, lines: [line('l1', 15, 'SOON', '2027-02-28'), { ...line('l3', 10, 'P1', '2027-05-31'), hptCode: 'GE10177' }] };
    const err = await new SynergyClinitrackClient(db).deliverEvent('dispense.completed', two, 'dispense.completed:ev-9').catch((e) => e);
    expect(sent.map((m) => m.messageId)).toEqual(['dispense.completed:ev-9:ct-item-1', 'dispense.completed:ev-9:ct-item-2']);
    expect(billed).toEqual([['l3']]);
    expect(err).toMatchObject({ retryable: false, status: 422 });
    expect(err.message).toMatch(/refused 1 of 2 line\(s\): line ct-item-1/);
  });

  it('sends a top-up as another dispense of the line, and a refill marked RF', async () => {
    await new SynergyClinitrackClient(prisma(1)).deliverEvent('dispense.completed', payload, 'dispense.completed:ev-2');
    await new SynergyClinitrackClient(prisma(2)).deliverEvent('dispense.completed', { ...payload, fillType: 'REFILL', fillSequence: 1 }, 'dispense.completed:ev-3');
    expect(sent.map((m) => m.messageId)).toEqual(['dispense.completed:ev-2:ct-item-1', 'dispense.completed:ev-3:ct-item-1']);
    expect(sent.map((m) => m.type)).toEqual(['medication.dispensed', 'medication.dispensed']);
    expect(sent[0].resource.type).toBeUndefined();
    expect(sent[1].resource).toMatchObject({ authorizingPrescription: [{ reference: 'MedicationRequest/ct-item-1' }], quantity: { value: 60 }, type: { coding: [{ code: 'RF' }] } });
  });

  it('sends the return of refill medicine, and nothing for a refill cancelled', async () => {
    const db = {
      dispenseLine: {
        findUnique: async () => ({
          dispenseOrder: { kind: 'REFILL', prescription: { externalId: 'ct-order-1', patientId: 'p', encounterId: 'e' } },
          prescriptionItem: { externalRef: 'ct-item-1' },
          drug: { genericName: 'Metformin', strength: '500 mg' },
        }),
      },
    } as any;
    await new SynergyClinitrackClient(db).deliverEvent('dispense.returned', { dispenseLineId: 'l9', quantity: 4, reason: 'Stopped', hptCode: 'GE10002', atcCode: 'A10BA02' }, 'dispense.returned:ev-4');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'medication.returned', resource: { quantity: { value: 4 }, authorizingPrescription: [{ reference: 'MedicationRequest/ct-item-1' }] } });
    await new SynergyClinitrackClient(db).deliverEvent('dispense.cancelled', { fillType: 'REFILL', items: [{ prescriptionItemId: 'pi-1', externalRef: 'ct-item-1' }] }, 'k');
    expect(sent).toHaveLength(1);
  });

  it('does not send events CliniTrack has no message for', async () => {
    await new SynergyClinitrackClient(prisma()).deliverEvent('drug.upserted', {}, 'k');
    await expect(new SynergyClinitrackClient(prisma()).deliverEvent('made.up', {}, 'k')).rejects.toMatchObject({ retryable: false });
    expect(sent).toHaveLength(0);
  });

  it('refuses part units', async () => {
    const half = { ...payload, lines: [line('l1', 0.5, 'SOON', '2027-02-28')] };
    await expect(new SynergyClinitrackClient(prisma()).deliverEvent('dispense.completed', half, 'k')).rejects.toThrow(/whole units/);
  });
});
