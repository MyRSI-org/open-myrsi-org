import React, { useMemo } from 'react';
import { Chip, RowTable, StatusChip } from '../../shared/ui';
import type { Column } from '../../shared/ui';
import { formatUserDateTime, type FormatPrefs } from '../../../lib/time';
import type { EamLogEntry } from '../../../types';
import { logStatusWord, reachedLine, wingTagWord } from './eamModel';
import { EamPersonName } from './EamDeliveryPanel';

export interface EamLogTableProps {
    entries: readonly EamLogEntry[];
    /** The message whose "who didn't get it" is open beside or under the log. */
    selectedId: string | null;
    onSelect: (entry: EamLogEntry) => void;
    prefs?: FormatPrefs;
    /** The day the log began, as the reader's date, while that is inside its 90 days (EamLogPage `since`). */
    sinceDay?: string | null;
    /** `flush` inside a panel that is already its frame (the Broadcasts desk); `card` (default) on its own. */
    frame?: 'card' | 'flush';
}

/**
 * The log's narrowest layout width before it would scroll sideways (the kit's row floor: the two
 * fixed tracks, the message's elastic floor, the gutters and the gaps — 25.75rem). BroadcastsView
 * never gives the log a column narrower than this beside an open "Who didn't get it"
 * (tests/broadcastsView.test.tsx holds the table's own floor under it).
 */
export const EAM_LOG_MIN_WIDTH_REM = 26;

/**
 * OPERATE › Broadcasts' log: one row per message of the last 90 days, newest first — when, the
 * first sentence, who sent it, "{41} reached · {31} acknowledged", and Live / Stood down /
 * Closed. A row opens that message's "Who didn't get it".
 *
 * Three columns, the sender and the reach on a second line under the first sentence: the log sits
 * beside "Who didn't get it" (a 5 / 7 split once the view has room for both), where a column per
 * field left Status and most of Reached off screen in a sideways scroll at 1440 and 1512 px. On a
 * phone a row is the first sentence over the day and time it went out, its state and its reach.
 * The open message's row wears the accent wash and rule. The sender is plain inside the row
 * (`link: 'none'`): the row's own click already does something.
 */
export default function EamLogTable({ entries, selectedId, onSelect, prefs, sinceDay = null, frame = 'card' }: EamLogTableProps) {
    const columns = useMemo<Column<EamLogEntry>[]>(() => [
        {
            key: 'sent',
            header: 'Sent',
            // The longest preset (us_12h, "Sep 30, 2026, 10:59 PM") is 22 mono characters at 12 px:
            // about 158 px, so it stays on one line.
            width: '10rem',
            render: (e) => <span className="font-mono text-[12px] tabular-nums text-ink-2">{formatUserDateTime(e.sentAt, prefs)}</span>,
        },
        {
            key: 'message',
            header: 'Message',
            width: 'minmax(0,1fr)',
            phone: true,
            render: (e) => {
                const wing = wingTagWord(e.reach);
                return (
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-ink" title={e.headline}>{e.headline}</span>
                        {/* A message that went to one wing says which, on every width. */}
                        {wing && <Chip size="sm" className="shrink-0" data-testid="eam-log-row-wing">{wing}</Chip>}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-mute max-sm:hidden" data-testid="eam-log-row-meta">
                        {/* The spaces are for the words read out; the flex gap draws them. */}
                        <EamPersonName person={e.sender} link="none" />{' '}
                        <span>·</span>{' '}
                        <span className="truncate tabular-nums">{reachedLine(e)}</span>
                    </span>
                </span>
                );
            },
        },
        {
            key: 'status',
            header: 'Status',
            width: '7rem',
            phone: true,
            render: (e) => {
                const word = logStatusWord(e);
                return (
                    <span className="flex min-w-0 items-center gap-2 sm:inline-flex">
                        {/* On a phone the row's second line: the day it went out first, its state, how far it got. */}
                        <span className="sm:hidden shrink-0 font-mono text-[11px] tabular-nums text-mute" data-testid="eam-log-row-when">{formatUserDateTime(e.sentAt, prefs)}</span>
                        <StatusChip word={word} dot live={word === 'Live'} size="sm" />
                        <span className="sm:hidden min-w-0 truncate text-[12px] tabular-nums text-mute">{reachedLine(e)}</span>
                    </span>
                );
            },
        },
    ], [prefs]);

    return (
        <RowTable<EamLogEntry>
            caption="Emergency messages, newest first"
            frame={frame}
            columns={columns}
            rows={entries}
            rowKey={(e) => e.id}
            selectedKey={selectedId ?? undefined}
            selectedTone="accent"
            rowClassName={(e) => (e.id === selectedId ? 'shadow-[inset_3px_0_0_var(--color-accent)]' : undefined)}
            onRowClick={onSelect}
            emptyState={sinceDay ? `No emergency messages since ${sinceDay}.` : 'No emergency messages in the last 90 days.'}
        />
    );
}
