import React, { useId, useRef } from 'react';
import { ActionButton, KitSearch, SkeletonRows, StatusChip } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { cx } from '../../shared/ui/surface/cx';
import { grouped } from './logisticsModel';

/** How many lines the list draws at once; past it the reader narrows with the search. */
export const PICK_SHOWN = 40;

/** One line a member can pick: what it is, where, and how many are there. */
export interface PickOption {
    key: string;
    title: string;
    /** Where it is and its condition or quality ("Main Hangar · Good"). */
    sub: string;
    /** How many there are ("5 on the shelf"). */
    aside: string;
}

/**
 * The first step of a member's verb opened from the Overview (Ask for kit, Withdraw commodities); find a line and pick
 * it, then the form. The kit search field (the filter bar's own) over the store's own read (the caller's; the server
 * gates it), the lines as a list of buttons: Tab or the arrow keys move through them, Enter or a tap picks one and the
 * form opens on it. What the list holds is said: the first PICK_SHOWN of a longer list, and a read that stopped at its
 * size is a floor ("1,000+") whose empty answer is never "nothing"; a read that failed says so with a Try again, never
 * an empty list.
 */
export default function LinePicker({
    label, searchLabel, searchPlaceholder, search, onSearch, status, options, cut, cutEmptyWords, onRetry, onPick, emptyWords, testId,
}: {
    /** The list's name ("Kit you can ask for"). */
    label: string;
    /** The search's name ("Find an item"). */
    searchLabel: string;
    /** What it searches ("Item name"). */
    searchPlaceholder: string;
    search: string;
    onSearch: (v: string) => void;
    status: 'loading' | 'ok' | 'unavailable';
    /** Every line that answers the search, in order; the list draws the first PICK_SHOWN. */
    options: readonly PickOption[];
    /** The read stopped at its size: more lines may match than were read. */
    cut: boolean;
    /** What an empty answer from a cut read says (it is never "nothing": lines past the read were not seen). */
    cutEmptyWords: string;
    onRetry: () => void;
    onPick: (key: string) => void;
    /** What an empty answer from a whole read means ("Nothing on the shelf matches."). */
    emptyWords: string;
    testId?: string;
}) {
    const listId = useId();
    const listRef = useRef<HTMLUListElement>(null);
    const buttons = () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-pick]') ?? []);
    const move = (from: HTMLElement | null, step: 1 | -1 | 'first' | 'last') => {
        const all = buttons();
        if (all.length === 0) return;
        const at = from ? all.indexOf(from as HTMLButtonElement) : -1;
        const next = step === 'first' ? 0 : step === 'last' ? all.length - 1 : Math.min(Math.max(at + step, 0), all.length - 1);
        all[next]?.focus();
    };
    const shown = options.slice(0, PICK_SHOWN);
    const total = `${grouped(options.length)}${cut ? '+' : ''}`;
    const said = status !== 'ok' ? null
        : options.length === 0 ? (cut ? cutEmptyWords : emptyWords)
            : shown.length < options.length ? `The first ${shown.length} of ${total}. Type to narrow it.`
                : cut ? `${total} to pick from. Type to narrow it.` : `${total} to pick from.`;
    return (
        <div className="flex flex-col gap-3" data-testid={testId}>
            <KitSearch
                value={search}
                onChange={onSearch}
                placeholder={searchPlaceholder}
                label={searchLabel}
                autoComplete="off"
                aria-controls={listId}
                onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(null, 'first'); } }}
                autoFocus
                data-testid="picker-search"
            />
            <p role="status" aria-live="polite" className="min-h-[1.25rem] text-[12px] text-mute">
                {said}
            </p>
            {status === 'loading' && <SkeletonRows rows={4} bar="h-11 rounded-[10px]" label="Loading the list" delay={SKELETON_DELAY_MS} />}
            {status === 'unavailable' && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                    <StatusChip word="Unavailable" size="sm" />
                    <span className="text-mute">Couldn&apos;t read the list.</span>
                    <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                </div>
            )}
            {status === 'ok' && shown.length > 0 && (
                <ul
                    ref={listRef}
                    id={listId}
                    aria-label={label}
                    className="flex flex-col gap-1"
                    onKeyDown={(e) => {
                        const from = document.activeElement as HTMLElement | null;
                        if (e.key === 'ArrowDown') { e.preventDefault(); move(from, 1); }
                        else if (e.key === 'ArrowUp') { e.preventDefault(); move(from, -1); }
                        else if (e.key === 'Home') { e.preventDefault(); move(from, 'first'); }
                        else if (e.key === 'End') { e.preventDefault(); move(from, 'last'); }
                    }}
                >
                    {shown.map((o) => (
                        <li key={o.key} className="lg-rise">
                            <button
                                type="button"
                                data-pick=""
                                onClick={() => onPick(o.key)}
                                className={cx(
                                    'group flex w-full items-center gap-3 rounded-[10px] border border-line bg-well/40 px-3 py-2.5 text-left min-h-11',
                                    'transition-colors duration-150 hover:border-accent-line hover:bg-accent-soft',
                                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line',
                                )}
                            >
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13.5px] font-semibold text-ink">{o.title}</span>
                                    <span className="block truncate text-[11.5px] text-dim">{o.sub}</span>
                                </span>
                                <span className="flex-none font-mono text-[11px] tabular-nums text-ink-2">{o.aside}</span>
                                <i aria-hidden="true" className="fa-solid fa-chevron-right flex-none text-[10px] text-faint transition-transform duration-150 group-hover:translate-x-0.5" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
