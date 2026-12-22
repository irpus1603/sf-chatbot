// Pure display model for the approval journey: status → icon, tone and label key.
// The view adds the translated text; nothing here touches the DOM or i18n.
import type { Journey } from '@/server/answer/compose';

export type StepStatus = Journey['steps'][number]['status'];
export type Icon = '✓' | '✗' | '⏳' | '○' | '–';
export type Tone = 'ok' | 'fail' | 'active' | 'muted';

export type DisplayItem = {
  key: string;
  name: string;
  statusKey: StepStatus;
  icon: Icon;
  tone: Tone;
  actors: string[];
  dateIso: string | null;
  waitingDays: number | null;
  conditional: boolean;
};
export type DisplayEarlier = { attempt: number | null; statusKey: StepStatus; endedStep: string | null; dateIso: string | null };
export type JourneyDisplay = { items: DisplayItem[]; earlier: DisplayEarlier[] };

const LOOK: Record<StepStatus, { icon: Icon; tone: Tone }> = {
  done: { icon: '✓', tone: 'ok' },
  rejected: { icon: '✗', tone: 'fail' },
  pending: { icon: '⏳', tone: 'active' },
  removed: { icon: '–', tone: 'muted' },
  skipped: { icon: '–', tone: 'muted' },
  not_reached: { icon: '○', tone: 'muted' },
};

const RUN_STATUS: Record<string, StepStatus> = { Approved: 'done', Rejected: 'rejected', Removed: 'removed', Pending: 'pending' };

const DAY_MS = 86_400_000;

/** Whole days a pending step has waited: the agent's figure, or from its date when the agent gave none. */
function waiting(s: Journey['steps'][number], now: number): number | null {
  if (s.status !== 'pending') return null;
  if (s.waitingDays !== null) return Math.max(0, Math.floor(s.waitingDays));
  const t = s.date ? Date.parse(s.date) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY_MS)) : null;
}

export function toDisplay(j: Journey, now: number = Date.now()): JourneyDisplay {
  return {
    items: j.steps.map((s, i) => ({
      key: `${i}-${s.name}`,
      name: s.name,
      statusKey: s.status,
      ...LOOK[s.status],
      actors: s.actors,
      dateIso: s.date,
      waitingDays: waiting(s, now),
      conditional: s.conditional,
    })),
    earlier: j.earlier.map((e) => ({
      attempt: e.attempt,
      statusKey: RUN_STATUS[e.status] ?? 'pending',
      endedStep: e.endedStep,
      dateIso: e.endedAt,
    })),
  };
}
