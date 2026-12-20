// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { AppShell, useShell } from './AppShell';
import { resetChats } from '@/lib/chats';

const nav = vi.hoisted(() => ({ path: '/settings', push: vi.fn(), replace: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => nav.path,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
}));

const chatList = [{ id: 'c1', title: 'Top products YTD', createdAt: 1, updatedAt: 1 }, { id: 'c2', title: 'Newer chat', createdAt: 2, updatedAt: 2 }];

beforeEach(() => {
  resetChats();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/conversations') return new Response(JSON.stringify({ chats: chatList }), { status: 200 });
    if (url.startsWith('/api/conversations/')) {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ id: 'c1', title: 'Renamed', createdAt: 1, updatedAt: 3 }), { status: 200 });
    }
    return new Response(JSON.stringify({ reports: [] }), { status: 200 });
  }));
  localStorage.setItem('cb_recent', JSON.stringify(['old']));
  nav.push.mockClear(); nav.replace.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

function NewId() { return <p data-testid="newid">{useShell().newId}</p>; }

const shell = () => render(
  <NextIntlClientProvider locale="en" messages={en}>
    <AppShell displayName="Test User" isAdmin><NewId /></AppShell>
  </NextIntlClientProvider>,
);

describe('AppShell navigation back to the chat', () => {
  it('New question on the Settings page goes to the chat', async () => {
    nav.path = '/settings';
    shell();
    await userEvent.click(screen.getByRole('button', { name: /New question/i }));
    expect(nav.push).toHaveBeenCalledWith('/');
  });

  it('lists chats newest first from the API and removes the old recent list once', async () => {
    nav.path = '/c/c1';
    shell();
    const links = await screen.findAllByRole('link', { name: /Top products YTD|Newer chat/ });
    expect(links.map((l) => l.textContent)).toEqual(['Newer chat', 'Top products YTD']);
    expect(links[1].getAttribute('aria-current')).toBe('page');
    expect(links[1].getAttribute('href')).toBe('/c/c1');
    expect(localStorage.getItem('cb_recent')).toBeNull();
  });

  it('rename and delete call the API; deleting the open chat returns to /', async () => {
    nav.path = '/c/c1';
    shell();
    await screen.findByRole('link', { name: 'Newer chat' });
    const fetchMock = vi.mocked(fetch);
    await userEvent.click(screen.getByRole('button', { name: 'Options for Newer chat' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Chat name' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Renamed{Enter}');
    const patch = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PATCH')!;
    expect(patch[0]).toBe('/api/conversations/c2');
    expect(JSON.parse((patch[1] as RequestInit).body as string)).toEqual({ title: 'Renamed' });
    await userEvent.click(screen.getByRole('button', { name: 'Options for Top products YTD' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const del = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'DELETE')!;
    expect(del[0]).toBe('/api/conversations/c1');
    await vi.waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/'));
  });

  it('on the chat page itself it does not navigate', async () => {
    nav.path = '/';
    shell();
    await userEvent.click(screen.getByRole('button', { name: /New question/i }));
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('Escape closes the chat options menu', async () => {
    nav.path = '/';
    shell();
    await screen.findByRole('link', { name: 'Newer chat' });
    await userEvent.click(screen.getByRole('button', { name: 'Options for Newer chat' }));
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('deleting the open chat resets the chat screen', async () => {
    nav.path = '/c/c1';
    shell();
    await screen.findByRole('link', { name: 'Newer chat' });
    expect(screen.getByTestId('newid').textContent).toBe('0');
    await userEvent.click(screen.getByRole('button', { name: 'Options for Top products YTD' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(screen.getByTestId('newid').textContent).toBe('1'));
    expect(nav.replace).toHaveBeenCalledWith('/');
  });
});
