import React, { useState } from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';
import { wordsOf } from '../peopleOpsClient';
import { SPONSOR_ANSWERED_WORDS, SPONSOR_ANSWER_HINT, type SponsorAnswerWord } from './needsYouModel';

/** The sponsor's own answer (lib/db/hrRecruitment.ts answerSponsorship: the named sponsor only, accept or decline, once). */
export const SPONSOR_ANSWER_ACTION = 'hr:answer_sponsorship';

/**
 * A named sponsor's answer, in place: Needs you's sponsor row, the sponsor's view of the application and their full file draw
 * the same two acts, Accept and Decline (hr:answer_sponsorship takes no words), with who reads the answer said above them. Sent
 * once: the answer then stands in their place, and this tab's inbox reads again (the owed row is resolved with no signal). A
 * refusal is said in the server's words, with both acts kept.
 */
export default function SponsorAnswer({ caseId, act, onAnswered, onToast, compact = false }: {
    caseId: string;
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    onAnswered?: (answer: SponsorAnswerWord) => void;
    onToast?: (words: string, tone: 'success' | 'error') => void;
    /** On a Needs you row: the hint is the row's to say, so it is left out here. */
    compact?: boolean;
}) {
    const [busy, setBusy] = useState<SponsorAnswerWord | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [done, setDone] = useState<SponsorAnswerWord | null>(null);
    const send = (answer: SponsorAnswerWord) => {
        if (busy) return;
        setBusy(answer);
        setRefusal(null);
        act(SPONSOR_ANSWER_ACTION, { caseId, answer }).then(
            () => {
                setDone(answer);
                onToast?.(answer === 'accept' ? 'Accepted.' : 'Declined.', 'success');
                requestInboxRefresh();
                onAnswered?.(answer);
            },
            (err: unknown) => setRefusal(wordsOf(err, "That answer wasn't sent. Try again.")),
        ).finally(() => setBusy(null));
    };
    if (done) {
        return <p role="status" className="text-[13px] font-semibold text-ink-2" data-sponsor-done={done}>{SPONSOR_ANSWERED_WORDS[done]}</p>;
    }
    return (
        <div className={cx('flex flex-col', compact ? 'gap-1' : 'gap-2')} data-testid="sponsor-answer">
            {!compact && <p className="text-[12.5px] text-mute">{SPONSOR_ANSWER_HINT}</p>}
            <span className="flex flex-wrap gap-2">
                <ActionButton size="sm" variant="primary" className="max-md:min-h-11" loading={busy === 'accept'} disabled={busy !== null}
                    onClick={() => send('accept')} data-sponsor-act="accept">
                    Accept
                </ActionButton>
                <ActionButton size="sm" variant="ghost" className="max-md:min-h-11" loading={busy === 'decline'} disabled={busy !== null}
                    onClick={() => send('decline')} data-sponsor-act="decline">
                    Decline
                </ActionButton>
            </span>
            {refusal && <p role="alert" className="text-[12.5px] text-risk" data-sponsor-refusal="">{refusal}</p>}
        </div>
    );
}
