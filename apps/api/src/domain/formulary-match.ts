/**
 * Matching SupplyTrack's pharmaceutical items to CliniTrack's medicines, which
 * hold the HPT and ATC codes. A shared code or a person makes a match. A name
 * alone only suggests, because a wrong drug code is worse than none.
 */
export interface SupplyItem {
  internalCode: string;
  name: string;
  brandName: string | null;
  manufacturer: string | null;
  genericName: string | null;
  strength: string | null;
  dosageForm: string | null;
  route: string | null;
  unit: string | null;
  packSize: string | null;
  controlled: boolean;
  schedule: string | null;
  supplyHptCode: string | null;
  supplyAtcCode: string | null;
  active: boolean;
}

export interface Medicine {
  code: string;
  name: string;
  unit: string | null;
  strength: string | null;
  form: string | null;
  route: string | null;
  hptCode: string | null;
  atcCode: string | null;
  active: boolean;
  /** The SupplyTrack item linked to it at CliniTrack's Check Point. */
  supplyItemCode: string | null;
}

export type MatchedBy = 'PERSON' | 'LINK' | 'CODE' | 'HPT' | 'ATC';

const key = (s: string) => s.trim().toUpperCase();

/** Finds the medicine of an item: the one a person chose, CliniTrack's own link, the same item code, the only active one with its HPT code, or the only HPT code with its ATC code, ingredients, strength, form and route. */
export class MedicineIndex {
  private readonly byCode = new Map<string, Medicine>();
  private readonly byLink = new Map<string, Medicine>();
  private readonly byHpt = new Map<string, Medicine[]>();
  private readonly byAtc = new Map<string, Medicine[]>();

  constructor(private readonly medicines: Medicine[]) {
    for (const m of medicines) {
      this.byCode.set(key(m.code), m);
      if (m.supplyItemCode) this.byLink.set(key(m.supplyItemCode), m);
      if (m.hptCode && m.active) this.byHpt.set(key(m.hptCode), [...(this.byHpt.get(key(m.hptCode)) ?? []), m]);
      if (m.hptCode && m.atcCode && m.active) this.byAtc.set(key(m.atcCode), [...(this.byAtc.get(key(m.atcCode)) ?? []), m]);
    }
  }

  get(code: string) {
    return this.byCode.get(key(code)) ?? null;
  }

  match(item: SupplyItem, chosenCode?: string | null): { medicine: Medicine; by: MatchedBy } | null {
    if (chosenCode) {
      const chosen = this.get(chosenCode);
      return chosen ? { medicine: chosen, by: 'PERSON' } : null;
    }
    const linked = this.byLink.get(key(item.internalCode));
    if (linked) return { medicine: linked, by: 'LINK' };
    const same = this.get(item.internalCode);
    if (same) return { medicine: same, by: 'CODE' };
    const coded = item.supplyHptCode ? (this.byHpt.get(key(item.supplyHptCode)) ?? []) : [];
    if (coded.length === 1) return { medicine: coded[0], by: 'HPT' };
    const alike = coded.length ? null : this.sameProduct(item);
    return alike && { medicine: alike, by: 'ATC' };
  }

  /**
   * An ATC code names the substance, not the product, so everything else has to
   * agree too, and lead to one HPT code. Injections are left to a person: the
   * same concentration comes in ampoules of different sizes.
   */
  private sameProduct(item: SupplyItem): Medicine | null {
    if (!item.supplyAtcCode || !item.genericName || !item.strength || !item.dosageForm || !item.route || /inject|infus/i.test(item.dosageForm)) return null;
    const same = (this.byAtc.get(key(item.supplyAtcCode)) ?? []).filter(
      (m) =>
        m.form &&
        m.route &&
        routeOf(m.route) === routeOf(item.route!) &&
        words(m.form) === words(item.dosageForm!) &&
        nameWords(m.name).sort().join() === nameWords(item.genericName!).sort().join() &&
        compareStrength(item.strength, m.strength || m.name) === 'same',
    );
    return new Set(same.map((m) => key(m.hptCode!))).size === 1 ? same.sort((a, b) => a.code.localeCompare(b.code))[0] : null;
  }

  /** Active medicines whose name has every word of the item's generic name (or its own name), same strength first. */
  suggest(item: Pick<SupplyItem, 'name' | 'genericName' | 'strength' | 'dosageForm'>, limit = 3): Medicine[] {
    const all = nameWords(item.genericName ?? item.name);
    const base = all.filter((w) => !SALTS.has(w));
    const found = this.named(all, item, limit);
    // "Metformin hydrochloride" is often listed as plain metformin.
    return found.length || !base.length || base.length === all.length ? found : this.named(base, item, limit);
  }

  private named(want: string[], item: Pick<SupplyItem, 'name' | 'strength' | 'dosageForm'>, limit: number): Medicine[] {
    if (!want.length) return [];
    const strength = item.strength || item.name;
    return this.medicines
      .filter((m) => m.active)
      .map((m) => ({ m, words: new Set(nameWords(m.name)) }))
      .filter(({ words }) => want.every((w) => words.has(w)))
      .map(({ m, words }) => {
        const s = compareStrength(strength, m.strength || m.name);
        const form = formOf(item.dosageForm ?? item.name);
        const sameForm = !!form && form === formOf(m.form ?? m.name);
        return { m, s, score: (s === 'same' ? 4 : 0) + (sameForm ? 2 : 0) - (words.size - want.length) * 0.5 };
      })
      .filter(({ s }) => s !== 'differs')
      .sort((a, b) => b.score - a.score || a.m.name.localeCompare(b.m.name))
      .slice(0, limit)
      .map(({ m }) => m);
  }
}

const NOT_A_NAME = new Set(
  'tablet tablets tab tabs capsule capsules cap caps injection inj infusion syrup suspension solution cream ointment gel drops powder for and with oral iv im per vial ampoule bottle mg mcg g ml l iu units sachet film coated dispersible chewable eye ear nasal topical ophthalmic vaginal rectal pessary suppository inhaler inhalation'.split(' '),
);
const SALTS = new Set('hydrochloride sodium potassium calcium maleate succinate acetate dipropionate phosphate sulfate chloride'.split(' '));
const SPELLING: Record<string, string> = { sulphate: 'sulfate', frusemide: 'furosemide', amoxycillin: 'amoxicillin', chlorpheniramine: 'chlorphenamine', lignocaine: 'lidocaine', acyclovir: 'aciclovir', clavulanate: 'clavulanic', adrenaline: 'epinephrine', acetaminophen: 'paracetamol' };
const words = (s: string) => (s.toLowerCase().match(/[a-z]+/g) ?? []).sort().join();
const nameWords = (s: string) => [...new Set((s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !NOT_A_NAME.has(w)).map((w) => SPELLING[w] ?? w))];

const FORMS: [RegExp, string][] = [
  [/suppositor|pessar/, 'rectal'],
  [/\b(eye|ear|nasal|ophthalmic|otic)\b/, 'drops'],
  [/inject|infusion|vial|ampoule/, 'injection'],
  [/cream|ointment|gel|lotion/, 'skin'],
  [/inhal|nebul/, 'inhaled'],
  [/syrup|suspension|solution|elixir|oral liquid/, 'liquid'],
  [/tab/, 'tablet'],
  [/cap/, 'capsule'],
];
const formOf = (s: string) => FORMS.find(([re]) => re.test(s.toLowerCase()))?.[1] ?? null;

const UNIT: Record<string, [number, string]> = { g: [1000, 'mg'], mg: [1, 'mg'], mcg: [0.001, 'mg'], iu: [1, 'iu'], units: [1, 'iu'], unit: [1, 'iu'], '%': [1, '%'] };

/** "500mg/5ml" is 500 mg in 5 ml; "20/120 mg" and "20 mg + 120 mg" are 20 mg and 120 mg. */
export function parseStrength(text: string): { amounts: number[]; unit: string; per: number | null } | null {
  const s = text.toLowerCase().replace(/µg|μg|ug\b/g, 'mcg').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const amounts: number[] = [];
  const units = new Set<string>();
  for (const m of s.matchAll(/((?:\d+(?:\.\d+)?\s*[/+]\s*)*\d+(?:\.\d+)?)\s*(mcg|mg|g|iu|units?|%)(?![a-z])/g)) {
    const [factor, unit] = UNIT[m[2]];
    units.add(unit);
    for (const v of m[1].split(/[/+]/)) amounts.push(Number((Number(v) * factor).toPrecision(6)));
  }
  if (!amounts.length || units.size !== 1) return null;
  const per = /(?:\/|\bper\b|\bin\b)\s*(\d+(?:\.\d+)?)?\s*(ml|l)\b/.exec(s);
  return { amounts: amounts.sort((a, b) => a - b), unit: [...units][0], per: per ? Number(per[1] ?? 1) * (per[2] === 'l' ? 1000 : 1) : null };
}

/** Unknown unless both can be read and compared, so that only a real difference stops a match. */
export function compareStrength(a: string | null, b: string | null): 'same' | 'differs' | 'unknown' {
  const x = a ? parseStrength(a) : null;
  const y = b ? parseStrength(b) : null;
  if (!x || !y || x.unit !== y.unit || !x.per !== !y.per) return 'unknown';
  const each = (s: NonNullable<typeof x>) => s.amounts.map((v) => v / (s.per ?? 1));
  const near = (p: number, q: number) => Math.abs(p - q) <= 1e-4 * Math.max(p, q);
  const [p, q] = [each(x), each(y)];
  if (p.length === q.length) return p.every((v, i) => near(v, q[i])) ? 'same' : 'differs';
  // A combination is often known by its total: 625 mg for 500 mg/125 mg. One ingredient alone says nothing.
  const sum = (v: number[]) => v.reduce((n, m) => n + m, 0);
  return near(sum(p), sum(q)) ? 'same' : 'unknown';
}

const ROUTES: [RegExp, string][] = [
  [/^(oral|po|by mouth)$/i, 'ORAL'],
  [/^(intravenous|iv)\b/i, 'IV'],
  [/^(intramuscular|im)\b/i, 'IM'],
  [/^(subcutaneous|sc)\b/i, 'SC'],
];

/** PharmTrack's route values; "Intravenous/Intramuscular" is its first, as a drug has one usual route. */
export const routeOf = (s: string) => ROUTES.find(([re]) => re.test(s.trim()))?.[1] ?? s.trim().toUpperCase();

const SCHEDULE: Record<string, string> = { NONE: 'NONE', SCHEDULE_I: 'SCHEDULE_1', SCHEDULE_II: 'SCHEDULE_2', SCHEDULE_III: 'SCHEDULE_3', SCHEDULE_IV: 'SCHEDULE_4', SCHEDULE_V: 'SCHEDULE_5' };

export type DrugDraft = {
  hptCode: string;
  atcCode: string;
  genericName: string;
  brandNames: string[];
  strength: string;
  strengthValue?: number;
  strengthUnit?: string;
  dosageForm: string;
  route: string;
  packSize: number;
  unitOfIssue: string;
  controlledSchedule: string;
};

/** The drug an item and its medicine make, or what is still missing. */
export function draftDrug(item: SupplyItem, m: Medicine): { drug: DrugDraft } | { missing: string } {
  const gaps = [!m.hptCode && 'HPT code', !m.atcCode && 'ATC code'].filter(Boolean);
  if (gaps.length) {
    const hint = [!m.hptCode && item.supplyHptCode && `HPT ${item.supplyHptCode}`, !m.atcCode && item.supplyAtcCode && `ATC ${item.supplyAtcCode}`].filter(Boolean);
    return { missing: `${m.code} has no ${gaps.join(' or ')} in CliniTrack.${hint.length ? ` SupplyTrack has ${hint.join(' and ')}.` : ''}` };
  }
  const strength = item.strength || m.strength || '';
  const form = item.dosageForm || m.form;
  const route = item.route || m.route;
  const unit = item.unit || m.unit;
  const details = [!form && 'dose form', !route && 'route', !unit && 'unit'].filter(Boolean);
  if (details.length) return { missing: `Neither SupplyTrack nor CliniTrack gives its ${details.join(', ')}.` };
  const schedule = SCHEDULE[item.schedule ?? 'NONE'];
  if (!schedule || (item.controlled && schedule === 'NONE')) return { missing: 'It is a controlled item in SupplyTrack, but its generic has no schedule there.' };
  // Only a plain "500 mg" is used in dose sums; anything else is left to read.
  const plain = /^(\d+(?:\.\d+)?)\s*(mg|mcg|g|iu)$/i.exec(strength.trim());
  const pack = /^\d+$/.test(item.packSize?.trim() ?? '') ? Number(item.packSize) : 1;
  return {
    drug: {
      hptCode: key(m.hptCode!),
      atcCode: key(m.atcCode!),
      genericName: item.genericName || m.name,
      brandNames: item.brandName ? [item.brandName] : [],
      strength,
      ...(plain ? { strengthValue: Number(plain[1]), strengthUnit: plain[2].toLowerCase() } : {}),
      dosageForm: form!.trim().toUpperCase(),
      route: routeOf(route!),
      packSize: pack > 0 ? pack : 1,
      unitOfIssue: unit!.trim().toUpperCase(),
      controlledSchedule: schedule,
    },
  };
}
