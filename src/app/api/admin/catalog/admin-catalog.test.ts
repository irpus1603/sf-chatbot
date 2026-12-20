// /api/admin/catalog in process: real routes, admin guard, store and session; Salesforce calls stubbed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const logInfo = vi.hoisted(() => vi.fn());
vi.mock('@/server/log', () => ({ log: { info: logInfo } }));
const sf = vi.hoisted(() => ({
  runSf: vi.fn(),
  describeReport: vi.fn(),
}));
vi.mock('@/server/sf/cli', () => ({
  runSf: sf.runSf,
  withRefresh: (_cfg: unknown, t: { userId: string; instanceUrl: string; accessToken: string }, fn: (c: unknown) => unknown) =>
    fn({ userId: t.userId, instanceUrl: t.instanceUrl, accessToken: t.accessToken }),
}));
vi.mock('@/server/sf/reports', async (orig) => {
  const real = await orig<typeof import('@/server/sf/reports')>();
  const { readCatalog } = await import('@/server/catalog/store');
  return {
    ...real,
    describeReport: sf.describeReport,
    listReportsForAdmin: async (cfg: Parameters<typeof readCatalog>[0]) => {
      const c = await readCatalog(cfg);
      const folder = [{ id: '00OMS000000DluJ2AS', name: 'Pipeline', folder: 'AI Chatbot', format: 'SUMMARY', supported: true }];
      const added = Object.keys(c.reports).filter((k) => c.reports[k].added)
        .map((k) => ({ id: k, name: 'Added', folder: '', format: 'MATRIX', supported: true }));
      return [...folder, ...added].map((r) => {
        const e = c.reports[r.id.slice(0, 15)];
        return { ...r, description: 'secret-desc', notes: e?.notes ?? '', added: e?.added ?? false, enabled: e?.enabled ?? true };
      });
    },
  };
});

import { loadConfig } from '@/server/config';
import { saveTokens } from '@/server/auth/tokenStore';
import { createSessionCookie } from '@/server/auth/session';
import { recordSignIn } from '@/server/auth/users';
import { readCatalog } from '@/server/catalog/store';
import { GET, PUT } from './route';
import { POST, DELETE } from './reports/route';
import { GET as OBJECTS } from './objects/route';

const URL_ = 'https://app.example/api/admin/catalog';
const R1 = '00OMS000000DluJ';
const R1_18 = '00OMS000000DluJ2AS';
const R2 = '00OMS000000DluK';
let dir: string;
let admin: string;
let plain: string;
const saved = { ...process.env };

const tok = (userId: string, username: string) => ({
  userId, instanceUrl: 'https://example.my.salesforce.com', accessToken: 'at-secret', refreshToken: 'rt-secret', displayName: 'U', issuedAt: Date.now(), username,
});
function req(method: string, sub: string, body?: unknown, o: { cookie?: string | null; origin?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie !== null) headers.cookie = `cb_session=${o.cookie ?? admin}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (o.origin) headers.origin = o.origin;
  return new NextRequest(URL_ + sub, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const skill = (o: Record<string, unknown> = {}) => ({
  slug: 'pipe', name: 'Pipeline', whenToUse: 'when asked', instructions: 'do it', reportIds: [R1], enabled: true, ...o,
});

beforeEach(async () => {
  logInfo.mockClear();
  sf.runSf.mockReset();
  sf.describeReport.mockReset();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-catalog-'));
  Object.assign(process.env, {
    SF_CLIENT_ID: 'client', SF_CALLBACK_URL: 'https://app.example/api/auth/callback', DATA_DIR: dir,
    SESSION_SECRET: 's'.repeat(40), TOKEN_ENC_KEY: crypto.randomBytes(32).toString('base64'),
    ADMIN_USERS: 'boss@example.com',
  });
  const cfg = loadConfig();
  await saveTokens(cfg, tok('005ADMIN', 'boss@example.com'));
  await saveTokens(cfg, tok('005PLAIN', 'user@example.com'));
  await recordSignIn(cfg, { userId: '005ADMIN', username: 'boss@example.com', displayName: 'Boss' }, 1);
  await recordSignIn(cfg, { userId: '005PLAIN', username: 'user@example.com', displayName: 'Plain' }, 2);
  admin = createSessionCookie(cfg, '005ADMIN');
  plain = createSessionCookie(cfg, '005PLAIN');
});
afterEach(() => { process.env = { ...saved }; fs.rmSync(dir, { recursive: true, force: true }); });

describe('/api/admin/catalog', () => {
  it('signed out gives 401 on every route', async () => {
    const o = { cookie: null };
    expect((await GET(req('GET', '', undefined, o))).status).toBe(401);
    expect((await PUT(req('PUT', '', { deleteSkill: 'x' }, o))).status).toBe(401);
    expect((await POST(req('POST', '/reports', { link: R1 }, o))).status).toBe(401);
    expect((await DELETE(req('DELETE', '/reports?id=' + R1, undefined, o))).status).toBe(401);
    expect((await OBJECTS(req('GET', '/objects', undefined, o))).status).toBe(401);
  });

  it('a non-superadmin gets 403 on every route', async () => {
    const o = { cookie: plain };
    expect((await GET(req('GET', '', undefined, o))).status).toBe(403);
    expect((await PUT(req('PUT', '', { deleteSkill: 'x' }, o))).status).toBe(403);
    expect((await POST(req('POST', '/reports', { link: R1 }, o))).status).toBe(403);
    expect((await DELETE(req('DELETE', '/reports?id=' + R1, undefined, o))).status).toBe(403);
    expect((await OBJECTS(req('GET', '/objects', undefined, o))).status).toBe(403);
  });

  it('GET returns reports, skills and records without descriptions', async () => {
    const res = await GET(req('GET', ''));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/secret/);
    expect(JSON.parse(text)).toEqual({
      reports: [{ id: R1_18, name: 'Pipeline', folder: 'AI Chatbot', format: 'SUMMARY', supported: true, added: false, enabled: true, notes: '' }],
      skills: [], records: { objects: {} },
    });
  });

  it('PUT report patches enabled and notes; too-long notes give 400', async () => {
    const res = await PUT(req('PUT', '', { report: { id: R1_18, enabled: false, notes: 'use for pipeline' } }));
    expect(res.status).toBe(200);
    expect((await res.json()).reports[0]).toMatchObject({ enabled: false, notes: 'use for pipeline' });
    expect((await PUT(req('PUT', '', { report: { id: R1, notes: 'x'.repeat(1001) } }))).status).toBe(400);
    expect((await PUT(req('PUT', '', { report: { id: 'nope' } }))).status).toBe(400);
    expect((await PUT(req('PUT', '', { nothing: 1 }))).status).toBe(400);
  });

  it('PUT skill saves, compares 18-char and 15-char ids, and deletes', async () => {
    const res = await PUT(req('PUT', '', { skill: skill() }));
    expect(res.status).toBe(200);
    expect((await res.json()).skills).toMatchObject([{ slug: 'pipe', name: 'Pipeline', reportIds: [R1] }]);
    const del = await PUT(req('PUT', '', { deleteSkill: 'pipe' }));
    expect((await del.json()).skills).toEqual([]);
  });

  it('PUT skill with an unknown report gives 400 UNKNOWN_REPORT', async () => {
    const res = await PUT(req('PUT', '', { skill: skill({ reportIds: [R2] }) }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'UNKNOWN_REPORT' });
    expect((await readCatalog(loadConfig())).skills).toEqual({});
  });

  it('PUT records stores objects; 11 objects give 400 LIMIT', async () => {
    const ok = await PUT(req('PUT', '', { records: { Opportunity: { fields: ['Name', 'Amount'] } } }));
    expect((await ok.json()).records).toEqual({ objects: { Opportunity: { fields: ['Name', 'Amount'] } } });
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Obj${i}`, { fields: ['Name'] }]));
    const res = await PUT(req('PUT', '', { records: many }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'LIMIT' });
  });

  it('PUT enforces content-type and origin', async () => {
    const r = new NextRequest(URL_, { method: 'PUT', headers: { cookie: `cb_session=${admin}` }, body: '{}' });
    expect((await PUT(r)).status).toBe(415);
    expect((await PUT(req('PUT', '', { deleteSkill: 'x' }, { origin: 'https://evil.example' }))).status).toBe(403);
  });

  it('logs the event and a hashed actor only', async () => {
    await PUT(req('PUT', '', { report: { id: R1, notes: 'private note' } }));
    expect(logInfo).toHaveBeenCalledTimes(1);
    const entry = logInfo.mock.calls[0][0];
    expect(Object.keys(entry).sort()).toEqual(['actorHash', 'event']);
    expect(JSON.stringify(entry)).not.toMatch(/005ADMIN|private note/);
  });
});

describe('/api/admin/catalog/reports', () => {
  it('POST with no id in the link gives 400 BAD_LINK', async () => {
    const res = await POST(req('POST', '/reports', { link: 'https://x.example/lightning/o/Report/home' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'BAD_LINK' });
    expect(sf.describeReport).not.toHaveBeenCalled();
  });

  it('POST a valid link describes as the admin and adds the Report', async () => {
    sf.describeReport.mockResolvedValue({ id: R2 });
    const res = await POST(req('POST', '/reports', { link: `https://x.my.salesforce.com/lightning/r/Report/${R2}AAA/view` }));
    expect(res.status).toBe(200);
    expect(sf.describeReport.mock.calls[0][1]).toMatchObject({ userId: '005ADMIN' });
    expect(sf.describeReport.mock.calls[0][2]).toBe(R2);
    const { reports } = await res.json();
    expect(reports.find((r: { id: string }) => r.id === R2)).toMatchObject({ added: true, enabled: true });
  });

  it('POST when describe finds no access gives 404 NOT_FOUND and adds nothing', async () => {
    const { AppError } = await import('@/server/types');
    sf.describeReport.mockRejectedValue(new AppError('NO_ACCESS', 'x'));
    const res = await POST(req('POST', '/reports', { link: R2 }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'NOT_FOUND' });
    expect((await readCatalog(loadConfig())).reports).toEqual({});
  });

  it('POST past 20 added Reports gives 400 LIMIT', async () => {
    sf.describeReport.mockResolvedValue({});
    for (let i = 0; i < 20; i++) expect((await POST(req('POST', '/reports', { link: `00OMS00000${String(i).padStart(5, '0')}` }))).status).toBe(200);
    const res = await POST(req('POST', '/reports', { link: '00OMS0000099999' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: 'LIMIT' });
  });

  it('DELETE removes an added Report; others give 404, bad id 400', async () => {
    sf.describeReport.mockResolvedValue({});
    await POST(req('POST', '/reports', { link: R2 }));
    const res = await DELETE(req('DELETE', `/reports?id=${R2}`));
    expect(res.status).toBe(200);
    expect((await res.json()).reports.some((r: { id: string }) => r.id === R2)).toBe(false);
    expect((await DELETE(req('DELETE', `/reports?id=${R2}`))).status).toBe(404);
    expect((await DELETE(req('DELETE', `/reports?id=${R1}`))).status).toBe(404);
    expect((await DELETE(req('DELETE', '/reports?id=bad'))).status).toBe(400);
    expect((await DELETE(req('DELETE', '/reports'))).status).toBe(400);
  });
});

describe('/api/admin/catalog/objects', () => {
  it('lists queryable objects with the admin login via runSf', async () => {
    sf.runSf.mockResolvedValue({ sobjects: [
      { name: 'Opportunity', label: 'Opportunity', queryable: true },
      { name: 'Hidden', label: 'Hidden', queryable: false },
      { name: 'Account', label: 'Account', queryable: true },
    ] });
    const res = await OBJECTS(req('GET', '/objects'));
    expect(await res.json()).toEqual({ objects: [{ name: 'Account', label: 'Account' }, { name: 'Opportunity', label: 'Opportunity' }] });
    expect(sf.runSf.mock.calls[0][1]).toMatchObject({ userId: '005ADMIN' });
    expect(sf.runSf.mock.calls[0][3]).toEqual({ raw: true });
  });

  it('lists fields of one object as name, label and type only', async () => {
    sf.runSf.mockResolvedValue({ fields: [{ name: 'Amount', label: 'Amount', type: 'currency', length: 18, picklistValues: ['x'] }] });
    const res = await OBJECTS(req('GET', '/objects?name=Opportunity'));
    expect(await res.json()).toEqual({ fields: [{ name: 'Amount', label: 'Amount', type: 'currency' }] });
    expect(sf.runSf.mock.calls[0][2][3]).toMatch(/\/sobjects\/Opportunity\/describe$/);
  });

  it('rejects a bad object name with 400 and maps an expired session to 401', async () => {
    expect((await OBJECTS(req('GET', '/objects?name=../x'))).status).toBe(400);
    expect(sf.runSf).not.toHaveBeenCalled();
    const { AppError } = await import('@/server/types');
    sf.runSf.mockRejectedValue(new AppError('SESSION_EXPIRED', 'x'));
    expect((await OBJECTS(req('GET', '/objects'))).status).toBe(401);
  });
});
