// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { ReportsSettings } from './ReportsSettings';
import { SkillsSettings } from './SkillsSettings';
import { SettingsTabs } from './SettingsTabs';

let path = '/settings/reports';
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => path,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const wrap = (ui: React.ReactNode) => <NextIntlClientProvider locale="en" messages={en}>{ui}</NextIntlClientProvider>;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const ID_A = '00O000000000001AAA';
const ID_B = '00O000000000002AAA';
const rep = (id: string, name: string, o: Record<string, unknown> = {}) =>
  ({ id, name, folder: 'Sales', format: 'SUMMARY', supported: true, added: false, enabled: true, notes: '', ...o });
const VIEW = (o: Record<string, unknown> = {}) => ({
  reports: [rep(ID_A, 'Pipeline'), rep(ID_B, 'Raw list', { format: 'TABULAR', supported: false }), rep('00O000000000003', 'Mine', { added: true, folder: '' })],
  skills: [], records: { objects: {} }, ...o,
});

function mockApi(extra: (url: string, init?: RequestInit) => Promise<Response> | null, view: unknown = VIEW()) {
  const fn = vi.fn((url: string, init?: RequestInit) => {
    const r = extra(url, init);
    if (r) return r;
    if (url.startsWith('/api/admin/catalog/objects?name=')) return json({ fields: [{ name: 'Name', label: 'Name', type: 'string' }, { name: 'Phone', label: 'Phone', type: 'phone' }] });
    if (url === '/api/admin/catalog/objects') return json({ objects: [{ name: 'Account', label: 'Account' }] });
    return json(view);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const bodyOf = (fn: ReturnType<typeof vi.fn>, method: string) => {
  const c = fn.mock.calls.find((x) => (x[1] as RequestInit | undefined)?.method === method);
  return c ? { url: c[0] as string, body: c[1].body ? JSON.parse(c[1].body as string) : undefined } : undefined;
};

describe('ReportsSettings', () => {
  it('lists reports, shows Added folder, unsupported label and the access note', async () => {
    mockApi(() => null);
    render(wrap(<ReportsSettings />));
    await screen.findByText('Pipeline');
    expect(screen.getByText("Can't be used yet")).toBeTruthy();
    expect(screen.getByText(/^Added ·/)).toBeTruthy();
    expect(screen.getByText('Users see a Report only if Salesforce lets them open it.')).toBeTruthy();
  });

  it('toggling a report sends PUT {report:{id,enabled:false}}', async () => {
    const fn = mockApi(() => null);
    render(wrap(<ReportsSettings />));
    await userEvent.click(await screen.findByLabelText('Use Pipeline'));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body).toEqual({ report: { id: ID_A, enabled: false } }));
  });

  it('saves notes', async () => {
    const fn = mockApi(() => null);
    render(wrap(<ReportsSettings />));
    await screen.findByText('Pipeline');
    await userEvent.type(screen.getAllByLabelText('Notes')[0], 'hi');
    await userEvent.click(screen.getByLabelText('Save notes for Pipeline'));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body).toEqual({ report: { id: ID_A, notes: 'hi' } }));
  });

  it('adds a report by link and shows the new row', async () => {
    const added = VIEW({ reports: [...VIEW().reports, rep('00O000000000004', 'Brand new', { added: true, folder: '' })] });
    const fn = mockApi((url, init) => (init?.method === 'POST' ? json(added) : null));
    render(wrap(<ReportsSettings />));
    await userEvent.type(await screen.findByLabelText(/Add a Report/), 'https://x/Report/00O000000000004');
    await userEvent.click(screen.getByRole('button', { name: 'Add Report' }));
    await screen.findByText('Brand new');
    expect(bodyOf(fn, 'POST')).toEqual({ url: '/api/admin/catalog/reports', body: { link: 'https://x/Report/00O000000000004' } });
  });

  it('shows the message for BAD_LINK', async () => {
    mockApi((url, init) => (init?.method === 'POST' ? json({ code: 'BAD_LINK' }, 400) : null));
    render(wrap(<ReportsSettings />));
    await userEvent.type(await screen.findByLabelText(/Add a Report/), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Add Report' }));
    expect(await screen.findByText('That is not a Salesforce Report link or id.')).toBeTruthy();
  });

  it('removes an added report with DELETE ?id=', async () => {
    const fn = mockApi((url, init) => (init?.method === 'DELETE' ? json(VIEW()) : null));
    render(wrap(<ReportsSettings />));
    await userEvent.click(await screen.findByLabelText('Remove Mine'));
    await waitFor(() => expect(bodyOf(fn, 'DELETE')?.url).toBe('/api/admin/catalog/reports?id=00O000000000003'));
  });

  it('adds a record object, picks fields and saves PUT {records}', async () => {
    const fn = mockApi(() => null);
    render(wrap(<ReportsSettings />));
    await screen.findByText('Pipeline');
    await userEvent.selectOptions(await screen.findByLabelText('Object'), 'Account');
    await userEvent.click(screen.getByRole('button', { name: 'Add object' }));
    await userEvent.click(await screen.findByLabelText(/^Name/));
    await userEvent.click(screen.getByRole('button', { name: 'Save record lookups' }));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body).toEqual({ records: { Account: { fields: ['Name'] } } }));
  });
});

describe('Reports feedback and limits', () => {
  it('shows a toggle error on the row and a saved message after notes save', async () => {
    let fail = true;
    mockApi((url, init) => {
      if (init?.method !== 'PUT') return null;
      if (fail) return json({ code: 'BAD_REQUEST' }, 400);
      return json(VIEW());
    });
    render(wrap(<ReportsSettings />));
    await userEvent.click(await screen.findByLabelText('Use Pipeline'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Check the values and try again.');
    expect(alert.closest('li')?.textContent).toContain('Pipeline');
    fail = false;
    await userEvent.type(screen.getAllByLabelText('Notes')[0], 'x');
    await userEvent.click(screen.getByLabelText('Save notes for Pipeline'));
    expect((await screen.findByRole('status')).textContent).toBe('Saved.');
  });

  it('stops at 10 objects and disables unchecked fields at 30', async () => {
    const objects = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`Obj${i}`, { fields: [] }]));
    mockApi(() => null, VIEW({ records: { objects } }));
    render(wrap(<ReportsSettings />));
    await screen.findByText('Pipeline');
    // The option list arrives with its own fetch: wait for it, or selectOptions can run before 'Account' exists.
    await screen.findByRole('option', { name: /Account/ });
    await userEvent.selectOptions(screen.getByLabelText('Object'), 'Account');
    expect((screen.getByRole('button', { name: 'Add object' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('You can pick at most 10 objects.')).toBeTruthy();
  });

  it('disables unchecked fields once 30 are chosen', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `F${i}`);
    mockApi((url) => (url.startsWith('/api/admin/catalog/objects?name=')
      ? json({ fields: [...many, 'Extra'].map((n) => ({ name: n, label: n, type: 'string' })) }) : null),
    VIEW({ records: { objects: { Account: { fields: many } } } }));
    render(wrap(<ReportsSettings />));
    const extra = await screen.findByLabelText(/^Extra/);
    expect((extra as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/^F0/) as HTMLInputElement).disabled).toBe(false);
  });
});

describe('SkillsSettings', () => {
  it('still renders the agent section when the catalog fails to load', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ code: 'SF_UNAVAILABLE' }, 502)));
    render(wrap(<SkillsSettings><section aria-label="Agent section" /></SkillsSettings>));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Agent section')).toBeTruthy();
  });

  it('renders the agent section while the catalog is loading', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    render(wrap(<SkillsSettings><section aria-label="Agent section" /></SkillsSettings>));
    expect(screen.getByLabelText('Agent section')).toBeTruthy();
  });

  it('disables unchecked Reports once 5 are picked', async () => {
    const reports = Array.from({ length: 6 }, (_, i) => rep(`00O00000000010${i}AAA`, `R${i}`));
    mockApi(() => null, VIEW({ reports }));
    render(wrap(<SkillsSettings />));
    for (let i = 0; i < 5; i++) await userEvent.click(await screen.findByLabelText(`R${i}`));
    expect((screen.getByLabelText('R5') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('R0') as HTMLInputElement).disabled).toBe(false);
  });

  it('edits an existing skill under its own slug', async () => {
    const skill = { slug: 'one', name: 'One', whenToUse: 'w', instructions: 'i', reportIds: [ID_A.slice(0, 15)], enabled: true };
    const fn = mockApi(() => null, VIEW({ skills: [skill] }));
    render(wrap(<SkillsSettings />));
    await userEvent.click(await screen.findByLabelText('Edit One'));
    await userEvent.type(screen.getByLabelText('Name'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save skill' }));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body.skill).toMatchObject({ slug: 'one', name: 'One2', reportIds: [ID_A.slice(0, 15)] }));
  });

  it('creates a skill with 15-char report ids', async () => {
    const fn = mockApi(() => null);
    render(wrap(<SkillsSettings />));
    await userEvent.type(await screen.findByLabelText('Name'), 'Pipeline Help');
    await userEvent.type(screen.getByLabelText('When to use'), 'Pipeline questions');
    await userEvent.click(screen.getByLabelText('Pipeline'));
    await userEvent.type(screen.getByLabelText('Instructions'), 'Be brief');
    expect(screen.queryByLabelText('Raw list')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save skill' }));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body).toEqual({ skill: {
      slug: 'pipeline-help', name: 'Pipeline Help', whenToUse: 'Pipeline questions', instructions: 'Be brief', reportIds: [ID_A.slice(0, 15)], enabled: true,
    } }));
  });

  it('delete asks inline first, then sends {deleteSkill}', async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const skill = { slug: 'one', name: 'One', whenToUse: 'w', instructions: 'i', reportIds: [ID_A.slice(0, 15)], enabled: true };
    const fn = mockApi(() => null, VIEW({ skills: [skill] }));
    render(wrap(<SkillsSettings />));
    await userEvent.click(await screen.findByLabelText('Delete One'));
    expect(bodyOf(fn, 'PUT')).toBeUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(bodyOf(fn, 'PUT')?.body).toEqual({ deleteSkill: 'one' }));
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('SettingsTabs', () => {
  it('keeps the highlight on nested routes and lists the new tabs', () => {
    path = '/settings/reports/extra';
    render(wrap(<SettingsTabs />));
    expect(screen.getByRole('link', { name: 'Reports' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Skills' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('link', { name: 'AI model' }).getAttribute('aria-current')).toBeNull();
  });
});
