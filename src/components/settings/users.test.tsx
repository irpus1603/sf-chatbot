// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { UsersSettings } from './UsersSettings';
import { SettingsTabs } from './SettingsTabs';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => '/settings/users',
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const wrap = (ui: React.ReactNode) => <NextIntlClientProvider locale="en" messages={en}>{ui}</NextIntlClientProvider>;
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const row = (userId: string, o: Record<string, unknown> = {}) => ({
  userId, username: `${userId}@x.test`, displayName: `Name ${userId}`, role: 'user', effectiveRole: 'user', lockedBySetting: false, lastSeen: 1_700_000_000_000, ...o,
});
const LIST = { users: [row('A'), row('B', { role: 'superadmin', effectiveRole: 'superadmin' }), row('C', { lockedBySetting: true, effectiveRole: 'superadmin' })] };

async function mount(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(fetchImpl);
  vi.stubGlobal('fetch', fn);
  render(wrap(<UsersSettings />));
  await screen.findByText('Name A');
  return fn;
}

describe('UsersSettings', () => {
  it('renders a row per user', async () => {
    await mount(() => json(LIST));
    expect(screen.getByText('Name B')).toBeTruthy();
    expect((screen.getByLabelText('Role for Name B') as HTMLSelectElement).value).toBe('superadmin');
    expect((screen.getByLabelText('Role for Name A') as HTMLSelectElement).value).toBe('user');
  });

  it('the role select offers Superadmin, Technical and User', async () => {
    await mount(() => json(LIST));
    const sel = screen.getByLabelText('Role for Name A') as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(['User', 'Technical', 'Superadmin']);
  });

  it('a locked row says it is set by the server and has a disabled selector', async () => {
    await mount(() => json(LIST));
    expect(screen.getByText('Set by the server')).toBeTruthy();
    const sel = screen.getByLabelText('Role for Name C') as HTMLSelectElement;
    expect(sel.disabled).toBe(true);
    expect(sel.value).toBe('superadmin');
  });

  it('changing a role sends PUT and shows the saved state', async () => {
    const after = { users: [row('A', { role: 'superadmin', effectiveRole: 'superadmin' }), LIST.users[1], LIST.users[2]] };
    const fn = await mount((url, init) => json(init?.method === 'PUT' ? after : LIST));
    await userEvent.selectOptions(screen.getByLabelText('Role for Name A'), 'superadmin');
    await screen.findByText('Saved');
    const put = fn.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    expect(put[0]).toBe('/api/admin/users/A');
    expect(JSON.parse(put[1]!.body as string)).toEqual({ role: 'superadmin' });
    expect((screen.getByLabelText('Role for Name A') as HTMLSelectElement).value).toBe('superadmin');
  });

  it('a LAST_SUPERADMIN reply shows its message and keeps the old role', async () => {
    await mount((url, init) => (init?.method === 'PUT' ? json({ code: 'LAST_SUPERADMIN' }, 400) : json(LIST)));
    await userEvent.selectOptions(screen.getByLabelText('Role for Name B'), 'user');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(en.settings.users.error_LAST_SUPERADMIN);
    await waitFor(() => expect((screen.getByLabelText('Role for Name B') as HTMLSelectElement).value).toBe('superadmin'));
  });
});

describe('SettingsTabs', () => {
  it('shows the AI model and Users tabs with the current one marked', () => {
    render(wrap(<SettingsTabs />));
    expect(screen.getByRole('link', { name: 'AI model' }).getAttribute('href')).toBe('/settings');
    const users = screen.getByRole('link', { name: 'Users' });
    expect(users.getAttribute('href')).toBe('/settings/users');
    expect(users.getAttribute('aria-current')).toBe('page');
  });
});
