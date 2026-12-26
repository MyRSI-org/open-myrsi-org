import React from 'react';
import { cx } from '../../../../shared/ui/surface/cx';
import { grouped } from '../shell/consoleNav';
import { MARK_BG, niceMax, type MarkTone } from './analyticsModel';

/**
 * Analytics' four charts (solid fills, no gradients), drawn in HTML on the kit's tokens. The marks follow the
 * dataviz rules: bars at most 24px thick with a 4px rounded data end and a square baseline, a 2px surface gap
 * between stacked segments, solid hairline gridlines, labels and values in the text tokens (never the series
 * colour), a legend wherever two or more series share a chart, and every mark a focusable target whose tooltip
 * shows every series at that point — the same words as its accessible name, so nothing is hover-only. The page
 * also offers each chart as a table.
 */
export interface Series { key: string; label: string; tone: MarkTone }
export interface StackColumn { key: string; label: string; words: string; values: Readonly<Record<string, number>> }

const BAR_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

function Tip({ title, rows }: { title: string; rows: Array<{ key: string; label: string; value: number; tone: MarkTone }> }) {
    return (
        <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-lg border border-line-strong bg-panel-2 px-3 py-2 text-left shadow-lift group-hover:block group-focus-visible:block"
        >
            <span className="block font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{title}</span>
            {rows.map((r) => (
                <span key={r.key} className="mt-1 flex items-center gap-2 text-[12px]">
                    <span className={cx('h-0.5 w-3 rounded-full', MARK_BG[r.tone])} />
                    <span className="font-semibold tabular-nums text-ink">{grouped(r.value)}</span>
                    <span className="text-mute">{r.label}</span>
                </span>
            ))}
        </span>
    );
}

/** The y-axis gridlines: 0, half and the top, solid hairlines with their numbers in the gutter. */
function Grid({ max }: { max: number }) {
    return (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            {[1, 0.5, 0].map((f) => (
                <div key={f} className="absolute left-0 right-0 flex items-center gap-2" style={{ top: `${(1 - f) * 100}%` }}>
                    <span className="w-7 -translate-y-1/2 text-right font-mono text-[10px] tabular-nums text-faint">{grouped(Math.round(max * f))}</span>
                    <span className={cx('flex-1 h-px', f === 0 ? 'bg-line' : 'bg-line-2')} />
                </div>
            ))}
        </div>
    );
}

/**
 * Columns, stacked by series (1o's seven-day activity) or one series alone (member joins). `everyNth` thins the
 * x labels so thirty days never collide; every column keeps its own tooltip and name.
 */
export function StackedColumns({ columns, series, label, height = 168, everyNth = 1, valueOnCap = false }: {
    columns: readonly StackColumn[];
    series: readonly Series[];
    label: string;
    height?: number;
    everyNth?: number;
    valueOnCap?: boolean;
}) {
    const totals = columns.map((c) => series.reduce((s, x) => s + (c.values[x.key] ?? 0), 0));
    const max = niceMax(Math.max(0, ...totals));
    return (
        <figure aria-label={label} className="m-0">
            <div className="relative" style={{ height }}>
                <Grid max={max} />
                <div className="absolute inset-y-0 left-9 right-0 flex items-end justify-around gap-1">
                    {columns.map((c, i) => {
                        const total = totals[i];
                        const present = series.filter((s) => (c.values[s.key] ?? 0) > 0);
                        const name = total === 0
                            ? `${c.words}: none`
                            : `${c.words}: ${present.map((s) => `${grouped(c.values[s.key])} ${s.label.toLowerCase()}`).join(', ')}`;
                        return (
                            <button
                                key={c.key}
                                type="button"
                                aria-label={name}
                                className={cx('group relative flex h-full flex-1 min-w-0 max-w-12 flex-col items-center justify-end', BAR_FOCUS)}
                                data-bucket={c.key}
                            >
                                {valueOnCap && total > 0 && (
                                    <span aria-hidden="true" className="mb-1 font-mono text-[10.5px] tabular-nums text-ink-2">{grouped(total)}</span>
                                )}
                                <span
                                    aria-hidden="true"
                                    className="flex w-full max-w-6 flex-col-reverse gap-[2px] overflow-hidden rounded-t-[4px] transition-[filter] duration-150 group-hover:brightness-125 group-focus-visible:brightness-125"
                                    style={{ height: `${(total / max) * 100}%` }}
                                >
                                    {present.map((s) => (
                                        <span key={s.key} className={cx('w-full min-h-[2px]', MARK_BG[s.tone])} style={{ flexGrow: c.values[s.key] }} />
                                    ))}
                                </span>
                                <Tip title={c.words} rows={series.map((s) => ({ key: s.key, label: s.label, value: c.values[s.key] ?? 0, tone: s.tone }))} />
                            </button>
                        );
                    })}
                </div>
            </div>
            <div aria-hidden="true" className="ml-9 mt-2 flex justify-around gap-1">
                {columns.map((c, i) => (
                    <span key={c.key} className="flex-1 min-w-0 max-w-12 text-center font-mono text-[10px] text-faint">
                        {i % everyNth === 0 ? c.label : ''}
                    </span>
                ))}
            </div>
        </figure>
    );
}

/** The legend for a chart with two or more series: a rect key per series, its words in the text token. */
export function Legend({ series, counts }: { series: readonly Series[]; counts?: Readonly<Record<string, number>> }) {
    return (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Legend">
            {series.map((s) => (
                <li key={s.key} className="flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[0.1em] text-mute">
                    <span aria-hidden="true" className={cx('size-2 rounded-[2px]', MARK_BG[s.tone])} />
                    {s.label}
                    {counts && <span className="text-ink-2 tabular-nums normal-case">{grouped(counts[s.key] ?? 0)}</span>}
                </li>
            ))}
        </ul>
    );
}

/**
 * Mission outcomes as ONE stacked bar: the total as the figure, the bar split by outcome with a 2px gap, and
 * the legend carrying each count.
 */
export function OutcomeBar({ series, values, total, noun }: {
    series: readonly Series[];
    values: Readonly<Record<string, number>>;
    total: number;
    noun: string;
}) {
    const present = series.filter((s) => (values[s.key] ?? 0) > 0);
    return (
        <div className="flex flex-col gap-4">
            <p className="flex items-baseline gap-2">
                <span className="text-[30px] leading-none font-semibold text-ink" data-testid="outcomes-total">{grouped(total)}</span>
                <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-faint">{noun}</span>
            </p>
            {total > 0 && (
                <div className="flex h-4 w-full gap-[2px] overflow-hidden rounded-[4px]" role="img" aria-label={present.map((s) => `${grouped(values[s.key])} ${s.label.toLowerCase()}`).join(', ')}>
                    {present.map((s) => (
                        <span
                            key={s.key}
                            className={cx('h-full min-w-[3px] origin-left transition-transform duration-700 starting:scale-x-0', MARK_BG[s.tone])}
                            style={{ flexGrow: values[s.key] }}
                        />
                    ))}
                </div>
            )}
            <ul className="flex flex-col gap-2" aria-label="Outcomes">
                {series.map((s) => (
                    <li key={s.key} className="flex items-center gap-2.5 text-[13px]">
                        <span aria-hidden="true" className={cx('size-2.5 rounded-[2px]', MARK_BG[s.tone])} />
                        <span className="flex-1 text-ink-2">{s.label}</span>
                        <span className="font-mono text-[12.5px] font-semibold tabular-nums text-ink">{grouped(values[s.key] ?? 0)}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** One series as horizontal bars, the value at each tip (1o's "What clients ask for"). */
export function HBars({ rows, label }: { rows: ReadonlyArray<{ key: string; label: string; value: number }>; label: string }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return (
        <ul className="flex flex-col gap-2.5" aria-label={label}>
            {rows.map((r) => (
                <li key={r.key} className="grid grid-cols-[minmax(84px,128px)_minmax(0,1fr)_auto] items-center gap-3">
                    <span className="truncate text-right text-[12.5px] text-ink-2" title={r.label}>{r.label}</span>
                    <span className="h-3.5 rounded-[4px] bg-well overflow-hidden" aria-hidden="true">
                        <span
                            className="block h-full rounded-r-[4px] bg-accent origin-left transition-transform duration-700 starting:scale-x-0"
                            style={{ width: `${(r.value / max) * 100}%` }}
                        />
                    </span>
                    <span className="min-w-8 text-right font-mono text-[12px] font-semibold tabular-nums text-ink" aria-label={`${r.label}: ${grouped(r.value)}`}>{grouped(r.value)}</span>
                </li>
            ))}
        </ul>
    );
}
