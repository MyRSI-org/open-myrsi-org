import React, { useLayoutEffect, useRef, useState } from 'react';
import { cx } from './cx';
import { moveRank, ordinal, rankAnnouncement } from './governmentMeasure';

/**
 * The drawing shows only a single choice); the candidates in the voter's order of preference, first choice on top.
 * Three ways to move one, all the same move.
 *   - drag a row (a pointer with a mouse);
 *   - the row's grip: ArrowUp / ArrowDown move it one place, Home / End to the top or the bottom (Alt with the arrows
 *     works anywhere in the row, as the console's ladders do);
 *   - the row's Move up / Move down buttons (a phone, where drag is not offered).
 * Every move is announced to a screen reader ("Ander Kraus is now your 2nd choice of 3."), and focus stays on the moved
 * row, once: the control that moved it, or its other arrow when that one is gone at the new place (never the grip, which a
 * phone does not draw). A later render (the caller's realtime re-read) never takes focus back. Controlled: the caller holds
 * the order and nothing is cast from here. A candidate's statement is in the serif (their own words). Hidden, never
 * greyed: the first row has no Move up, the last no Move down, and no empty slot stands in for either.
 */
export interface RankedChoice {
    key: string;
    name: string;
    /** The candidate's statement, their own words; omitted says "No statement given". */
    statement?: string | null;
}

export interface RankedBallotProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'onChange'> {
    /** In the voter's order: first choice first. */
    choices: readonly RankedChoice[];
    /** The new order, as keys. */
    onReorder: (keys: string[]) => void;
    /** The list's accessible name ("Rank the candidates"). */
    label: string;
    /** No moves (the ballot is being cast): every control is left out. */
    readOnly?: boolean;
    /**
     * A ballot that may leave candidates unranked takes one out of the order ("Leave out"); the caller keeps the
     * unranked ones beside the list. Omitted: every row stays ranked (no control drawn).
     */
    onRemove?: (key: string) => void;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export default function RankedBallot({ choices, onReorder, label, readOnly = false, onRemove, className = '', ...rest }: RankedBallotProps) {
    const [said, setSaid] = useState('');
    const [dragKey, setDragKey] = useState<string | null>(null);
    const [drop, setDrop] = useState<{ key: string; after: boolean } | null>(null);
    const nodesRef = useRef(new Map<string, HTMLElement>());

    // Focus follows the moved row ONCE (a reordered node can lose focus as the list is rebuilt): the move leaves a pending
    // target, the render that carries the move takes it, and any later render (a realtime re-read) finds nothing pending.
    const pendingFocusRef = useRef<{ key: string; target: 'grip' | 'up' | 'down' } | null>(null);
    useLayoutEffect(() => {
        const want = pendingFocusRef.current;
        if (!want) return;
        pendingFocusRef.current = null;
        const el = nodesRef.current.get(`${want.key}:${want.target}`);
        if (el && document.activeElement !== el) el.focus();
    });

    const keys = choices.map((c) => c.key);
    const move = (key: string, to: number, target: 'grip' | 'up' | 'down') => {
        const from = keys.indexOf(key);
        const next = moveRank(keys, from, to);
        if (next === keys) return;
        const choice = choices[from];
        const at = next.indexOf(key) + 1;
        // The button that moved it may be gone at the new place (no Move up on the first row, no Move down on the last): its
        // other arrow takes focus, drawn at every width (the grip is not drawn on a phone).
        const focusOn = target === 'up' && at === 1 ? 'down' : target === 'down' && at === keys.length ? 'up' : target;
        pendingFocusRef.current = { key, target: focusOn };
        setSaid(rankAnnouncement(choice.name, at, keys.length));
        onReorder([...next]);
    };
    const setRef = (key: string, target: string) => (el: HTMLElement | null) => {
        if (el) nodesRef.current.set(`${key}:${target}`, el);
        else nodesRef.current.delete(`${key}:${target}`);
    };

    const onGripKey = (key: string) => (e: React.KeyboardEvent) => {
        const from = keys.indexOf(key);
        if (e.key === 'ArrowUp') move(key, from - 1, 'grip');
        else if (e.key === 'ArrowDown') move(key, from + 1, 'grip');
        else if (e.key === 'Home') move(key, 0, 'grip');
        else if (e.key === 'End') move(key, keys.length - 1, 'grip');
        else return;
        e.preventDefault();
        e.stopPropagation();
    };
    const onRowKey = (key: string) => (e: React.KeyboardEvent) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        // Focus stays on the control that had it (an arrow button on a phone, where the grip is not drawn).
        const on = e.target instanceof HTMLElement ? e.target.getAttribute('data-rank-control') : null;
        move(key, keys.indexOf(key) + (e.key === 'ArrowUp' ? -1 : 1), on === 'up' || on === 'down' ? on : 'grip');
    };

    const onDragOver = (key: string) => (e: React.DragEvent<HTMLLIElement>) => {
        if (dragKey === null || dragKey === key) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        const after = rect.height > 0 ? e.clientY - rect.top > rect.height / 2 : false;
        if (drop?.key !== key || drop.after !== after) setDrop({ key, after });
    };
    const onDrop = (key: string) => (e: React.DragEvent<HTMLLIElement>) => {
        if (dragKey === null) return;
        e.preventDefault();
        const from = keys.indexOf(dragKey);
        const over = keys.indexOf(key);
        const after = drop?.key === key ? drop.after : false;
        let to = after ? over + 1 : over;
        if (from < to) to -= 1;
        const moving = dragKey;
        setDragKey(null);
        setDrop(null);
        move(moving, to, 'grip');
    };

    return (
        <div data-ranked-ballot="" className={cx('flex min-w-0 flex-col gap-2', className)} {...rest}>
            <ol role="list" aria-label={label} className="flex flex-col gap-2">
                {choices.map((c, i) => {
                    const first = i === 0;
                    const last = i === choices.length - 1;
                    return (
                        <li
                            key={c.key}
                            data-key={c.key}
                            draggable={!readOnly}
                            onDragStart={readOnly ? undefined : (e) => { setDragKey(c.key); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.name); }}
                            onDragEnd={() => { setDragKey(null); setDrop(null); }}
                            onDragOver={readOnly ? undefined : onDragOver(c.key)}
                            onDrop={readOnly ? undefined : onDrop(c.key)}
                            onKeyDown={readOnly ? undefined : onRowKey(c.key)}
                            className={cx(
                                'flex min-w-0 items-start gap-3 rounded-[11px] border bg-panel px-3 py-3 transition-[border-color,opacity] duration-150',
                                first ? 'border-accent-line' : 'border-line',
                                dragKey === c.key && 'opacity-50',
                                drop?.key === c.key && (drop.after ? 'shadow-[inset_0_-2px_0_var(--color-accent)]' : 'shadow-[inset_0_2px_0_var(--color-accent)]'),
                            )}
                        >
                            {!readOnly && (
                                <button
                                    type="button"
                                    ref={setRef(c.key, 'grip')}
                                    onKeyDown={onGripKey(c.key)}
                                    aria-label={`${c.name}, ${ordinal(i + 1)} choice. Move with the arrow keys.`}
                                    data-testid="rank-grip"
                                    data-rank-control="grip"
                                    className={cx('mt-0.5 inline-flex size-8 flex-none cursor-grab items-center justify-center rounded-md text-faint hover:text-ink active:cursor-grabbing max-md:hidden', FOCUS)}
                                >
                                    <i aria-hidden="true" className="fa-solid fa-grip-vertical text-[12px]" />
                                </button>
                            )}
                            <span aria-hidden="true" className={cx('mt-1 inline-flex size-6 flex-none items-center justify-center rounded-full font-mono text-[11px] font-semibold tabular-nums', first ? 'bg-accent-soft text-accent' : 'bg-well text-ink-2')}>
                                {i + 1}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-[14px] font-semibold text-ink">{c.name}</span>
                                {c.statement
                                    ? <span className="mt-0.5 block font-serif text-[15px] leading-[1.45] text-ink-2">{`"${c.statement}"`}</span>
                                    : <span className="mt-0.5 block text-[12.5px] text-faint">No statement given</span>}
                            </span>
                            {!readOnly && (
                                <span className="flex flex-none flex-col gap-1">
                                    {!first && <button
                                        type="button"
                                        data-rank-control="up"
                                        ref={setRef(c.key, 'up')}
                                        onClick={() => move(c.key, i - 1, 'up')}
                                        aria-label={`Move ${c.name} up`}
                                        className={cx('inline-flex size-8 max-md:size-11 items-center justify-center rounded-md border border-line text-mute hover:text-ink', FOCUS)}
                                    >
                                        <i aria-hidden="true" className="fa-solid fa-chevron-up text-[11px]" />
                                    </button>}
                                    {!last && <button
                                        type="button"
                                        data-rank-control="down"
                                        ref={setRef(c.key, 'down')}
                                        onClick={() => move(c.key, i + 1, 'down')}
                                        aria-label={`Move ${c.name} down`}
                                        className={cx('inline-flex size-8 max-md:size-11 items-center justify-center rounded-md border border-line text-mute hover:text-ink', FOCUS)}
                                    >
                                        <i aria-hidden="true" className="fa-solid fa-chevron-down text-[11px]" />
                                    </button>}
                                    {onRemove && <button
                                        type="button"
                                        data-rank-control="remove"
                                        onClick={() => { setSaid(`${c.name} is no longer ranked.`); onRemove(c.key); }}
                                        aria-label={`Leave out ${c.name}`}
                                        className={cx('inline-flex size-8 max-md:size-11 items-center justify-center rounded-md border border-line text-mute hover:border-risk/40 hover:text-risk', FOCUS)}
                                    >
                                        <i aria-hidden="true" className="fa-solid fa-xmark text-[11px]" />
                                    </button>}
                                </span>
                            )}
                        </li>
                    );
                })}
            </ol>
            <p role="status" aria-live="polite" className="sr-only" data-testid="rank-said">{said}</p>
        </div>
    );
}
