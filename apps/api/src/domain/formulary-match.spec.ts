import { compareStrength, draftDrug, Medicine, MedicineIndex, parseStrength, routeOf, SupplyItem } from './formulary-match';

const med = (code: string, name: string, more: Partial<Medicine> = {}): Medicine => ({ code, name, unit: null, strength: null, form: null, route: null, hptCode: null, atcCode: null, active: true, supplyItemCode: null, ...more });
const item = (internalCode: string, more: Partial<SupplyItem> = {}): SupplyItem => ({
  internalCode, name: 'Amoxil 500 mg caps', brandName: 'Amoxil', manufacturer: null, genericName: 'Amoxicillin', strength: '500 mg', dosageForm: 'Capsule', route: 'Oral', unit: 'Capsule', packSize: '100',
  controlled: false, schedule: 'NONE', supplyHptCode: null, supplyAtcCode: null, active: true, ...more,
});

describe('matching a SupplyTrack item to a CliniTrack medicine', () => {
  const a = med('DRG-A', 'Amoxicillin 500 mg capsule', { hptCode: 'GE10160', supplyItemCode: 'ITM-1' });
  const b = med('ITM-2', 'Something else');
  const two = [med('X1', 'X', { hptCode: 'GE1' }), med('X2', 'X', { hptCode: 'GE1' })];
  const index = new MedicineIndex([a, b, ...two, med('OLD', 'Old', { hptCode: 'GE2', active: false })]);

  it('takes a person’s choice, then the Check Point link, the item code, the HPT code', () => {
    expect(index.match(item('ITM-1'), 'itm-2')).toEqual({ medicine: b, by: 'PERSON' });
    expect(index.match(item('ITM-1', { supplyHptCode: 'GE1' }))).toEqual({ medicine: a, by: 'LINK' });
    expect(index.match(item('itm-2', { supplyHptCode: 'GE10160' }))).toEqual({ medicine: b, by: 'CODE' });
    expect(index.match(item('ITM-3', { supplyHptCode: 'ge10160' }))).toEqual({ medicine: a, by: 'HPT' });
  });

  it('does not guess: an HPT code on two medicines, an inactive one, a name, or a choice that is gone', () => {
    expect(index.match(item('ITM-4', { supplyHptCode: 'GE1' }))).toBeNull();
    expect(index.match(item('ITM-4', { supplyHptCode: 'GE2' }))).toBeNull();
    expect(index.match(item('ITM-4'))).toBeNull();
    expect(index.match(item('ITM-1'), 'GONE')).toBeNull();
  });

  describe('by ATC code', () => {
    const pcm = med('DRG-PCM', 'Amoxicillin 500 mg Oral Capsule', { hptCode: 'GE10160', atcCode: 'J01CA04', form: 'capsule', route: 'oral' });
    const it1 = item('I', { supplyAtcCode: 'j01ca04' });
    const found = (others: Medicine[], i = it1) => new MedicineIndex([pcm, ...others]).match(i);
    it('needs the same ingredients, strength, form and route, and one HPT code', () => {
      expect(found([])).toEqual({ medicine: pcm, by: 'ATC' });
      expect(found([{ ...pcm, code: 'GE10160' }])).toEqual({ medicine: pcm, by: 'ATC' });
      expect(found([{ ...pcm, code: 'GE2', hptCode: 'GE2' }])).toBeNull();
    });
    it.each<[string, Partial<SupplyItem>]>([
      ['another ATC code', { supplyAtcCode: 'J01CA01' }],
      ['another salt', { genericName: 'Amoxicillin sodium' }],
      ['another strength', { strength: '250 mg' }],
      ['another form', { dosageForm: 'Capsule (extended release)' }],
      ['another route', { route: 'Vaginal' }],
      ['no strength', { strength: null }],
      ['an HPT code that says otherwise', { supplyHptCode: 'GE1' }],
    ])('does not match %s', (_, more) => expect(found(two, { ...it1, ...more })).toBeNull());
    it('leaves injections to a person', () => {
      const inj = { ...pcm, form: 'injection', route: 'IV' };
      expect(new MedicineIndex([inj]).match({ ...it1, dosageForm: 'Injection', route: 'IV' })).toBeNull();
    });
  });

  it('suggests by name, never another strength, same form first', () => {
    const list = new MedicineIndex([med('1', 'Amoxicillin 250 mg capsule'), med('2', 'Amoxicillin 500 mg tablet'), med('3', 'Amoxicillin 500 mg capsule'), med('4', 'Amoxicillin/clavulanic acid 500/125 mg tablet'), med('5', 'Ampicillin 500 mg capsule')]);
    expect(list.suggest(item('I')).map((m) => m.code)).toEqual(['3', '2', '4']);
    const salts = new MedicineIndex([med('m', 'Metformin 500 mg tablet'), med('k', 'Potassium chloride 600 mg tablet'), med('n', 'Sodium chloride 600 mg tablet')]);
    expect(salts.suggest(item('I', { genericName: 'Metformin hydrochloride' })).map((m) => m.code)).toEqual(['m']);
    expect(salts.suggest(item('I', { genericName: 'Potassium chloride', strength: '600 mg' })).map((m) => m.code)).toEqual(['k']);
  });
});

describe('strengths', () => {
  it.each([
    ['500 mg', '500mg', 'same'],
    ['1 g', '1000 mg', 'same'],
    ['20 mg + 120 mg', 'Artemether/Lumefantrine 20/120 mg tablet', 'same'],
    ['625 mg', '500 mg/125 mg', 'same'],
    ['125 mg/5 mL', 'Amoxicillin 25 mg per 1ml Oral Suspension', 'same'],
    ['500 mg', 'Amoxicillin 250 mg Oral Capsule', 'differs'],
    ['250 mg/5 mL', '125 mg/5 ml', 'differs'],
    ['250 mg', '125 mg/5 ml', 'unknown'],
    ['500 mg', 'Amoxicillin capsule', 'unknown'],
    ['0.9%', '9 mg', 'unknown'],
  ])('%s and %s: %s', (x, y, want) => expect(compareStrength(x, y)).toBe(want));
  it('reads micrograms and thousands', () => {
    expect(parseStrength('100 µg')).toEqual({ amounts: [0.1], unit: 'mg', per: null });
    expect(parseStrength('5,000 IU/ml')).toEqual({ amounts: [5000], unit: 'iu', per: 1 });
  });
});

describe('the drug an item makes', () => {
  const coded = med('DRG-A', 'Amoxicillin 500 mg capsule', { hptCode: 'ge10160', atcCode: 'j01ca04' });
  it('takes the codes from CliniTrack and the rest from SupplyTrack', () => {
    expect(draftDrug(item('I', { supplyHptCode: 'PH1', supplyAtcCode: 'A10BA02' }), coded)).toEqual({
      drug: { hptCode: 'GE10160', atcCode: 'J01CA04', genericName: 'Amoxicillin', brandNames: ['Amoxil'], strength: '500 mg', strengthValue: 500, strengthUnit: 'mg', dosageForm: 'CAPSULE', route: 'ORAL', packSize: 100, unitOfIssue: 'CAPSULE', controlledSchedule: 'NONE' },
    });
    const syrup = draftDrug(item('I', { strength: '125 mg/5 mL', packSize: '1 x 100ml' }), coded) as any;
    expect(syrup.drug).toMatchObject({ packSize: 1 });
    expect(syrup.drug.strengthValue).toBeUndefined();
  });
  it('says what is missing', () => {
    expect(draftDrug(item('I', { supplyAtcCode: 'J01CA04' }), med('M', 'M', { hptCode: 'GE1' }))).toEqual({ missing: 'M has no ATC code in CliniTrack. SupplyTrack has ATC J01CA04.' });
    expect(draftDrug(item('I', { route: null }), coded)).toEqual({ missing: 'Neither SupplyTrack nor CliniTrack gives its route.' });
    expect(draftDrug(item('I', { controlled: true }), coded)).toHaveProperty('missing');
    expect(draftDrug(item('I', { controlled: true, schedule: 'SCHEDULE_II' }), coded)).toMatchObject({ drug: { controlledSchedule: 'SCHEDULE_2' } });
  });
  it('uses PharmTrack’s route names', () => expect(['Oral', 'Intravenous/Intramuscular', 'Topical'].map(routeOf)).toEqual(['ORAL', 'IV', 'TOPICAL']));
});
