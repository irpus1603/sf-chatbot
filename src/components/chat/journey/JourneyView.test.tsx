// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../../messages/en.json';
import id from '../../../../messages/id.json';
import type { Answer, Journey } from '@/server/answer/compose';
import { JourneyView } from './JourneyView';
import { AnswerCard } from '../AnswerCard';

vi.mock('../ChartView', () => ({ ChartView: () => <div data-testid="chart" /> }));
vi.mock('../DiagramView', () => ({ DiagramView: () => <div data-testid="diagram" /> }));

afterEach(() => { cleanup(); });

const wrap = (ui: React.ReactNode, locale: 'en' | 'id' = 'en') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : id}>{ui}</NextIntlClientProvider>
);

const journey = (over: Partial<Journey> = {}): Journey => ({
  process: 'Quote approval',
  status: 'Pending',
  plannedKnown: true,
  steps: [
    { name: 'Manager', status: 'done', actors: ['Ani'], date: '2026-12-02T10:00:00Z', waitingDays: null, conditional: false },
    { name: 'Pricing', status: 'pending', actors: ['Budi', 'Citra'], date: '2026-12-19T10:00:00Z', waitingDays: 3, conditional: false },
    { name: 'Finance', status: 'not_reached', actors: [], date: null, waitingDays: null, conditional: true },
  ],
  earlier: [{ attempt: 1, status: 'Rejected', endedAt: '2026-12-02T10:00:00Z', endedStep: 'Pricing' }],
  ...over,
});

const dayMonth = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(iso));

describe('JourneyView', () => {
  it('renders an ordered list with one item per step and a text status on each', () => {
    render(wrap(<JourneyView journey={journey()} />));
    const list = screen.getByRole('list', { name: 'Approval journey' });
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('Manager');
    expect(items[0].textContent).toContain('Approved');
    expect(items[1].textContent).toContain('In progress');
    expect(items[2].textContent).toContain('Not reached');
    // The icon is decoration: the status is carried by text.
    const icon = items[0].querySelector('[aria-hidden="true"]');
    expect(icon?.textContent).toBe('✓');
  });

  it('shows actors, a short date, and waiting text only on the pending step', () => {
    render(wrap(<JourneyView journey={journey()} />));
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).toContain('Ani');
    expect(items[0].textContent).toContain(dayMonth('2026-12-02T10:00:00Z'));
    expect(items[1].textContent).toContain('2 approvers: Budi and Citra');
    expect(items[0].textContent).not.toContain('approver');
    expect(items[1].textContent).toContain('waiting 3 days');
    expect(items[0].textContent).not.toContain('waiting');
  });

  it('says "waiting since today" for a pending step under one day, and singular for one day', () => {
    const j = journey();
    render(wrap(<JourneyView journey={{ ...j, steps: [{ ...j.steps[1], waitingDays: 0 }, { ...j.steps[1], name: 'Legal', waitingDays: 1 }] }} />));
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).toContain('waiting since today');
    expect(items[1].textContent).toContain('waiting 1 day');
    expect(items[1].textContent).not.toContain('1 days');
  });

  it('marks a conditional step that was not reached as "may be skipped", and not a reached one', () => {
    const j = journey();
    render(wrap(<JourneyView journey={{ ...j, steps: [{ ...j.steps[0], conditional: true }, j.steps[2]] }} />));
    const items = screen.getAllByRole('listitem');
    expect(items[0].textContent).not.toContain('may be skipped');
    expect(items[1].textContent).toContain('may be skipped');
  });

  it('lists earlier attempts above the steps', () => {
    render(wrap(<JourneyView journey={journey()} />));
    const line = screen.getByText(`Attempt 1: rejected at Pricing · ${dayMonth('2026-12-02T10:00:00Z')}`);
    const list = screen.getByRole('list', { name: 'Approval journey' });
    expect(line.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('writes an earlier attempt without a step or date', () => {
    render(wrap(<JourneyView journey={journey({ earlier: [{ attempt: 2, status: 'Removed', endedAt: null, endedStep: null }] })} />));
    expect(screen.getByText('Attempt 2: recalled')).toBeTruthy();
  });

  it('writes earlier attempts with no number when the count is unknown, newest first, in both locales', () => {
    const earlier = [
      { attempt: null, status: 'Rejected', endedAt: null, endedStep: 'Pricing' },
      { attempt: null, status: 'Removed', endedAt: null, endedStep: null },
    ];
    render(wrap(<JourneyView journey={journey({ earlier })} />));
    const lines = [...document.querySelectorAll('.c-journey__earlier')].map((p) => p.textContent);
    expect(lines).toEqual(['Earlier attempt: rejected at Pricing', 'Earlier attempt: recalled']);
    expect(document.body.textContent).not.toMatch(/Attempt \d/);
    cleanup();
    render(wrap(<JourneyView journey={journey({ earlier })} />, 'id'));
    expect(screen.getByText('Percobaan sebelumnya: ditolak di Pricing')).toBeTruthy();
  });

  it('shows the planned-steps note only when plannedKnown is false', () => {
    render(wrap(<JourneyView journey={journey()} />));
    expect(screen.queryByText(/planned steps are not readable/)).toBeNull();
    cleanup();
    render(wrap(<JourneyView journey={journey({ plannedKnown: false })} />));
    expect(screen.getByText('Showing steps taken so far; planned steps are not readable with your access.')).toBeTruthy();
  });

  it('gives skipped and not-reached steps a dashed connector class and each step its tone class', () => {
    const j = journey();
    render(wrap(<JourneyView journey={{ ...j, steps: [...j.steps, { ...j.steps[2], name: 'Legal', status: 'skipped', conditional: false }] }} />));
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.className.includes('c-journey__step--dashed'))).toEqual([false, false, true, true]);
    expect(items.map((li) => li.className.match(/c-journey__step--(ok|fail|active|muted)/)?.[1])).toEqual(['ok', 'active', 'muted', 'muted']);
  });

  it('lays out more than 5 steps as a column at every width, and 5 or fewer as a row', () => {
    const j = journey();
    const nine = Array.from({ length: 9 }, (_, i) => ({ ...j.steps[0], name: `Step ${i + 1}` }));
    const { container } = render(wrap(<JourneyView journey={{ ...j, steps: nine }} />));
    expect(screen.getAllByRole('listitem')).toHaveLength(9);
    expect(container.querySelector('.c-journey')?.classList.contains('c-journey--many')).toBe(true);
    cleanup();
    const five = render(wrap(<JourneyView journey={{ ...j, steps: nine.slice(0, 5) }} />));
    expect(five.container.querySelector('.c-journey')?.classList.contains('c-journey--many')).toBe(false);
    const css = fs.readFileSync(path.join(__dirname, 'journey.css'), 'utf8');
    expect(css).toMatch(/\.c-journey--many \.c-journey__steps\s*\{[^}]*flex-direction:\s*column/);
  });

  it('leaves no dangling separator in the caption when the process name is empty', () => {
    const { container } = render(wrap(<JourneyView journey={journey({ process: '' })} />));
    expect(container.querySelector('.c-card__caption')?.textContent).toBe('Approval journey');
    cleanup();
    const r = render(wrap(<JourneyView journey={journey()} />));
    expect(r.container.querySelector('.c-card__caption')?.textContent).toBe('Approval journey · Quote approval');
  });

  it('renders in Indonesian', () => {
    render(wrap(<JourneyView journey={journey()} />, 'id'));
    expect(screen.getByRole('list', { name: 'Alur persetujuan' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')[1].textContent).toContain('menunggu 3 hari');
    expect(screen.getAllByRole('listitem')[1].textContent).toContain('2 pemberi persetujuan: Budi dan Citra');
  });

  it('journey.css lays the steps out in a column under 520px with a container query, using tokens only', () => {
    const css = fs.readFileSync(path.join(__dirname, 'journey.css'), 'utf8');
    expect(css).toMatch(/\.c-journey\s*\{[^}]*container-type:\s*inline-size/);
    expect(css).toMatch(/@container[^{]*520px/);
    expect(css).toContain('var(--ok-text)');
    expect(css).toContain('var(--fail-text)');
    expect(css).toContain('dashed');
  });
});

describe('AnswerCard with a journey', () => {
  const answer = (over: Partial<Answer> = {}): Answer => ({
    text: 'Quote Q-1 waits for Pricing.',
    headline: { label: '', value: null, formatted: '' }, chart: null, table: { columns: [], rows: [] }, sources: [],
    records: [{ ref: 'j1', title: 'Approval steps', columns: ['Step'], rows: [['Manager-row']], idColumn: -1 }],
    followUps: [], notes: [],
    ...over,
  });

  it('renders the journey above the record tables when present', () => {
    render(wrap(<AnswerCard answer={answer({ journey: journey() })} currency="IDR" onAsk={vi.fn()} />));
    const list = screen.getByRole('list', { name: 'Approval journey' });
    const row = screen.getByText('Manager-row');
    expect(list.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders no journey without answer.journey', () => {
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.queryByRole('list', { name: 'Approval journey' })).toBeNull();
  });
});

describe('journey messages', () => {
  const KEYS = ['title', 'status.done', 'status.rejected', 'status.pending', 'status.removed', 'status.skipped', 'status.not_reached', 'maySkip', 'waitingDays', 'waitingToday', 'attempt', 'attemptEarlier', 'plannedUnknown', 'approvers'];
  const get = (o: unknown, k: string) => k.split('.').reduce<unknown>((a, p) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[p] : undefined), o);
  it.each([['en', en], ['id', id]])('%s has every chat.journey key', (_, m) => {
    for (const k of KEYS) expect(typeof get(m, `chat.journey.${k}`), k).toBe('string');
  });
});
