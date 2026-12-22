import { describe, expect, it } from 'vitest';
import type { Journey } from '@/server/answer/compose';
import { toDisplay } from './journeyModel';

type Step = Journey['steps'][number];
const step = (over: Partial<Step> = {}): Step => ({ name: 'Manager', status: 'done', actors: [], date: null, waitingDays: null, conditional: false, ...over });
const journey = (over: Partial<Journey> = {}): Journey => ({ process: 'Quote approval', status: 'Pending', plannedKnown: true, steps: [], earlier: [], ...over });

describe('toDisplay', () => {
  it('maps each status to its icon, tone and label key', () => {
    const all: Step['status'][] = ['done', 'rejected', 'pending', 'removed', 'skipped', 'not_reached'];
    const d = toDisplay(journey({ steps: all.map((s) => step({ name: s, status: s, waitingDays: s === 'pending' ? 2 : null })) }));
    expect(d.items.map((i) => [i.statusKey, i.icon, i.tone])).toEqual([
      ['done', '✓', 'ok'],
      ['rejected', '✗', 'fail'],
      ['pending', '⏳', 'active'],
      ['removed', '–', 'muted'],
      ['skipped', '–', 'muted'],
      ['not_reached', '○', 'muted'],
    ]);
  });

  it('gives waiting days only for pending steps', () => {
    const d = toDisplay(journey({ steps: [
      step({ status: 'pending', waitingDays: 3 }),
      step({ status: 'done', waitingDays: 3 }),
      step({ status: 'pending', waitingDays: 0 }),
    ] }));
    expect(d.items.map((i) => i.waitingDays)).toEqual([3, null, 0]);
  });

  it('works out waiting days from the date when the agent gave none, using now', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    const d = toDisplay(journey({ steps: [step({ status: 'pending', date: '2026-12-19T09:00:00Z', waitingDays: null })] }), now);
    expect(d.items[0].waitingDays).toBe(3);
  });

  it('keeps conditional, actors and date, and gives each step a unique key', () => {
    const d = toDisplay(journey({ steps: [
      step({ name: 'A', actors: ['X', 'Y'], date: '2026-12-02T10:00:00Z' }),
      step({ name: 'A', status: 'not_reached', conditional: true }),
    ] }));
    expect(d.items[0]).toMatchObject({ name: 'A', actors: ['X', 'Y'], dateIso: '2026-12-02T10:00:00Z', conditional: false });
    expect(d.items[1]).toMatchObject({ conditional: true, dateIso: null });
    expect(new Set(d.items.map((i) => i.key)).size).toBe(2);
  });

  it('maps earlier attempts to a status key, ended step and date', () => {
    const d = toDisplay(journey({ earlier: [
      { attempt: 2, status: 'Removed', endedAt: null, endedStep: null },
      { attempt: 1, status: 'Rejected', endedAt: '2026-12-02T10:00:00Z', endedStep: 'Pricing' },
      { attempt: 0, status: 'Approved', endedAt: null, endedStep: 'Final' },
    ] }));
    expect(d.earlier).toEqual([
      { attempt: 2, statusKey: 'removed', endedStep: null, dateIso: null },
      { attempt: 1, statusKey: 'rejected', endedStep: 'Pricing', dateIso: '2026-12-02T10:00:00Z' },
      { attempt: 0, statusKey: 'done', endedStep: 'Final', dateIso: null },
    ]);
  });

  it('keeps an unknown attempt number as null', () => {
    const d = toDisplay(journey({ earlier: [
      { attempt: null, status: 'Rejected', endedAt: null, endedStep: 'Pricing' },
      { attempt: null, status: 'Removed', endedAt: null, endedStep: null },
    ] }));
    expect(d.earlier.map((e) => e.attempt)).toEqual([null, null]);
  });
});
