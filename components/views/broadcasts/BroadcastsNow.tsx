import React, { useId } from 'react';
import { ActionButton, MonoLabel, Panel, StatStrip, StatusChip } from '../../shared/ui';
import type { StatCell } from '../../shared/ui';
import { formatUserDateTime, type FormatPrefs } from '../../../lib/time';
import type { EamLogEntry } from '../../../types';
import { grouped, logStatusWord } from './eamModel';
import { EamPersonName } from './EamDeliveryPanel';
import { agoWords, noEamWords, quietCounts } from './deskModel';

const SKELETON_LINE = 'block h-3 rounded bg-well animate-pulse';
const HEAD = 'flex items-center justify-between gap-3 border-b border-line-2 px-[18px] py-3';
const HEADING_FOCUS = 'rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export interface EamQuietPanelProps {
    /** The log's first page: loading, read, or could not be read. */
    status: 'loading' | 'ready' | 'error';
    /**
     * The last read of the log failed after an earlier one landed: what is shown may be out of date, so the panel never
     * says nothing is live; it says it could not check, with a Try again.
     */
    stale?: boolean;
    /** The newest message in the log, or null when there is none. */
    newest: EamLogEntry | null;
    /** The day the log began while it is inside its 90 days, in the reader's format. */
    sinceDay: string | null;
    prefs?: FormatPrefs;
    now: number;
    /** "Who didn't get it": opens the newest message's panel. */
    onWho: (entry: EamLogEntry) => void;
    onRetry: () => void;
    headingRef?: React.Ref<HTMLHeadingElement>;
}

/**
 * Broadcasts › Now, the emergency message on a quiet day: nothing is live, so the panel shows the newest message in
 * the log as it ended (its state, when it went out, its words and who sent it), how far it got (Reached, Acknowledged,
 * Not acknowledged; the last two left out when the server could not count them, never a 0) and "Who didn't get it",
 * which opens that message's panel in this slot. An empty log says since when nothing was sent. While a message is
 * live (or one is picked) the slot is its delivery panel instead (BroadcastsView). It fills the height of the Now row,
 * "Who didn't get it" at its foot, so the row reads as one band.
 */
export default function EamQuietPanel({ status, stale = false, newest, sinceDay, prefs, now, onWho, onRetry, headingRef }: EamQuietPanelProps) {
    const headingId = useId();
    const counts = newest ? quietCounts(newest) : null;
    const cells: StatCell[] = counts ? [
        { key: 'reached', label: 'Reached', value: grouped(counts.reached) },
        ...(counts.acknowledged === null || counts.notAcknowledged === null ? [] : [
            { key: 'acknowledged', label: 'Acknowledged', value: grouped(counts.acknowledged), tone: counts.acknowledged > 0 ? 'ok' as const : 'ink' as const },
            { key: 'not', label: 'Not acknowledged', value: grouped(counts.notAcknowledged), tone: counts.notAcknowledged > 0 ? 'warn' as const : 'ink' as const },
        ]),
    ] : [];
    const word = newest ? logStatusWord(newest) : null;

    return (
        <Panel as="section" padding="none" aria-labelledby={headingId} data-testid="eam-now" data-stale={stale || undefined} className="flex h-full min-w-0 flex-col *:flex *:flex-1 *:flex-col">
            <div className={HEAD}>
                <h2 id={headingId} ref={headingRef} tabIndex={-1} className={HEADING_FOCUS}>
                    <MonoLabel size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Emergency message</MonoLabel>
                </h2>
                {/* Never "Nothing live" on a read that failed: it may be wrong. */}
                {status === 'ready' && !stale && <MonoLabel size="xs" tone="faint" data-testid="eam-now-state">Nothing live</MonoLabel>}
                {status === 'ready' && stale && <MonoLabel size="xs" tone="warn" data-testid="eam-now-state">Not checked</MonoLabel>}
            </div>
            <div className="flex flex-1 flex-col gap-4 px-[18px] py-4">
                {status === 'ready' && stale && (
                    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-warn" data-testid="eam-now-stale">
                        <span>Couldn&apos;t check for a newer message.</span>
                        <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                    </div>
                )}
                {status === 'loading' && (
                    <div aria-busy="true" aria-label="Loading the last message" className="flex flex-col gap-3">
                        <span className={`${SKELETON_LINE} w-1/3`} aria-hidden="true" />
                        <span className={`${SKELETON_LINE} w-2/3`} aria-hidden="true" />
                        <span className={`${SKELETON_LINE} w-1/2`} aria-hidden="true" />
                    </div>
                )}
                {status === 'error' && (
                    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-risk">
                        <span>Couldn&apos;t load the last message.</span>
                        <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                    </div>
                )}
                {status === 'ready' && !newest && (
                    <p className="text-[13.5px] text-ink-2" data-testid="eam-now-empty">{noEamWords(sinceDay)}</p>
                )}
                {status === 'ready' && newest && word && (
                    <>
                        <p className="text-[13.5px] text-ink-2">
                            {'The last one went out '}<strong className="font-semibold text-ink">{agoWords(newest.sentAt, now)}</strong>.
                        </p>
                        <article className="animate-rise rounded-[11px] border border-line-2 bg-panel-2 px-4 py-3" data-testid="eam-now-last">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <StatusChip word={word} size="sm" />
                                <span className="font-mono text-[11px] tabular-nums text-dim">{formatUserDateTime(newest.sentAt, prefs)}</span>
                            </div>
                            <p className="mt-2 text-[15px] font-semibold leading-snug text-ink text-pretty break-words">{newest.headline}</p>
                            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-mute">
                                Sent by <EamPersonName person={newest.sender} />
                            </p>
                        </article>
                        <StatStrip variant="grid" columns={cells.length} cells={cells} data-testid="eam-now-counts" />
                        <div className="mt-auto flex justify-end">
                            <ActionButton
                                variant="link"
                                size="sm"
                                onClick={() => onWho(newest)}
                                className="max-md:min-h-11"
                                trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />}
                            >
                                Who didn&apos;t get it
                            </ActionButton>
                        </div>
                    </>
                )}
            </div>
        </Panel>
    );
}
