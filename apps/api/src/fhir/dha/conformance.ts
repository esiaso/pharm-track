/**
 * A small conformance checker for the Kenya DHA profiles (Kenya Core and
 * ePrescription), run by the unit tests against the vendored guides
 * (fhir/ke-core, fhir/ke-erx). It reads each
 * profile's differential and checks what PharmTrack can get wrong:
 *
 * - meta.profile names the profile;
 * - required elements are present (min ≥ 1) and forbidden ones absent (max 0),
 *   at every level where the parent element exists;
 * - a choice element keeps to the types the profile allows (medication[x] as a
 *   CodeableConcept only);
 * - required bindings to the guide's own value sets: a coding from the bound
 *   code system, and a code that exists when the guide lists the codes;
 * - fixed and pattern values;
 * - the guide's complex extensions: known sub-extensions, required ones
 *   present, value types.
 *
 * It is not the HL7 validator (base FHIR rules, invariants and HL7 value sets
 * are not checked): CI runs that too (see .github/workflows/ci.yml).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Json = Record<string, any>;

export interface Issue {
  path: string;
  message: string;
}

export class IgPackage {
  readonly byUrl = new Map<string, Json>();

  /** One or more vendored guides (fhir/ke-core, fhir/ke-erx). */
  constructor(dirs: string | string[]) {
    for (const dir of ([] as string[]).concat(dirs)) {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        const r = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        if (r.url && !this.byUrl.has(r.url)) this.byUrl.set(r.url, r);
      }
    }
  }

  get(url: string): Json | undefined {
    return this.byUrl.get(url.split('|')[0]);
  }
}

const asArray = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

interface Node {
  value: unknown;
  path: string;
}

/** The values at one path segment under each node ("dose[x]" collects doseQuantity, doseRange…). */
function step(nodes: Node[], segment: string, slice?: string): Node[] {
  const out: Node[] = [];
  for (const n of nodes) {
    if (!n.value || typeof n.value !== 'object') continue;
    const obj = n.value as Json;
    const keys = segment.endsWith('[x]')
      ? Object.keys(obj).filter((k) => k.startsWith(segment.slice(0, -3)) && (!slice || k === slice))
      : [segment];
    for (const k of keys) asArray(obj[k]).forEach((v, i) => out.push({ value: v, path: `${n.path}.${k}${Array.isArray(obj[k]) ? `[${i}]` : ''}` }));
  }
  return out;
}

function matchesPattern(value: unknown, pattern: unknown): boolean {
  if (pattern === null || typeof pattern !== 'object') return value === pattern;
  if (Array.isArray(pattern)) return pattern.every((p) => asArray(value).some((v) => matchesPattern(v, p)));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(pattern as Json).every(([k, p]) => matchesPattern((value as Json)[k], p));
}

export class ConformanceChecker {
  constructor(private readonly ig: IgPackage) {}

  /** Checks a resource against the profile in its meta.profile (or the one given). */
  check(input: Json, profileUrl?: string): Issue[] {
    // A versioned canonical ("…/kenya-core-measure|1.0.0", as Kenya Core's examples have) names the same profile.
    const resource = input.meta?.profile ? { ...input, meta: { ...input.meta, profile: asArray(input.meta.profile).map((p) => (typeof p === 'string' ? p.split('|')[0] : p)) } } : input;
    const url = profileUrl ?? asArray(resource.meta?.profile)[0];
    if (typeof url !== 'string') return [{ path: resource.resourceType, message: 'meta.profile names no profile' }];
    const sd = this.ig.get(url);
    if (!sd) return [{ path: resource.resourceType, message: `profile ${url} is not in the guide` }];
    const issues: Issue[] = [];
    if (!asArray(resource.meta?.profile).includes(sd.url)) issues.push({ path: `${resource.resourceType}.meta.profile`, message: `must include ${sd.url}` });
    if (resource.resourceType !== sd.type) issues.push({ path: resource.resourceType, message: `profile is for ${sd.type}` });
    this.checkElements(sd, { value: resource, path: resource.resourceType }, issues);
    this.checkExtensions(resource, resource.resourceType, issues);
    return issues;
  }

  private checkElements(sd: Json, root: Node, issues: Issue[]) {
    for (const el of sd.differential?.element ?? []) {
      const [, ...segments] = (el.path as string).split('.');
      if (!segments.length) continue;
      // A type slice such as dose[x]:doseQuantity names the concrete element.
      const slice: string | undefined = el.sliceName && (el.path as string).endsWith('[x]') ? el.sliceName : undefined;
      if (el.sliceName && !slice) continue; // value slices (identifier by system) are open: skip
      if (segments.some((s: string) => s === 'extension' || s === 'modifierExtension') || (el.id as string).includes('extension:')) continue;
      const parents = segments.slice(0, -1).reduce((nodes: Node[], s: string) => step(nodes, s), [root]);
      const last = segments[segments.length - 1];
      for (const parent of parents) {
        const values = step([parent], last, slice);
        const where = `${parent.path}.${slice ?? last}`;
        if (el.min > 0 && values.length < el.min) issues.push({ path: where, message: `is required (min ${el.min})` });
        if (el.max === '0' && values.length) issues.push({ path: where, message: 'is not allowed' });
        if (el.max === '1' && values.length > 1 && !last.endsWith('[x]')) issues.push({ path: where, message: 'allows one value' });
        if (last.endsWith('[x]') && Array.isArray(el.type) && !slice) {
          const allowed = el.type.map((t: Json) => `${last.slice(0, -3)}${upperFirst(t.code)}`);
          for (const k of Object.keys(parent.value as Json)) {
            if (k.startsWith(last.slice(0, -3)) && /^[A-Z]/.test(k.slice(last.length - 3)) && !allowed.includes(k)) issues.push({ path: `${parent.path}.${k}`, message: `must be one of ${allowed.join(', ')}` });
          }
        }
        for (const v of values) {
          for (const [k, p] of Object.entries(el as Json)) {
            if ((k.startsWith('fixed') || k.startsWith('pattern')) && !matchesPattern(v.value, p)) issues.push({ path: v.path, message: `must match ${JSON.stringify(p)}` });
          }
          if (el.binding?.strength === 'required' && el.binding.valueSet) this.checkBinding(v, el.binding.valueSet, issues);
        }
      }
    }
  }

  /** Required binding to one of the guide's own value sets (HL7 ones are left to the HL7 validator). */
  private checkBinding(v: Node, valueSetUrl: string, issues: Issue[]) {
    const vs = this.ig.get(valueSetUrl);
    if (!vs) return;
    const systems = new Map<string, Json | undefined>();
    for (const inc of vs.compose?.include ?? []) {
      if (!inc.system) continue;
      const cs = this.ig.get(inc.system);
      const listed: Set<string> | undefined = inc.concept ? new Set(inc.concept.map((c: Json) => c.code)) : undefined;
      systems.set(inc.system, { cs, listed });
    }
    if (!systems.size) return;
    const value = v.value as Json;
    const codings: Json[] = typeof value === 'string' ? [] : value?.coding ? value.coding : value?.system ? [value] : [];
    const ours = codings.filter((c) => systems.has(c.system));
    if (!ours.length) {
      issues.push({ path: v.path, message: `needs a coding from ${valueSetUrl} (${[...systems.keys()].join(', ')})` });
      return;
    }
    for (const c of ours) {
      const { cs, listed } = systems.get(c.system)!;
      if (listed && !listed.has(c.code)) issues.push({ path: v.path, message: `${c.code} is not in ${valueSetUrl}` });
      else if (cs?.content === 'complete' && !(cs.concept ?? []).some((x: Json) => x.code === c.code)) issues.push({ path: v.path, message: `${c.code} is not a code in ${c.system}` });
    }
  }

  /** The guide's complex extensions, wherever they appear. */
  private checkExtensions(value: unknown, path: string, issues: Issue[]) {
    if (Array.isArray(value)) return value.forEach((v, i) => this.checkExtensions(v, `${path}[${i}]`, issues));
    if (!value || typeof value !== 'object') return;
    const obj = value as Json;
    for (const [i, ext] of asArray(obj.extension).entries()) {
      const sd = typeof (ext as Json).url === 'string' ? this.ig.get((ext as Json).url) : undefined;
      if (sd?.type === 'Extension') this.checkExtension(ext as Json, sd, `${path}.extension[${i}]`, issues);
    }
    for (const [k, v] of Object.entries(obj)) if (k !== 'extension') this.checkExtensions(v, `${path}.${k}`, issues);
  }

  private checkExtension(ext: Json, sd: Json, path: string, issues: Issue[]) {
    const slices = new Map<string, { min: number; max: string; types: string[] }>();
    for (const el of sd.differential?.element ?? []) {
      const m = /^Extension\.extension:([^.]+)$/.exec(el.id);
      if (m) slices.set(m[1], { min: el.min ?? 0, max: el.max ?? '*', types: [] });
      const t = /^Extension\.extension:([^.]+)\.value\[x\]$/.exec(el.id);
      if (t && Array.isArray(el.type)) slices.get(t[1])!.types = el.type.map((x: Json) => `value${upperFirst(x.code)}`);
    }
    const subs = asArray(ext.extension) as Json[];
    for (const s of subs) {
      const slice = slices.get(s.url);
      if (!slice) issues.push({ path, message: `${s.url} is not a part of ${sd.url}` });
      else {
        const valueKey = Object.keys(s).find((k) => k.startsWith('value'));
        if (slice.types.length && (!valueKey || !slice.types.includes(valueKey))) issues.push({ path: `${path}.${s.url}`, message: `must be ${slice.types.join(' or ')}` });
      }
    }
    for (const [name, slice] of slices) {
      const n = subs.filter((s) => s.url === name).length;
      if (n < slice.min) issues.push({ path, message: `${name} is required` });
      if (slice.max === '1' && n > 1) issues.push({ path, message: `${name} allows one value` });
    }
    if (Object.keys(ext).some((k) => k.startsWith('value'))) issues.push({ path, message: 'a complex extension has no value of its own' });
  }
}
