'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Answer } from '@/server/answer/compose';
import { ChartView, type ChartHandle } from './ChartView';
import { ResultTable } from './ResultTable';
import { DiagramView } from './DiagramView';
import { JourneyView } from './journey/JourneyView';
import { RecordsTable } from './RecordsTable';
import { RichText } from './RichText';
import { SourceFooter } from './SourceFooter';
import { FollowUpChips } from './FollowUpChips';
import { PROVIDER_LABELS, type ProviderId } from '@/lib/providers';
import { buildCsv } from './csv';

function download(href: string, name: string) {
  const a = document.createElement('a');
  a.href = href; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

// Each insight is one bullet: line breaks inside it would start new blocks.
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

const fileName = (answer: Answer, ext: string) =>
  `${answer.sources[0].reportName.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'report'}.${ext}`;

export function AnswerCard({ answer, model, currency, onAsk, busy = false }: { answer: Answer; model?: { provider: ProviderId; model: string }; currency: string; onAsk: (q: string) => void; busy?: boolean }) {
  const t = useTranslations('chat.answer');
  // A chart built from record rows is shown above the record tables, not in the Report chart/table toggle.
  const reportChart = answer.chartFrom ? null : answer.chart;
  const [view, setView] = useState<'chart' | 'table'>(reportChart ? 'chart' : 'table');
  const chartRef = useRef<ChartHandle | null>(null);
  const onReady = useCallback((c: ChartHandle) => { chartRef.current = c; }, []);
  const [pngFailed, setPngFailed] = useState(false);
  const [chartFailed, setChartFailed] = useState(false);
  const onFail = useCallback(() => setChartFailed(true), []);
  const [diagramFailed, setDiagramFailed] = useState(false);
  const onDiagramFail = useCallback(() => setDiagramFailed(true), []);
  const hasChart = reportChart !== null && !chartFailed;
  const showChart = view === 'chart' && hasChart;
  // The chart instance is disposed when its view unmounts: never export from a stale handle.
  useEffect(() => { if (!showChart) chartRef.current = null; }, [showChart]);
  const analysisId = useId();
  const notesId = useId();
  const notes = answer.recordNotes ?? [];
  // A records-only answer has no Report table to show or export.
  const hasReportData = answer.table.columns.length > 0;

  const downloadPng = async () => {
    setPngFailed(false);
    try {
      const res = await chartRef.current?.dataURI();
      if (res && 'imgURI' in res && res.imgURI) download(res.imgURI, fileName(answer, 'png'));
      else setPngFailed(true);
    } catch {
      setPngFailed(true);
    }
  };
  const downloadCsv = () => {
    const url = URL.createObjectURL(new Blob(['\uFEFF', buildCsv(answer.table)], { type: 'text/csv;charset=utf-8' }));
    download(url, fileName(answer, 'csv'));
    // Revoking synchronously can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <article className="c-card g-glass">
      {answer.headline.formatted !== '' && (
        <>
          <p className="c-card__caption">{answer.headline.label}</p>
          <h2 className="c-card__headline">{answer.headline.formatted}</h2>
        </>
      )}
      <div className="c-card__text"><RichText text={answer.text} /></div>

      {answer.analysis && (
        <section className="c-analysis" aria-labelledby={analysisId}>
          <p className="c-analysis__title" id={analysisId}>{t('analysisTitle')}</p>
          <p className="c-analysis__note">{t('analysisNote')}</p>
          {answer.analysis.insights.length > 0 && (
            <ul className="c-analysis__list">
              {answer.analysis.insights.map((x, i) => <li key={i}><RichText text={oneLine(x).replace(/^(?:[-*•]\s+)+/u, '')} /></li>)}
            </ul>
          )}
          {answer.analysis.worthChecking && (
            <div className="c-analysis__check">
              <span className="c-analysis__label">{t('worthChecking')}</span>{' '}
              <RichText text={oneLine(answer.analysis.worthChecking)} className="c-rt c-rt--inline" />
            </div>
          )}
        </section>
      )}

      {hasReportData && <div className="c-card__bar">
        {hasChart && (
          <div className="g-pill" role="group" aria-label={t('view')}>
            <button type="button" aria-pressed={view === 'chart'} onClick={() => setView('chart')}>{t('viewChart')}</button>
            <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>{t('viewTable')}</button>
          </div>
        )}
        <span className="g-spacer" />
        {showChart && <button type="button" className="g-btn" onClick={downloadPng}>{t('downloadPng')}</button>}
        <button type="button" className="g-btn" onClick={downloadCsv}>{t('downloadCsv')}</button>
      </div>}

      {pngFailed && <p className="c-card__note" role="status">{t('pngFailed')}</p>}
      {((answer.notes.includes('chart_fallback') && !answer.chart) || chartFailed) && <p className="c-card__note">{t('chartUnavailable')}</p>}
      {showChart && reportChart
        ? <ChartView chart={reportChart} currency={currency} onReady={onReady} onFail={onFail} />
        : hasReportData && <ResultTable table={answer.table} label={t('tableLabel')} />}

      {answer.chartFrom && answer.chart && !chartFailed && (
        <>
          <p className="c-card__caption">{t('chartFromRecords', { count: answer.chartFrom.records })}</p>
          <ChartView chart={answer.chart} currency={currency} onReady={onReady} onFail={onFail} />
        </>
      )}

      {answer.diagram && !diagramFailed && (
        <>
          <p className="c-card__caption">{t('diagramCaption')}</p>
          <div className="c-chart c-diagram" role="img" aria-label={t('diagramLabel')}>
            <DiagramView diagram={answer.diagram} onFail={onDiagramFail} />
          </div>
        </>
      )}

      {answer.journey && <JourneyView journey={answer.journey} />}

      {answer.records.map((r) => <RecordsTable key={r.ref} records={r} />)}

      {notes.length > 0 && (
        <section className="c-analysis" aria-labelledby={notesId}>
          <p className="c-analysis__title" id={notesId}>{t('recordNotes')}</p>
          {notes.map((n, i) => <div key={i} className="c-card__text"><RichText text={n} /></div>)}
        </section>
      )}

      <SourceFooter sources={answer.sources} />
      {model && <p className="c-card__note c-card__model">{t('answeredBy', { provider: PROVIDER_LABELS[model.provider], model: model.model })}</p>}
      <FollowUpChips items={answer.followUps} onAsk={onAsk} disabled={busy} onShowTable={showChart ? () => setView('table') : undefined} />
    </article>
  );
}
