import React, { useEffect, useState } from 'react';
import { MOTION_CHANGE_EVENT, prefersReducedMotion } from '../../../../lib/motion';
import { cx } from './cx';
import { divisionCell, type DivisionCell } from './governmentMeasure';
import {
    CHAMBER_BOX, CHAMBER_LAYOUT_WORDS, DEFAULT_CHAMBER_LAYOUT, chamberSeatPoints, chamberSeatRadius, officeHue, officeIndexOf, officesOf, orderSeats, tallyWords,
    type ChamberColouring, type ChamberCount, type ChamberLayout, type ChamberSeatLike,
} from './chamberMeasure';

/**
 * The chamber (v16 design wave, the government chamber; GovChamberVote and GovChamberLayouts): a chamber's seats drawn in
 * its own layout (facing benches, hemicycle, horseshoe or round table), coloured by the live division, by who sits, or by
 * office, the viewer's own seat ringed. Every seat is drawn, empty ones too. The drawing is decoration over a text
 * equivalent: the tally and every seat as a list, read to a screen reader. Seats fill in with a 240 ms ease, one after
 * another; under Reduce motion (the device's or the member's own) they are there at once.
 *
 * A SECRET ballot is never drawn seat by seat: given `secret`, the part takes the tally alone and has no seats to draw.
 * Separate from the operations seat strip (SeatBar).
 */
export interface ChamberSeat extends ChamberSeatLike {
    /** The viewer's own seat: ringed, and said so. */
    mine?: boolean;
}

interface ChamberCommon extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    /** The chamber's name ("The Council"). */
    label: string;
    layout?: ChamberLayout;
    /** Drawn under the name (who is in the chair). */
    caption?: React.ReactNode;
    className?: string;
}

export type ChamberProps = ChamberCommon & (
    | {
        secret?: false; seats: readonly ChamberSeat[]; colouring?: ChamberColouring; tally?: undefined;
        /**
         * The offices in hue order over every chamber drawn beside one key (`officeOrderOf` of all their seats), passed to
         * each Chamber and to the ChamberKey alike; without it a chamber numbers its own offices only.
         */
        officeOrder?: readonly string[];
    }
    /** A secret ballot: the tally alone (null while it is withheld), never a seat. */
    | { secret: true; tally: ChamberCount | null; seats?: undefined; colouring?: undefined; officeOrder?: undefined }
);

/** True while the device or the member's own setting asks for less motion; follows either as it changes. */
function useReducedMotion(): boolean {
    const [reduce, setReduce] = useState(prefersReducedMotion);
    useEffect(() => {
        const read = () => setReduce(prefersReducedMotion());
        window.addEventListener(MOTION_CHANGE_EVENT, read);
        let query: MediaQueryList | null = null;
        try {
            query = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        } catch {
            query = null;
        }
        query?.addEventListener?.('change', read);
        return () => {
            window.removeEventListener(MOTION_CHANGE_EVENT, read);
            query?.removeEventListener?.('change', read);
        };
    }, []);
    return reduce;
}

/** The fill-in: 240 ms ease per seat, each a little after the last (never more than 600 ms behind the first). */
const SEAT_EASE_MS = 240;
const STAGGER_MS = 18;
const STAGGER_CAP_MS = 600;

const HOLLOW = 'fill-transparent stroke-line-strong [stroke-dasharray:2_2]';
const EMPTY = 'fill-transparent stroke-line [stroke-dasharray:2_2]';

const VOTE_FILL: Readonly<Record<DivisionCell, string>> = Object.freeze({
    for: 'fill-ok stroke-ok',
    against: 'fill-risk stroke-risk',
    abstain: 'fill-mute stroke-mute',
    not_voted: HOLLOW,
    vacant: EMPTY,
});

const SEAT_WORDS: Readonly<Record<DivisionCell, string>> = Object.freeze({
    for: 'For', against: 'Against', abstain: 'Abstained', not_voted: 'Not yet voted', vacant: 'Vacant',
});

/** What a seat is in a colouring: the key it belongs to and its fill. */
function seatPaint(seat: ChamberSeatLike, colouring: ChamberColouring, officeIndex: ReadonlyMap<string, number>): { key: string; fill: string } {
    if (colouring === 'vote') {
        const cell = divisionCell(seat);
        return { key: cell, fill: VOTE_FILL[cell] };
    }
    if (!seat.holder) return { key: 'vacant', fill: EMPTY };
    if (colouring === 'holder') return { key: 'held', fill: 'fill-accent stroke-accent' };
    return { key: `office:${seat.office}`, fill: officeHue(officeIndex.get(seat.office) ?? 0).fill };
}

/** The chamber in words: "15 seats. 9 for, 4 against, 2 abstained, 5 not yet voted, 1 vacant." (or who sits). */
function chamberSentence(seats: readonly ChamberSeatLike[], colouring: ChamberColouring): string {
    const n = seats.length;
    const head = n === 1 ? '1 seat.' : `${n} seats.`;
    const held = seats.filter((s) => !!s.holder).length;
    if (colouring !== 'vote') return `${head} ${held} of ${n} filled.`;
    const t = { for: 0, against: 0, abstain: 0, not_voted: 0, vacant: 0 };
    for (const s of seats) t[divisionCell(s)] += 1;
    return `${head} ${tallyWords(t)}, ${t.not_voted} not yet voted, ${t.vacant} vacant.`;
}

function SeatDrawing({ seats, layout, colouring, reduce, officeOrder }: {
    seats: readonly ChamberSeat[]; layout: ChamberLayout; colouring: ChamberColouring; reduce: boolean; officeOrder?: readonly string[];
}) {
    const ordered = orderSeats(seats, colouring);
    const points = chamberSeatPoints(layout, ordered.length);
    const r = chamberSeatRadius(layout, ordered.length);
    const officeIndex = officeIndexOf(officeOrder, seats);
    // Seats fill in once the drawing is on screen; under Reduce motion they are drawn filled from the start.
    const [filled, setFilled] = useState(reduce);
    useEffect(() => {
        if (filled) return undefined;
        const t = window.setTimeout(() => setFilled(true), 16);
        return () => window.clearTimeout(t);
    }, [filled]);
    const { w, h } = CHAMBER_BOX;
    return (
        <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true" focusable="false" className="block h-auto w-full" data-chamber-drawing="">
            {layout === 'hemicycle' && <rect x={w / 2 - 14} y={h - 12} width={28} height={6} rx={2} className="fill-line" />}
            {layout === 'round' && <circle cx={w / 2} cy={h / 2} r={h / 2 - 22 - r - 8 > 10 ? h / 2 - 22 - r - 8 : 10} className="fill-well stroke-line" />}
            {layout === 'benches' && <line x1={36} x2={w - 36} y1={h / 2} y2={h / 2} className="stroke-line [stroke-dasharray:4_4]" />}
            {layout === 'horseshoe' && <rect x={w / 2 - 14} y={6} width={28} height={6} rx={2} className="fill-line" />}
            {ordered.map((s, i) => {
                const p = points[i];
                const paint = seatPaint(s, colouring, officeIndex);
                const delay = Math.min(i * STAGGER_MS, STAGGER_CAP_MS);
                return (
                    <g key={s.key} data-seat={paint.key} data-mine={s.mine ? '' : undefined}>
                        <circle
                            cx={p.x}
                            cy={p.y}
                            r={r}
                            strokeWidth={1.25}
                            className={filled ? paint.fill : EMPTY}
                            style={{
                                transitionProperty: reduce ? 'none' : 'fill, stroke',
                                transitionDuration: reduce ? '0ms' : `${SEAT_EASE_MS}ms`,
                                transitionTimingFunction: 'ease',
                                transitionDelay: reduce ? '0ms' : `${delay}ms`,
                            }}
                        />
                        {s.mine && <circle cx={p.x} cy={p.y} r={r + 3} fill="none" strokeWidth={1.75} className="stroke-ink" data-ring="" />}
                    </g>
                );
            })}
        </svg>
    );
}

export default function Chamber(props: ChamberProps) {
    const { label, layout = DEFAULT_CHAMBER_LAYOUT, caption, className, secret, seats, colouring, tally, officeOrder, ...rest } = props;
    const reduce = useReducedMotion();
    if (secret) {
        return (
            <figure {...rest} className={cx('m-0 rounded-lg border border-line bg-well px-4 py-3', className)} data-chamber-secret="">
                <figcaption className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-semibold text-ink">{label}</span>
                    <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-mute">Secret ballot</span>
                </figcaption>
                {tally
                    ? (
                        <p className="mt-1.5 flex flex-wrap gap-x-4 text-[13px] text-ink-2" data-chamber-tally="">
                            <span><span className="font-mono font-semibold text-ok">{tally.for}</span> for</span>
                            <span><span className="font-mono font-semibold text-risk">{tally.against}</span> against</span>
                            <span><span className="font-mono font-semibold text-mute">{tally.abstain}</span> abstained</span>
                        </p>
                    )
                    : <p className="mt-1.5 text-[13px] text-mute" data-chamber-tally="withheld">Counted when the vote closes.</p>}
            </figure>
        );
    }
    const list = seats ?? [];
    const by: ChamberColouring = colouring ?? 'vote';
    return (
        <figure {...rest} className={cx('m-0 flex min-w-0 flex-col gap-2', className)} data-chamber-layout={layout} data-colouring={by} data-motion={reduce ? 'reduce' : 'ease'}>
            <SeatDrawing key={`${layout}:${by}`} seats={list} layout={layout} colouring={by} reduce={reduce} officeOrder={officeOrder} />
            <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[13px]">
                <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold text-ink">{label}</span>
                    <span className="font-mono text-[11px] text-mute">{list.length === 1 ? '1 seat' : `${list.length} seats`}</span>
                    {caption}
                </span>
                <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-mute">{CHAMBER_LAYOUT_WORDS[layout]}</span>
            </figcaption>
            <div className="sr-only" data-chamber-text="">
                <p>{chamberSentence(list, by)}</p>
                <ul>
                    {list.map((s) => (
                        <li key={s.key}>
                            {`${s.office}, ${s.holder ?? 'vacant'}`}
                            {by === 'vote' && s.holder ? `: ${SEAT_WORDS[divisionCell(s)]}` : ''}
                            {s.mine ? ' (your seat)' : ''}
                        </li>
                    ))}
                </ul>
            </div>
        </figure>
    );
}

export interface ChamberKeyProps extends Omit<React.HTMLAttributes<HTMLUListElement>, 'children'> {
    /** Every seat the key covers (all the chambers drawn beside it). */
    seats: readonly ChamberSeat[];
    colouring: ChamberColouring;
    /** The same office order the chambers beside it were given (`officeOrderOf` of these seats when absent). */
    officeOrder?: readonly string[];
    /** A column beside the chambers, or a row that wraps under them (as the bill page and the console draw it). */
    orientation?: 'column' | 'row';
    className?: string;
}

const KEY_SWATCH: Readonly<Record<string, string>> = Object.freeze({
    for: 'bg-ok', against: 'bg-risk', abstain: 'bg-mute', not_voted: 'border border-dashed border-line-strong',
    vacant: 'border border-dashed border-line', held: 'bg-accent',
});

/** The key beside the chambers: each colour in words with its count, and the ringed seat when the viewer has one. */
export function ChamberKey({ seats, colouring, officeOrder, orientation = 'column', className, ...rest }: ChamberKeyProps) {
    const rows: Array<{ key: string; word: string; swatch: string; count: number | string }> = [];
    if (colouring === 'vote') {
        const counts: Record<DivisionCell, number> = { for: 0, against: 0, abstain: 0, not_voted: 0, vacant: 0 };
        for (const s of seats) counts[divisionCell(s)] += 1;
        (['for', 'against', 'abstain', 'not_voted', 'vacant'] as const).forEach((c) => rows.push({ key: c, word: SEAT_WORDS[c], swatch: KEY_SWATCH[c], count: counts[c] }));
    } else if (colouring === 'holder') {
        const held = seats.filter((s) => !!s.holder).length;
        rows.push({ key: 'held', word: 'Held', swatch: KEY_SWATCH.held, count: held });
        rows.push({ key: 'vacant', word: 'Vacant', swatch: KEY_SWATCH.vacant, count: seats.length - held });
    } else {
        const index = officeIndexOf(officeOrder, seats);
        [...officesOf(seats)].sort((a, b) => (index.get(a.office) ?? 0) - (index.get(b.office) ?? 0)).forEach((o) => rows.push({
            key: `office:${o.office}`, word: o.office, swatch: officeHue(index.get(o.office) ?? 0).swatch, count: o.held < o.seats ? `${o.held} of ${o.seats}` : o.held,
        }));
        const vacant = seats.filter((s) => !s.holder).length;
        if (vacant > 0) rows.push({ key: 'vacant', word: 'Vacant', swatch: KEY_SWATCH.vacant, count: vacant });
    }
    const mine = seats.some((s) => s.mine);
    const row = orientation === 'row';
    return (
        <ul {...rest} aria-label="Key" data-orientation={orientation}
            className={cx('m-0 flex list-none p-0 text-[12.5px] text-ink-2', row ? 'flex-row flex-wrap gap-x-5 gap-y-2' : 'flex-col gap-1.5', className)}>
            {rows.map((r) => (
                <li key={r.key} className={cx('flex items-center gap-2', row && 'min-w-0')} data-key={r.key}>
                    <span aria-hidden="true" className={cx('size-2.5 flex-none rounded-full', r.swatch)} data-swatch="" />
                    <span className={cx('min-w-0 truncate', !row && 'flex-1')}>{r.word}</span>
                    <span className="font-mono text-[12px] text-ink">{r.count}</span>
                </li>
            ))}
            {mine && (
                <li className="flex items-center gap-2" data-key="mine">
                    <span aria-hidden="true" className="size-3 flex-none rounded-full border-[1.5px] border-ink" />
                    <span>Your seat</span>
                </li>
            )}
        </ul>
    );
}

/** A layout's picture for a chooser: n seats in the layout, held, nothing said (the card around it names the layout). */
export function ChamberPreview({ layout, seats, className }: { layout: ChamberLayout; seats: number; className?: string }) {
    const n = Math.max(1, Math.min(120, Math.floor(seats)));
    const list: ChamberSeat[] = Array.from({ length: n }, (_, i) => ({ key: String(i), office: '', holder: 'held' }));
    return (
        <div className={cx('pointer-events-none', className)} aria-hidden="true" data-chamber-preview={layout}>
            <SeatDrawing seats={list} layout={layout} colouring="holder" reduce />
        </div>
    );
}
