import path from 'node:path';
import { z } from 'zod';
import type { Config } from '@/server/config';
import { readJson, updateJson, type JsonStoreOpts } from '@/server/store/jsonFile';

export type ReportEntry = { enabled: boolean; notes: string; added: boolean; updatedAt: number; updatedBy: string };
export type Skill = {
  name: string; whenToUse: string; reportIds: string[]; instructions: string;
  enabled: boolean; updatedAt: number; updatedBy: string;
};
export type Catalog = {
  version: 1;
  reports: Record<string, ReportEntry>;
  skills: Record<string, Skill>;
  records: { objects: Record<string, { fields: string[] }> };
};

const MAX_ADDED_REPORTS = 20;
const MAX_SKILLS = 30;
const MAX_OBJECTS = 10;
const MAX_FIELDS = 30;
const CACHE_MS = 5000;

const ID15 = /^[A-Za-z0-9]{15}$/;
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

const id15 = z.string().regex(ID15);
export const ReportPatch = z.object({ enabled: z.boolean().optional(), notes: z.string().max(1000).optional() });
export const SkillInput = z.object({
  slug: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(80),
  whenToUse: z.string().min(1).max(300),
  instructions: z.string().min(1).max(2000),
  reportIds: z.array(id15).min(1).max(5),
  enabled: z.boolean(),
});
export const RecordObjects = z.record(
  z.string().regex(API_NAME),
  z.object({ fields: z.array(z.string().regex(API_NAME)) }),
);

/** A bare 15/18-char Salesforce id, or a URL containing `/Report/<id>`, as the 15-char id. */
export function toId15(idOrUrl: string): string | null {
  const s = idOrUrl.trim();
  const m = /^([A-Za-z0-9]{15})(?:[A-Za-z0-9]{3})?$/.exec(s) ?? /\/Report\/([A-Za-z0-9]{15})(?:[A-Za-z0-9]{3})?(?:[/?#]|$)/.exec(s);
  return m ? m[1] : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const store: JsonStoreOpts<Catalog> = {
  event: 'catalog',
  empty: () => ({ version: 1, reports: {}, skills: {}, records: { objects: {} } }),
  parse: (json) => {
    if (!isRecord(json) || json.version !== 1 || !isRecord(json.reports) || !isRecord(json.skills)) return null;
    const objects = isRecord(json.records) && isRecord(json.records.objects) ? json.records.objects : {};
    return {
      version: 1,
      reports: json.reports as Catalog['reports'],
      skills: json.skills as Catalog['skills'],
      records: { objects: objects as Catalog['records']['objects'] },
    };
  },
};

const fileFor = (cfg: Config) => path.join(cfg.dataDir, 'settings', 'catalog.json');

const cache = new Map<string, { at: number; data: Catalog }>();
const generation = new Map<string, number>();
const gen = (file: string) => generation.get(file) ?? 0;

export async function readCatalog(cfg: Config): Promise<Catalog> {
  const file = fileFor(cfg);
  const hit = cache.get(file);
  if (hit && Date.now() - hit.at < CACHE_MS) return structuredClone(hit.data);
  const g = gen(file);
  const data = await readJson(file, store);
  if (g === gen(file)) cache.set(file, { at: Date.now(), data });
  return structuredClone(data);
}

async function change(cfg: Config, mutate: (c: Catalog) => void): Promise<Catalog> {
  const file = fileFor(cfg);
  const bump = () => { generation.set(file, gen(file) + 1); cache.delete(file); };
  bump();
  try {
    const out = await updateJson(file, store, mutate);
    return structuredClone(out);
  } finally {
    bump();
  }
}

function reportId(id: string): string {
  const v = toId15(id);
  if (!v) throw new Error('BAD_ID');
  return v;
}

const addedCount = (c: Catalog) => Object.values(c.reports).filter((r) => r.added).length;

export async function updateReport(cfg: Config, actor: string, id: string, patch: { enabled?: boolean; notes?: string }): Promise<Catalog> {
  const key = reportId(id);
  return change(cfg, (c) => {
    const prev = (Object.hasOwn(c.reports, key) ? c.reports[key] : undefined) ?? { enabled: true, notes: '', added: false, updatedAt: 0, updatedBy: '' };
    c.reports[key] = {
      ...prev,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      updatedAt: Date.now(),
      updatedBy: actor,
    };
  });
}

export async function addReport(cfg: Config, actor: string, id: string): Promise<Catalog> {
  const key = reportId(id);
  return change(cfg, (c) => {
    if (Object.hasOwn(c.reports, key)) return; // already in the catalog: nothing to add
    if (addedCount(c) >= MAX_ADDED_REPORTS) throw new Error('LIMIT');
    c.reports[key] = { enabled: true, notes: '', added: true, updatedAt: Date.now(), updatedBy: actor };
  });
}

export async function removeReport(cfg: Config, actor: string, id: string): Promise<Catalog> {
  const key = reportId(id);
  return change(cfg, (c) => {
    if (!Object.hasOwn(c.reports, key) || !c.reports[key].added) throw new Error('NOT_ADDED');
    delete c.reports[key];
  });
}

export function upsertSkill(
  cfg: Config, actor: string, slug: string, s: Omit<Skill, 'updatedAt' | 'updatedBy'>,
): Promise<Catalog> {
  if (slug === '__proto__') return Promise.reject(new Error('BAD_ID'));
  return change(cfg, (c) => {
    if (!Object.hasOwn(c.skills, slug) && Object.keys(c.skills).length >= MAX_SKILLS) throw new Error('LIMIT');
    c.skills[slug] = {
      name: s.name, whenToUse: s.whenToUse, reportIds: [...s.reportIds], instructions: s.instructions,
      enabled: s.enabled, updatedAt: Date.now(), updatedBy: actor,
    };
  });
}

export function deleteSkill(cfg: Config, _actor: string, slug: string): Promise<Catalog> {
  return change(cfg, (c) => { delete c.skills[slug]; });
}

export function setRecordObjects(
  cfg: Config, _actor: string, objects: Record<string, { fields: string[] }>,
): Promise<Catalog> {
  const names = Object.keys(objects);
  if (names.length > MAX_OBJECTS || names.some((n) => objects[n].fields.length > MAX_FIELDS)) {
    return Promise.reject(new Error('LIMIT'));
  }
  return change(cfg, (c) => {
    c.records = { objects: Object.fromEntries(names.map((n) => [n, { fields: [...objects[n].fields] }])) };
  });
}
