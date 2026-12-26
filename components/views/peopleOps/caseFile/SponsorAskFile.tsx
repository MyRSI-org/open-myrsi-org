import React, { useState } from 'react';
import { Chip, MonoLabel, Panel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import SponsorAnswer from '../needsYou/SponsorAnswer';
import { SPONSOR_ANSWERED_WORDS, type SponsorAnswerWord } from '../needsYou/needsYouModel';
import { SPONSOR_ASK_LINE, sponsorAppliedTo } from '../needsYou/needsYouModel';
import { caseRef, type SponsorCaseRead } from './caseFileModel';

/**
 * A named sponsor's view of an application (a case that waits on a person is never hidden from them; a view of exactly what
 * they need to act): `people_case`'s `sponsor` answer, for the member a required sponsorship names while their ask is open,
 * whatever their access to the case. The applicant as the application names them (through MemberChip only when they are a
 * member), what they applied to, what is asked, and the sponsor's own Accept and Decline (hr:answer_sponsorship). Answered:
 * the answer stands in place, with no re-read (the ask is closed, so the case no longer answers them). A re-read that finds
 * the ask no longer theirs (decided, withdrawn, answered elsewhere) says so in place of the view (`ended`). Nothing else:
 * no screening, background, interviews, notes, log, owner, tier or access list.
 */

const CAPTURE = { 'data-capture': 'classified' } as const;
/** A sponsor view whose re-read no longer answers them: the ask was answered, withdrawn or the application decided. */
export const SPONSOR_ENDED_WORDS = 'This sponsorship is no longer waiting on you.';

export interface SponsorAskFileProps {
    read: SponsorCaseRead;
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    onToast?: (words: string, tone: 'success' | 'error') => void;
    /** A re-read answered the ONE 404 over this view: the ask is no longer this member's to answer. */
    ended?: boolean;
}

export default function SponsorAskFile({ read, act, onToast, ended = false }: SponsorAskFileProps) {
    const v = read.sponsor;
    // The answer given here, kept for this application: the re-read after it is the ONE 404, so it is said, never "ended".
    const [answered, setAnswered] = useState<{ caseId: string; answer: SponsorAnswerWord } | null>(null);
    const byYou = answered !== null && answered.caseId === v.caseId ? answered.answer : null;
    if (ended && !byYou) {
        return <p className="py-8 text-[15px] font-semibold text-ink" role="status" data-testid="case-sponsor-ended">{SPONSOR_ENDED_WORDS}</p>;
    }
    const name = v.applicant.name || v.applicant.handle || 'An applicant';
    const appliedTo = sponsorAppliedTo(v);
    return (
        <article className="flex min-w-0 flex-col gap-4" data-testid="case-sponsor-view" data-case-kind="application">
            <header data-testid="case-sponsor-header">
                <Panel padding="sm" clip={false}>
                    <div className="flex min-w-0 flex-col gap-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <Chip tone="neutral" data-case-kind-tag="">Application</Chip>
                            <MonoLabel size="lg" tone="mute" weight="normal" tracking="narrow" data-testid="case-sponsor-ref">{caseRef(v.caseId)}</MonoLabel>
                        </div>
                        <div className="min-w-0" data-testid="case-sponsor-applicant" {...CAPTURE}>
                            {v.applicant.memberId !== null ? (
                                <MemberChip userId={v.applicant.memberId} person={{ id: v.applicant.memberId, name }} density="row" meta={appliedTo} shift={null} />
                            ) : (
                                <div className="flex min-w-0 flex-col gap-0.5">
                                    <p className="truncate text-[15px] font-semibold text-ink">{name}</p>
                                    <p className="truncate text-[12.5px] text-mute">{[v.applicant.handle, appliedTo].filter(Boolean).join(' · ')}</p>
                                </div>
                            )}
                        </div>
                    </div>
                </Panel>
            </header>
            <Panel as="section" padding="sm" aria-labelledby="case-sponsor-ask-title" data-testid="case-sponsor-ask">
                <MonoLabel as="h2" id="case-sponsor-ask-title" size="md" tone="accent" weight="semibold" tracking="narrow" className="mb-2">Your sponsorship</MonoLabel>
                <dl className="mb-3 text-[13px]">
                    <div className="flex flex-wrap items-baseline gap-x-3" data-testid="case-sponsor-applied-to">
                        <dt className="text-mute">Applied to</dt>
                        <dd className="font-semibold text-ink">{appliedTo}</dd>
                    </div>
                </dl>
                <p className="mb-3 text-[13.5px] text-ink">{SPONSOR_ASK_LINE}</p>
                {byYou
                    ? <p role="status" className="text-[13px] font-semibold text-ink-2" data-sponsor-done={byYou}>{SPONSOR_ANSWERED_WORDS[byYou]}</p>
                    : <SponsorAnswer caseId={v.caseId} act={act} onToast={onToast} onAnswered={(answer) => setAnswered({ caseId: v.caseId, answer })} />}
            </Panel>
        </article>
    );
}
