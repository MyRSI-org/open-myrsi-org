import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MonoLabel, useTooltip } from '../../../shared/ui';
import { ribbonStripes } from '../../../shared/ui/surface/ribbon';
import { tenureWords } from '../../../../lib/memberChip';
import { prefersReducedMotion } from '../../../../lib/motion';
import type { PersonnelRecord } from '../../../../types';
import { AXIS_END_LABEL, AXIS_JOINED_LABEL, axisYears, serviceLineOf, serviceLineSummary, type ServiceMark } from './serviceLineModel';

/**
 * The record's one signature moment. How long the member has served, then the service line: tenure drawn to scale from the
 * join date to today, each commendation (its ribbon, above the line), each certification (the AwardSeal's glyph, on it),
 * each posting (below it) at its date, and the rank lane over it from the day the record holds rank history. It draws once,
 * left to right in 480 ms, and the marks land in date order as the line reaches them; Reduce motion (the device's or the
 * member's own) shows it complete. Every mark names itself to assistive tech; the drawing is decoration over those words.
 * The same words show beside a mark in the kit tooltip, on hover and on keyboard focus (never the browser's `title`): the
 * marks are one Tab stop, and the arrow keys walk the line in date order, Home and End to its ends.
 */
export const LINE_DRAW_MS = 480;
const MARK_LAND_MS = 160;

/**
 * A mark's focus ring. A diamond is turned on a span inside its mark, never on the mark (it holds the tooltip, which a turned
 * box would turn with it where the browser has no top layer), so its ring is drawn on the diamond when the mark is focused;
 * the rank's diamond keeps its own chrome ring, recoloured.
 */
const MARK_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const DIAMOND_FOCUS = 'group-focus-visible:outline-solid group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent-line';
const RANK_FOCUS = 'group-focus-visible:outline-accent-line group-focus-visible:outline-offset-2';
/** A mark is a few px across: the pointer finds it inside a wider ring around it. */
const MARK_HIT = 'before:absolute before:-inset-2';

export const NOT_RECORDED = 'Not recorded';

/** A commendation's ribbon at the line's scale: the same weave the rack draws, from the award's name. */
function MiniRibbon({ name }: { name: string }) {
    return (
        <span aria-hidden="true" className="flex h-2 w-[22px] overflow-hidden rounded-[2px] shadow-sm">
            {ribbonStripes(name).map((stripe, i) => (
                // eslint-disable-next-line @eslint-react/no-array-index-key -- a fixed seven-band pattern, never reordered
                <span key={`band-${i}`} className={`h-full shrink-0 ${stripe.hue}`} style={{ width: `${stripe.width}%` }} />
            ))}
        </span>
    );
}

interface MarkProps {
    mark: ServiceMark;
    /** The line's one Tab stop is the mark last focused (the first until then); the rest are reached by the arrow keys. */
    tabIndex: 0 | -1;
    onFocused: () => void;
}

function Mark({ mark, tabIndex, onFocused }: MarkProps) {
    // The mark already says its words to assistive tech (its sr-only label): the tooltip is their sighted copy.
    const { anchor, tip } = useTooltip({ label: mark.label, echo: true });
    const left = `${mark.pct}%`;
    const common = {
        'data-service-mark': mark.kind,
        'data-pct': mark.pct,
        tabIndex,
        ...anchor,
        onFocus: (e: React.FocusEvent<HTMLElement>) => {
            anchor.onFocus(e);
            onFocused();
        },
    };
    if (mark.kind === 'commendation') {
        return (
            <li {...common} className={`absolute top-[38px] -translate-x-1/2 flex flex-col items-center rounded-xs ${MARK_HIT} ${MARK_FOCUS}`} style={{ left }}>
                <MiniRibbon name={mark.name ?? ''} />
                <span aria-hidden="true" className="h-3 w-px bg-line-strong" />
                <span className="sr-only">{mark.label}</span>
                {tip}
            </li>
        );
    }
    if (mark.kind === 'certification') {
        return (
            <li {...common} className={`absolute top-[51px] -translate-x-1/2 flex size-4 items-center justify-center rounded-full border-[1.5px] border-accent bg-chrome text-accent ${MARK_HIT} ${MARK_FOCUS}`} style={{ left }}>
                <i aria-hidden="true" className="fa-solid fa-award text-[8px]" />
                <span className="sr-only">{mark.label}</span>
                {tip}
            </li>
        );
    }
    if (mark.kind === 'rank') {
        return (
            <li {...common} className={`group absolute top-[20px] -translate-x-1/2 size-2 outline-hidden ${MARK_HIT}`} style={{ left }}>
                <span aria-hidden="true" data-mark-diamond="" className={`block size-2 rotate-45 bg-accent outline-2 outline-chrome ${RANK_FOCUS}`} />
                <span className="sr-only">{mark.label}</span>
                {tip}
            </li>
        );
    }
    return (
        <li {...common} className={`group absolute top-[70px] -translate-x-1/2 size-2 outline-hidden ${MARK_HIT}`} style={{ left }}>
            <span aria-hidden="true" data-mark-diamond="" className={`block size-2 rotate-45 border border-ink-2 bg-chrome ${DIAMOND_FOCUS}`} />
            <span className="sr-only">{mark.label}</span>
            {tip}
        </li>
    );
}

/**
 * The line's own width (its box, never the viewport), so the axis draws only the year labels that fit; 0 until laid out.
 * Measured as the box mounts (before the first paint) and again whenever it resizes.
 */
function useBoxWidth(): [(el: HTMLDivElement | null) => (() => void) | undefined, number] {
    const [width, setWidth] = useState(0);
    const ref = useCallback((el: HTMLDivElement | null) => {
        if (!el) return undefined;
        const first = el.getBoundingClientRect().width;
        if (first > 0) setWidth(first);
        if (typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver((entries) => {
            const next = entries[entries.length - 1]?.contentRect.width ?? 0;
            if (next > 0) setWidth(next);
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    return [ref, width];
}

interface ServiceLineProps {
    record: PersonnelRecord;
    now: number;
    timeZone?: string | null;
    /** The Service tab (Overview's Full history): on a narrow file the whole line is one control that opens it. */
    onOpen?: () => void;
}

export default function ServiceLine({ record, now, timeZone, onOpen }: ServiceLineProps) {
    const tenure = tenureWords(record.subject.memberSince, now);
    const model = serviceLineOf(record, now, timeZone);
    const lineRef = useRef<HTMLSpanElement>(null);
    const marksRef = useRef<HTMLOListElement>(null);
    const [boxRef, width] = useBoxWidth();
    // Drawn once, on mount: the line left to right, then each mark as the line reaches it (date order). Reduce motion: none.
    const drawn = model !== null;
    useEffect(() => {
        if (!drawn || prefersReducedMotion()) return;
        const line = lineRef.current;
        if (line && typeof line.animate === 'function') {
            line.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: LINE_DRAW_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'backwards' });
        }
        const marks = marksRef.current?.querySelectorAll<HTMLElement>('[data-service-mark]') ?? [];
        marks.forEach((el) => {
            if (typeof el.animate !== 'function') return;
            const pct = Number(el.dataset.pct ?? 0);
            el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MARK_LAND_MS, delay: Math.round((pct / 100) * LINE_DRAW_MS), easing: 'ease-out', fill: 'backwards' });
        });
    }, [drawn]);

    // The marks are one Tab stop (the one last focused, the first until then); the arrow keys walk the line in date order.
    const [focusedAt, setFocusedAt] = useState(0);
    const tabStop = Math.min(focusedAt, Math.max((model?.marks.length ?? 0) - 1, 0));
    const walkMarks = (e: React.KeyboardEvent<HTMLOListElement>) => {
        const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (step === 0 && e.key !== 'Home' && e.key !== 'End') return;
        const marks = Array.from(marksRef.current?.querySelectorAll<HTMLElement>('[data-service-mark]') ?? []);
        const at = marks.indexOf(e.target as HTMLElement);
        if (at < 0) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? marks.length - 1 : Math.min(marks.length - 1, Math.max(0, at + step));
        marks[next].focus();
    };

    const narrowYears = new Set(model ? axisYears(model.years, width, AXIS_JOINED_LABEL).map((y) => y.year) : []);
    const wideYears = new Set(model ? axisYears(model.years, width, model.startLabel).map((y) => y.year) : []);

    return (
        <div className="flex flex-col @3xl/file:flex-row gap-3 @3xl/file:gap-8 items-stretch @3xl/file:items-start mt-6 pt-5 border-t border-line-2 min-w-0" data-service-line="">
            <div className="shrink-0 @3xl/file:w-[168px] flex flex-col gap-1">
                <MonoLabel size="xs" tone="dim" weight="bold">In service</MonoLabel>
                <span className="font-mono text-[34px] leading-[38px] font-semibold tracking-[-0.02em] text-ink tabular-nums" data-service-tenure="">{tenure ?? NOT_RECORDED}</span>
                {tenure && model && <span className="text-[12px] text-mute">{model.sinceWords}</span>}
            </div>
            {model && (
                <div className="min-w-0 flex-1">
                    <div ref={boxRef} className="relative h-[108px] mx-[11px]" role="group" aria-label={`Service line, ${model.sinceWords.replace(/^Since /, '')} to today`}>
                        {model.rank && (
                            <div data-service-rank="">
                                {/* Where rank history begins is never cut (its date is the fact): shorter words on a narrow file, and the rank's name (whole in the header) gives way first. */}
                                <div className="absolute top-0 inset-x-0 flex items-baseline gap-3 text-[12px] leading-4">
                                    {model.rank.fromWords && <span className="shrink-0 whitespace-nowrap text-dim hidden @sm/file:inline" data-rank-from="wide">{model.rank.fromWords}</span>}
                                    {model.rank.fromShortWords && <span className="shrink-0 whitespace-nowrap text-dim @sm/file:hidden" data-rank-from="narrow">{model.rank.fromShortWords}</span>}
                                    {model.rank.currentName && <span className="ml-auto min-w-0 truncate font-semibold text-ink" title={model.rank.currentName} data-rank-current="">{model.rank.currentName}</span>}
                                </div>
                                {model.rank.from > 0 && model.rank.segments.length > 0 && (
                                    <span aria-hidden="true" className="absolute top-[23px] left-0 border-t border-dashed border-line-strong" style={{ width: `${model.rank.from}%` }} />
                                )}
                                {model.rank.segments.map((s) => (
                                    <span
                                        key={s.key}
                                        aria-hidden="true"
                                        data-rank-segment={s.current ? 'current' : 'past'}
                                        className={`absolute top-[22px] h-1 rounded-[2px] ${s.current ? 'bg-accent' : 'bg-line-strong'}`}
                                        style={{ left: `${s.from}%`, width: `${Math.max(s.to - s.from, 0)}%` }}
                                    />
                                ))}
                            </div>
                        )}
                        {/* The line, its years, its ends. */}
                        <span ref={lineRef} aria-hidden="true" className="absolute top-[58px] left-0 right-0 h-0.5 bg-line-strong origin-left" data-service-rule="" />
                        {model.years.map((y) => (
                            <span key={`tick-${y.year}`} aria-hidden="true" className="absolute top-[53px] h-3 w-px bg-line-strong" style={{ left: `${y.pct}%` }} />
                        ))}
                        <span aria-hidden="true" className="absolute top-[55px] -left-1 size-2 rounded-full border-[1.5px] border-ink-2 bg-chrome" />
                        <span aria-hidden="true" className="absolute top-[53px] -right-1.5 size-3 rounded-full bg-accent shadow-[0_0_0_4px_var(--color-accent-soft)]" />
                        <ol ref={marksRef} className="contents" aria-label="On the line" onKeyDown={walkMarks}>
                            {model.marks.map((m, i) => <Mark key={m.key} mark={m} tabIndex={i === tabStop ? 0 : -1} onFocused={() => setFocusedAt(i)} />)}
                        </ol>
                        {/* The axis: Joined on a narrow file (the phone board), the month and year on a wide one; a year label only where it clears its neighbours. */}
                        <span aria-hidden="true" className="absolute top-[88px] left-0 text-[12px] leading-4 text-mute @3xl/file:hidden" data-axis-start="narrow">{AXIS_JOINED_LABEL}</span>
                        <span aria-hidden="true" className="absolute top-[88px] left-0 hidden @3xl/file:block font-mono text-[12px] leading-4 text-mute" data-axis-start="wide">{model.startLabel}</span>
                        {model.years.map((y) => {
                            const narrow = narrowYears.has(y.year);
                            const wide = wideYears.has(y.year);
                            if (!narrow && !wide) return null;
                            const shown = narrow && wide ? 'block' : narrow ? 'block @3xl/file:hidden' : 'hidden @3xl/file:block';
                            return (
                                <span key={`year-${y.year}`} aria-hidden="true" data-axis-year={y.year} className={`absolute top-[88px] -translate-x-1/2 ${shown} font-mono text-[12px] leading-4 text-mute`} style={{ left: `${y.pct}%` }}>{y.year}</span>
                            );
                        })}
                        <span aria-hidden="true" className="absolute top-[88px] right-0 font-mono text-[12px] leading-4 font-semibold text-ink">{AXIS_END_LABEL}</span>
                        {/* The phone's board: the marks are too close to press one by one, so the whole line opens Service. */}
                        {onOpen && (
                            <button
                                type="button"
                                onClick={onOpen}
                                aria-label={serviceLineSummary(model, record.subject.isSelf)}
                                className="absolute -inset-1 rounded-md outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line @3xl/file:hidden"
                                data-service-open=""
                            />
                        )}
                    </div>
                    <p aria-hidden="true" className="mt-2 mx-[11px] flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-mute">
                        <span className="inline-flex items-center gap-1.5"><span className="flex h-1.5 w-3.5 overflow-hidden rounded-[2px]"><span className="w-[30%] bg-warn" /><span className="w-[40%] bg-accent" /><span className="w-[30%] bg-warn" /></span>Commendation</span>
                        <span className="inline-flex items-center gap-1.5"><span className="size-[11px] rounded-full border-[1.5px] border-accent" />Certification</span>
                        <span className="inline-flex items-center gap-1.5"><span className="size-[7px] rotate-45 bg-ink-2" />Posting</span>
                        <span className="inline-flex items-center gap-1.5"><span className="h-1 w-3.5 rounded-[2px] bg-accent" />Rank</span>
                    </p>
                </div>
            )}
        </div>
    );
}
