// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import id from '../../../messages/id.json';
import { AgentSettings } from './AgentSettings';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (locale: 'en' | 'id' = 'en') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : id}><AgentSettings /></NextIntlClientProvider>
);
const res = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const base = { version: 1, instructions: '', rules: [{ name: 'PO', text: 'po text' }], blockedFields: ['Account.Rating'] };
const rules = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `r${i}`, text: `t${i}` }));

async function mount(get: unknown, put?: () => Promise<Response>, status = 200) {
  const f = vi.fn((_u: string, init?: RequestInit) => (init?.method === 'PUT' && put ? put() : res(get, status)));
  vi.stubGlobal('fetch', f);
  render(wrap());
  return f;
}

describe('AgentSettings', () => {
  it('the counter shows 4,000 left on empty instructions and counts down', async () => {
    await mount(base);
    expect((await screen.findByTestId('ag-counter')).textContent).toBe('4,000 characters left');
    await userEvent.type(screen.getByLabelText('Instructions'), 'hello');
    expect(screen.getByTestId('ag-counter').textContent).toBe('3,995 characters left');
  });

  it('adding a 31st rule is disabled', async () => {
    await mount({ ...base, rules: rules(30) });
    const add = await screen.findByRole('button', { name: 'Add rule' });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Remove rule 1' }));
    expect((screen.getByRole('button', { name: 'Add rule' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('save sends the settings shape', async () => {
    const f = await mount(base, () => res(base));
    await userEvent.type(await screen.findByLabelText('Instructions'), ' Be brief ');
    await userEvent.type(screen.getByLabelText('Technical instructions'), ' Check flows ');
    expect(screen.getByTestId('ag-tech-counter').textContent).toBe('3,987 characters left');
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    await userEvent.type(screen.getByLabelText('Rule name 2'), 'Sales');
    await userEvent.type(screen.getByLabelText('Rule text 2'), 'Owner');
    await userEvent.type(screen.getByLabelText('Blocked fields'), '{enter}Contact.Title{enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(f.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(true));
    const put = f.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(put[0]).toBe('/api/admin/agent');
    expect(JSON.parse(String(put[1]?.body))).toEqual({ settings: {
      version: 1, instructions: 'Be brief', technicalInstructions: 'Check flows',
      rules: [{ name: 'PO', text: 'po text' }, { name: 'Sales', text: 'Owner' }],
      blockedFields: ['Account.Rating', 'Contact.Title'],
    } });
    expect((await screen.findByRole('status')).textContent).toBe('Settings saved.');
  });

  it('a malformed blocked field disables Save', async () => {
    await mount(base);
    await userEvent.type(await screen.findByLabelText('Blocked fields'), '{enter}nodot');
    expect(screen.getByRole('alert').textContent).toContain('Object.Field');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the message of a 400', async () => {
    await mount(base, () => res({ code: 'INVALID_INPUT', message: 'rules: at most 30 items' }, 400));
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('status')).textContent).toBe('rules: at most 30 items');
  });

  it('a 503 on load and on save says the agent is not available', async () => {
    await mount({ code: 'AGENT_UNAVAILABLE' }, undefined, 503);
    expect((await screen.findByRole('alert')).textContent).toBe('The Salesforce agent is not available.');
    cleanup();
    await mount(base, () => res({ code: 'AGENT_UNAVAILABLE' }, 503));
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('status')).textContent).toBe('The Salesforce agent is not available.');
  });

  it('SETTINGS_CORRUPT tells the admin saving will fail until the file is fixed (both locales)', async () => {
    await mount({ code: 'SETTINGS_CORRUPT' }, undefined, 500);
    expect((await screen.findByRole('alert')).textContent).toMatch(/unreadable.*Saving will fail/);
    cleanup();
    vi.stubGlobal('fetch', vi.fn(() => res({ code: 'SETTINGS_CORRUPT' }, 500)));
    render(wrap('id'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/tidak dapat dibaca.*gagal/);
  });
});
