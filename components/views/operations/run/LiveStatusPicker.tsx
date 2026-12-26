import React, { useRef } from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import { isLiveStatusWord, LIVE_STATUS_ICON, LIVE_STATUS_SHORT, LIVE_STATUS_TONE, LIVE_STATUSES, type LiveStatusWord } from './liveStatus';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * Pick one of the six statuses. A radio group (role="radiogroup", each button a radio named by its full
 * word, roving focus with the arrow keys), so it reads as "one of six" and works from the keyboard.
 * `grid` is the member's own (passes 1c / 1e: big buttons, two across on a phone, three wider); `row` is
 * the wall's (1d: small pills; the short words on an element's row, the full words on the op's own bar with
 * `words="full"`); `strip` is Live's strip: the big grid on a phone, a row of pills with their glyphs from 40rem.
 * With `clearable`, pressing the checked status again clears it (an element may have none).
 */
export default function LiveStatusPicker({ value, onChange, label, variant = 'grid', words = 'short', busy = false, clearable = false, className }: {
    value: string | null | undefined;
    onChange: (next: LiveStatusWord | null) => void;
    label: string;
    variant?: 'grid' | 'row' | 'strip';
    /** The row's words: 1d's element rows use the short ones, the op's bar the full ones. */
    words?: 'short' | 'full';
    busy?: boolean;
    clearable?: boolean;
    className?: string;
}) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
    const current = isLiveStatusWord(value) ? value : null;
    const focusAt = (i: number) => {
        const n = LIVE_STATUSES.length;
        buttonsRef.current[((i % n) + n) % n]?.focus();
    };
    const onKey = (e: React.KeyboardEvent, i: number) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); focusAt(i - 1); }
        else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
        else if (e.key === 'End') { e.preventDefault(); focusAt(LIVE_STATUSES.length - 1); }
    };
    const grid = variant === 'grid' || variant === 'strip';
    const strip = variant === 'strip';
    return (
        <div
            role="radiogroup"
            aria-label={label}
            aria-busy={busy || undefined}
            className={cx(grid ? 'grid grid-cols-2 gap-2 @min-[26rem]:grid-cols-3' : 'flex flex-wrap gap-1', strip && '@min-[40rem]:flex @min-[40rem]:flex-wrap @min-[40rem]:gap-1', className)}
        >
            {LIVE_STATUSES.map((s, i) => {
                const checked = current === s;
                return (
                    <button
                        key={s}
                        ref={(el) => { buttonsRef.current[i] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        aria-label={s}
                        tabIndex={checked || (current === null && i === 0) ? 0 : -1}
                        onClick={() => onChange(checked && clearable ? null : s)}
                        onKeyDown={(e) => onKey(e, i)}
                        disabled={busy}
                        className={cx(
                            'inline-flex items-center justify-center gap-2 border font-mono uppercase select-none motion-safe:transition-[background-color,border-color,color] duration-150 disabled:opacity-60',
                            grid ? 'min-h-14 rounded-[11px] px-3 text-[11px] font-semibold tracking-[0.12em] @min-[26rem]:flex-col @min-[26rem]:gap-1.5 @min-[26rem]:px-1.5 @min-[26rem]:py-2.5 @min-[26rem]:text-[9.5px] @min-[26rem]:tracking-[0.1em]' : 'rounded-md px-2 py-1.5 text-[9px] font-semibold tracking-[0.08em]',
                            strip && '@min-[40rem]:min-h-0 @min-[40rem]:flex-row @min-[40rem]:gap-1.5 @min-[40rem]:rounded-md @min-[40rem]:px-2.5 @min-[40rem]:py-1.5',
                            checked ? LIVE_STATUS_TONE[s] : 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink',
                            FOCUS,
                        )}
                    >
                        {grid && <i className={cx('fa-solid text-[12px]', LIVE_STATUS_ICON[s])} aria-hidden="true" />}
                        {strip ? (
                            // The strip: the full word on a phone's grid and from 64rem, the short one on the row between.
                            <>
                                <span aria-hidden="true" className="@min-[40rem]:hidden @min-[64rem]:inline">{s}</span>
                                <span aria-hidden="true" className="hidden @min-[40rem]:inline @min-[64rem]:hidden">{LIVE_STATUS_SHORT[s]}</span>
                            </>
                        ) : <span aria-hidden="true">{grid || words === 'full' ? s : LIVE_STATUS_SHORT[s]}</span>}
                    </button>
                );
            })}
        </div>
    );
}
