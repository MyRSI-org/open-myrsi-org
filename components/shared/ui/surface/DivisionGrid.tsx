import React from 'react';
import { cx } from './cx';
import { divisionCell, divisionParts, divisionTally, type DivisionCell, type DivisionVote } from './governmentMeasure';

/**
 * A legislative vote drawn as ONE cell per seat, always all of them. A seat that has not voted is an empty dashed outline rather than omitted, and a vacant seat is drawn too, because "did not vote" is itself a position and a
 * chamber of seven with three absences is the story. For is ok, against is risk, abstained is quiet; each cell says its word (a mark its glyph), so no colour carries the vote alone. The tally line is quiet but for the seats
 * that have not voted, the one part drawn in warn. A legislative vote is public by design (a representative's vote is what their electorate is entitled to see); a secret motion never uses this part. Results appear: nothing
 * counts up.
 */
export interface DivisionSeat {
    /** The caller's stable id for the seat. */
    key: string;
    /** The office ("Assembly seat 2"). */
    office: string;
    /** Who sits in it; null or absent is a vacant seat. */
    holder?: string | null;
    /** How the seat voted; null or absent is a seat that has not voted. */
    vote?: DivisionVote | null;
}

export interface DivisionGridProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    seats: readonly DivisionSeat[];
    /** The list's accessible name ("The division"). */
    label: string;
    /** The tally line over the grid ("2 for · 1 against · 4 have not voted"). Default true. */
    summary?: boolean;
    /**
     * `full` (default): each cell names the office, its holder and the vote. `marks`: one small swatch per seat in the
     * same tones (a glance, as 1o draws it), its words said to a screen reader only.
     */
    density?: 'full' | 'marks';
    className?: string;
}

const CELL: Record<DivisionCell, string> = {
    for: 'border-ok/35 bg-ok/8',
    against: 'border-risk/35 bg-risk/8',
    abstain: 'border-line bg-well',
    not_voted: 'border-dashed border-line-strong bg-transparent',
    vacant: 'border-dashed border-line bg-transparent',
};

const GLYPH: Record<DivisionCell, string> = {
    for: 'fa-check text-ok',
    against: 'fa-xmark text-risk',
    abstain: 'fa-minus text-mute',
    not_voted: 'fa-regular fa-clock text-faint',
    vacant: 'fa-regular fa-circle text-faint',
};

const WORD: Record<DivisionCell, { text: string; tone: string }> = {
    for: { text: 'For', tone: 'text-ok' },
    against: { text: 'Against', tone: 'text-risk' },
    abstain: { text: 'Abstained', tone: 'text-mute' },
    not_voted: { text: 'Not voted', tone: 'text-faint' },
    vacant: { text: 'Vacant', tone: 'text-faint' },
};

export default function DivisionGrid({ seats, label, summary = true, density = 'full', className = '', ...rest }: DivisionGridProps) {
    const parts = divisionParts(divisionTally(seats));
    return (
        <div data-division-grid="" className={cx('flex min-w-0 flex-col gap-3', className)} {...rest}>
            {summary && (
                <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] tabular-nums text-mute" data-testid="division-summary">
                    {parts.length === 0 ? 'No seats' : parts.map((part, i) => (
                        <React.Fragment key={part.key}>
                            {i > 0 && ' · '}
                            <span className={part.key === 'not_voted' ? 'whitespace-nowrap text-warn' : 'whitespace-nowrap'} data-part={part.key}>{part.text}</span>
                        </React.Fragment>
                    ))}
                </p>
            )}
            {density === 'marks' ? (
                <ul role="list" aria-label={label} className="flex flex-wrap gap-2">
                    {seats.map((seat) => {
                        const cell = divisionCell(seat);
                        return (
                            <li key={seat.key} data-cell={cell} className={cx('inline-flex h-[26px] min-w-[44px] max-w-[120px] flex-[1_1_44px] items-center justify-center rounded-[6px] border', CELL[cell])}>
                                {/* The glyph tells For from Against without the hue (a vacant seat and one not voted keep their dashes). */}
                                {(cell === 'for' || cell === 'against' || cell === 'abstain') && (
                                    <i aria-hidden="true" data-mark-glyph={cell} className={cx('fa-solid', GLYPH[cell], 'text-[10px]')} />
                                )}
                                <span className="sr-only">{`${seat.office}, ${seat.holder ?? 'nobody in the seat'}: ${WORD[cell].text}`}</span>
                            </li>
                        );
                    })}
                </ul>
            ) : (
            <ul role="list" aria-label={label} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-2.5">
                {seats.map((seat) => {
                    const cell = divisionCell(seat);
                    const word = WORD[cell];
                    const glyph = GLYPH[cell];
                    return (
                        <li
                            key={seat.key}
                            data-cell={cell}
                            className={cx('flex min-w-0 items-center gap-3 rounded-[10px] border px-3.5 py-3', CELL[cell])}
                        >
                            <i aria-hidden="true" className={cx(glyph.startsWith('fa-regular') ? '' : 'fa-solid', glyph, 'w-3.5 flex-none text-center text-[12px]')} />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13.5px] font-semibold text-ink">{seat.office}</span>
                                <span className="block truncate font-mono text-[10px] uppercase tracking-[0.14em] text-faint">{seat.holder ?? 'Nobody in the seat'}</span>
                            </span>
                            <span className={cx('flex-none font-mono text-[10px] font-semibold uppercase tracking-[0.14em]', word.tone)}>{word.text}</span>
                        </li>
                    );
                })}
            </ul>
            )}
        </div>
    );
}
