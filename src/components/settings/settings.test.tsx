// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import { Sidebar } from '@/components/shell/Sidebar';
import { LlmSettings } from './LlmSettings';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
  usePathname: () => '/',
  useRouter: () => ({ replace: vi.fn() }),
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (ui: React.ReactNode) => <NextIntlClientProvider locale="en" messages={en}>{ui}</NextIntlClientProvider>;

type Prov = { model: string; baseUrl?: string; hasKey: boolean; keyLast4?: string };
const empty: Prov = { model: '', hasKey: false };
function view(over: Record<string, unknown> = {}, providers: Record<string, Prov> = {}) {
  return {
    active: null, source: 'none', activeProblem: null, effective: null,
    providers: { openai: empty, anthropic: empty, gemini: empty, deepseek: empty, custom: empty, ...providers },
    ...over,
  };
}
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

async function mount(v: unknown, fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(fetchImpl ?? ((url: string, init?: RequestInit) => json(init?.method === 'PUT' ? v : v)));
  vi.stubGlobal('fetch', fn);
  render(wrap(<LlmSettings />));
  await screen.findByText('OpenAI');
  return fn;
}
const card = (name: string) => screen.getByRole('group', { name });

describe('Sidebar settings link', () => {
  const props = { recent: [], reports: [], onAsk: vi.fn(), onNew: vi.fn(), user: { displayName: 'U' } };
  it('is hidden for non-admins', () => {
    render(wrap(<Sidebar {...props} />));
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
  });
  it('is shown for admins', () => {
    render(wrap(<Sidebar {...props} isAdmin />));
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings');
  });
});

describe('LlmSettings', () => {
  it('renders five cards in order; only Custom has a Base URL', async () => {
    await mount(view());
    const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(['OpenAI', 'Claude', 'Gemini', 'DeepSeek', 'Custom']);
    expect(screen.getAllByLabelText('Base URL')).toHaveLength(1);
    expect(within(card('Custom')).getByLabelText('Base URL')).toBeTruthy();
  });

  it('shows a saved key as last four and leaves the input empty', async () => {
    await mount(view({}, { anthropic: { model: 'm', hasKey: true, keyLast4: 'abcd' } }));
    expect(within(card('Claude')).getByText('Saved •••• abcd')).toBeTruthy();
    const input = within(card('Claude')).queryByLabelText('API key') as HTMLInputElement | null;
    expect(input === null || input.value === '').toBe(true);
  });

  it('key input is a password field with autocomplete off', async () => {
    await mount(view());
    const input = within(card('OpenAI')).getByLabelText('API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
  });

  it('Save sends the key only when typed, then clears the input', async () => {
    const fn = await mount(view());
    const c = card('OpenAI');
    await userEvent.type(within(c).getByLabelText('Model'), 'gpt-x');
    await userEvent.click(within(c).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fn.mock.calls.filter((x) => x[1]?.method === 'PUT')).toHaveLength(1));
    let body = JSON.parse(fn.mock.calls.find((x) => x[1]?.method === 'PUT')![1]!.body as string);
    expect(body).toEqual({ provider: 'openai', model: 'gpt-x' });
    expect(fn.mock.calls.find((x) => x[1]?.method === 'PUT')![1]!.headers).toMatchObject({ 'content-type': 'application/json' });

    await userEvent.type(within(c).getByLabelText('API key'), 'dummy-key-1234');
    await userEvent.click(within(c).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fn.mock.calls.filter((x) => x[1]?.method === 'PUT')).toHaveLength(2));
    body = JSON.parse(fn.mock.calls.filter((x) => x[1]?.method === 'PUT')[1][1]!.body as string);
    expect(body).toEqual({ provider: 'openai', model: 'gpt-x', apiKey: 'dummy-key-1234' });
    await waitFor(() => expect((within(c).getByLabelText('API key') as HTMLInputElement).value).toBe(''));
  });

  it('sends baseUrl only for custom', async () => {
    const fn = await mount(view());
    const c = card('Custom');
    await userEvent.type(within(c).getByLabelText('Base URL'), 'http://llm.local/v1');
    await userEvent.type(within(c).getByLabelText('Model'), 'mine');
    await userEvent.click(within(c).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fn.mock.calls.some((x) => x[1]?.method === 'PUT')).toBe(true));
    expect(JSON.parse(fn.mock.calls.find((x) => x[1]?.method === 'PUT')![1]!.body as string))
      .toEqual({ provider: 'custom', model: 'mine', baseUrl: 'http://llm.local/v1' });
  });

  it('Use for everyone is disabled on an incomplete card and enabled on a complete one', async () => {
    await mount(view({}, { gemini: { model: 'g', hasKey: true, keyLast4: 'wxyz' } }));
    expect((within(card('OpenAI')).getByRole('button', { name: 'Use for everyone' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(card('Gemini')).getByRole('button', { name: 'Use for everyone' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('Use for everyone sends makeActive', async () => {
    const fn = await mount(view({}, { gemini: { model: 'g', hasKey: true, keyLast4: 'wxyz' } }));
    await userEvent.click(within(card('Gemini')).getByRole('button', { name: 'Use for everyone' }));
    await waitFor(() => expect(fn.mock.calls.some((x) => x[1]?.method === 'PUT')).toBe(true));
    expect(JSON.parse(fn.mock.calls.find((x) => x[1]?.method === 'PUT')![1]!.body as string))
      .toEqual({ provider: 'gemini', model: 'g', makeActive: true });
  });

  it('Remove sends clearKey', async () => {
    const fn = await mount(view({}, { openai: { model: 'm', hasKey: true, keyLast4: 'abcd' } }));
    await userEvent.click(within(card('OpenAI')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(fn.mock.calls.some((x) => x[1]?.method === 'PUT')).toBe(true));
    expect(JSON.parse(fn.mock.calls.find((x) => x[1]?.method === 'PUT')![1]!.body as string))
      .toEqual({ provider: 'openai', model: 'm', clearKey: true });
  });

  it.each([
    [{ source: 'settings', active: 'anthropic', effective: { provider: 'anthropic', model: 'm' } }, 'Active: Claude · m'],
    [{ source: 'env' }, 'Using the server default from .env'],
    [{ source: 'none' }, 'No model set'],
    [{ source: 'env', activeProblem: 'unreadable', active: 'openai' }, 'OpenAI is selected but its key could not be read (encryption key changed). Re-enter the key.'],
    [{ source: 'env', activeProblem: 'incomplete', active: 'gemini' }, 'Gemini is selected but is missing a model or key. Using the fallback.'],
  ])('banner %#', async (over, text) => {
    await mount(view(over));
    expect(screen.getByText(text)).toBeTruthy();
  });

  it.each([
    [{ ok: true }, 'Connection works.'],
    [{ ok: false, reason: 'auth' }, 'The provider rejected the key.'],
    [{ ok: false, reason: 'model' }, 'The model name was not accepted.'],
    [{ ok: false, reason: 'timeout' }, 'The provider did not answer in time.'],
    [{ ok: false, reason: 'no_tools' }, 'This model does not support tool calls.'],
    [{ ok: false, reason: 'unreachable' }, 'The provider could not be reached.'],
    [{ ok: false, reason: 'not_saved' }, 'Save the settings first.'],
    [{ ok: false, reason: 'other' }, 'The test failed.'],
  ])('Test result %#', async (result, text) => {
    const v = view({}, { openai: { model: 'm', hasKey: true, keyLast4: 'abcd' } });
    const fn = await mount(v, (url, init) => (url.endsWith('/test') ? json(result) : json(v, init ? 200 : 200)));
    await userEvent.click(within(card('OpenAI')).getByRole('button', { name: 'Test' }));
    expect(await within(card('OpenAI')).findByText(text)).toBeTruthy();
    expect(JSON.parse(fn.mock.calls.find((x) => String(x[0]).endsWith('/test'))![1]!.body as string)).toEqual({ provider: 'openai' });
  });
});
