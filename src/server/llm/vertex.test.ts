import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isCompleteSelection } from '@/lib/providers';
import { getProvider } from './index';
import { createTokenSource, parseServiceAccount, REGION_RE, vertexBaseUrl, type ServiceAccount } from './vertex';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const sa: ServiceAccount = { project_id: 'proj-one', client_email: 'bot@p1.iam.gserviceaccount.com', private_key: privateKey, private_key_id: 'kid-1' };
const saJson = (over: Record<string, unknown> = {}) => JSON.stringify({ type: 'service_account', ...sa, ...over });

describe('parseServiceAccount', () => {
  it('accepts valid JSON with whitespace and a BOM', () => {
    expect(parseServiceAccount('\uFEFF  \n' + saJson() + '\n ')).toEqual(sa);
  });
  it('names the first bad field without leaking values', () => {
    const noKey = JSON.parse(saJson());
    delete noKey.private_key;
    expect(() => parseServiceAccount(JSON.stringify(noKey))).toThrow('SA_INVALID:private_key');
    expect(() => parseServiceAccount(saJson({ type: 'authorized_user' }))).toThrow('SA_INVALID:type');
    expect(() => parseServiceAccount('not json')).toThrow('SA_INVALID:json');
    expect(() => parseServiceAccount(saJson({ project_id: '' }))).toThrow('SA_INVALID:project_id');
    expect(() => parseServiceAccount(saJson({ client_email: 5 }))).toThrow('SA_INVALID:client_email');
    expect(() => parseServiceAccount(saJson({ private_key_id: undefined }))).toThrow('SA_INVALID:private_key_id');
    expect(() => parseServiceAccount(saJson({ private_key: 'not a pem' }))).toThrow('SA_INVALID:private_key');
    try {
      parseServiceAccount(saJson({ type: 'authorized_user' }));
    } catch (e) {
      expect((e as Error).message).not.toContain('PRIVATE KEY');
    }
  });
  it('rejects more than 10,000 characters', () => {
    expect(() => parseServiceAccount('x'.repeat(10_001))).toThrow('SA_INVALID:size');
  });
});

describe('vertexBaseUrl and REGION_RE', () => {
  it('builds global and regional urls', () => {
    expect(vertexBaseUrl('proj-one', 'global')).toBe('https://aiplatform.googleapis.com/v1/projects/proj-one/locations/global/endpoints/openapi');
    expect(vertexBaseUrl('proj-one', 'asia-southeast2')).toBe('https://asia-southeast2-aiplatform.googleapis.com/v1/projects/proj-one/locations/asia-southeast2/endpoints/openapi');
  });
  it('rejects a crafted region or project id', () => {
    expect(() => vertexBaseUrl('proj-one', 'evil.com/x#')).toThrow('SA_INVALID:region');
    expect(() => vertexBaseUrl('proj-one', 'global/../x')).toThrow('SA_INVALID:region');
    expect(() => vertexBaseUrl('p1', 'global')).toThrow('SA_INVALID:project_id');
    expect(() => vertexBaseUrl('a/../b?x=1', 'global')).toThrow('SA_INVALID:project_id');
    expect(() => parseServiceAccount(saJson({ project_id: 'evil.com/x' }))).toThrow('SA_INVALID:project_id');
  });
  it('getProvider refuses a crafted region', () => {
    class F { constructor(public o: unknown) {} }
    expect(() => getProvider({ provider: 'vertex', model: 'm', apiKey: saJson(), region: 'evil.com/x#' }, { openai: F })).toThrow('SA_INVALID:region');
  });
  it('validates regions', () => {
    for (const ok of ['global', 'us-central1', 'asia-southeast2']) expect(REGION_RE.test(ok)).toBe(true);
    for (const bad of ['Asia', '', 'us_central1', 'us-central']) expect(REGION_RE.test(bad)).toBe(false);
  });
});

function fakeFetch(calls: { body: URLSearchParams }[], over: { status?: number; expires_in?: number; delay?: boolean } = {}) {
  return (async (_url: string, init: { body: string }) => {
    calls.push({ body: new URLSearchParams(init.body) });
    if (over.delay) await new Promise((r) => setTimeout(r, 5));
    const status = over.status ?? 200;
    return { ok: status === 200, status, json: async () => ({ access_token: `tok-${calls.length}`, expires_in: over.expires_in ?? 3600 }), text: async () => 'SECRET BODY' };
  }) as unknown as typeof fetch;
}

describe('createTokenSource', () => {
  it('posts a signed JWT assertion', async () => {
    const calls: { body: URLSearchParams }[] = [];
    const src = createTokenSource(sa, { fetch: fakeFetch(calls), now: () => 1_700_000_000_000 });
    expect(await src()).toBe('tok-1');
    const body = calls[0].body;
    expect(body.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, c, s] = body.get('assertion')!.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' });
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(claims).toMatchObject({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: 1_700_000_000, exp: 1_700_003_600 });
    const v = createVerify('RSA-SHA256').update(`${h}.${c}`);
    expect(v.verify(createPublicKey(publicKey), Buffer.from(s, 'base64url'))).toBe(true);
  });
  it('caches, then refreshes when under 5 minutes remain', async () => {
    const calls: { body: URLSearchParams }[] = [];
    let t = 0;
    const src = createTokenSource(sa, { fetch: fakeFetch(calls), now: () => t });
    await src();
    t = 3000_000; // 50 minutes in, 10 left
    await src();
    expect(calls).toHaveLength(1);
    t = 3360_000; // 4 minutes left
    expect(await src()).toBe('tok-2');
    expect(calls).toHaveLength(2);
  });
  it('shares one in-flight request', async () => {
    const calls: { body: URLSearchParams }[] = [];
    const src = createTokenSource(sa, { fetch: fakeFetch(calls, { delay: true }), now: () => 0 });
    const [a, b] = await Promise.all([src(), src()]);
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
  });
  it('throws a status-only error on failure; 400/401 surface as 401', async () => {
    for (const [status, want] of [[400, 401], [401, 401], [500, 500]]) {
      const src = createTokenSource(sa, { fetch: fakeFetch([], { status }), now: () => 0 });
      const err = await src().catch((e) => e);
      expect(err.status).toBe(want);
      expect(String(err.message)).not.toContain('SECRET');
    }
  });
  it('passes an abort signal and retries after a failed fetch', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let n = 0;
    const f = (async (_u: string, init: { signal?: AbortSignal }) => {
      signals.push(init.signal);
      if (++n === 1) throw new DOMException('timed out', 'TimeoutError');
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok-ok', expires_in: 3600 }) };
    }) as unknown as typeof fetch;
    const src = createTokenSource(sa, { fetch: f, now: () => 0 });
    await expect(src()).rejects.toThrow();
    expect(await src()).toBe('tok-ok');
    expect(n).toBe(2);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

describe('vertex provider wiring', () => {
  it('completes selections', () => {
    expect(isCompleteSelection({ provider: 'vertex', model: 'm', apiKey: '{..}', region: 'global' })).toBe(true);
    expect(isCompleteSelection({ provider: 'vertex', model: 'm', apiKey: '{..}', region: 'Asia' })).toBe(false);
    expect(isCompleteSelection({ provider: 'vertex', model: 'm', apiKey: '', region: 'global' })).toBe(false);
    expect(isCompleteSelection({ provider: 'vertex', model: 'm', apiKey: '{..}' })).toBe(false);
  });
  it('builds the client with baseURL, token source and google/ model', async () => {
    const rec: { args?: any[]; reqs: any[] } = { reqs: [] };
    const Fake = class {
      constructor(...a: unknown[]) { rec.args = a; }
      chat = { completions: { create: async (r: unknown) => { rec.reqs.push(r); return { choices: [{ message: { content: 'hi' } }] }; } } };
    };
    const p = getProvider({ provider: 'vertex', model: 'gemini-2.5-flash', apiKey: saJson(), region: 'global' }, { openai: Fake });
    const o = rec.args![0];
    expect(o.baseURL).toBe(vertexBaseUrl('proj-one', 'global'));
    expect(typeof o.apiKey).toBe('function');
    await p.complete([{ role: 'user', content: 'q' }], []);
    expect(rec.reqs[0].model).toBe('google/gemini-2.5-flash');
  });
});
