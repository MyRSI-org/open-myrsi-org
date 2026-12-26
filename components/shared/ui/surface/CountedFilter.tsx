import React from 'react';
import { cx } from './cx';

/**
 * The kit's counted filter — a row of real buttons, one pressed, each carrying its count.
 * Mono uppercase microlabels, the status tones for the pressed state.
 *
 * Deliberately NOT TabStrip: tabs (role=tab) change what a region IS; a filter narrows a list
 * that is still the same list, and a screen reader should hear "Release, 2, pressed", not a
 * tab. Every chip is a `<button aria-pressed>` reachable by Tab, and a filter with zero
 * matches still renders, showing 0: "there is nothing under Notices" is information, and a
 * chip that vanishes is a filter you cannot trust.
 *
 * Colour: by default only the PRESSED chip takes a hue (`tone`). When the filter IS a status
 * (the roadmap's stages) the caller hands in `optionClasses`, and each chip carries its stage
 * hue on the word and the icon even at rest — the same word + colour pairing the status pill
 * uses (colour is never the only signal; the word is right there).
 *
 * The accessible name is "<label> <count>" — a literal space is rendered between them, because
 * JSX drops the whitespace at a line break and "Release2" is what you get otherwise. A count the
 * caller could not read is `null`: the chip draws its label and no number, never a 0.
 */
export interface CountedFilterOption {
    key: string;
    label: string;
    /** null = the count could not be read: no number is drawn (never a 0 for "we could not tell"). */
    count: number | null;
    /** The count is a floor (a list cut at its cap, more proved to match): drawn "20+". */
    more?: boolean;
    /** Optional FontAwesome token drawn before the label (e.g. a lane icon). */
    icon?: string;
}

export type CountedFilterTone = 'accent' | 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'neutral';

/** The class sets for one chip: at rest, when pressed, and its count pill in each state. */
export interface CountedFilterClasses {
    rest: string;
    pressed: string;
    count: string;
    countPressed: string;
}

// A status chip pressed is its hue on its own 15% wash; its count is a second wash on that one (`--sf-second-wash`: 15% on
// dark, where it lifts the count off the chip; none on light, where a second wash takes the hue's number under 4.5:1).
const TONE: Record<CountedFilterTone, CountedFilterClasses> = {
    accent: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-accent bg-accent text-on-accent', count: 'bg-well text-dim', countPressed: 'bg-on-accent/15 text-on-accent' },
    ok: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-ok/40 bg-ok/15 text-ok', count: 'bg-well text-dim', countPressed: 'bg-ok/(--sf-second-wash) text-ok' },
    warn: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-warn/40 bg-warn/15 text-warn', count: 'bg-well text-dim', countPressed: 'bg-warn/(--sf-second-wash) text-warn' },
    risk: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-risk/40 bg-risk/15 text-risk', count: 'bg-well text-dim', countPressed: 'bg-risk/(--sf-second-wash) text-risk' },
    alert: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-alert/40 bg-alert/15 text-alert', count: 'bg-well text-dim', countPressed: 'bg-alert/(--sf-second-wash) text-alert' },
    info: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-info/40 bg-info/15 text-info', count: 'bg-well text-dim', countPressed: 'bg-info/(--sf-second-wash) text-info' },
    neutral: { rest: 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', pressed: 'border-ink bg-ink text-ground', count: 'bg-well text-dim', countPressed: 'bg-ground/20 text-ground' },
};

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

interface CountedFilterProps {
    /** Names the group for assistive tech, e.g. "Filter posts by category". */
    label: string;
    options: readonly CountedFilterOption[];
    value: string;
    onChange: (key: string) => void;
    /** The pressed chip's hue: the accent by default, or a status hue when the filter IS a status. */
    tone?: CountedFilterTone | ((key: string) => CountedFilterTone);
    /** Full control of a chip's classes per key (a status filter carrying its hue at rest). Wins over `tone`. */
    optionClasses?: (key: string) => CountedFilterClasses;
    /**
     * false = one row that scrolls sideways inside the caller's overflow container (the roadmap's stage strip).
     * DEPRECATED for a filter on a module page: a filter row never scrolls sideways; use the kit FilterBar's quick row.
     */
    wrap?: boolean;
    /**
     * DEPRECATED: under md, one row that scrolls sideways (snap, a fade at the right edge) with 44px pills; from md up
     * the pills wrap and stand 34px. Pills past the fade are invisible on a phone, so a filter row now wraps inside the
     * kit FilterBar instead (`size="bar"` gives the same heights). It keeps working for the screens that still use it
     * until their lanes move them onto FilterBar.
     */
    scrollNarrow?: boolean;
    /**
     * `bar`: the pills stand 44px under md and 34px from md, the height of the toolbar's other controls (the FilterBar
     * quick row and its sheet). `house` (default) is the pill's own height.
     */
    size?: 'house' | 'bar';
    className?: string;
}

export default function CountedFilter({ label, options, value, onChange, tone = 'accent', optionClasses, wrap = true, scrollNarrow = false, size = 'house', className = '' }: CountedFilterProps) {
    return (
        <div role="group" aria-label={label} className={cx('-m-1 flex gap-2 p-1', scrollNarrow ? 'sf-pill-scroll min-w-0 max-md:flex-nowrap md:flex-wrap' : wrap ? 'flex-wrap' : 'w-max flex-nowrap', className)}>
            {options.map((o) => {
                const active = o.key === value;
                const c = optionClasses ? optionClasses(o.key) : TONE[typeof tone === 'function' ? tone(o.key) : tone];
                return (
                    <button
                        key={o.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onChange(o.key)}
                        className={cx(
                            'inline-flex items-center gap-2 rounded-full border px-3.5 py-[9px] font-mono text-[10px] font-bold uppercase tracking-[0.12em] leading-none whitespace-nowrap transition-colors duration-150',
                            scrollNarrow && 'shrink-0 max-md:min-h-11 md:min-h-[34px]',
                            !scrollNarrow && size === 'bar' && 'max-md:min-h-11 max-md:px-3 md:min-h-[34px]',
                            FOCUS,
                            active ? c.pressed : c.rest,
                        )}
                    >
                        {o.icon && <i className={cx('fa-solid text-[10px]', o.icon)} aria-hidden="true" />}
                        {o.label}
                        {o.count !== null && (
                            <>
                                {' '}
                                <span className={cx('inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-medium tabular-nums', active ? c.countPressed : c.count)}>
                                    {o.more ? `${o.count}+` : o.count}
                                </span>
                            </>
                        )}
                    </button>
                );
            })}
        </div>
    );
}
