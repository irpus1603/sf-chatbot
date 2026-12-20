// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import idMessages from '../../../messages/id.json';
import { Sidebar } from './Sidebar';
import { LoginCard } from './LoginCard';
import AppError from '@/app/[locale]/(app)/error';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => '/',
  useRouter: () => ({ replace: vi.fn() }),
}));

afterEach(cleanup);

const wrap = (ui: React.ReactNode, locale: 'en' | 'id' = 'en') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : idMessages}>{ui}</NextIntlClientProvider>
);

const reports = [
  { id: '00O000000000001AAA', name: 'Revenue per Service', description: 'Revenue grouped by service line' },
  { id: '00O000000000002AAA', name: 'Status Order Count', description: 'Orders by status' },
];

const chats = [
  { id: 'cur', title: 'Top products YTD', createdAt: 2, updatedAt: 2 },
  { id: 'old', title: 'Orders by status', createdAt: 1, updatedAt: 1 },
];

function sidebar(over: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  const onAsk = vi.fn();
  const onNew = vi.fn();
  const onRename = vi.fn();
  const onDelete = vi.fn();
  render(wrap(
    <Sidebar chats={chats} currentChatId="cur" onRename={onRename} onDelete={onDelete} reports={reports} onAsk={onAsk} onNew={onNew}
      user={{ displayName: 'Test User' }} {...over} />,
  ));
  return { onAsk, onNew, onRename, onDelete };
}

describe('Sidebar', () => {
  it('renders each report name', () => {
    sidebar();
    for (const r of reports) expect(screen.getByRole('button', { name: r.name })).toBeTruthy();
  });

  it('clicking a report asks a starter question containing its name', async () => {
    const { onAsk } = sidebar();
    await userEvent.click(screen.getByRole('button', { name: 'Revenue per Service' }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onAsk.mock.calls[0][0]).toContain('Revenue per Service');
  });

  it('clicking the info button shows the description and sets aria-expanded', async () => {
    sidebar();
    const info = screen.getAllByRole('button', { name: /About/ })[0];
    expect(info.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Revenue grouped by service line')).toBeNull();
    await userEvent.click(info);
    expect(info.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Revenue grouped by service line')).toBeTruthy();
  });

  it('lists chats as links to /c/<id>, marks the current one, and New question calls back', async () => {
    const { onNew } = sidebar();
    const cur = screen.getByRole('link', { name: 'Top products YTD' });
    expect(cur.getAttribute('href')).toBe('/c/cur');
    expect(cur.getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Orders by status' }).getAttribute('aria-current')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /New question/ }));
    expect(onNew).toHaveBeenCalled();
  });

  it('renames a chat inline and deletes it after a confirmation', async () => {
    const { onRename, onDelete } = sidebar();
    await userEvent.click(screen.getByRole('button', { name: 'Options for Orders by status' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Chat name' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Status report{Enter}');
    expect(onRename).toHaveBeenCalledWith('old', 'Status report');
    await userEvent.click(screen.getByRole('button', { name: 'Options for Top products YTD' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith('cur');
  });

  it('shows the signed-in user and a logout link', () => {
    sidebar();
    expect(screen.getByText('Test User')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Sign out/ }).getAttribute('href')).toBe('/api/auth/logout');
  });
});

describe('LoginCard', () => {
  it('links to the Salesforce sign-in route', () => {
    render(wrap(<LoginCard />));
    expect(screen.getByRole('link', { name: /Salesforce/ }).getAttribute('href')).toBe('/api/auth/login');
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('shows a localized message for ?error= codes', () => {
    const cases: [string | undefined, 'en' | 'id', RegExp][] = [
      ['denied', 'en', /cancelled or not allowed/],
      ['AUTH_ERROR', 'en', /not set up correctly/],
      ['SF_UNAVAILABLE', 'id', /tidak dapat dihubungi/],
      ['SESSION_EXPIRED', 'en', /sign in again/],
      ['<script>', 'en', /did not complete/],
      ['ERROR', 'id', /belum selesai/],
    ];
    for (const [error, locale, text] of cases) {
      render(wrap(<LoginCard error={error} />, locale));
      expect(screen.getByRole('alert').textContent, error).toMatch(text);
      cleanup();
    }
  });
});

describe('(app) error boundary', () => {
  it('shows a localized message, never the error text, and retries', async () => {
    const retry = vi.fn();
    render(wrap(<AppError error={new Error('RangeError: secret detail')} retry={retry} />, 'id'));
    expect(screen.getByRole('alert').textContent).toContain('Terjadi kesalahan');
    expect(screen.getByRole('alert').textContent).not.toContain('secret detail');
    await userEvent.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe('design rule', () => {
  it('no hex colours in src/components', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(e.name) && !e.name.endsWith('.test.tsx') && !e.name.endsWith('.test.ts')) {
          fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => {
            if (/#[0-9a-fA-F]{3,8}\b/.test(l)) hits.push(`${p}:${i + 1}`);
          });
        }
      }
    };
    walk(path.resolve(__dirname, '..'));
    expect(hits).toEqual([]);
  });
});
