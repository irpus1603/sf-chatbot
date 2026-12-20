// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../../messages/en.json';
import type { ChartData } from './chartOptions';

const inst = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  getDataURL: vi.fn(() => 'data:image/png;base64,AAA'),
};
const init = vi.fn(() => inst);
vi.mock('./echarts', () => ({ init }));

import { ChartView, type ChartHandle } from './ChartView';

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => cleanup());

const chart: ChartData = { type: 'bar', categories: ['Cloud', 'Voice'], series: [{ key: 's', name: 'Revenue', data: [900, 600] }], unit: 'currency' };
const view = (onReady: (h: ChartHandle) => void, onFail: () => void = () => {}) => (
  <NextIntlClientProvider locale="en" messages={en}><ChartView chart={chart} currency="IDR" onReady={onReady} onFail={onFail} /></NextIntlClientProvider>
);

describe('ChartView', () => {
  it('inits ECharts, sets the option and keeps the accessible label', async () => {
    const { container } = render(view(() => {}));
    await waitFor(() => expect(inst.setOption).toHaveBeenCalled());
    const option = inst.setOption.mock.calls.at(-1)![0] as { series: { type: string }[] };
    expect(option.series[0].type).toBe('bar');
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Chart of the results');
  });

  it('hands a PNG export handle to onReady', async () => {
    const onReady = vi.fn();
    render(view(onReady));
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const handle = onReady.mock.calls[0][0] as ChartHandle;
    await expect(handle.dataURI()).resolves.toEqual({ imgURI: 'data:image/png;base64,AAA' });
    expect(inst.getDataURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'png', pixelRatio: 2 }));
  });

  it('disposes the chart on unmount', async () => {
    const { unmount } = render(view(() => {}));
    await waitFor(() => expect(init).toHaveBeenCalled());
    unmount();
    expect(inst.dispose).toHaveBeenCalled();
  });

  it('reports a failure when ECharts cannot draw the option', async () => {
    inst.setOption.mockImplementationOnce(() => { throw new Error('bad option'); });
    const onFail = vi.fn();
    render(view(() => {}, onFail));
    await waitFor(() => expect(onFail).toHaveBeenCalled());
  });
});
