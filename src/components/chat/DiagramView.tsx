'use client';

import { useEffect, useRef, useState } from 'react';
import type { Diagram } from '@/server/answer/compose';
import { useChartTheme } from './chartTheme';
import { buildDiagramOption } from './diagramOptions';

type ECharts = { setOption: (option: object, opts?: { notMerge?: boolean }) => void; resize: () => void; dispose: () => void };

export function DiagramView({ diagram, onFail }: { diagram: Diagram; onFail?: () => void }) {
  const { theme, motionOff } = useChartTheme();
  const boxRef = useRef<HTMLDivElement>(null);
  const [inst, setInst] = useState<ECharts | null>(null);
  const onFailRef = useRef(onFail);
  useEffect(() => { onFailRef.current = onFail; }, [onFail]);

  // Init once on the client; ECharts is imported lazily so it never runs on the server.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let chartInst: ECharts | null = null;
    let ro: ResizeObserver | null = null;
    let cancelled = false;
    import('./echarts').then(({ init }) => {
      if (cancelled) return;
      chartInst = init(el, undefined, { renderer: 'canvas' }) as unknown as ECharts;
      ro = new ResizeObserver(() => chartInst?.resize());
      ro.observe(el);
      setInst(chartInst);
    }).catch(() => { if (!cancelled) onFailRef.current?.(); });
    return () => { cancelled = true; ro?.disconnect(); chartInst?.dispose(); setInst(null); };
  }, []);

  useEffect(() => {
    if (!inst) return;
    try {
      inst.setOption(buildDiagramOption(diagram, { theme, reducedMotion: motionOff }), { notMerge: true });
    } catch {
      onFailRef.current?.();
    }
  }, [inst, diagram, theme, motionOff]);

  return <div ref={boxRef} className="c-chart__canvas" />;
}
