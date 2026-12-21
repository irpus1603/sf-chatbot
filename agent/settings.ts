// Admin-editable settings for the Salesforce agent: plain JSON (no secrets) under DATA_DIR/agent.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../src/server/config';
import { AppError } from '../src/server/types';

export type AgentSettings = {
  version: 1;
  instructions: string;
  technicalInstructions: string;
  rules: { name: string; text: string }[];
  blockedFields: string[];
  updatedAt?: number;
  updatedBy?: string;
};

export const DEFAULT_SETTINGS: AgentSettings = {
  version: 1,
  instructions: '',
  technicalInstructions: '',
  rules: [
    {
      name: 'PO number',
      text: 'A number the user calls PO or order can be the Order Number, the Order Reference Number or the PO Number. Match it against Order.OrderNumber, Order.OrderReferenceNumber, Order.PoNumber and Quote.vlocity_cmt__PoNumber__c. If several records match, show them all and say which field matched.',
    },
    {
      name: 'Sales PIC',
      text: 'The sales PIC of a customer is the Account Owner (Account.Owner.Name); also list Account Team members if any.',
    },
  ],
  blockedFields: [],
};

const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;
const trimmed = (max: number) => z.string().trim().min(1).max(max);
const body = {
  instructions: z.string().trim().max(4000),
  technicalInstructions: z.string().trim().max(4000).default(''),
  rules: z.array(z.object({ name: trimmed(80), text: trimmed(500) })).max(30),
  blockedFields: z.array(z.string().regex(FIELD_RE)).max(100),
};
const InputSchema = z.object(body);
const FileSchema = z.object({
  version: z.literal(1),
  ...body,
  updatedAt: z.number().optional(),
  updatedBy: z.string().optional(),
});

const clone = (s: AgentSettings): AgentSettings => structuredClone(s);
const fileFor = (cfg: Config) => path.join(cfg.dataDir, 'agent', 'settings.json');

export async function readAgentSettings(cfg: Config): Promise<AgentSettings> {
  let raw: string;
  try {
    raw = await fs.readFile(fileFor(cfg), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return clone(DEFAULT_SETTINGS);
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError('SETTINGS_CORRUPT', 'The agent settings file is not valid JSON.');
  }
  const r = FileSchema.safeParse(parsed);
  if (!r.success) throw new AppError('SETTINGS_CORRUPT', 'The agent settings file does not match the expected format.');
  return r.data;
}

let chain: Promise<unknown> = Promise.resolve();

export function writeAgentSettings(cfg: Config, actor: string, input: unknown): Promise<AgentSettings> {
  const run = chain.then(() => doWrite(cfg, actor, input));
  chain = run.catch(() => undefined);
  return run;
}

async function doWrite(cfg: Config, actor: string, input: unknown): Promise<AgentSettings> {
  const r = InputSchema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
    throw new AppError('INVALID_INPUT', msg);
  }
  await readAgentSettings(cfg); // refuses to overwrite a corrupt file
  const next: AgentSettings = { version: 1, ...r.data, updatedAt: Date.now(), updatedBy: actor };
  const file = fileFor(cfg);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  return clone(next);
}
