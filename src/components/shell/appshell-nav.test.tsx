// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { AppShell } from './AppShell';
import { RECENT_KEY } from '@/lib/recent';

const nav = vi.hoisted(() => ({ path: '/settings', push: vi.fn(), replace: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ reports: [] }), { status: 200 })));
  localStorage.setItem(RECENT_KEY, JSON.stringify(['Top products YTD']));
  nav.push.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const shell = () => render(
  <NextIntlClientProvider locale="en" messages={en}>
    <AppShell displayName="Test User" isAdmin><p>page</p></AppShell>
  </NextIntlClientProvider>,
);

describe('AppShell navigation back to the chat', () => {
  it('New question on the Settings page goes to the chat', async () => {
    nav.path = '/settings';
    shell();
    await userEvent.click(screen.getByRole('button', { name: /New question/i }));
    expect(nav.push).toHaveBeenCalledWith('/');
  });

  it('a recent question on the Settings page goes to the chat', async () => {
    nav.path = '/settings';
    shell();
    await userEvent.click(await screen.findByRole('button', { name: 'Top products YTD' }));
    expect(nav.push).toHaveBeenCalledWith('/');
  });

  it('on the chat page itself it does not navigate', async () => {
    nav.path = '/';
    shell();
    await userEvent.click(screen.getByRole('button', { name: /New question/i }));
    expect(nav.push).not.toHaveBeenCalled();
  });
});
