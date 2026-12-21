import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildAuthorize, exchangeCode, refreshTokens } from '@/server/auth/oauth';
import { getUserCtx } from '@/server/auth/userContext';
import { saveTokens, getTokens, type StoredTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { AppError } from '@/server/types';
import type { Config } from '@/server/config';

const LOGIN = 'https://b2b-io--cpqpro.sandbox.my.salesforce.com';
let dir: string;
let cfg: Config;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-oauth-'));
  cfg = {
    sfLoginUrl: LOGIN,
    sfClientId: 'client-abc',
    sfCallbackUrl: 'https://app.example/api/auth/callback',
    dataDir: dir,
    sfHomeRoot: path.join(dir, 'sfhome'),
    sessionSecret: 's'.repeat(40),
    tokenKey: crypto.randomBytes(32),
    sfApiVersion: 'v62.0',
  } as Config;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Call = { url: string; init?: RequestInit };
function fakeFetch(responses: Array<{ status?: number; body: unknown }>, calls: Call[] = []) {
  let i = 0;
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const r = responses[i++];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fn, calls };
}

const base: StoredTokens = {
  userId: '005ABC', instanceUrl: 'https://inst.example', accessToken: 'old-at',
  refreshToken: 'rt-1', displayName: 'Test User', issuedAt: Date.now(),
};

describe('buildAuthorize', () => {
  it('builds a PKCE S256 authorize URL', () => {
    const { url, verifier, state } = buildAuthorize(cfg);
    expect(url.startsWith(`${LOGIN}/services/oauth2/authorize?`)).toBe(true);
    const q = new URL(url).searchParams;
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe('client-abc');
    expect(q.get('redirect_uri')).toBe(cfg.sfCallbackUrl);
    expect(q.get('scope')).toBe('api refresh_token');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('state')).toBe(state);
    expect(q.get('code_challenge')).toBe(crypto.createHash('sha256').update(verifier).digest('base64url'));
    expect(verifier.length).toBeGreaterThanOrEqual(43);
  });
  it('is random per call', () => {
    expect(buildAuthorize(cfg).state).not.toBe(buildAuthorize(cfg).state);
  });
});

describe('exchangeCode', () => {
  it('posts the PKCE grant and maps the response', async () => {
    const { fn, calls } = fakeFetch([
      { body: { access_token: 'at', refresh_token: 'rt', instance_url: 'https://inst.example', id: 'https://x/id/00D123/005ABC' } },
      { body: { name: 'Test User' } },
    ]);
    const t = await exchangeCode(cfg, 'the-code', 'the-verifier', fn);
    expect(calls[0].url).toBe(`${LOGIN}/services/oauth2/token`);
    expect(calls[0].init?.method).toBe('POST');
    const form = new URLSearchParams(String(calls[0].init?.body));
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('the-code');
    expect(form.get('code_verifier')).toBe('the-verifier');
    expect(form.get('client_id')).toBe('client-abc');
    expect(form.get('redirect_uri')).toBe(cfg.sfCallbackUrl);
    expect(calls[1].url).toBe('https://inst.example/services/oauth2/userinfo');
    expect(new Headers(calls[1].init?.headers).get('authorization')).toBe('Bearer at');
    expect(t).toMatchObject({ userId: '005ABC', instanceUrl: 'https://inst.example', accessToken: 'at', refreshToken: 'rt', displayName: 'Test User' });
  });
  describe('username lookup', () => {
    const UID = '005000000000001AAA';
    const tokenBody = { access_token: 'at', refresh_token: 'rt', instance_url: 'https://inst.example', id: `https://x/id/00D123/${UID}` };
    it('queries the username with the bearer token and stores it', async () => {
      const { fn, calls } = fakeFetch([
        { body: tokenBody }, { body: { name: 'Test User' } },
        { body: { records: [{ Username: 'Admin@Example.com' }] } },
      ]);
      const t = await exchangeCode(cfg, 'c', 'v', fn);
      const q = encodeURIComponent(`SELECT Username FROM User WHERE Id = '${UID}'`);
      expect(calls).toHaveLength(3);
      expect(calls[2].url).toBe(`https://inst.example/services/data/v62.0/query?q=${q}`);
      expect(new Headers(calls[2].init?.headers).get('authorization')).toBe('Bearer at');
      expect(t.username).toBe('Admin@Example.com');
    });
    it('still succeeds with no username when the query returns non-200', async () => {
      const { fn } = fakeFetch([{ body: tokenBody }, { body: {} }, { status: 403, body: {} }]);
      const t = await exchangeCode(cfg, 'c', 'v', fn);
      expect(t.username).toBeUndefined();
      expect(t.accessToken).toBe('at');
    });
    it('still succeeds when the query fetch throws', async () => {
      let n = 0;
      const fn = (async () => {
        n++;
        if (n === 1) return new Response(JSON.stringify(tokenBody));
        if (n === 2) return new Response(JSON.stringify({}));
        throw new Error('network');
      }) as typeof fetch;
      const t = await exchangeCode(cfg, 'c', 'v', fn);
      expect(t.username).toBeUndefined();
    });
    it('skips the query when the user id is not 15-18 alphanumerics', async () => {
      const { fn, calls } = fakeFetch([
        { body: { ...tokenBody, id: "https://x/id/00D123/005'; DROP" } }, { body: {} },
      ]);
      const t = await exchangeCode(cfg, 'c', 'v', fn);
      expect(calls).toHaveLength(2);
      expect(t.username).toBeUndefined();
    });
  });
  it('throws SESSION_EXPIRED when the exchange is rejected', async () => {
    const { fn } = fakeFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    await expect(exchangeCode(cfg, 'c', 'v', fn)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
});

describe('refreshTokens', () => {
  it('keeps the stored username', async () => {
    const { fn } = fakeFetch([{ body: { access_token: 'new-at' } }]);
    const t = await refreshTokens(cfg, { ...base, username: 'a@b.c' }, fn);
    expect(t.username).toBe('a@b.c');
  });
  it('returns a new access token and keeps the refresh token', async () => {
    const { fn, calls } = fakeFetch([{ body: { access_token: 'new-at', instance_url: 'https://inst.example' } }]);
    const t = await refreshTokens(cfg, base, fn);
    const form = new URLSearchParams(String(calls[0].init?.body));
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('rt-1');
    expect(form.get('client_id')).toBe('client-abc');
    expect(t.accessToken).toBe('new-at');
    expect(t.refreshToken).toBe('rt-1');
    expect(t.userId).toBe('005ABC');
    expect(t.issuedAt).toBeGreaterThanOrEqual(base.issuedAt);
  });
  it('throws SESSION_EXPIRED on invalid_grant', async () => {
    const { fn } = fakeFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    const err = await refreshTokens(cfg, base, fn).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe('SESSION_EXPIRED');
  });
  it.each([
    [400, { error: 'invalid_client_id', error_description: 'client identifier invalid' }, 'AUTH_ERROR'],
    [401, { error: 'invalid_client', error_description: 'invalid client credentials' }, 'AUTH_ERROR'],
    [403, 'not json', 'AUTH_ERROR'],
    [503, { error: 'unavailable' }, 'SF_UNAVAILABLE'],
  ])('maps a %i token-endpoint error other than invalid_grant (%j) to %s', async (status, body, code) => {
    const { fn } = fakeFetch([{ status, body }]);
    await expect(refreshTokens(cfg, base, fn)).rejects.toMatchObject({ code });
    const ex = fakeFetch([{ status, body }]);
    await expect(exchangeCode(cfg, 'c', 'v', ex.fn)).rejects.toMatchObject({ code });
  });
});

describe('getUserCtx', () => {
  it('throws SESSION_EXPIRED without a valid session', async () => {
    await expect(getUserCtx(cfg, undefined)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    await expect(getUserCtx(cfg, 'garbage')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it('throws SESSION_EXPIRED when no tokens are stored', async () => {
    await expect(getUserCtx(cfg, createSessionCookie(cfg, '005ABC'))).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });
  it('returns the context for fresh tokens without refreshing', async () => {
    await saveTokens(cfg, base);
    const { fn, calls } = fakeFetch([]);
    const { ctx } = await getUserCtx(cfg, createSessionCookie(cfg, '005ABC'), fn);
    expect(ctx).toEqual({ userId: '005ABC', instanceUrl: 'https://inst.example', accessToken: 'old-at' });
    expect(calls).toHaveLength(0);
  });
  it('refreshes and persists stale tokens', async () => {
    await saveTokens(cfg, { ...base, issuedAt: Date.now() - 60 * 60 * 1000 });
    const { fn } = fakeFetch([{ body: { access_token: 'new-at' } }]);
    const { ctx, tokens } = await getUserCtx(cfg, createSessionCookie(cfg, '005ABC'), fn);
    expect(ctx.accessToken).toBe('new-at');
    expect(tokens.accessToken).toBe('new-at');
    expect((await getTokens(cfg, '005ABC'))?.accessToken).toBe('new-at');
  });
  it('a revoked refresh token deletes the stored tokens and the sf home', async () => {
    await saveTokens(cfg, { ...base, issuedAt: Date.now() - 60 * 60 * 1000 });
    const home = path.join(dir, 'sfhome', crypto.createHash('sha256').update('005ABC').digest('hex'));
    fs.mkdirSync(home, { recursive: true });
    const { fn } = fakeFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    await expect(getUserCtx(cfg, createSessionCookie(cfg, '005ABC'), fn)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(await getTokens(cfg, '005ABC')).toBeNull();
    expect(fs.existsSync(home)).toBe(false);
  });
});
