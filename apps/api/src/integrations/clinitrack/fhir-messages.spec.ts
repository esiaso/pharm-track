import { orderCancelled, orderPlaced } from '../../../test/fixtures/clinitrack-messages';
import { ageMonths, dispensedResource, MessageRefused, parseDose, parseFrequency, readCancelledOrder, readEnvelope, readPlacedOrder } from './fhir-messages';
import { clinitrackSettingErrors, facilityFor, storeFor } from './settings';

describe('CliniTrack FHIR messages', () => {
  it('reads an order.placed bundle exactly as CliniTrack builds it', () => {
    const { env, orderId, patientId, encounterId, itemIds } = orderPlaced({
      items: [
        { code: 'DRG-1', name: 'Amoxicillin 500mg', quantity: 21, dose: '500 mg', route: 'ORAL', frequency: 'TDS', durationDays: 7, instructions: 'After meals' },
        { code: 'DRG-2', name: 'Paracetamol 1g', quantity: 10, takeHome: true },
      ],
      priority: 'urgent',
    });
    const o = readPlacedOrder(readEnvelope(env));
    expect(o).toMatchObject({ orderId, encounterId, facilityCode: 'DEMO', priority: 'URGENT', prescriber: 'Dr. Wanjiru Kamau', patient: { id: patientId, birthDate: '1986-03-14' } });
    expect(o.lines[0]).toMatchObject({
      ref: itemIds[0],
      name: 'Amoxicillin 500mg',
      quantity: 21,
      category: 'outpatient',
      dose: { value: 500, unit: 'mg' },
      frequency: { code: 'TDS', perDay: 3 },
      route: 'ORAL',
      durationDays: 7,
      instructions: '500 mg, ORAL, TDS, for 7 days, After meals',
    });
    expect(o.lines[1]).toMatchObject({ category: 'discharge', dose: undefined, frequency: undefined, durationDays: undefined });
  });

  it('reads the refills the prescriber allowed, none when not sent, at most 12', () => {
    const { env } = orderPlaced({
      items: [
        { code: 'DRG-1', name: 'Metformin 500mg', quantity: 60, repeats: 2 },
        { code: 'DRG-2', name: 'Paracetamol 1g', quantity: 10 },
        { code: 'DRG-3', name: 'Amlodipine 5mg', quantity: 30, repeats: 40 },
      ],
    });
    expect(readPlacedOrder(readEnvelope(env)).lines.map((l) => l.refills)).toEqual([2, 0, 12]);
  });

  it('refuses what PharmTrack cannot take, with the reason', () => {
    const { env } = orderPlaced({ items: [{ code: 'X', name: 'X', quantity: 1 }] });
    expect(() => readEnvelope({ type: 'order.placed' })).toThrow(MessageRefused);
    const noRx = { ...env, resource: { resourceType: 'Bundle', entry: [] } };
    expect(() => readPlacedOrder(readEnvelope(noRx))).toThrow(/at least one MedicationRequest/);
    const noFacility = { ...env, correlation: { ...env.correlation, facilityCode: null } };
    expect(() => readPlacedOrder(readEnvelope(noFacility))).toThrow(/facilityCode/);
    const zero = JSON.parse(JSON.stringify(env));
    zero.resource.entry[2].resource.dispenseRequest.quantity.value = 0;
    expect(() => readPlacedOrder(readEnvelope(zero))).toThrow(/quantity/);
  });

  it('reads order.cancelled', () => {
    expect(readCancelledOrder(readEnvelope(orderCancelled('o-1', ['i-1', 'i-2'], 'Wrong drug')))).toEqual({ orderId: 'o-1', refs: ['i-1', 'i-2'], reason: 'Wrong drug' });
  });

  it.each([
    ['500 mg, ORAL, BD, for 5 days', 'BD', 2],
    ['1 tab TDS', 'TDS', 3],
    ['10 ml q8h', 'Q8H', 3],
    ['2 x 3 for 5 days', '2x3', 3],
    ['once daily at night', 'ONCE DAILY', 1],
    ['twice daily', 'TWICE DAILY', 2],
  ])('frequency in "%s" is %s (%d a day)', (text, code, perDay) => {
    expect(parseFrequency(text)).toEqual({ code, perDay });
  });

  it('reads doses and ages', () => {
    expect(parseDose('500 mg')).toEqual({ value: 500, unit: 'mg' });
    expect(parseDose('0,5 g')).toEqual({ value: 0.5, unit: 'g' });
    expect(parseDose('as directed')).toBeUndefined();
    expect(parseFrequency('as directed')).toBeUndefined();
    expect(ageMonths('1986-03-14', new Date('2026-03-13T00:00:00Z'))).toBe(479);
    expect(ageMonths('1986-03-14', new Date('2026-03-14T00:00:00Z'))).toBe(480);
    expect(ageMonths('not a date', new Date())).toBeUndefined();
  });

  it('builds a MedicationDispense with the batch where CliniTrack reads it', () => {
    const r = dispensedResource({ ref: 'item-1', quantity: 21, whenHandedOver: '2026-11-29T08:00:00Z', batchNumber: 'B1', expiryDate: '2027-08-31', performer: 'u-1', medication: { hptCode: 'GE10160', atcCode: 'J01CA04' } }) as any;
    expect(r.authorizingPrescription[0].reference).toBe('MedicationRequest/item-1');
    expect(r.contained.find((x: any) => x.resourceType === 'Medication').batch).toEqual({ lotNumber: 'B1', expirationDate: '2027-08-31' });
    expect(r.status).toBe('completed');
    expect(r.quantity.value).toBe(21);
  });
});

describe('CliniTrack settings', () => {
  it('maps facilities and stores, by category with a default and a wildcard', () => {
    const env = { CLINITRACK_FACILITIES: '{"DEMO":"FAC-1"}', CLINITRACK_STORES: '{"FAC-1":{"outpatient":"OPD","inpatient":"IPD"},"*":"MAIN"}' };
    expect(facilityFor('DEMO', env)).toBe('FAC-1');
    expect(facilityFor('OTHER', env)).toBe('OTHER');
    expect(storeFor('FAC-1', 'inpatient', env)).toBe('IPD');
    expect(storeFor('FAC-1', 'discharge', env)).toBe('OPD');
    expect(storeFor('FAC-9', 'inpatient', env)).toBe('MAIN');
    expect(storeFor('FAC-1', 'outpatient', {})).toBeNull();
  });

  it('reports what the synergyone protocol needs', () => {
    expect(clinitrackSettingErrors({})).toEqual([]);
    const errors = clinitrackSettingErrors({ CLINITRACK_PROTOCOL: 'synergyone', CLINITRACK_STORES: 'not json' });
    expect(errors.join('\n')).toMatch(/CLINITRACK_STORES must be a JSON object/);
    expect(errors.join('\n')).toMatch(/CLINITRACK_MESSAGES_TOKEN/);
    expect(clinitrackSettingErrors({ CLINITRACK_PROTOCOL: 'hl7' })[0]).toMatch(/pharmtrack-v1 or synergyone/);
  });
});
