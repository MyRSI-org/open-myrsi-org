import React from 'react';
import { MonoLabel } from '../../../shared/ui';
import { RECORD_SHOWS_OPERATIONS_COUNT } from '../../../../lib/memberRecordConfig';
import type { PersonnelRecord, RecordRead } from '../../../../types';
import { ENTER_CLASS, dayMonthYear, enterDelay } from './recordFormat';

/**
 * The strip: what the member DID, as one ruled strip of at most three figures, never boxed cells. Tenure is the service
 * line's (RecordHeader); the certification and commendation counts are the Awards card's. Counts only: no rate, no
 * score, no money. A count of nothing is "None yet" in the figure's place, never a zero on a person; a count the server
 * could not read says so. One column on a narrow file, one row from `@xl/record`.
 */
interface BandCell {
    key: string;
    label: string;
    /** The figure, or null when there is none to give: the cell then says why (`sub`) in the figure's place. */
    value: string | null;
    sub: string | null;
    /** The figure could not be read: the cell says so, never a zero. */
    failed?: boolean;
    /** A line of its own beside the figure or the words. */
    note?: string;
}

const NONE_YET = 'None yet';
const COULD_NOT_LOAD = "Couldn't read";

const countCell = (key: string, label: string, read: RecordRead<number>): BandCell => {
    if (read.state === 'unavailable') return { key, label, value: null, sub: COULD_NOT_LOAD, failed: true };
    const n = read.data;
    return n > 0 ? { key, label, value: n.toLocaleString('en-GB'), sub: null } : { key, label, value: null, sub: NONE_YET };
};

/** By the FILE's own width (`@container/record`), never the viewport. Tailwind needs whole class names. */
const WIDE_COLS: Readonly<Record<number, string>> = { 1: '', 2: '@xl/record:grid-cols-2', 3: '@xl/record:grid-cols-3' };

const reputationCell = (value: number | null): BandCell => {
    const cell: BandCell = { key: 'reputation', label: 'Member reputation', value: null, sub: null, note: 'Only you see this' };
    if (value === null) return { ...cell, sub: 'Unavailable', failed: true };
    return value > 0 ? { ...cell, value: value.toLocaleString('en-GB') } : { ...cell, sub: NONE_YET };
};

function bandCells(record: PersonnelRecord, timeZone: string | null | undefined): BandCell[] {
    const { counts } = record;
    const cells: BandCell[] = [];
    // An act count may sit on the member's own file; one constant vetoes it. Each count says when its latest one was,
    // from the rows this viewer reads (none for a peer's withheld requests).
    const withLatest = (cell: BandCell, dates: readonly string[]): BandCell => {
        const latest = dates.reduce<string | null>((acc, d) => (acc === null || d > acc ? d : acc), null);
        if (cell.sub === null && latest) cell.sub = `Latest ${dayMonthYear(latest, timeZone)}`;
        return cell;
    };
    if (RECORD_SHOWS_OPERATIONS_COUNT && counts.operations !== undefined) {
        const ops = record.operations?.state === 'ok' ? record.operations.data.map((o) => o.at) : [];
        cells.push(withLatest(countCell('operations', 'Operations', counts.operations), ops));
    }
    const requests = record.requests.state === 'ok' && record.requests.data ? record.requests.data.map((r) => r.at) : [];
    cells.push(withLatest(countCell('requests', 'Requests', counts.requests), requests));
    // The key is on your own record alone. A failed read is null: Unavailable, never 0; none yet as every count here.
    if (record.memberReputation !== undefined) cells.push(reputationCell(record.memberReputation));
    return cells;
}

export default function RecordBand({ record, timeZone }: { record: PersonnelRecord; timeZone: string | null | undefined }) {
    const cells = bandCells(record, timeZone);
    return (
        <dl className={`grid grid-cols-1 ${WIDE_COLS[cells.length] ?? WIDE_COLS[3]} border-y border-line`} data-record-band="">
            {cells.map((c, i) => (
                <div
                    key={c.key}
                    className={`min-w-0 flex flex-col gap-1 py-3.5 ${ENTER_CLASS} ${i === 0 ? '@xl/record:pr-5' : 'border-t border-line-2 @xl/record:border-t-0 @xl/record:border-l @xl/record:px-5'}`}
                    style={enterDelay(i)}
                    data-band-cell={c.key}
                >
                    <dt className="min-w-0 flex items-center gap-1.5">
                        {/* A figure that could not be read marks its cell, beside the words that say so. */}
                        {c.failed && <i aria-hidden="true" className="fa-solid fa-triangle-exclamation text-[10px] text-warn" />}
                        <MonoLabel size="xs" tone="dim" weight="bold" className="block truncate">{c.label}</MonoLabel>
                    </dt>
                    <dd className="min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        {c.value === null ? (
                            // No figure to give: the words take its place, never a lone mark in a figure's size.
                            <span className={`truncate text-[15px] font-semibold leading-[26px] ${c.failed ? 'text-warn' : 'text-faint'}`}>{c.sub}</span>
                        ) : (
                            <>
                                <span className="font-mono text-[21px] leading-[26px] font-semibold tabular-nums text-ink">{c.value}</span>
                                {c.sub && <span className="truncate text-[12px] text-mute">{c.sub}</span>}
                            </>
                        )}
                        {c.note && (
                            <span className="inline-flex items-center gap-1.5 text-[12px] text-mute" data-band-note="">
                                <i aria-hidden="true" className="fa-solid fa-lock text-[9px] text-dim" />
                                {c.note}
                            </span>
                        )}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
