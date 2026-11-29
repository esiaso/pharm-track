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

  it('fails refills and top-ups as not retryable, since CliniTrack takes one dispense per line', async () => {
    await expect(new SynergyClinitrackClient(prisma()).deliverEvent('dispense.completed', { ...payload, fillType: 'REFILL' }, 'k')).rejects.toMatchObject({ retryable: false });
    await expect(new SynergyClinitrackClient(prisma(1)).deliverEvent('dispense.completed', payload, 'k')).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/ct-item-1/) });
    expect(sent).toHaveLength(0);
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
