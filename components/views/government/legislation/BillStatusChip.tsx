import React from 'react';
import { StatusChip } from '../../../shared/ui';
import { BILL_STALL_DAYS } from '../../../../lib/governmentClock';
import { dayWords, daysVoting } from './billModel';

/**
 * A bill's ONE status chip: its status word as a dot chip, and a vote that has run on past the stall line says so on the
 * same line, with its real days ("Voting · stalled 16 days"; "14 days or more" only when the vote's start is unknown).
 * The list row and the record's PageBar draw the same thing.
 */
export default function BillStatusChip({ status, stalled, votingStart, nowMs, className, 'data-testid': testId }: {
    status: string;
    stalled: boolean;
    votingStart: string | null | undefined;
    nowMs: number;
    className?: string;
    'data-testid'?: string;
}) {
    const voting = status === 'Voting';
    const days = stalled ? daysVoting(votingStart, nowMs) : null;
    return (
        <span className={['inline-flex flex-wrap items-center gap-x-1.5', className].filter(Boolean).join(' ')}>
            <StatusChip word={status} size="sm" dot live={voting} data-testid={testId} />
            {stalled && (
                <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-warn" data-testid="bill-stalled">
                    {`· stalled ${days !== null ? dayWords(days) : `${BILL_STALL_DAYS} days or more`}`}
                </span>
            )}
        </span>
    );
}
