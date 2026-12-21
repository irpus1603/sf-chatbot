// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import id from '../../../messages/id.json';
import type { Answer } from '@/server/answer/compose';
import type { ErrorCode } from '@/server/types';
import { AnswerCard } from './AnswerCard';
import { AskBox } from './AskBox';
import { ChatScreen } from './ChatScreen';
import { ShellContext } from '@/components/shell/AppShell';
import { askQuestion } from '@/lib/chatClient';
import { ErrorNotice } from './ErrorNotice';
import { ClarifyCard } from './ClarifyCard';
import { ProgressSteps } from './ProgressSteps';
import { buildCsv } from './csv';

vi.mock('@/lib/chatClient', () => ({ askQuestion: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({ Link: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>, usePathname: () => '/', useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('./DiagramView', () => ({ DiagramView: vi.fn(({ diagram }: { diagram: { nodes: unknown[] } }) => <div data-testid="diagram" data-nodes={diagram.nodes.length} />) }));
vi.mock('./ChartView', () => ({ ChartView: vi.fn(() => <div data-testid="chart" />) }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const wrap = (ui: React.ReactNode, locale: 'en' | 'id' = 'en') => (
  <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : id}>{ui}</NextIntlClientProvider>
);

const answer = (over: Partial<Answer> = {}): Answer => ({
  text: 'Revenue is led by Cloud.',
  headline: { label: 'Total revenue', value: 1500000000, formatted: 'Rp 1.5B' },
  chart: { type: 'bar', categories: ['Cloud', 'Voice'], series: [{ key: 's', name: 'Revenue', data: [900, 600] }], unit: 'currency' },
  table: { columns: ['Service', 'Revenue'], rows: [['Cloud', 900], ['=Voice', 600]] },
  sources: [{ reportId: '00O000000000001AAA', reportName: 'Revenue per Service', url: 'https://example.my.salesforce.com/lightning/r/Report/00O000000000001AAA/view', period: 'THIS_YEAR', filters: [], fetchedAt: '2026-12-19T10:00:00Z' }], records: [],
  followUps: [{ label: 'Same, previous period', question: 'Show the same results for the previous period.' }],
  notes: [],
  ...over,
});

describe('AnswerCard', () => {
  it('a records-only answer shows the record tables and notes, no headline, chart or report table', () => {
    const a = answer({
      headline: { label: '', value: null, formatted: '' }, chart: null, table: { columns: [], rows: [] }, sources: [],
      records: [{ ref: 'r1', title: 'Account', columns: ['Name'], rows: [['Acme']] }],
      recordNotes: ['Acme is owned by **Budi**.'],
    });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByText('Acme')).toBeTruthy();
    expect(screen.getByText('From Salesforce records')).toBeTruthy();
    expect(screen.getByText('Budi').tagName).toBe('STRONG');
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
    cleanup();
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByText('Dari data Salesforce')).toBeTruthy();
  });

  it('shows a record table note as muted text under its title (I2)', () => {
    const a = answer({
      headline: { label: '', value: null, formatted: '' }, chart: null, table: { columns: [], rows: [] }, sources: [],
      records: [{ ref: 'q1', title: 'Apex triggers on Order', columns: ['Name'], rows: [], note: 'not readable with your access' }],
    });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    const note = screen.getByText('not readable with your access');
    expect(note.className).toContain('c-records__note');
    const title = screen.getByText('Apex triggers on Order');
    expect(title.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the relationship diagram above the record tables, with its caption and label', () => {
    const a = answer({
      headline: { label: '', value: null, formatted: '' }, chart: null, table: { columns: [], rows: [] }, sources: [],
      records: [{ ref: 'q1', title: 'Quote relationships', columns: ['Field'], rows: [['AccountId']] }],
      diagram: { nodes: [{ id: 'Quote', label: 'Quote', center: true }, { id: 'Account', label: 'Account' }], edges: [{ from: 'Quote', to: 'Account', label: 'AccountId', kind: 'lookup' }] },
    });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByText('How these objects link')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Relationship diagram' })).toBeTruthy();
    const d = screen.getByTestId('diagram');
    const table = screen.getByText('AccountId');
    expect(d.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByText('Bagaimana objek ini terhubung')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Diagram relasi' })).toBeTruthy();
  });

  it('shows no diagram block without answer.diagram', () => {
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.queryByTestId('diagram')).toBeNull();
    expect(screen.queryByText('How these objects link')).toBeNull();
  });

  it('a records answer with chartFrom shows the chart and caption above the record tables', () => {
    const a = answer({
      headline: { label: '', value: null, formatted: '' }, table: { columns: [], rows: [] }, sources: [],
      chartFrom: { records: 3 },
      records: [{ ref: 'q1', title: 'Quote', columns: ['Name'], rows: [['A']] }],
    });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByTestId('chart')).toBeTruthy();
    expect(screen.getByText('From the 3 records shown')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Table' })).toBeNull();
    cleanup();
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByText('Dari 3 record yang ditampilkan')).toBeTruthy();
  });

  it('a record chart hides the chart-unavailable note', () => {
    const a = answer({
      headline: { label: '', value: null, formatted: '' }, table: { columns: [], rows: [] }, sources: [],
      chartFrom: { records: 3 }, notes: ['chart_fallback'],
      records: [{ ref: 'q1', title: 'Quote', columns: ['Name'], rows: [['A']] }],
    });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByTestId('chart')).toBeTruthy();
    expect(screen.queryByText('Chart unavailable — showing table')).toBeNull();
  });

  it('shows the headline, a report link that opens in a new tab, and every follow-up', async () => {
    const a = answer();
    const onAsk = vi.fn();
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={onAsk} />));
    expect(screen.getByText('Rp 1.5B')).toBeTruthy();
    const link = screen.getByRole('link', { name: /Open report in Salesforce/ });
    expect(link.getAttribute('href')).toBe(a.sources[0].url);
    expect(link.getAttribute('target')).toBe('_blank');
    for (const f of a.followUps) expect(screen.getByRole('button', { name: f.label })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Same, previous period' }));
    expect(onAsk).toHaveBeenCalledWith('Show the same results for the previous period.');
  });

  it('"Show as table" switches the card to the table without asking a new question, both locales', async () => {
    const onAsk = vi.fn();
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={onAsk} />));
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    expect(onAsk).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chart')).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show as table' })).toBeNull();
    cleanup();
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={onAsk} />, 'id'));
    expect(screen.getByRole('button', { name: 'Tampilkan sebagai tabel' })).toBeTruthy();
    cleanup();
    render(wrap(<AnswerCard answer={answer({ chart: null })} currency="IDR" onAsk={onAsk} />));
    expect(screen.queryByRole('button', { name: 'Show as table' })).toBeNull();
  });

  it('a failed PNG export shows a message instead of failing silently', async () => {
    const { ChartView } = await import('./ChartView');
    vi.mocked(ChartView).mockImplementation((({ onReady }: { onReady: (c: unknown) => void }) => {
      onReady({ dataURI: () => Promise.reject(new Error('canvas')) });
      return <div data-testid="chart" />;
    }) as never);
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    await userEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(await screen.findByText('The chart image could not be created. Try again, or download the CSV.')).toBeTruthy();
  });

  it('falls back to the table, without a PNG button, when the chart fails', async () => {
    const { ChartView } = await import('./ChartView');
    vi.mocked(ChartView).mockImplementation((({ onFail }: { onFail: () => void }) => {
      queueMicrotask(onFail);
      return <div data-testid="chart" />;
    }) as never);
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(await screen.findByText('Chart unavailable — showing table')).toBeTruthy();
    expect(screen.queryByTestId('chart')).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Download PNG' })).toBeNull();
  });

  it('forgets the chart handle when the chart view unmounts', async () => {
    const dataURI = vi.fn(() => Promise.resolve({ imgURI: 'data:x' }));
    const { ChartView } = await import('./ChartView');
    vi.mocked(ChartView).mockImplementation((({ onReady }: { onReady: (c: unknown) => void }) => {
      onReady({ dataURI });
      return <div data-testid="chart" />;
    }) as never);
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    await userEvent.click(screen.getByRole('button', { name: 'Table' }));
    vi.mocked(ChartView).mockImplementation((() => <div data-testid="chart" />) as never);
    await userEvent.click(screen.getByRole('button', { name: 'Chart' }));
    await userEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(dataURI).not.toHaveBeenCalled();
    expect(await screen.findByText('The chart image could not be created. Try again, or download the CSV.')).toBeTruthy();
  });

  it('toggles between chart and table', async () => {
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByTestId('chart')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.queryByTestId('chart')).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Service' })).toBeTruthy();
  });

  it('with no chart and a chart_fallback note shows the table and the fallback line', () => {
    render(wrap(<AnswerCard answer={answer({ chart: null, notes: ['chart_fallback'] })} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByText('Chart unavailable — showing table')).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.queryByTestId('chart')).toBeNull();
  });

  it('CSV download has the table columns as its header', async () => {
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return 'blob:x'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    const text = (await blob!.text()).replace(/^\uFEFF/, '');
    expect(text.split('\r\n')[0].split(',')).toEqual(answer().table.columns);
  });

  it('revokes the CSV object URL only after the download has started', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:y');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    vi.useFakeTimers();
    try {
      screen.getByRole('button', { name: 'Download CSV' }).click();
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:y');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('buildCsv', () => {
  it('quotes commas and neutralises formulas', () => {
    const csv = buildCsv({ columns: ['A', 'B'], rows: [['x, y', 1], ['=1+1', null]] });
    expect(csv).toBe('A,B\r\n"x, y",1\r\n\'=1+1,\r\n');
  });
});

describe('model label and LLM_NOT_CONFIGURED', () => {
  it('shows who answered, in both locales, and the display names', () => {
    render(wrap(<AnswerCard answer={answer()} model={{ provider: 'gemini', model: 'm1' }} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByText('Answered by Gemini · m1')).toBeTruthy();
    cleanup();
    render(wrap(<AnswerCard answer={answer()} model={{ provider: 'gemini', model: 'm1' }} currency="IDR" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByText('Dijawab oleh Gemini · m1')).toBeTruthy();
    cleanup();
    const names = { openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', deepseek: 'DeepSeek', sahabat: 'Sahabat', custom: 'Custom' } as const;
    for (const [provider, label] of Object.entries(names) as [keyof typeof names, string][]) {
      render(wrap(<AnswerCard answer={answer()} model={{ provider, model: 'x' }} currency="IDR" onAsk={vi.fn()} />));
      expect(screen.getByText(`Answered by ${label} · x`)).toBeTruthy();
      cleanup();
    }
  });
  it('renders the model as text, never as HTML, and shows no label without a model', () => {
    const { container } = render(wrap(<AnswerCard answer={answer()} model={{ provider: 'custom', model: '<b>x</b>' }} currency="IDR" onAsk={vi.fn()} />));
    expect(container.querySelector('.c-card__model b')).toBeNull();
    expect(screen.getByText('Answered by Custom · <b>x</b>')).toBeTruthy();
    cleanup();
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.queryByText(/Answered by/)).toBeNull();
  });
  it('ErrorNotice gives the exact copy for LLM_NOT_CONFIGURED', () => {
    render(wrap(<ErrorNotice code="LLM_NOT_CONFIGURED" folder="f" onAsk={vi.fn()} />));
    expect(screen.getByRole('alert').textContent).toBe('No AI model is set up yet. Ask an administrator.');
    cleanup();
    render(wrap(<ErrorNotice code="LLM_NOT_CONFIGURED" folder="f" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByRole('alert').textContent).toBe('Model AI belum diatur. Hubungi administrator.');
  });
});

describe('ErrorNotice', () => {
  const codes: ErrorCode[] = ['LLM_NOT_CONFIGURED', 'NO_MATCH', 'NO_DATA', 'NO_ACCESS', 'SESSION_EXPIRED', 'SF_UNAVAILABLE', 'LLM_ERROR', 'INVALID_TOOL_INPUT', 'CHAT_FULL'];
  for (const locale of ['en', 'id'] as const) {
    it.each(codes)(`renders a localized message for %s (${locale})`, (code) => {
      render(wrap(<ErrorNotice code={code} folder="Leadership" onAsk={vi.fn()} />, locale));
      expect((screen.getByRole('alert').textContent ?? '').trim().length).toBeGreaterThan(10);
    });
  }
  it('AGENT_UNAVAILABLE gives the exact copy in both locales', () => {
    render(wrap(<ErrorNotice code="AGENT_UNAVAILABLE" folder="f" onAsk={vi.fn()} />));
    expect(screen.getByRole('alert').textContent).toBe('Record details are unavailable right now.');
    cleanup();
    render(wrap(<ErrorNotice code="AGENT_UNAVAILABLE" folder="f" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByRole('alert').textContent).toBe('Detail data saat ini tidak tersedia.');
  });
  it('NO_ACCESS names the folder', () => {
    render(wrap(<ErrorNotice code="NO_ACCESS" folder="AI Chatbot – Leadership" onAsk={vi.fn()} />));
    expect(screen.getByRole('alert').textContent).toContain('AI Chatbot – Leadership');
  });
  it('SESSION_EXPIRED links to the sign-in route', () => {
    render(wrap(<ErrorNotice code="SESSION_EXPIRED" folder="f" onAsk={vi.fn()} />));
    expect(screen.getByRole('link', { name: /Sign in/ }).getAttribute('href')).toBe('/api/auth/login');
  });
  it('NO_MATCH lists closest reports that ask a new question, and links to Reports', async () => {
    const onAsk = vi.fn();
    render(wrap(<ErrorNotice code="NO_MATCH" closest={['Revenue per Service']} folder="f" onAsk={onAsk} />));
    await userEvent.click(screen.getByRole('button', { name: 'Revenue per Service' }));
    expect(onAsk).toHaveBeenCalledWith('Show me Revenue per Service');
    expect(screen.getByRole('link', { name: /reports/i }).getAttribute('href')).toBe('#sidebar-reports');
  });
});

describe('ProgressSteps', () => {
  it('shows Found report and, when done, the report and period of the answer', () => {
    render(wrap(<ProgressSteps state="done" locale="en" sources={[{ reportName: 'Revenue per Service', period: 'THIS_YEAR' }]}
      steps={[{ type: 'step', step: 'finding' }, { type: 'step', step: 'running', reportName: 'Earlier Report' }]} />));
    expect(screen.getByText(/Found report/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Ran Revenue per Service · this year');
    expect(screen.getByRole('status').textContent).not.toContain('Earlier Report');
  });
  it('an invalid custom period does not crash the render', () => {
    render(wrap(<ProgressSteps state="done" locale="en" sources={[{ reportName: 'R', period: '2025-13-01..2025-13-31' }]}
      steps={[{ type: 'step', step: 'running', reportName: 'R' }]} />));
    expect(screen.getByRole('status').textContent).toContain('Ran R ·');
  });
});

describe('several sources and records', () => {
  const src = (reportName: string, period: string, id: string) => ({ reportId: id, reportName, url: `https://example.my.salesforce.com/lightning/r/Report/${id}/view`, period, filters: [], fetchedAt: '2026-12-19T10:00:00Z' });

  it('the footer lists every Report with its period, the same Report twice with both periods', () => {
    const a = answer({ sources: [src('Revenue per Service', 'THIS_YEAR', '00O1'), src('Revenue per Service', 'LAST_YEAR', '00O1'), src('Pipeline', 'THIS_QUARTER', '00O2')] });
    render(wrap(<AnswerCard answer={a} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getAllByRole('link', { name: /Open report in Salesforce/ })).toHaveLength(3);
    const text = document.querySelector('footer')!.textContent!;
    expect(text).toContain('this year');
    expect(text).toContain('last year');
    expect(text).toContain('Pipeline');
  });

  it('renders record tables with their titles, booleans localized, null as a dash', () => {
    const records = [{ ref: 'r1', title: 'Open Opportunities', columns: ['Name', 'Won', 'Amount'], rows: [['Deal A', 'true', 1500], ['Deal B', 'false', null]] }];
    render(wrap(<AnswerCard answer={answer({ records })} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByText('Open Opportunities')).toBeTruthy();
    const region = screen.getByRole('region', { name: 'Open Opportunities' });
    expect(region.textContent).toContain('Yes');
    expect(region.textContent).toContain('No');
    expect(region.textContent).toContain('—');
    cleanup();
    render(wrap(<AnswerCard answer={answer({ records })} currency="IDR" onAsk={vi.fn()} />, 'id'));
    const idRegion = screen.getByRole('region', { name: 'Open Opportunities' });
    expect(idRegion.textContent).toContain('Ya');
    expect(idRegion.textContent).toContain('Tidak');
  });

  it('progress shows a line per run and lookup, and thinking adds none', () => {
    const steps = [
      { type: 'step', step: 'finding' }, { type: 'step', step: 'running', reportName: 'Revenue per Service' },
      { type: 'step', step: 'thinking' }, { type: 'step', step: 'lookup', object: 'Opportunity' },
      { type: 'step', step: 'running', reportName: 'Pipeline' }, { type: 'step', step: 'thinking' },
    ] as const;
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[...steps]} />));
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toHaveLength(4);
    expect(items.join('|')).toContain('Revenue per Service');
    expect(items.join('|')).toContain('Looked up Opportunity');
    expect(items[3]).toContain('Running Pipeline');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[{ type: 'step', step: 'lookup', object: 'Custom_Thing__c' }]} />));
    expect(screen.getByRole('status').textContent).toContain('Looking up Custom Thing…');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[{ type: 'step', step: 'finding' }, { type: 'step', step: 'thinking' }]} />));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('progress shows a Salesforce records line for each agent step, without the report-finding line', () => {
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[{ type: 'step', step: 'agent' }]} />));
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toHaveLength(1);
    expect(items[0]).toContain('Checking Salesforce records…');
    expect(screen.getByRole('status').textContent).not.toContain('Finding the right report');
    cleanup();
    render(wrap(<ProgressSteps state="done" locale="id" steps={[{ type: 'step', step: 'agent' }, { type: 'step', step: 'agent' }]} />, 'id'));
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['✓ Data Salesforce diperiksa', '✓ Data Salesforce diperiksa']);
  });

  it('a done agent step reads "Checked Salesforce records"', () => {
    render(wrap(<ProgressSteps state="done" locale="en" steps={[{ type: 'step', step: 'agent' }]} />));
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['✓ Checked Salesforce records']);
  });

  it('done progress shows each run with its own period', () => {
    render(wrap(<ProgressSteps state="done" locale="en"
      sources={[{ reportName: 'Revenue per Service', period: 'THIS_YEAR' }, { reportName: 'Revenue per Service', period: 'LAST_YEAR' }]}
      steps={[{ type: 'step', step: 'running', reportName: 'Revenue per Service' }, { type: 'step', step: 'running', reportName: 'Revenue per Service' }]} />));
    const text = screen.getByRole('status').textContent!;
    expect(text).toContain('this year');
    expect(text).toContain('last year');
  });
});

describe('AskBox auto-grow', () => {
  it('starts at one row and grows with content, then resets after send', async () => {
    const user = userEvent.setup();
    render(wrap(<AskBox busy={false} onAsk={vi.fn()} />));
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(box.getAttribute('rows')).toBe('1');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 80 });
    await user.type(box, 'hello');
    expect(box.style.height).toBe('80px');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 20 });
    await user.keyboard('{Enter}');
    expect(box.style.height).toBe('20px');
  });
  it('caps the height at about six lines', async () => {
    const user = userEvent.setup();
    render(wrap(<AskBox busy={false} onAsk={vi.fn()} />));
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 900 });
    await user.type(box, 'x');
    expect(parseInt(box.style.height, 10)).toBeLessThanOrEqual(140);
  });
});

describe('AskBox', () => {
  it('sends on Enter, trims, and clears', async () => {
    const onAsk = vi.fn();
    render(wrap(<AskBox busy={false} onAsk={onAsk} />));
    await userEvent.type(screen.getByRole('textbox'), '  top deals {Enter}');
    expect(onAsk).toHaveBeenCalledWith('top deals');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });
  it('is disabled while busy', () => {
    render(wrap(<AskBox initial="x" busy onAsk={vi.fn()} />));
    expect((screen.getByRole('button', { name: 'Ask' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('busy state', () => {
  it('disables follow-up chips and NO_MATCH closest chips while a reply streams', () => {
    render(wrap(<AnswerCard answer={answer()} currency="IDR" busy onAsk={vi.fn()} />));
    expect((screen.getByRole('button', { name: 'Same, previous period' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    render(wrap(<ErrorNotice code="NO_MATCH" closest={['Revenue per Service']} folder="f" busy onAsk={vi.fn()} />));
    expect((screen.getByRole('button', { name: 'Revenue per Service' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Reports link', () => {
  it('asks the shell to open the sidebar Reports section', async () => {
    const openReports = vi.fn();
    render(wrap(
      <ShellContext.Provider value={{ draft: '', draftId: 0, newId: 0, openReports }}>
        <ErrorNotice code="NO_MATCH" folder="f" onAsk={vi.fn()} />
      </ShellContext.Provider>,
    ));
    await userEvent.click(screen.getByRole('link', { name: /reports/i }));
    expect(openReports).toHaveBeenCalledTimes(1);
  });
});

describe('ChatScreen scrolling', () => {
  it('scrolls the newest item into view after each update', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    vi.mocked(askQuestion).mockImplementation(async (_q, _l, onEvent) => {
      onEvent({ type: 'error', code: 'NO_DATA' });
    });
    render(wrap(<ChatScreen folder="f" currency="IDR" />));
    scroll.mockClear();
    await userEvent.type(screen.getByRole('textbox'), 'hello{Enter}');
    await screen.findByRole('alert');
    expect(scroll).toHaveBeenCalled();
    expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ block: 'end' }));
  });
  it('ErrorNotice gives the exact copy for CHAT_FULL', () => {
    render(wrap(<ErrorNotice code="CHAT_FULL" folder="f" onAsk={vi.fn()} />));
    expect(screen.getByRole('alert').textContent).toBe('This chat is full. Start a new question.');
    cleanup();
    render(wrap(<ErrorNotice code="CHAT_FULL" folder="f" onAsk={vi.fn()} />, 'id'));
    expect(screen.getByRole('alert').textContent).toBe('Obrolan ini sudah penuh. Mulai pertanyaan baru.');
  });
});

describe('direct replies and Thinking', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('ProgressSteps shows Thinking before any finding step and Finding after it, both locales', () => {
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[]} />));
    expect(screen.getByRole('status').textContent).toContain('Thinking…');
    expect(screen.getByRole('status').textContent).not.toContain('Finding');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[{ type: 'step', step: 'thinking' }]} />));
    expect(screen.getByRole('status').textContent).toContain('Thinking…');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="en" steps={[{ type: 'step', step: 'finding' }]} />));
    expect(screen.getByRole('status').textContent).toContain('Finding the right report…');
    expect(screen.getByRole('status').textContent).not.toContain('Thinking');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="id" steps={[]} />, 'id'));
    expect(screen.getByRole('status').textContent).toContain('Berpikir…');
    cleanup();
    render(wrap(<ProgressSteps state="busy" locale="id" steps={[{ type: 'step', step: 'finding' }]} />, 'id'));
    expect(screen.getByRole('status').textContent).toContain('Mencari laporan');
  });
  it('a finished turn with no finding step shows no progress line', () => {
    const { container } = render(wrap(<ProgressSteps state="done" locale="en" steps={[]} />));
    expect(container.textContent).toBe('');
  });
  it('a live reply event renders a plain bubble, with no progress and no error', async () => {
    vi.mocked(askQuestion).mockImplementationOnce(async (_q, _l, onEvent) => {
      onEvent({ type: 'conversation', id: 'newid', title: 'T' });
      onEvent({ type: 'reply', text: 'Hello! Ask me about Reports.' });
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    render(wrap(<ChatScreen folder="f" currency="IDR" />));
    await userEvent.type(screen.getByRole('textbox'), 'hi{Enter}');
    expect(await screen.findByText('Hello! Ask me about Reports.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('a reopened chat shows the stored reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      summary: { id: 'abc', title: 'T', createdAt: 1, updatedAt: 2 },
      turns: [{ question: 'hi', reply: 'Hello! Ask me about Reports.', at: 1766138400000 }],
    }), { status: 200 })));
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="abc" />));
    expect(await screen.findByText('Hello! Ask me about Reports.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('clarifying questions', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('ClarifyCard shows the question and a button per choice, both locales; no choices means no buttons', async () => {
    const onAsk = vi.fn();
    render(wrap(<ClarifyCard question="Which segment?" choices={['Cloud', 'Voice']} onAsk={onAsk} />));
    expect(screen.getByText('Which segment?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Voice' }));
    expect(onAsk).toHaveBeenCalledWith('Voice');
    cleanup();
    render(wrap(<ClarifyCard question="Segmen mana?" choices={['Cloud']} onAsk={onAsk} />, 'id'));
    expect(screen.getByText('Pilih salah satu, atau ketik balasan Anda di bawah.')).toBeTruthy();
    cleanup();
    render(wrap(<ClarifyCard question="Tell me more" choices={[]} onAsk={onAsk} />));
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
  it('a live clarify event renders the card; clicking a choice sends it with the same conversationId', async () => {
    vi.mocked(askQuestion).mockImplementationOnce(async (_q, _l, onEvent) => {
      onEvent({ type: 'conversation', id: 'newid', title: 'T' });
      onEvent({ type: 'clarify', reason: 'ambiguous', question: 'Which segment?', choices: ['Cloud', 'Voice'] });
    }).mockImplementationOnce(async (_q, _l, onEvent) => { onEvent({ type: 'error', code: 'NO_DATA' }); });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    render(wrap(<ChatScreen folder="f" currency="IDR" />));
    await userEvent.type(screen.getByRole('textbox'), 'sales?{Enter}');
    expect(await screen.findByText('Which segment?')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cloud' }));
    await vi.waitFor(() => expect(vi.mocked(askQuestion)).toHaveBeenCalledTimes(2));
    expect(vi.mocked(askQuestion).mock.calls[1][0]).toBe('Cloud');
    expect(vi.mocked(askQuestion).mock.calls[1][3]).toEqual({ conversationId: 'newid' });
  });
  it('a reopened chat shows the stored clarification', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      summary: { id: 'abc', title: 'T', createdAt: 1, updatedAt: 2 },
      turns: [{ question: 'sales?', clarify: { reason: 'ambiguous', question: 'Which segment?', choices: ['Cloud'] }, at: 1766138400000 }],
    }), { status: 200 })));
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="abc" />));
    expect(await screen.findByText('Which segment?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cloud' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('ChatScreen history', () => {
  const stored = { summary: { id: 'abc', title: 'T', createdAt: 1, updatedAt: 2 }, turns: [
    { question: 'What was revenue?', answer: answer(), model: undefined, at: 1766138400000 },
    { question: 'And now?', error: { code: 'NO_DATA' }, at: 1766138500000 },
  ] };
  const stubFetch = (status: number, body?: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body ? JSON.stringify(body) : null, { status })));
  afterEach(() => vi.unstubAllGlobals());

  it('reopens a chat: stored question, answer with an as-of label, and a stored error', async () => {
    stubFetch(200, stored);
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="abc" />));
    expect(await screen.findByText('What was revenue?')).toBeTruthy();
    expect(screen.getByText('Revenue is led by Cloud.')).toBeTruthy();
    expect(screen.getByText(/^As of .*2026/)).toBeTruthy();
    expect(screen.getByText('And now?')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/conversations/abc');
  });

  it('a follow-up in a reopened chat sends its conversationId', async () => {
    stubFetch(200, stored);
    vi.mocked(askQuestion).mockImplementation(async (_q, _l, onEvent) => { onEvent({ type: 'error', code: 'NO_DATA' }); });
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="abc" />));
    await screen.findByText('What was revenue?');
    await userEvent.type(screen.getByRole('textbox'), 'more{Enter}');
    expect(vi.mocked(askQuestion).mock.calls[0][3]).toEqual({ conversationId: 'abc' });
  });

  it('a new chat: the conversation event updates the URL without navigating and is reused for follow-ups', async () => {
    stubFetch(200, { chats: [] });
    const replace = vi.spyOn(window.history, 'replaceState');
    vi.mocked(askQuestion).mockImplementation(async (_q, _l, onEvent) => {
      onEvent({ type: 'conversation', id: 'newid', title: 'hello' });
      onEvent({ type: 'error', code: 'NO_DATA' });
    });
    render(wrap(<ChatScreen folder="f" currency="IDR" />));
    await userEvent.type(screen.getByRole('textbox'), 'hello{Enter}');
    await screen.findByRole('alert');
    expect(replace).toHaveBeenCalledWith(null, '', '/en/c/newid');
    expect(vi.mocked(askQuestion).mock.calls[0][3]).toEqual({ conversationId: undefined });
    await userEvent.type(screen.getByRole('textbox'), 'again{Enter}');
    await vi.waitFor(() => expect(vi.mocked(askQuestion).mock.calls[1][3]).toEqual({ conversationId: 'newid' }));
    expect(vi.mocked(fetch).mock.calls.some((c) => c[0] === '/api/conversations')).toBe(true);
  });

  it('a 404 shows the localized "no longer available" notice with a link to a new chat', async () => {
    stubFetch(404, { code: 'NOT_FOUND' });
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="gone" />));
    expect((await screen.findByRole('alert')).textContent).toBe('This chat is no longer available.');
    expect(screen.getByRole('link', { name: 'Start a new chat' }).getAttribute('href')).toBe('/');
    cleanup();
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="gone" />, 'id'));
    expect((await screen.findByRole('alert')).textContent).toBe('Obrolan ini sudah tidak tersedia.');
  });

  it('switching from chat A to chat B shows only B and follow-ups use B', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(
      url.endsWith('/a') ? { ...stored, turns: [{ question: 'Question A', at: 1 }] } : { ...stored, turns: [{ question: 'Question B', at: 1 }] }), { status: 200 })));
    vi.mocked(askQuestion).mockImplementation(async (_q, _l, onEvent) => { onEvent({ type: 'error', code: 'NO_DATA' }); });
    const ui = (cid: string) => wrap(<ChatScreen folder="f" currency="IDR" chatId={cid} />);
    const { rerender } = render(ui('a'));
    await screen.findByText('Question A');
    rerender(ui('b'));
    await screen.findByText('Question B');
    expect(screen.queryByText('Question A')).toBeNull();
    await userEvent.type(screen.getByRole('textbox'), 'next{Enter}');
    expect(vi.mocked(askQuestion).mock.calls[0][3]).toEqual({ conversationId: 'b' });
  });
});

describe('analysis block', () => {
  const analysis = { insights: ['Cloud leads with **60%** of revenue.', 'Voice is lowest.'], worthChecking: 'Compare Voice with the previous period.' };
  afterEach(() => vi.unstubAllGlobals());
  it('renders below the answer text and above the chart, with title, note, bullets and worth checking, en', () => {
    const { container } = render(wrap(<AnswerCard answer={answer({ analysis })} currency="IDR" onAsk={vi.fn()} />));
    const block = screen.getByRole('region', { name: 'Analysis' });
    expect(block.textContent).toContain('Calculated from the Report data above');
    const items = block.querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0].querySelector('strong')?.textContent).toBe('60%');
    expect(block.textContent).toContain('Worth checking:');
    expect(block.textContent).toContain('Compare Voice with the previous period.');
    const html = container.innerHTML;
    expect(html.indexOf('Revenue is led by Cloud.')).toBeLessThan(html.indexOf('Calculated from the Report data above'));
    expect(html.indexOf('Calculated from the Report data above')).toBeLessThan(html.indexOf('data-testid="chart"'));
  });
  it('localized in id', () => {
    render(wrap(<AnswerCard answer={answer({ analysis })} currency="IDR" onAsk={vi.fn()} />, 'id'));
    const block = screen.getByRole('region', { name: 'Analisis' });
    expect(block.textContent).toContain('Dihitung dari data Report di atas');
    expect(block.textContent).toContain('Perlu dicek:');
  });
  it('without worth checking shows only the bullets; absent analysis shows no block', () => {
    render(wrap(<AnswerCard answer={answer({ analysis: { insights: ['Voice is lowest.'] } })} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.getByRole('region', { name: 'Analysis' }).textContent).not.toContain('Worth checking:');
    cleanup();
    render(wrap(<AnswerCard answer={answer()} currency="IDR" onAsk={vi.fn()} />));
    expect(screen.queryByRole('region', { name: 'Analysis' })).toBeNull();
    expect(screen.queryByText('Calculated from the Report data above')).toBeNull();
  });
  it('a reopened chat shows the stored analysis', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      summary: { id: 'abc', title: 'T', createdAt: 1, updatedAt: 2 },
      turns: [{ question: 'What was revenue?', answer: answer({ analysis }), at: 1766138400000 }],
    }), { status: 200 })));
    render(wrap(<ChatScreen folder="f" currency="IDR" chatId="abc" />));
    expect(await screen.findByText('Voice is lowest.')).toBeTruthy();
    expect(screen.getByText('Compare Voice with the previous period.')).toBeTruthy();
  });
});

describe('analysis bullets', () => {
  it('strips a leading list marker from each insight', () => {
    render(wrap(<AnswerCard answer={answer({ analysis: { insights: ['- Voice is lowest.', '* Cloud leads.', '• Two segments.'] } })} currency="IDR" onAsk={vi.fn()} />));
    const items = [...screen.getByRole('region', { name: 'Analysis' }).querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual(['Voice is lowest.', 'Cloud leads.', 'Two segments.']);
  });
});
