// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { Sidebar } from './Sidebar';
import { LoginCard } from './LoginCard';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => '/',
  useRouter: () => ({ replace: vi.fn() }),
}));

afterEach(cleanup);

const wrap = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>{ui}</NextIntlClientProvider>
);

const reports = [
  { id: '00O000000000001AAA', name: 'Revenue per Service', description: 'Revenue grouped by service line' },
  { id: '00O000000000002AAA', name: 'Status Order Count', description: 'Orders by status' },
];

function sidebar(over: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  const onAsk = vi.fn();
  const onNew = vi.fn();
  render(wrap(
    <Sidebar recent={['Top products YTD']} reports={reports} onAsk={onAsk} onNew={onNew}
      user={{ displayName: 'Test User' }} {...over} />,
  ));
  return { onAsk, onNew };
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

  it('recent questions and New question call back', async () => {
    const { onAsk, onNew } = sidebar();
    await userEvent.click(screen.getByRole('button', { name: 'Top products YTD' }));
    expect(onAsk).toHaveBeenCalledWith('Top products YTD');
    await userEvent.click(screen.getByRole('button', { name: /New question/ }));
    expect(onNew).toHaveBeenCalled();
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
