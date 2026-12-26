import React, { useState } from 'react';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { cx } from '../../../shared/ui/surface/cx';
import type { PeopleInterviewRow } from '../../../../lib/peopleOpsReads';
import type { InterviewSheetView } from '../peopleOpsClient';
import InterviewProtocol from '../interviews/InterviewProtocol';
import { verdictWords, type InterviewResultView } from './applicationStages';
import { shortDate } from './caseFileModel';

/**
 * An application's interview result, on its interviewing stage and on Decided as "The interview": the verdict, the average
 * of every score given (to one decimal), the sentence, and each scorer's own average; "Read the sheet" opens the combined
 * sheet in place. Read from the sheet of the latest complete interview (an existing read, only where the viewer may open
 * it); without it, the verdict and sentence the log's completion line carries.
 */

export interface InterviewResultProps {
    title: string;
    result: InterviewResultView | null;
    /** The interview the result is of (its sheet opens in place), or null. */
    row: PeopleInterviewRow | null;
    loadSheet?: (id: string) => Promise<InterviewSheetView>;
    /** Opening the sheet in place: the viewer, the act and the names (absent: no "Read the sheet"). */
    sheet?: { viewerId: number; act: (action: string, payload: Record<string, unknown>) => Promise<unknown>; nameOf: (id: number) => string };
    testId?: string;
}

export default function InterviewResult(p: InterviewResultProps) {
    const { result, row } = p;
    const [open, setOpen] = useState(false);
    if (!result) return null;
    return (
        <section aria-label={p.title} className="flex min-w-0 flex-col gap-2 rounded-xl bg-well p-4" data-testid={p.testId ?? 'case-interview-result'} data-capture="classified">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <MonoLabel as="h4" size="md" tone="accent" weight="semibold">{p.title}</MonoLabel>
                {result.completedAt && <span className="text-[12px] text-mute">{`Held ${shortDate(result.completedAt)}`}</span>}
                {row && row.mayView && p.sheet && p.loadSheet && (
                    <ActionButton variant="link" size="sm" className="ml-auto max-md:min-h-11" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="case-interview-read-sheet">
                        {open ? 'Close the sheet' : 'Read the sheet'}
                    </ActionButton>
                )}
            </div>
            <p className={cx('text-[13.5px] font-semibold', result.recommended ? 'text-ok' : 'text-risk')} data-testid="case-interview-verdict">{verdictWords(result)}</p>
            {result.sentence && <p className="text-[13px] leading-[1.5] text-ink" data-testid="case-interview-sentence">{`"${result.sentence}"`}</p>}
            {result.byScorer.length > 0 && (
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-2" data-testid="case-interview-scorers">
                    {result.byScorer.map((s) => (
                        <li key={s.userId} className="flex items-center gap-1.5">
                            <MemberChip userId={s.userId} density="inline" shift={null} />
                            <span className="tabular-nums">{s.mean.toFixed(1)}</span>
                        </li>
                    ))}
                </ul>
            )}
            {open && row && p.sheet && p.loadSheet && (
                <InterviewProtocol interviewId={row.id} viewerId={p.sheet.viewerId} load={p.loadSheet} act={p.sheet.act} nameOf={p.sheet.nameOf} panel={null} onCompleted={() => setOpen(false)} />
            )}
        </section>
    );
}
