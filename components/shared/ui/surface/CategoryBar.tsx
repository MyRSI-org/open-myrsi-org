import React from 'react';
import { cx } from './cx';

/**
 * A stacked bar with its legend: how one whole splits into named parts. ONE hue: the parts are steps of the accent
 * ramp, largest first, and the words in the legend tell them apart (colour is never what separates two kinds). A part
 * that is not sorted yet is hatched, not given a hue of its own. A part may instead carry a status tone (`ok · warn ·
 * risk · info · mute`) where its colour IS a state, as Fleet's readiness split will.
 *
 * Every part is focusable and shows its exact figure on hover and on focus; the legend prints the short form. The
 * whole bar is a group named by `caption`. With `onSegment` each part is a button (Enter and Space open it as a click
 * does), named "{label} {figure}, {segmentAction}".
 */
export type CategoryTone = 'ok' | 'warn' | 'risk' | 'info' | 'mute';

export interface CategorySegment {
    key: string;
    label: string;
    value: number;
    /** Not sorted yet: drawn hatched, after the ranked parts. */
    hatched?: boolean;
    /** A status hue instead of the accent ramp. */
    tone?: CategoryTone;
}

export interface CategoryBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    segments: readonly CategorySegment[];
    /** The group's accessible name ("Money out by category, last 30 days"). */
    caption: string;
    /** The legend's figure (a short form: 2.1M). Default: the value as given. */
    format?: (value: number) => string;
    /** The exact figure on hover / focus and in the part's name. Default: `format`. */
    exact?: (value: number) => string;
    /** `md` 30px (a page's band), `sm` 10px (a row or a card). */
    size?: 'md' | 'sm';
    legend?: boolean;
    /** Each part opens something (Finances: the ledger filtered to it). */
    onSegment?: (key: string) => void;
    /** What a part does, said after its figure in its name ("open in the ledger"). */
    segmentAction?: string;
    /** Keep the parts in the order given (a status split reads in its own order: clear, not clear, private). */
    keepOrder?: boolean;
    className?: string;
}

/** The accent ramp, strongest first. Literal class strings so the scanner sees each one. */
const RAMP = ['bg-accent', 'bg-accent/78', 'bg-accent/60', 'bg-accent/46', 'bg-accent/34', 'bg-accent/25', 'bg-accent/18', 'bg-accent/13'];
const TONE: Record<CategoryTone, string> = {
    ok: 'bg-ok',
    warn: 'bg-warn',
    risk: 'bg-risk',
    info: 'bg-info',
    mute: 'bg-line-strong',
};
const HATCH = 'sf-hatch bg-well';

export default function CategoryBar({
    segments, caption, format = (v) => String(v), exact, size = 'md', legend = true, onSegment, segmentAction, keepOrder = false, className = '', ...rest
}: CategoryBarProps) {
    const exactOf = exact ?? format;
    const parts = segments.filter((s) => Number.isFinite(s.value) && s.value > 0);
    // Ranked parts largest first; hatched (unsorted) parts after them, as drawn.
    const ranked = keepOrder ? parts.filter((s) => !s.hatched) : parts.filter((s) => !s.hatched).sort((a, b) => b.value - a.value);
    const ordered = [...ranked, ...parts.filter((s) => s.hatched)];
    const fill = new Map<string, string>();
    let step = 0;
    for (const s of ordered) {
        if (s.hatched) fill.set(s.key, HATCH);
        else if (s.tone) fill.set(s.key, TONE[s.tone]);
        else fill.set(s.key, RAMP[Math.min(step++, RAMP.length - 1)]);
    }
    return (
        <div role="group" aria-label={caption} className={cx('min-w-0', className)} data-category-bar="" {...rest}>
            <div className={cx('flex w-full gap-[3px]', size === 'md' ? 'h-[30px]' : 'h-2.5')}>
                {ordered.map((s, i) => {
                    const name = `${s.label} ${exactOf(s.value)}`;
                    const partClass = cx(
                        'group/seg relative min-w-[4px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                        'first:rounded-l-[6px] last:rounded-r-[6px] transition-[filter,transform] duration-150 hover:brightness-125 focus-visible:brightness-125',
                        onSegment && 'cursor-pointer p-0 active:scale-y-[0.92]',
                    );
                    const inner = (
                        <>
                            <span aria-hidden="true" className={cx('sf-dial-x absolute inset-0 rounded-[inherit]', fill.get(s.key))} style={{ animationDelay: `${i * 60}ms` }} />
                            <span
                                aria-hidden="true"
                                className={cx(
                                    // Out of the layout until asked for (display, not opacity: an invisible tip at the edge would still widen the page).
                                    'pointer-events-none absolute bottom-full z-10 mb-2 hidden whitespace-nowrap rounded-md border border-line-strong bg-panel px-2 py-1 font-mono text-[11px] text-ink shadow-lift animate-rise group-hover/seg:block group-focus-visible/seg:block',
                                    i === 0 ? 'left-0' : i === ordered.length - 1 ? 'right-0' : 'left-1/2 -translate-x-1/2',
                                )}
                            >
                                {`${s.label} · ${exactOf(s.value)}`}
                            </span>
                        </>
                    );
                    const style = { flexGrow: s.value, flexBasis: 0 };
                    return onSegment ? (
                        <button
                            key={s.key}
                            type="button"
                            aria-label={segmentAction ? `${name}, ${segmentAction}` : name}
                            data-segment={s.key}
                            className={partClass}
                            style={style}
                            onClick={() => onSegment(s.key)}
                        >
                            {inner}
                        </button>
                    ) : (
                        <span key={s.key} tabIndex={0} role="img" aria-label={name} data-segment={s.key} className={partClass} style={style}>
                            {inner}
                        </span>
                    );
                })}
            </div>
            {legend && ordered.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2" aria-hidden="true">
                    {ordered.map((s) => (
                        <li key={s.key} className="inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.06em] uppercase">
                            <span className={cx('size-2.5 rounded-[3px]', fill.get(s.key))} />
                            <span className="text-mute">{s.label}</span>
                            <span className="text-ink tabular-nums font-medium">{format(s.value)}</span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
