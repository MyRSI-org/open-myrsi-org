import React, { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { cx } from '../../shared/ui/surface/cx';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import { standingHue, type StandingHue } from '../../shared/ui/surface/intelMeasure';
import { WORD_LABEL } from './intelScreensModel';
import { stepChartWords, type StepChart, type StepSegment } from './subjectFileModel';

/**
 * The threat word over the last 30 days and its path ahead, as a step chart (the Intelligence directions, 1 Dec): one row
 * per word worst first, the known stretches solid, the path ahead dashed, a dot where the word moved. Drawn only from what
 * the file read (`stepChart`); a stretch the reader cannot see is blank. The picture is the chart's words for a screen reader.
 */
const STROKE: Record<StandingHue, string> = {
    risk: 'stroke-risk', caution: 'stroke-caution', warn: 'stroke-warn', dim: 'stroke-dim', neutral: 'stroke-mute', info: 'stroke-info', ok: 'stroke-ok',
};
const DOT: Record<StandingHue, string> = {
    risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', dim: 'bg-dim', neutral: 'bg-mute', info: 'bg-info', ok: 'bg-ok',
};
const ROW = 18;
const W = 1000;
/** The least room, in pixels, between Now's word and the end's date on the axis. */
const AXIS_GAP_PX = 8;

/**
 * Whether the end's date sits clear of Now's word on the axis, judged from where the two are drawn (both labels are fixed
 * pixels and the chart is not, so no share of its width holds on every phone and every date format). The date keeps its
 * place while hidden, so it is judged again as the chart's box or either label changes size. Unlaid out (a hidden tab, a
 * page with no layout) it keeps its last answer.
 */
function useEndDateFits(on: boolean, layout: string, boxRef: RefObject<HTMLDivElement | null>, nowRef: RefObject<HTMLSpanElement | null>, endRef: RefObject<HTMLSpanElement | null>): boolean {
    const [fits, setFits] = useState(true);
    useLayoutEffect(() => {
        if (!on) return undefined;
        const judge = () => {
            const n = nowRef.current?.getBoundingClientRect();
            const e = endRef.current?.getBoundingClientRect();
            if (!n || !e || n.width === 0 || e.width === 0) return;
            setFits(n.right + AXIS_GAP_PX <= e.left);
        };
        judge();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', judge);
            return () => window.removeEventListener('resize', judge);
        }
        const watch = new ResizeObserver(judge);
        for (const el of [boxRef.current, nowRef.current, endRef.current]) if (el) watch.observe(el);
        return () => watch.disconnect();
    }, [on, layout, boxRef, nowRef, endRef]);
    return fits;
}

export default function WordOverTime({ chart, when }: { chart: StepChart; when: (iso: string) => string }) {
    const span = Math.max(chart.end - chart.start, 1);
    const xPct = (t: number) => ((t - chart.start) / span) * 100;
    const x = (t: number) => (xPct(t) / 100) * W;
    const y = (w: StepSegment['word']) => chart.rows.indexOf(w) * ROW + ROW / 2;
    const height = chart.rows.length * ROW;
    const sorted = [...chart.segments].sort((a, b) => a.from - b.from);
    const steps = sorted.slice(1).flatMap((b, i) => {
        const a = sorted[i];
        return a.to === b.from && a.word !== b.word ? [{ at: b.from, from: a.word, to: b.word, ahead: b.ahead }] : [];
    });
    const ahead = chart.end > chart.now;
    const day = (t: number) => when(new Date(t).toISOString());
    const endDate = day(chart.end);
    const axisRef = useRef<HTMLDivElement>(null);
    const nowRef = useRef<HTMLSpanElement>(null);
    const endRef = useRef<HTMLSpanElement>(null);
    const endFits = useEndDateFits(ahead, `${chart.start}|${chart.now}|${chart.end}|${endDate}`, axisRef, nowRef, endRef);
    return (
        <figure className="flex min-w-0 flex-col gap-2" data-testid="subject-word-over-time">
            <figcaption className="flex items-baseline justify-between gap-3">
                <MonoLabel size="xs" tone="faint">Assessment history</MonoLabel>
                <MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">{ahead ? 'Last 30 days and forecast' : 'Last 30 days'}</MonoLabel>
            </figcaption>
            <div className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-2">
                <ol aria-hidden="true" className="flex flex-col">
                    {chart.rows.map((w) => (
                        <li key={w} className="flex items-center" style={{ height: ROW }}><MonoLabel size="xs" tone="faint" className="tracking-[0.08em]">{WORD_LABEL[w]}</MonoLabel></li>
                    ))}
                </ol>
                <div className="relative" style={{ height }}>
                    <svg role="img" aria-label={stepChartWords(chart, when)} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
                        {chart.rows.map((w) => (
                            <line key={w} x1={0} x2={W} y1={y(w)} y2={y(w)} className="stroke-line-2" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                        ))}
                        {sorted.map((s) => (
                            <line
                                key={`${s.from}-${s.word}-${s.ahead ? 'a' : 'p'}`}
                                data-step-segment={s.ahead ? 'ahead' : 'known'}
                                data-step-word={s.word}
                                x1={x(s.from)} x2={x(s.to)} y1={y(s.word)} y2={y(s.word)}
                                className={STROKE[standingHue(s.word)]}
                                strokeWidth={2}
                                strokeDasharray={s.ahead ? '4 4' : undefined}
                                vectorEffect="non-scaling-stroke"
                            />
                        ))}
                        {steps.map((s) => (
                            <line key={`step-${s.at}`} x1={x(s.at)} x2={x(s.at)} y1={y(s.from)} y2={y(s.to)} className={STROKE[standingHue(s.to)]} strokeWidth={1} strokeDasharray={s.ahead ? '3 3' : undefined} vectorEffect="non-scaling-stroke" />
                        ))}
                        {ahead && <line x1={x(chart.now)} x2={x(chart.now)} y1={0} y2={height} className="stroke-line-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
                    </svg>
                    {chart.moves.map((m) => (
                        <span
                            key={`dot-${m.at}-${m.to}`}
                            aria-hidden="true"
                            data-step-move={m.to}
                            className={cx('absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-panel', DOT[standingHue(m.to)])}
                            style={{ left: `${xPct(m.at)}%`, top: y(m.to) }}
                        />
                    ))}
                </div>
                <span aria-hidden="true" />
                <div ref={axisRef} className="relative mt-1 h-3.5" aria-hidden="true">
                    <MonoLabel as="div" size="xs" tone="faint" className="absolute inset-0 whitespace-nowrap tracking-[0.06em]">
                        <span className="absolute left-0 top-0">{day(chart.start)}</span>
                        {ahead ? (
                            <>
                                <span ref={nowRef} className="absolute top-0 -translate-x-1/2 text-mute" style={{ left: `${xPct(chart.now)}%` }} data-step-now="">Now</span>
                                {/* The end's date only where it clears Now's word (a short way ahead on a phone it would not). */}
                                <span ref={endRef} className={cx('absolute right-0 top-0', !endFits && 'invisible')} data-step-end={endFits ? 'shown' : 'hidden'}>{endDate}</span>
                            </>
                        ) : <span className="absolute right-0 top-0 text-mute">Now</span>}
                    </MonoLabel>
                </div>
            </div>
        </figure>
    );
}
