import { evaluateOverrides, runSafetyChecks } from './safety-engine';
import type { DrugFacts, PatientSafetyContext, ProposedItem, SafetyRules } from './types';

const drug = (over: Partial<DrugFacts>): DrugFacts => ({
  id: 'd',
  genericName: 'Drug',
  atcCode: 'A01AA01',
  route: 'ORAL',
  formularyStatus: 'ACTIVE',
  pregnancyRisk: 'UNKNOWN',
  lactationRisk: 'UNKNOWN',
  ...over,
  hptCode: over.hptCode ?? `HPT-${(over.id ?? 'd').toUpperCase()}`,
});
const amoxicillin = drug({ id: 'amox', genericName: 'Amoxicillin', atcCode: 'J01CA04', hptCode: 'HPT-AMX' });
const warfarin = drug({ id: 'warf', genericName: 'Warfarin', atcCode: 'B01AA03', pregnancyRisk: 'CONTRAINDICATED' });
const ibuprofen = drug({ id: 'ibu', genericName: 'Ibuprofen', atcCode: 'M01AE01' });
const diclofenac = drug({ id: 'dic', genericName: 'Diclofenac', atcCode: 'M01AB05' });
const naproxen = drug({ id: 'nap', genericName: 'Naproxen', atcCode: 'M01AE02' });
const paracetamol = drug({ id: 'para', genericName: 'Paracetamol', atcCode: 'N02BE01' });

const patient = (over: Partial<PatientSafetyContext> = {}): PatientSafetyContext => ({
  patientId: 'p1',
  diagnoses: [],
  allergies: [],
  activeMedications: [],
  ...over,
});
const item = (d: DrugFacts, over: Partial<ProposedItem> = {}): ProposedItem => ({
  ref: d.id,
  drug: d,
  dose: 500,
  doseUnit: 'mg',
  frequencyPerDay: 3,
  route: 'ORAL',
  ...over,
});
const rules: SafetyRules = {
  interactions: [
    { id: 'i1', atcPrefixA: 'B01AA', atcPrefixB: 'M01A', severity: 'MAJOR', description: 'Bleeding risk.', management: 'Avoid or monitor INR.' },
  ],
  contraindications: [
    { id: 'c1', atcPrefix: 'M01A', diagnosisSystem: 'ICD10', diagnosisPrefix: 'K25', severity: 'HARD_STOP', rationale: 'NSAIDs worsen peptic ulcer.' },
  ],
  doseLimits: [
    { id: 'l1', drugId: 'para', doseUnit: 'mg', perKg: false, maxSingleDose: 1000, maxDailyDose: 4000, severity: 'WARNING' },
    { id: 'l2', atcPrefix: 'N02BE01', maxAgeMonths: 143, doseUnit: 'mg', perKg: true, maxSingleDose: 15, maxDailyDose: 60, severity: 'HARD_STOP' },
  ],
};

describe('runSafetyChecks', () => {
  it('returns no alerts for a clean prescription', () => {
    expect(runSafetyChecks(patient(), [item(amoxicillin)], rules)).toEqual([]);
  });

  it('raises a hard stop for a confirmed severe class allergy', () => {
    const p = patient({
      allergies: [{ id: 'a1', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', severity: 'SEVERE', verificationStatus: 'CONFIRMED' }],
    });
    const alerts = runSafetyChecks(p, [item(amoxicillin)], rules);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ type: 'ALLERGY', severity: 'HARD_STOP', key: 'ALLERGY:a1:HPT-AMX' });
  });

  it('checks every ATC group of a class allergy', () => {
    const p = patient({
      allergies: [{ id: 'a1', agentType: 'DRUG_CLASS', atcPrefix: 'M01A', atcPrefixes: ['M01A', 'J01CA'], agentText: 'Two groups', severity: 'SEVERE', verificationStatus: 'CONFIRMED' }],
    });
    expect(runSafetyChecks(p, [item(amoxicillin)], rules)).toEqual([expect.objectContaining({ type: 'ALLERGY', severity: 'HARD_STOP' })]);
  });

  it('downgrades an unconfirmed allergy to a warning and ignores refuted ones', () => {
    const p = patient({
      allergies: [
        { id: 'a1', agentType: 'DRUG', drugId: 'amox', agentText: 'Amoxicillin', severity: 'SEVERE', verificationStatus: 'UNCONFIRMED' },
        { id: 'a2', agentType: 'DRUG', drugId: 'amox', agentText: 'Amoxicillin', severity: 'SEVERE', verificationStatus: 'REFUTED' },
      ],
    });
    const alerts = runSafetyChecks(p, [item(amoxicillin)], rules);
    expect(alerts.map((a) => [a.key, a.severity])).toEqual([['ALLERGY:a1:HPT-AMX', 'WARNING']]);
  });

  it('finds interactions between new items and with current medications', () => {
    const between = runSafetyChecks(patient(), [item(warfarin, { dose: 5 }), item(ibuprofen, { dose: 400 })], rules);
    expect(between.filter((a) => a.type === 'INTERACTION').map((a) => [a.key, a.severity])).toEqual([['INTERACTION:HPT-IBU+HPT-WARF', 'WARNING']]);

    const withActive = runSafetyChecks(
      patient({ activeMedications: [{ drugId: 'warf', atcCode: 'B01AA03', hptCode: 'HPT-WARF', genericName: 'Warfarin' }] }),
      [item(ibuprofen, { dose: 400 })],
      rules,
    );
    const found = withActive.find((a) => a.type === 'INTERACTION');
    expect(found?.message).toContain('current medication Warfarin');
    // Same key as on a prescription with both drugs, so an override in either place matches.
    expect(found?.key).toBe('INTERACTION:HPT-IBU+HPT-WARF');
  });

  it('flags drug-disease contraindications by ICD prefix', () => {
    const alerts = runSafetyChecks(patient({ diagnoses: [{ system: 'ICD10', code: 'K25.9' }] }), [item(diclofenac, { dose: 50 })], rules);
    expect(alerts.find((a) => a.type === 'CONTRAINDICATION')).toMatchObject({ severity: 'HARD_STOP', key: 'CONTRAINDICATION:K25.9:HPT-DIC', evidence: { ruleRef: 'c1' } });
  });

  it('flags duplicate therapy in the same chemical subgroup', () => {
    const alerts = runSafetyChecks(patient(), [item(ibuprofen, { dose: 400 }), item(naproxen, { dose: 250 })], rules);
    expect(alerts.filter((a) => a.type === 'DUPLICATE_THERAPY')).toHaveLength(1);
  });

  it('checks adult dose limits (drug-specific rule wins)', () => {
    const alerts = runSafetyChecks(patient({ ageMonths: 400 }), [item(paracetamol, { dose: 1500, frequencyPerDay: 4 })], rules);
    expect(alerts.map((a) => a.key).sort()).toEqual(['DOSE_LIMIT:l1/daily:HPT-PARA', 'DOSE_LIMIT:l1/single:HPT-PARA']);
  });

  it('checks paediatric weight-based limits', () => {
    const child = patient({ ageMonths: 60, weightKg: 18 });
    // Only the class-level paediatric rule applies when no drug-specific rule matches.
    const limits = { ...rules, doseLimits: rules.doseLimits.filter((l) => l.id === 'l2') };
    const ok = runSafetyChecks(child, [item(paracetamol, { dose: 250, frequencyPerDay: 4 })], limits);
    expect(ok).toEqual([]);
    const over = runSafetyChecks(child, [item(paracetamol, { dose: 500, frequencyPerDay: 4 })], limits);
    expect(over.map((a) => a.severity)).toEqual(['HARD_STOP', 'HARD_STOP']);
    expect(over[0]!.message).toContain('270 mg');
  });

  it('flags pregnancy risk and formulary status', () => {
    const alerts = runSafetyChecks(
      patient({ pregnant: true }),
      [item(warfarin, { dose: 5 }), item(drug({ id: 'old', genericName: 'Old', atcCode: 'C01AA05', formularyStatus: 'DISCONTINUED' }))],
      rules,
    );
    expect(alerts.find((a) => a.type === 'PREGNANCY')).toMatchObject({ severity: 'HARD_STOP', key: 'PREGNANCY:HPT-WARF' });
    expect(alerts.find((a) => a.type === 'FORMULARY')).toMatchObject({ severity: 'HARD_STOP', key: 'FORMULARY:HPT-OLD' });
  });

  it('keeps one alert per line when the same drug is on two lines', () => {
    const alerts = runSafetyChecks(patient({ pregnant: true }), [item(warfarin, { ref: 'r1', dose: 5 }), item(warfarin, { ref: 'r2', dose: 2 })], rules);
    expect(alerts.filter((a) => a.type === 'PREGNANCY').map((a) => a.itemRef)).toEqual(['r1', 'r2']);
  });

  it('names the source and version of the rule row on the alert', () => {
    const sourced = { ...rules, interactions: [{ ...rules.interactions[0]!, source: 'BNF', version: '2026.1' }] };
    const [a] = runSafetyChecks(patient(), [item(warfarin, { dose: 5 }), item(ibuprofen, { dose: 400 })], sourced).filter((x) => x.type === 'INTERACTION');
    expect(a!.evidence).toEqual({ ruleRef: 'i1', source: 'BNF', version: '2026.1' });
  });
});

describe('interaction severity (DSS open item 5)', () => {
  const pair = [item(warfarin, { dose: 5 }), item(ibuprofen, { dose: 400 })];
  const sev = (r: SafetyRules) => runSafetyChecks(patient(), pair, r).find((a) => a.type === 'INTERACTION')?.severity;

  it('MAJOR warns by default and blocks when the policy says so', () => {
    expect(sev(rules)).toBe('WARNING');
    expect(sev({ ...rules, policy: { majorInteractionBlocks: true } })).toBe('HARD_STOP');
  });

  it('uses the most severe row when several match a pair', () => {
    const two = {
      ...rules,
      interactions: [
        { id: 'i0', atcPrefixA: 'B01A', atcPrefixB: 'M01', severity: 'MINOR' as const, description: 'Broad.' },
        { id: 'i9', atcPrefixA: 'M01AE01', atcPrefixB: 'B01AA03', severity: 'CONTRAINDICATED' as const, description: 'Specific.' },
        ...rules.interactions,
      ],
    };
    const alerts = runSafetyChecks(patient(), pair, two).filter((a) => a.type === 'INTERACTION');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'HARD_STOP', evidence: { ruleRef: 'i9' } });
  });
});

describe('allergy classes and cross-reactivity', () => {
  const ceftriaxone = drug({ id: 'cro', genericName: 'Ceftriaxone', atcCode: 'J01DD04' });
  const flucloxacillin = drug({ id: 'flu', genericName: 'Flucloxacillin', atcCode: 'J01CF05' });
  const meropenem = drug({ id: 'mem', genericName: 'Meropenem', atcCode: 'J01DH02' });
  const classes: SafetyRules['allergyClasses'] = [
    { id: 'm1', classCode: 'PENICILLINS', className: 'Penicillins', relation: 'MEMBER', atcPrefix: 'J01C', source: 'Starter' },
    { id: 'x1', classCode: 'PENICILLINS', className: 'Penicillins', relation: 'CROSS_REACTIVE', atcPrefix: 'J01DD', crossName: 'cephalosporins', note: 'Low cross-reactivity.', source: 'Starter' },
  ];
  const withClasses = { ...rules, allergyClasses: classes };
  const amoxAllergy = (over: Partial<PatientSafetyContext['allergies'][number]> = {}) =>
    patient({ allergies: [{ id: 'a1', agentType: 'DRUG', drugId: 'amox', atcCode: 'J01CA04', agentText: 'Amoxicillin', severity: 'SEVERE', verificationStatus: 'CONFIRMED', ...over }] });

  it('an allergy to one member covers the whole class', () => {
    expect(runSafetyChecks(amoxAllergy(), [item(flucloxacillin)], rules)).toEqual([]); // no class rules loaded: no alert, as before
    const [a] = runSafetyChecks(amoxAllergy(), [item(flucloxacillin)], withClasses);
    expect(a).toMatchObject({ type: 'ALLERGY', severity: 'HARD_STOP', key: 'ALLERGY:a1:HPT-FLU', evidence: { ruleRef: 'm1', source: 'Starter' } });
    expect(a!.message).toContain('same class: penicillins');
  });

  it('keeps the severity grading for a class match (unconfirmed warns)', () => {
    const [a] = runSafetyChecks(amoxAllergy({ verificationStatus: 'UNCONFIRMED' }), [item(flucloxacillin)], withClasses);
    expect(a!.severity).toBe('WARNING');
  });

  it('a facility grading ANY_MATCH blocks every same-drug or same-class match, and still warns on cross-reactivity', () => {
    const anyMatch = { ...withClasses, policy: { allergyGrading: 'ANY_MATCH' as const } };
    const mild = amoxAllergy({ severity: 'MILD', verificationStatus: 'UNCONFIRMED' });
    expect(runSafetyChecks(mild, [item(amoxicillin)], anyMatch)[0]!.severity).toBe('HARD_STOP');
    expect(runSafetyChecks(mild, [item(flucloxacillin)], anyMatch)[0]!.severity).toBe('HARD_STOP');
    expect(runSafetyChecks(mild, [item(ceftriaxone)], anyMatch)[0]!.severity).toBe('WARNING');
    expect(runSafetyChecks(mild, [item(amoxicillin)], withClasses)[0]!.severity).toBe('WARNING');
  });

  it('warns about a cross-reactive class, whatever the allergy severity', () => {
    const [a] = runSafetyChecks(amoxAllergy(), [item(ceftriaxone)], withClasses);
    expect(a).toMatchObject({ severity: 'WARNING', evidence: { ruleRef: 'x1' } });
    expect(a!.message).toContain('may cross-react (cephalosporins). Low cross-reactivity.');
  });

  it('finds the class from a class allergy too', () => {
    const p = patient({ allergies: [{ id: 'a2', agentType: 'DRUG_CLASS', atcPrefix: 'J01C', agentText: 'Penicillins', severity: 'MILD', verificationStatus: 'CONFIRMED' }] });
    expect(runSafetyChecks(p, [item(ceftriaxone)], withClasses).map((a) => a.severity)).toEqual(['WARNING']);
  });

  it('does not alert for a class with no member or cross row', () => {
    expect(runSafetyChecks(amoxAllergy(), [item(meropenem)], withClasses)).toEqual([]);
  });

  it('matches the same substance by ATC code when the drug record differs', () => {
    const other = drug({ id: 'amox-brand', genericName: 'Amoxil', atcCode: 'J01CA04' });
    expect(runSafetyChecks(amoxAllergy(), [item(other)], rules)[0]).toMatchObject({ severity: 'HARD_STOP' });
  });
});

describe('duplicate therapy groups', () => {
  const enalapril = drug({ id: 'ena', genericName: 'Enalapril', atcCode: 'C09AA02' });
  const losartan = drug({ id: 'los', genericName: 'Losartan', atcCode: 'C09CA01' });
  const ors = drug({ id: 'ors', genericName: 'ORS', atcCode: 'A07CA' });
  const ors2 = drug({ id: 'ors2', genericName: 'ORS low osmolarity', atcCode: 'A07CA' });
  const groups: SafetyRules['duplicateGroups'] = [
    { id: 'g1', groupName: 'drugs acting on the renin-angiotensin system', atcPrefix: 'C09', exempt: false, source: 'Starter' },
    { id: 'e1', groupName: 'exempt', atcPrefix: 'A07CA', exempt: true, source: 'Starter' },
  ];

  it('flags two drugs in the same therapeutic group', () => {
    expect(runSafetyChecks(patient(), [item(enalapril, { dose: 5 }), item(losartan, { dose: 50 })], rules)).toEqual([]);
    const alerts = runSafetyChecks(patient(), [item(enalapril, { dose: 5 }), item(losartan, { dose: 50 })], { ...rules, duplicateGroups: groups });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ key: 'DUPLICATE_THERAPY:HPT-ENA+HPT-LOS', evidence: { ruleRef: 'g1' } });
    expect(alerts[0]!.message).toContain('renin-angiotensin');
  });

  it('never flags an exempt prefix', () => {
    expect(runSafetyChecks(patient(), [item(ors), item(ors2)], rules)).toHaveLength(1);
    expect(runSafetyChecks(patient(), [item(ors), item(ors2)], { ...rules, duplicateGroups: groups })).toEqual([]);
  });

  it('flags the same drug already being taken', () => {
    const p = patient({ activeMedications: [{ drugId: 'ena', atcCode: 'C09AA02', hptCode: 'HPT-ENA', genericName: 'Enalapril' }] });
    const [a] = runSafetyChecks(p, [item(enalapril, { dose: 5 })], rules);
    expect(a).toMatchObject({ key: 'DUPLICATE_THERAPY:HPT-ENA+HPT-ENA', message: 'Patient is already taking Enalapril.' });
  });
});

describe('evaluateOverrides', () => {
  const alerts = [
    { key: 'w1', itemRef: 'x', type: 'INTERACTION' as const, severity: 'WARNING' as const, message: '' },
    { key: 'i1', itemRef: 'x', type: 'DUPLICATE_THERAPY' as const, severity: 'INFO' as const, message: '' },
  ];

  it('requires a reason for warnings', () => {
    expect(evaluateOverrides(alerts, []).canProceed).toBe(false);
    expect(evaluateOverrides(alerts, [{ key: 'w1', reason: 'ok' }]).canProceed).toBe(false);
    const r = evaluateOverrides(alerts, [{ key: 'w1', reason: 'Benefit outweighs risk, INR monitored' }]);
    expect(r.canProceed).toBe(true);
    expect(r.overridden).toHaveLength(1);
  });

  it('never lets a hard stop through unless the facility allows consultant overrides', () => {
    const hard = [{ ...alerts[0]!, severity: 'HARD_STOP' as const }];
    const r = evaluateOverrides(hard, [{ key: 'w1', reason: 'Consultant approved this course', authorisedBy: 'dr.consultant' }]);
    expect(r.canProceed).toBe(false);
    expect(r.blocking).toHaveLength(1);
    expect(r.overridable).toEqual([]);
  });

  it('lets a named consultant override a hard stop with a full reason, where allowed', () => {
    const hard = [{ ...alerts[0]!, severity: 'HARD_STOP' as const }];
    const policy = { hardStopOverride: true, actorId: 'pharm-1' };
    const blocked = evaluateOverrides(hard, [], policy);
    expect(blocked.overridable).toEqual(['w1']);
    // No consultant, a short reason, or the pharmacist naming themselves: still blocked.
    expect(evaluateOverrides(hard, [{ key: 'w1', reason: 'Benefit outweighs the risk here' }], policy).canProceed).toBe(false);
    expect(evaluateOverrides(hard, [{ key: 'w1', reason: 'Approved', authorisedBy: 'dr.k' }], policy).canProceed).toBe(false);
    expect(evaluateOverrides(hard, [{ key: 'w1', reason: 'Benefit outweighs the risk here', authorisedBy: 'PHARM-1' }], policy).canProceed).toBe(false);
    const ok = evaluateOverrides(hard, [{ key: 'w1', reason: 'Benefit outweighs the risk here', authorisedBy: 'dr.kamau' }], policy);
    expect(ok.canProceed).toBe(true);
    expect(ok.overridden[0]).toMatchObject({ authorisedBy: 'dr.kamau', reason: 'Benefit outweighs the risk here' });
  });

  it('never lets a discontinued drug through', () => {
    const hard = [{ key: 'f1', itemRef: 'x', type: 'FORMULARY' as const, severity: 'HARD_STOP' as const, message: 'Discontinued' }];
    const r = evaluateOverrides(hard, [{ key: 'f1', reason: 'Benefit outweighs the risk here', authorisedBy: 'dr.kamau' }], { hardStopOverride: true });
    expect(r.canProceed).toBe(false);
    expect(r.overridable).toEqual([]);
  });
});
