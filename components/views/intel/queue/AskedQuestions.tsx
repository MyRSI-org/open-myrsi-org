import React, { useCallback, useEffect, useState } from 'react';
import { formatRelativeTime } from '../../../../lib/time';
import type { IntelRecordQuestion } from '../../../../lib/intelReads';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { Unavailable } from '../../government/shell/states';
import { readIntel, useIntelRefresh } from '../intelClient';
import { landRecordQuestions } from '../recordQuestionsModel';

/**
 * The questions officers asked on the report under review and what the filer answered (`intel_record` hands them to a
 * verifier): who asked, the question, and the answer or that it still waits. Read again when an answer lands (`intel_update`)
 * and when `asked` moves (this officer just asked). Nothing asked draws nothing; a failed read says so.
 */
export default function AskedQuestions({ recordId, asked }: { recordId: string; asked: number }) {
    const [load, setLoad] = useState<{ failed: boolean; rows: IntelRecordQuestion[] }>({ failed: false, rows: [] });
    const [nonce, setNonce] = useState(0);
    const reread = useCallback(() => setNonce((n) => n + 1), []);
    useIntelRefresh(reread, 'intel');
    useEffect(() => {
        let live = true;
        readIntel(`intel_record&id=${encodeURIComponent(recordId)}`).then((d) => {
            const rows = landRecordQuestions(d);
            if (live) setLoad((l) => (rows ? { failed: false, rows } : { ...l, failed: true }));
        }, () => { if (live) setLoad((l) => ({ ...l, failed: true })); });
        return () => { live = false; };
    }, [recordId, asked, nonce]);
    if (load.failed) return <div className="mt-3" data-testid="asked-questions-unavailable"><Unavailable what="the questions on this report" onRetry={reread} /></div>;
    if (load.rows.length === 0) return null;
    return (
        <ul className="mt-3 flex flex-col gap-2.5 border-t border-line-2 pt-3" aria-label="Questions asked on this report" data-testid="asked-questions">
            {load.rows.map((q) => (
                <li key={q.id} className="flex flex-col gap-1" data-asked-question={q.id}>
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-mute">
                        {q.askedBy ? <MemberChip person={{ id: q.askedBy.id, name: q.askedBy.name, avatarUrl: q.askedBy.avatarUrl }} density="inline" /> : <span>An officer</span>}
                        <span>{`asked ${formatRelativeTime(q.askedAt)}`}</span>
                    </p>
                    <p className="whitespace-pre-wrap text-[13px] leading-snug text-ink-2">{q.question}</p>
                    {q.answer !== null
                        ? <p className="whitespace-pre-wrap text-[13.5px] leading-snug text-ink" data-testid="asked-question-answer"><span className="font-semibold">Answer: </span>{q.answer}</p>
                        : <p className="text-[12px] text-mute">Not answered yet.</p>}
                </li>
            ))}
        </ul>
    );
}
