import { dhaForm, dhaIngredients, dhaManifestation, dhaRoute, dhaSchedule, isGenericProductCode, substitutionReason, timingCode, ucumQuantity } from './dha';

describe('DHA code lookups', () => {
  it('codes PharmTrack routes', () => {
    expect(['ORAL', 'PO', 'IV', 'IM', 'SC', 'SUBCUTANEOUS', 'TOPICAL', 'INHALED', 'PR'].map((r) => dhaRoute(r)?.code)).toEqual([
      'RT10025', 'RT10025', 'RT10036', 'RT10013', 'RT10029', 'RT10029', 'RT10031', 'RT10007', 'RT10028',
    ]);
    expect(dhaRoute('RT10024')?.display).toBe('Ophthalmic');
    expect(dhaRoute('by wish')).toBeUndefined();
    expect(dhaRoute('')).toBeUndefined();
  });

  it('codes dosage forms, including PPB\'s "Tab" and "cap"', () => {
    expect(['TABLET', 'CAPSULE', 'SYRUP', 'INJECTION', 'CREAM', 'Tablet, Film-Coated'].map((f) => dhaForm(f)?.code)).toEqual(['DF10501', 'DF10037', 'DF10498', 'DF10595', 'DF10141', 'DF10594']);
    expect(dhaForm('MAGIC BEANS')).toBeUndefined();
  });

  it('codes active ingredients, one per part of a combination', () => {
    expect(dhaIngredients('Amoxicillin').map((i) => i.coding?.display)).toEqual(['Amoxicillin']);
    const combo = dhaIngredients('Artemether + Lumefantrine');
    expect(combo.map((i) => i.text)).toEqual(['Artemether', 'Lumefantrine']);
    expect(combo.every((i) => i.coding?.code.startsWith('AC'))).toBe(true);
    expect(dhaIngredients('Unobtainium')[0].coding).toBeUndefined();
  });

  it('codes schedules, manifestations, timing and substitution reasons', () => {
    expect(dhaSchedule('SCHEDULE_1')?.code).toBe('schedule-I');
    expect(dhaSchedule('SCHEDULE_4')?.code).toBe('schedule-IV');
    expect(dhaSchedule('SCHEDULE_5')).toBeUndefined();
    expect(dhaSchedule('NONE')).toBeUndefined();
    expect(dhaManifestation('hives')?.code).toBe('URTICARIA');
    expect(dhaManifestation('Anaphylaxis')?.code).toBe('ANAPHYLAXIS');
    expect(timingCode('BD')).toEqual({ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation', code: 'BID' }], text: 'BD' });
    expect(timingCode('1x3')).toEqual({ text: '1x3' });
    expect(substitutionReason('Out of stock')?.code).toBe('OS');
    expect(substitutionReason('cheaper')).toBeUndefined();
  });

  it('writes UCUM quantities, countable units as "1"', () => {
    expect(ucumQuantity(500, 'mg')).toEqual({ value: 500, unit: 'mg', system: 'http://unitsofmeasure.org', code: 'mg' });
    expect(ucumQuantity(5, 'ml')).toMatchObject({ code: 'mL' });
    expect(ucumQuantity(60, 'TABLET')).toEqual({ value: 60, unit: 'tablet', system: 'http://unitsofmeasure.org', code: '1' });
    expect(ucumQuantity(2, 'puffs')).toMatchObject({ code: '1' });
    expect(ucumQuantity(1, 'blob')).toEqual({ value: 1, unit: 'blob' });
    expect(ucumQuantity(undefined, 'mg')).toBeUndefined();
    expect(isGenericProductCode('GE10002')).toBe(true);
    expect(isGenericProductCode('PH10348')).toBe(false);
  });
});
