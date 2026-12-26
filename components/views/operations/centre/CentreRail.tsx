import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import PartnerOperationsRail from '../../alliances/operations/PartnerOperationsRail';
import { OperationStatus } from '../../../../types';
import { isPendingInvite, isWithheld, seatsToFill } from '../../../../lib/operations/lanes';
import { FOCUS } from './LaneRow';
import AwardsPendingCard from './AwardsPendingCard';
import { opCaptureMark, type CentreSeriesRow } from './centreModel';
import { SERIES_WORDS } from '../../../../lib/opSeries';
import { whenShort } from './answerPanel';
import type { LaneClock } from '../../../../lib/operations/lanes';

export interface CentreRailProps {
    ops: readonly HydratedOperation[];
    clock: LaneClock;
    orgId: string | null;
    onOpen: (op: HydratedOperation) => void;
    /** REVIEW NOMINATIONS, given only to a holder of the award permission (no AWARDS PENDING, no read, without it). */
    onReviewAwards?: (operationId: string) => void;
    /** The series this viewer may read (`centreSeriesRows`). None draws no card. */
    seriesRows?: readonly CentreSeriesRow[];
    /** EDIT, given only to a holder of operations:manage: it opens the next instance with the switch on The series. */
    onEditSeries?: (next: HydratedOperation) => void;
    /** What leads the rail: the calendar's side panel (canvas 1j) while the calendar is on. */
    lead?: React.ReactNode;
}

/**
 * The centre's rail: joint-operation invites for the staff who may answer them, AWARDS PENDING for an award holder, and "Seats still to
 * fill" — a number about operations, never about people (no show rate, no streak on a member-facing surface).
 */
export default function CentreRail({ ops, clock, orgId, onOpen, onReviewAwards, seriesRows = [], onEditSeries, lead }: CentreRailProps) {
    // An unanswered invite is not the org's to fill yet: the host refuses its seats until the org accepts. A series says its seats on its next
    // instance alone, as its lane row does, or eight of the same crowd out everything else.
    const folded = new Set(seriesRows.flatMap((r) => r.folded));
    const board = ops.filter((op) => !isPendingInvite(op, orgId) && !folded.has(op.id));
    const toFill = seatsToFill(board);
    // Nothing to fill is said only when the counts were read: an unreadable count is not "taken".
    const running = board.filter((op) => !isWithheld(op) && (op.status === OperationStatus.Scheduled || op.status === OperationStatus.Active));
    const unread = running.some((op) => !op.seatSummary);
    const nothingWords = unread
        ? 'The seat counts could not be read.'
        : running.some((op) => (op.seatSummary?.total ?? 0) > 0) ? 'Every scheduled seat is taken.' : 'No scheduled seats yet.';
    return (
        <aside aria-label="Operations rail" className="flex flex-col gap-3.5" data-testid="centre-rail">
            {lead}
            <PartnerOperationsRail />
            <section className="rounded-[12px] border border-line bg-panel px-4 py-[15px]" aria-labelledby="seats-to-fill">
                <MonoLabel as="h2" id="seats-to-fill" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Seats still to fill</MonoLabel>
                {toFill.length === 0 ? (
                    <p className="mt-3 text-[12px] leading-relaxed text-dim" data-testid="seats-to-fill-none">{nothingWords}</p>
                ) : (
                    <ul className="mt-3.5 flex flex-col gap-3">
                        {toFill.map(({ op, open }) => (
                            <li key={op.id} {...opCaptureMark(op)}>
                                <button
                                    type="button"
                                    onClick={() => onOpen(op)}
                                    className={cx('w-full flex items-center gap-3 text-left rounded-md -mx-1 px-1 py-0.5 hover:bg-panel-2 transition-colors', FOCUS)}
                                >
                                    <span className="w-7 font-mono text-[13px] font-bold text-accent tabular-nums">{open}</span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-[12px] font-medium text-ink-2">
                                            {op.name} <span className="text-dim">· {whenShort(op, clock) ?? 'no start yet'}</span>
                                        </span>
                                        <span className="block mt-1.5 font-mono text-[9.5px] leading-none text-faint uppercase">
                                            {op.seatSummary?.claimed} of {op.seatSummary?.total} claimed
                                        </span>
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            {onReviewAwards && <AwardsPendingCard onReview={onReviewAwards} />}
            {seriesRows.length > 0 && <SeriesCard rows={seriesRows} onOpen={onOpen} onEdit={onEditSeries} />}
        </aside>
    );
}

/**
 * SERIES (canvas 1j's rail): each one by name, "EVERY TUE 20:00 · 8 LEFT", and EDIT for the staff. The series' own clock, so a reader in
 * another zone sees 20:00 beside their own cell's time, and the zone is on the line's title. What only staff read says what the fill could not do.
 */
function SeriesCard({ rows, onOpen, onEdit }: { rows: readonly CentreSeriesRow[]; onOpen: (op: HydratedOperation) => void; onEdit?: (next: HydratedOperation) => void }) {
    return (
        <section className="rounded-[12px] border border-line bg-panel px-4 py-[15px]" aria-labelledby="series-card" data-testid="series-card">
            <MonoLabel as="h2" id="series-card" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Series</MonoLabel>
            <ul className="mt-3.5 flex flex-col gap-3">
                {rows.map((row) => {
                    const series = row.next.series;
                    const held = series?.draftsHeld;
                    // EDIT needs the rev the server compares, and an instance that still follows: hidden, never greyed.
                    const editOn = onEdit && row.editOn && typeof row.editOn.series?.rev === 'number' && row.editOn.viewer?.staff ? row.editOn : null;
                    return (
                        <li key={row.seriesId} data-testid="series-row" data-series={row.seriesId} {...opCaptureMark(row.next)}>
                            <div className="flex items-center gap-2.5">
                                <span className="h-[26px] w-[3px] shrink-0 rounded-full bg-accent" aria-hidden="true" />
                                <button type="button" onClick={() => onOpen(row.next)} className={cx('min-w-0 flex-1 rounded-sm text-left', FOCUS)}>
                                    <span className="block truncate text-[12px] font-semibold leading-tight text-ink">{row.next.name}</span>
                                    <span className="mt-1.5 block font-mono text-[9.5px] uppercase leading-none text-faint" title={series ? `Times in ${series.timeZone}` : undefined} data-testid="series-line">
                                        {row.rule} · {row.left} left
                                    </span>
                                </button>
                                {editOn && (
                                    <button
                                        type="button"
                                        onClick={() => onEdit?.(editOn)}
                                        aria-label={`Edit the series ${row.next.name}`}
                                        data-testid="series-edit"
                                        className={cx('shrink-0 rounded-sm font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover max-md:min-h-11 max-md:px-1.5', FOCUS)}
                                    >
                                        Edit
                                    </button>
                                )}
                            </div>
                            {series?.fillStopped && <p className="mt-2 pl-[13px] text-[11px] leading-snug text-warn" data-testid="series-fill-stopped">{SERIES_WORDS.fillStopped}</p>}
                            {held === null && <p className="mt-2 pl-[13px] text-[11px] leading-snug text-dim" data-testid="series-drafts-unread">Couldn&apos;t count its held drafts.</p>}
                            {typeof held === 'number' && held > 0 && (
                                <p className="mt-2 pl-[13px] text-[11px] leading-snug text-warn" data-testid="series-drafts-held">{held === 1 ? '1 stayed a draft.' : `${held} stayed drafts.`}</p>
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
