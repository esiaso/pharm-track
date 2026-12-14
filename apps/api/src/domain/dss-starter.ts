/**
 * Starter medication knowledge for demos and tests (DSS build prompt §11).
 *
 * NOT FOR CLINICAL USE. It merges PharmTrack's sample rules with CliniTrack's
 * starter knowledge (esiaso/clini-track-synergyone, apps/api/src/cds/knowledge.ts,
 * STARTER_INTERACTIONS_VERSION '2026.12-starter'), copied here as data so the
 * two systems start from the same rules. Once PharmTrack publishes knowledge
 * releases, CliniTrack takes these from the release instead of its own copy.
 *
 * Every row is marked with STARTER_SOURCE. Pharmacists replace it with the
 * licensed base, national lists and facility MTC rules (DSS §4.6).
 */
import type { AllergyClassRow, ContraindicationRow, DoseLimitRow, DuplicateGroupRow, InteractionRow } from './content';

export const STARTER_SOURCE = 'Starter, not for clinical use';
export const STARTER_VERSION = '2026.12-starter';
/** CliniTrack's version of the starter list this copy was taken from. */
export const CLINITRACK_STARTER_VERSION = '2026.12-starter';

interface CliniTrackAllergyClass {
  code: string;
  name: string;
  atc: string[];
  words: string[];
  cross?: Array<{ atc: string[]; name: string; note: string }>;
}
interface CliniTrackInteractionRow {
  atcA: string;
  atcB: string;
  nameA: string;
  nameB: string;
  severity: 'CONTRAINDICATED' | 'MAJOR' | 'MODERATE' | 'MINOR';
  effect: string;
  advice: string;
  source: string;
}

// ── Copied from CliniTrack (keep in step with its knowledge.ts) ─────────────

const CLINITRACK_ALLERGY_CLASSES: CliniTrackAllergyClass[] = [
  {
    code: 'PENICILLINS',
    name: 'Penicillins',
    atc: ['J01C'],
    words: ['penicillin', 'penicillins', 'amoxicillin', 'amoxil', 'augmentin', 'co-amoxiclav', 'ampicillin', 'ampiclox', 'cloxacillin', 'flucloxacillin', 'benzylpenicillin', 'benzathine', 'procaine penicillin', 'piperacillin'],
    cross: [
      { atc: ['J01DB', 'J01DC', 'J01DD', 'J01DE', 'J01DI'], name: 'cephalosporins', note: 'Cross-reactivity with cephalosporins is low (about 2%) and mostly with similar side chains; give with care, or choose one with a dissimilar side chain.' },
      { atc: ['J01DH'], name: 'carbapenems', note: 'Cross-reactivity with carbapenems is under 1%; give with care.' },
    ],
  },
  {
    code: 'CEPHALOSPORINS',
    name: 'Cephalosporins',
    atc: ['J01DB', 'J01DC', 'J01DD', 'J01DE', 'J01DI'],
    words: ['cephalosporin', 'cephalosporins', 'ceftriaxone', 'cefuroxime', 'cefalexin', 'cephalexin', 'cefixime', 'cefazolin', 'cefotaxime', 'ceftazidime', 'cefepime', 'cefadroxil'],
    cross: [{ atc: ['J01C'], name: 'penicillins', note: 'Cross-reactivity with penicillins is low and mostly with similar side chains; give with care.' }],
  },
  { code: 'CARBAPENEMS', name: 'Carbapenems', atc: ['J01DH'], words: ['carbapenem', 'carbapenems', 'meropenem', 'imipenem', 'ertapenem'] },
  {
    code: 'SULFONAMIDES',
    name: 'Sulfonamide antibiotics',
    atc: ['J01E', 'P01BD51'],
    words: ['sulfa', 'sulpha', 'sulfonamide', 'sulphonamide', 'sulfonamides', 'sulphonamides', 'co-trimoxazole', 'cotrimoxazole', 'septrin', 'bactrim', 'sulfamethoxazole', 'sulfadoxine', 'fansidar'],
  },
  { code: 'MACROLIDES', name: 'Macrolides', atc: ['J01FA'], words: ['macrolide', 'macrolides', 'erythromycin', 'azithromycin', 'clarithromycin'] },
  { code: 'FLUOROQUINOLONES', name: 'Fluoroquinolones', atc: ['J01MA'], words: ['quinolone', 'fluoroquinolone', 'fluoroquinolones', 'ciprofloxacin', 'levofloxacin', 'norfloxacin', 'ofloxacin', 'moxifloxacin'] },
  { code: 'TETRACYCLINES', name: 'Tetracyclines', atc: ['J01AA'], words: ['tetracycline', 'tetracyclines', 'doxycycline', 'minocycline'] },
  { code: 'AMINOGLYCOSIDES', name: 'Aminoglycosides', atc: ['J01GA', 'J01GB'], words: ['aminoglycoside', 'aminoglycosides', 'gentamicin', 'amikacin', 'streptomycin', 'kanamycin'] },
  {
    code: 'NSAIDS',
    name: 'NSAIDs (including aspirin)',
    atc: ['M01A', 'N02BA', 'B01AC06'],
    words: ['nsaid', 'nsaids', 'aspirin', 'ibuprofen', 'brufen', 'diclofenac', 'voltaren', 'indomethacin', 'naproxen', 'meloxicam', 'piroxicam', 'ketorolac', 'celecoxib'],
  },
  { code: 'OPIOIDS', name: 'Opioids', atc: ['N02A', 'R05DA'], words: ['opioid', 'opioids', 'opiate', 'morphine', 'codeine', 'tramadol', 'pethidine', 'fentanyl'] },
  { code: 'ACE_INHIBITORS', name: 'ACE inhibitors', atc: ['C09A', 'C09B'], words: ['ace inhibitor', 'ace inhibitors', 'enalapril', 'lisinopril', 'captopril', 'ramipril', 'perindopril'] },
  {
    code: 'AROMATIC_ANTIEPILEPTICS',
    name: 'Aromatic antiepileptics',
    atc: ['N03AF', 'N03AB', 'N03AA'],
    words: ['carbamazepine', 'tegretol', 'phenytoin', 'phenobarbital', 'phenobarbitone', 'oxcarbazepine'],
  },
  { code: 'ARTEMISININS', name: 'Artemisinin antimalarials', atc: ['P01BE', 'P01BF'], words: ['artemether', 'artesunate', 'coartem', 'artemisinin', 'dihydroartemisinin'] },
];

const CLINITRACK_THERAPEUTIC_GROUPS: Array<{ name: string; atc: string[] }> = [
  { name: 'NSAIDs', atc: ['M01A'] },
  { name: 'drugs acting on the renin-angiotensin system', atc: ['C09'] },
  { name: 'opioids', atc: ['N02A'] },
  { name: 'benzodiazepines', atc: ['N05BA', 'N05CD'] },
  { name: 'systemic corticosteroids', atc: ['H02AB'] },
  { name: 'statins', atc: ['C10AA'] },
  { name: 'oral anticoagulants', atc: ['B01AA', 'B01AF'] },
];

const CLINITRACK_DUPLICATE_EXEMPT = ['B05', 'A07CA', 'A12', 'V03AF', 'V06'];

const BNF = 'BNF Interactions (British National Formulary)';
const WARFARIN = 'Warfarin prescribing information (FDA label), section 7 Drug Interactions; BNF Interactions';

const CLINITRACK_STARTER_INTERACTIONS: CliniTrackInteractionRow[] = [
  { atcA: 'B01AA', atcB: 'M01A', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'NSAIDs', severity: 'MAJOR', effect: 'Higher risk of serious bleeding, including gastrointestinal bleeding.', advice: 'Avoid; use paracetamol for pain. If unavoidable, add gastroprotection and monitor INR closely.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'B01AC06', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Aspirin', severity: 'MAJOR', effect: 'Higher risk of bleeding.', advice: 'Give together only where a specialist indication exists; monitor INR and for bleeding.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'P01AB01', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Metronidazole', severity: 'MAJOR', effect: 'Metronidazole raises the INR markedly; risk of bleeding.', advice: 'Avoid if possible; otherwise reduce the warfarin dose and check the INR within 3 to 5 days.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'J01EE01', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Co-trimoxazole', severity: 'MAJOR', effect: 'Co-trimoxazole raises the INR; risk of bleeding.', advice: 'Choose another antibiotic, or monitor the INR closely and adjust warfarin.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'J02AC01', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Fluconazole', severity: 'MAJOR', effect: 'Fluconazole raises the INR, even after a single dose.', advice: 'Monitor the INR closely and reduce warfarin as needed.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'J01MA', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Fluoroquinolones', severity: 'MODERATE', effect: 'The INR may rise.', advice: 'Monitor the INR during and after the course.', source: WARFARIN },
  { atcA: 'B01AA', atcB: 'J01FA', nameA: 'Vitamin K antagonists (warfarin)', nameB: 'Macrolides', severity: 'MODERATE', effect: 'Clarithromycin and erythromycin can raise the INR.', advice: 'Monitor the INR during and after the course.', source: WARFARIN },
  { atcA: 'C10AA01', atcB: 'J01FA09', nameA: 'Simvastatin', nameB: 'Clarithromycin', severity: 'CONTRAINDICATED', effect: 'Strong CYP3A4 inhibition raises simvastatin levels: risk of myopathy and rhabdomyolysis.', advice: 'Do not give together; stop simvastatin for the course of clarithromycin.', source: 'FDA Drug Safety Communication on simvastatin dose limits and interactions, June 2011; simvastatin prescribing information' },
  { atcA: 'C10AA01', atcB: 'J01FA01', nameA: 'Simvastatin', nameB: 'Erythromycin', severity: 'CONTRAINDICATED', effect: 'CYP3A4 inhibition raises simvastatin levels: risk of myopathy and rhabdomyolysis.', advice: 'Do not give together; stop simvastatin for the course.', source: 'FDA Drug Safety Communication on simvastatin dose limits and interactions, June 2011; simvastatin prescribing information' },
  { atcA: 'C09A', atcB: 'C03DA', nameA: 'ACE inhibitors', nameB: 'Aldosterone antagonists (spironolactone)', severity: 'MAJOR', effect: 'Risk of severe hyperkalaemia, especially with renal impairment.', advice: 'Check potassium and creatinine before starting and within a week; keep the spironolactone dose low.', source: 'Juurlink DN et al. Rates of hyperkalemia after publication of the Randomized Aldactone Evaluation Study. N Engl J Med 2004;351:543-51; ' + BNF },
  { atcA: 'C09A', atcB: 'M01A', nameA: 'ACE inhibitors', nameB: 'NSAIDs', severity: 'MODERATE', effect: 'Less antihypertensive effect and a risk of acute kidney injury, more so with a diuretic.', advice: 'Avoid regular NSAIDs; if needed, check renal function and blood pressure.', source: BNF },
  { atcA: 'N02A', atcB: 'N05BA', nameA: 'Opioids', nameB: 'Benzodiazepines', severity: 'MAJOR', effect: 'Profound sedation, respiratory depression, coma and death.', advice: 'Give together only if there is no alternative; use the lowest doses and shortest duration, and monitor breathing and sedation.', source: 'FDA Drug Safety Communication (boxed warning), 31 August 2016: opioids with benzodiazepines' },
  { atcA: 'M01AE01', atcB: 'B01AC06', nameA: 'Ibuprofen', nameB: 'Aspirin (antiplatelet dose)', severity: 'MODERATE', effect: 'Ibuprofen can block the antiplatelet effect of low-dose aspirin, and both raise the risk of gastrointestinal bleeding.', advice: 'Give aspirin at least 30 minutes before, or 8 hours after, ibuprofen; prefer paracetamol.', source: 'FDA Information for Healthcare Professionals: concomitant use of ibuprofen and aspirin, 2006' },
  { atcA: 'L01BA01', atcB: 'J01EE01', nameA: 'Methotrexate', nameB: 'Co-trimoxazole', severity: 'MAJOR', effect: 'Additive antifolate effect: risk of bone marrow suppression.', advice: 'Avoid; if unavoidable, monitor the full blood count closely.', source: BNF },
  { atcA: 'P01BF01', atcB: 'J01FA', nameA: 'Artemether/lumefantrine', nameB: 'Macrolides', severity: 'MAJOR', effect: 'Both can prolong the QT interval.', advice: 'Avoid together; if needed, check an ECG and electrolytes.', source: 'Artemether/lumefantrine (Coartem) prescribing information: avoid drugs that prolong the QT interval' },
  { atcA: 'P01BF01', atcB: 'J01MA', nameA: 'Artemether/lumefantrine', nameB: 'Fluoroquinolones', severity: 'MAJOR', effect: 'Both can prolong the QT interval.', advice: 'Avoid together; if needed, check an ECG and electrolytes.', source: 'Artemether/lumefantrine (Coartem) prescribing information: avoid drugs that prolong the QT interval' },
];

// ── PharmTrack's own sample rules ───────────────────────────────────────────

/** The sample rules apps/api/src/seed/sample-data.ts loads (format examples). */
export const PHARMTRACK_SAMPLE_INTERACTIONS: InteractionRow[] = [
  { atcPrefixA: 'B01AA', atcPrefixB: 'M01A', severity: 'MAJOR', description: 'NSAIDs increase bleeding risk with vitamin K antagonists.', management: 'Avoid, or monitor INR closely.' },
];
export const PHARMTRACK_SAMPLE_CONTRAINDICATIONS: ContraindicationRow[] = [
  { atcPrefix: 'M01A', diagnosisSystem: 'ICD10', diagnosisPrefix: 'K25', severity: 'HARD_STOP', rationale: 'NSAIDs worsen gastric ulcer.' },
];
export const PHARMTRACK_SAMPLE_DOSE_LIMITS: DoseLimitRow[] = [
  { atcPrefix: 'N02BE01', doseUnit: 'mg', perKg: false, maxSingleDose: 1000, maxDailyDose: 4000, severity: 'WARNING', note: 'Adult paracetamol maximum' },
];

// ── The merged starter set ──────────────────────────────────────────────────

const pairOf = (a: string, b: string) => [a, b].sort().join('|');

/**
 * Interactions: CliniTrack's starter list plus PharmTrack's samples, one row
 * per ATC pair. Where both have the pair, CliniTrack's row is kept (it names a
 * reference). Each row's source names the reference behind it.
 */
export function starterInteractions(): (InteractionRow & { source: string })[] {
  const rows = new Map<string, InteractionRow & { source: string }>();
  for (const r of CLINITRACK_STARTER_INTERACTIONS) {
    rows.set(pairOf(r.atcA, r.atcB), {
      atcPrefixA: r.atcA,
      atcPrefixB: r.atcB,
      severity: r.severity,
      description: `${r.nameA} with ${r.nameB}: ${r.effect}`,
      management: r.advice,
      externalRef: `clinitrack-starter:${r.atcA}+${r.atcB}`,
      source: `${STARTER_SOURCE}: ${r.source}`,
    });
  }
  for (const r of PHARMTRACK_SAMPLE_INTERACTIONS) {
    const k = pairOf(r.atcPrefixA, r.atcPrefixB);
    if (!rows.has(k)) rows.set(k, { ...r, externalRef: `pharmtrack-sample:${r.atcPrefixA}+${r.atcPrefixB}`, source: `${STARTER_SOURCE}: PharmTrack sample rule` });
  }
  return [...rows.values()];
}

export function starterContraindications(): ContraindicationRow[] {
  return PHARMTRACK_SAMPLE_CONTRAINDICATIONS.map((r) => ({ ...r, externalRef: `pharmtrack-sample:${r.atcPrefix}+${r.diagnosisPrefix}` }));
}

export function starterDoseLimits(): DoseLimitRow[] {
  return PHARMTRACK_SAMPLE_DOSE_LIMITS.map((r) => ({ ...r, externalRef: `pharmtrack-sample:${r.atcPrefix}` }));
}

/** CliniTrack's allergy classes as rows: one MEMBER row per prefix (the class's words on the first), one CROSS_REACTIVE row per cross-reacting prefix. */
export function starterAllergyClasses(): AllergyClassRow[] {
  const out: AllergyClassRow[] = [];
  for (const c of CLINITRACK_ALLERGY_CLASSES) {
    c.atc.forEach((atc, i) =>
      out.push({ classCode: c.code, className: c.name, relation: 'MEMBER', atcPrefix: atc, terms: i === 0 ? [...c.words] : [], externalRef: `clinitrack-starter:${c.code}:member:${atc}` }),
    );
    for (const x of c.cross ?? [])
      for (const atc of x.atc)
        out.push({ classCode: c.code, className: c.name, relation: 'CROSS_REACTIVE', atcPrefix: atc, crossName: x.name, note: x.note, terms: [], externalRef: `clinitrack-starter:${c.code}:cross:${atc}` });
  }
  return out;
}

/** CliniTrack's therapeutic groups and exempt prefixes as rows. */
export function starterDuplicateGroups(): DuplicateGroupRow[] {
  return [
    ...CLINITRACK_THERAPEUTIC_GROUPS.flatMap((g) => g.atc.map((atc) => ({ groupName: g.name, atcPrefix: atc, exempt: false, externalRef: `clinitrack-starter:group:${atc}` }))),
    ...CLINITRACK_DUPLICATE_EXEMPT.map((atc) => ({ groupName: 'exempt', atcPrefix: atc, exempt: true, externalRef: `clinitrack-starter:exempt:${atc}` })),
  ];
}
