// Local HTTP front for the Salesforce agent: bound to 127.0.0.1, bearer-authenticated, one JSON route set.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { Config } from '@/server/config';
import { log } from '@/server/log';
import { AppError, type UserCtx } from '@/server/types';
import { askAgent, type AgentResult } from './agent';
import { readAgentSettings, writeAgentSettings, type AgentSettings } from './settings';
import { createSfTools } from './sfTools';

export type AgentDeps = {
  ask?: typeof askAgent;
  whoami?: (instanceUrl: string, token: string) => Promise<string>;
  settings?: {
    read: (cfg: Config) => Promise<AgentSettings>;
    write: (cfg: Config, actor: string, input: unknown) => Promise<AgentSettings>;
  };
};

const MAX_BODY = 16 * 1024;
const MAX_QUESTION = 1000;
const WHOAMI_TTL_MS = 10 * 60_000;
const WHOAMI_MAX = 1000;
const SF_ID = /^[a-zA-Z0-9]{15,18}$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');

class HttpError extends Error {
  constructor(public status: number, public body: unknown) { super('http'); }
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(400, { code: 'INVALID_INPUT' });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, { code: 'INVALID_INPUT' });
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, { code: 'INVALID_INPUT' });
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function defaultWhoami(instanceUrl: string, token: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${instanceUrl}/services/oauth2/userinfo`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError('SF_UNAVAILABLE', 'userinfo unreachable');
  }
  if (res.status === 401) throw new AppError('SESSION_EXPIRED', 'userinfo 401');
  if (!res.ok) throw new AppError('SF_UNAVAILABLE', 'userinfo failed');
  const body = (await res.json().catch(() => null)) as { user_id?: unknown } | null;
  if (typeof body?.user_id !== 'string') throw new AppError('SF_UNAVAILABLE', 'userinfo malformed');
  return body.user_id;
}

export function createAgentServer(cfg: Config & { agentPort: number }, deps: AgentDeps = {}): http.Server {
  const ask = deps.ask ?? askAgent;
  const whoami = deps.whoami ?? defaultWhoami;
  const store = deps.settings ?? { read: readAgentSettings, write: writeAgentSettings };
  const secretDigest = sha256(cfg.agentSecret ?? '');
  const allowedHost = new URL(cfg.sfLoginUrl).host;
  const allowedProtocol = new URL(cfg.sfLoginUrl).protocol;
  const idCache = new Map<string, { id: string; at: number }>(); // successes only

  const authorized = (req: http.IncomingMessage): boolean => {
    if (!cfg.agentSecret) return false;
    const h = req.headers.authorization ?? '';
    const m = /^Bearer (.+)$/.exec(h);
    return !!m && timingSafeEqual(sha256(m[1]), secretDigest);
  };

  async function resolveUser(instanceUrl: string, token: string): Promise<string> {
    const key = sha256hex(token);
    const hit = idCache.get(key);
    if (hit && Date.now() - hit.at < WHOAMI_TTL_MS) return hit.id;
    const id = await whoami(instanceUrl, token);
    if (typeof id !== 'string' || !SF_ID.test(id)) throw new AppError('SF_UNAVAILABLE', 'bad user id');
    if (idCache.size >= WHOAMI_MAX) idCache.delete(idCache.keys().next().value as string);
    idCache.set(key, { id, at: Date.now() });
    return id;
  }

  async function handleAsk(req: http.IncomingMessage): Promise<{ status: number; body: unknown }> {
    const started = Date.now();
    const raw = await readJson(req);
    if (!isObj(raw)) throw new HttpError(400, { code: 'INVALID_INPUT' });
    const { instanceUrl, accessToken, locale, question } = raw;
    if (raw.technical !== undefined && typeof raw.technical !== 'boolean') throw new HttpError(400, { code: 'INVALID_INPUT' });
    const technical = raw.technical === true;
    if (
      typeof instanceUrl !== 'string' || typeof accessToken !== 'string' || !accessToken ||
      typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION ||
      (locale !== 'en' && locale !== 'id') || (raw.userId !== undefined && typeof raw.userId !== 'string')
    ) throw new HttpError(400, { code: 'INVALID_INPUT' });
    let origin: string;
    try {
      const u = new URL(instanceUrl);
      if (u.host !== allowedHost || u.protocol !== allowedProtocol) throw new Error('host');
      origin = u.origin;
    } catch {
      throw new HttpError(400, { code: 'INVALID_INPUT' });
    }

    let userId: string;
    try {
      userId = await resolveUser(origin, accessToken);
    } catch (e) {
      const code = e instanceof AppError && e.code === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'SF_UNAVAILABLE';
      log.info({ event: 'agent_ask', ms: Date.now() - started, code, sfCalls: 0, objects: [] });
      return { status: 200, body: { ok: false, code } };
    }

    const ctx: UserCtx = { userId, instanceUrl: origin, accessToken };
    let sfCalls = 0;
    let sfMs: number[] = [];
    const llmMs: number[] = [];
    let code = 'OK';
    let objects: string[] = [];
    try {
      const settings = await store.read(cfg);
      const tools = createSfTools(cfg, ctx, { cacheKey: sha256hex(accessToken), extra: new Set(settings.blockedFields) });
      let result: AgentResult;
      try {
        result = await ask(cfg, ctx, { question, locale, technical }, { tools, settings, onLlmMs: (ms) => llmMs.push(ms) });
      } finally {
        sfCalls = tools.calls();
        sfMs = tools.sfMs();
      }
      code = result.ok ? 'OK' : result.code;
      if (result.ok) objects = [...new Set(result.sources.map((s) => s.object))];
      return { status: 200, body: result };
    } catch (e) {
      if (e instanceof AppError && e.code === 'SETTINGS_CORRUPT') {
        code = 'SETTINGS_CORRUPT';
        return { status: 500, body: { code } };
      }
      code = 'SF_UNAVAILABLE';
      log.info({ event: 'agent_error', name: e instanceof Error ? e.name : 'unknown', errCode: e instanceof AppError ? e.code : undefined });
      return { status: 500, body: { code } };
    } finally {
      log.info({ event: 'agent_ask', ms: Date.now() - started, code, sfCalls, objects, llmMs, sfMs });
    }
  }

  async function handleSettingsPut(req: http.IncomingMessage): Promise<{ status: number; body: unknown }> {
    const raw = await readJson(req);
    if (!isObj(raw) || typeof raw.actorUserId !== 'string' || raw.actorUserId.length < 1 || raw.actorUserId.length > 64) {
      throw new HttpError(400, { code: 'INVALID_INPUT', message: 'actorUserId must be a string of 1-64 characters' });
    }
    const saved = await store.write(cfg, raw.actorUserId, raw.settings);
    log.info({ event: 'agent_settings_saved', actor: raw.actorUserId });
    return { status: 200, body: saved };
  }

  async function route(req: http.IncomingMessage): Promise<{ status: number; body: unknown; text?: string }> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const key = `${req.method} ${url.pathname}`;
    if (key === 'GET /healthz') return { status: 200, body: null, text: 'ok' };
    const known = ['POST /v1/ask', 'GET /v1/settings', 'PUT /v1/settings'];
    if (!known.includes(key)) return { status: 404, body: {} };
    if (!authorized(req)) return { status: 401, body: {} };
    try {
      if (key === 'POST /v1/ask') return await handleAsk(req);
      if (key === 'PUT /v1/settings') return await handleSettingsPut(req);
      return { status: 200, body: await store.read(cfg) };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: e.body };
      if (e instanceof AppError && e.code === 'SETTINGS_CORRUPT') return { status: 500, body: { code: 'SETTINGS_CORRUPT' } };
      if (e instanceof AppError && e.code === 'INVALID_INPUT') return { status: 400, body: { code: 'INVALID_INPUT', message: e.message } };
      log.info({ event: 'agent_error', name: e instanceof Error ? e.name : 'unknown', errCode: e instanceof AppError ? e.code : undefined });
      return { status: 500, body: { code: 'SF_UNAVAILABLE' } };
    }
  }

  return http.createServer((req, res) => {
    route(req).then(
      (r) => {
        const payload = r.text ?? JSON.stringify(r.body);
        const headers: http.OutgoingHttpHeaders = {
          'Content-Type': r.text !== undefined ? 'text/plain' : 'application/json',
          'Cache-Control': 'no-store',
        };
        if (r.status === 413) headers.Connection = 'close';
        res.writeHead(r.status, headers);
        res.end(payload, () => { if (r.status === 413) req.destroy(); });
      },
      () => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end('{"code":"SF_UNAVAILABLE"}');
      },
    );
  });
}
