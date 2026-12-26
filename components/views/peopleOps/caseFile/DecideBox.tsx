import React, { useRef, useState } from 'react';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { DECIDE_UNREADABLE, type DecideFactsRead } from '../../../../lib/hireFollowUps';
import { answerDataOf, codeOf, wordsOf } from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import {
    AcceptFields, AcceptOutcome, DecideChoiceGroup, DeclineFields,
    type DecideChoice, type HeldPositionItem,
} from '../recruitment/DecideParts';
import {
    NO_PLACEMENT, acceptAnswerOf, acceptPayloadOf, declinePayloadOf, declineToastWords, offeredLists, offeredPlacement, placementNames,
    type AcceptAnswer, type AcceptSubject, type PlacementChoice, type PlacementLists, type PlacementPerms,
} from '../recruitment/decideModel';
import { dayOf, lengthOf, type TrackView } from '../onboarding/onboardingModel';
import { shortDate, type CaseFileView as CaseFileData } from './caseFileModel';

/**
 * The Decided stage. While undecided at it, the Decide box: Accept or Decline as a real radio group, and the chosen one's
 * form in place (no dialog): Accept's seat line, placement, the org's onboarding read-only, the sponsor, the position an
 * internal move leaves and the confirm line naming what happens (the probation starting today and its end), then Cancel and
 * "Accept <name>"; Decline's reason, the line they read and the date they may apply again. Once decided, the outcome: who
 * decided and when, the member's placement and their probation day for an accept, and what an accept made here did not do,
 * each in words.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

/** What an accept made on this page answered, kept to say it once the file reads decided. */
export interface AcceptMade { answer: AcceptAnswer; names: { unit: string | null; rank: string | null; clearance: string | null }; sponsorName: string | null }

export interface DecideBoxProps {
    /** The applicant's name as the buttons and the confirm line say it. */
    name: string;
    subject: AcceptSubject;
    positions: readonly HeldPositionItem[];
    capacity: string;
    cooldown: string;
    perms: PlacementPerms;
    lists: PlacementLists;
    /** The case read's Decide facts; 'unreadable' when the server could not read them (said, with Try again). */
    decide: DecideFactsRead;
    /** Reads the file again (Try again on facts that could not be read). */
    onRetryDecide?: () => void;
    act: Act;
    now: number;
    onChangeOnboarding?: () => void;
    onAccepted: (made: AcceptMade) => void;
    onDeclined: (words: string) => void;
}

export function DecideBox(p: DecideBoxProps) {
    const [choice, setChoice] = useState<DecideChoice | null>(null);
    const [placement, setPlacement] = useState<PlacementChoice>(NO_PLACEMENT);
    const [vacate, setVacate] = useState('');
    const [reason, setReason] = useState('');
    const [shown, setShown] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const groupRef = useRef<HTMLDivElement>(null);
    const cancel = () => {
        setChoice(null); setPlacement(NO_PLACEMENT); setVacate(''); setReason(''); setShown(''); setRefusal(null);
        groupRef.current?.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
    };
    const choose = (c: DecideChoice) => { setChoice(c); setRefusal(null); };
    const facts = p.decide === DECIDE_UNREADABLE ? null : p.decide;
    // Only what the viewer may place is offered, and only what is offered is sent (a level above their ceiling never is).
    const offered = offeredLists(p.lists, facts);

    const accept = async () => {
        if (busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            const sent = offeredPlacement(offered, placement);
            const answer = acceptAnswerOf(answerDataOf(await p.act('hr:accept_application', acceptPayloadOf(p.subject, { vacate, placement: sent, perms: p.perms }))));
            const sponsorName = facts?.sponsor && facts.sponsor.userId === answer.sponsorUserId ? facts.sponsor.name : null;
            p.onAccepted({ answer, names: placementNames(offered, sent, p.perms), sponsorName });
        } catch (err) {
            setRefusal(wordsOf(err, codeOf(err) === 'HIRE_AT_CAP' ? 'The organisation is at its member limit.' : "That wasn't accepted. Try again."));
        } finally {
            setBusy(false);
        }
    };
    const decline = async () => {
        if (busy || reason.trim() === '') return;
        setBusy(true);
        setRefusal(null);
        try {
            const res = answerDataOf(await p.act('hr:decline_application', declinePayloadOf(p.subject, reason, shown)));
            p.onDeclined(declineToastWords(res));
        } catch (err) {
            setRefusal(wordsOf(err, "That wasn't declined. Try again."));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section aria-labelledby="case-decide-title" className="flex min-w-0 flex-col gap-3 rounded-xl border border-accent-line bg-panel-2 p-4" data-testid="case-decide">
            <MonoLabel as="h4" id="case-decide-title" size="md" tone="accent" weight="semibold">Your decision</MonoLabel>
            <div ref={groupRef}>
                <DecideChoiceGroup ids="case-decide" value={choice} onChange={choose} labelledBy="case-decide-title" internal={p.subject.internal} />
            </div>
            {choice === 'accept' && (
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void accept(); }} data-testid="case-decide-accept-form">
                    <AcceptFields
                        ids="case-decide" name={p.name} subject={p.subject} capacity={p.capacity}
                        positions={p.positions} vacate={vacate} onVacate={setVacate}
                        perms={p.perms} lists={p.lists} placement={placement} onPlacement={setPlacement}
                        decide={p.decide === DECIDE_UNREADABLE ? { status: 'failed' } : { status: 'ready', facts }} onRetryDecide={p.onRetryDecide}
                        onChangeOnboarding={p.onChangeOnboarding} now={p.now}
                    />
                    {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="case-decide-refusal">{refusal}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={cancel} data-testid="case-decide-cancel">Cancel</ActionButton>
                        <ActionButton variant="primary" size="sm" type="submit" loading={busy} className="max-md:min-h-11" data-testid="case-decide-accept">{`Accept ${p.name}`}</ActionButton>
                    </div>
                </form>
            )}
            {choice === 'decline' && (
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void decline(); }} data-testid="case-decide-decline-form">
                    <DeclineFields ids="case-decide" reason={reason} onReason={setReason} shown={shown} onShown={setShown} cooldown={p.cooldown} />
                    {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="case-decide-refusal">{refusal}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={cancel} data-testid="case-decide-cancel">Cancel</ActionButton>
                        <ActionButton variant="danger" size="sm" type="submit" loading={busy} disabled={reason.trim() === ''} className="max-md:min-h-11" data-testid="case-decide-decline">{`Decline ${p.name}`}</ActionButton>
                    </div>
                </form>
            )}
        </section>
    );
}

// ── Once decided ───────────────────────────────────────────────────────────────────

/** The accepted member's onboarding track, as read: found, not among the open tracks, or the read failed. */
export type TrackRead = { status: 'loading' } | { status: 'found'; track: TrackView; checklist: number } | { status: 'none' } | { status: 'failed' };

export interface DecidedOutcomeProps {
    file: CaseFileData;
    outcomeWords: string;
    /** Who decided it (the read's, or the log's decision line), or null. */
    decidedBy: number | null;
    courtRef: string | null;
    /** The member's unit and rank now, for an accept ("Medical Wing · Recruit"), or null. */
    memberLine: string | null;
    /** The accept's track, for an accepted joining member; null where it is not read. */
    track: TrackRead | null;
    onRetryTrack?: () => void;
    onOpenOnboarding?: () => void;
    /** An accept made on this page: what it did and did not do. */
    made: AcceptMade | null;
    /** The backfill question after an internal move: post a vacancy for the position left. */
    onAdvertise?: () => void;
    /** "The interview", where there was one. */
    interview?: React.ReactNode;
    headingRef?: React.Ref<HTMLHeadingElement>;
    now: number;
}

export function DecidedOutcome({ headingRef, ...p }: DecidedOutcomeProps) {
    const f = p.file;
    const accepted = f.outcome === 'accepted';
    const declined = f.outcome === 'declined';
    const track = p.track?.status === 'found' ? p.track : null;
    const day = track ? dayOf(track.track, p.now) : null;
    const length = track ? lengthOf(track.track) : null;
    const backfill = p.made?.answer.backfill ?? null;
    return (
        <div className="flex flex-col gap-3" data-testid="case-decided">
            <h4 ref={headingRef} tabIndex={-1} className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold text-ok outline-none" data-testid="case-decided-line">
                <span>{f.decidedAt ? `${p.outcomeWords} ${shortDate(f.decidedAt)}` : p.outcomeWords}</span>
                {p.decidedBy !== null && <><span className="font-normal text-mute">by</span><MemberChip userId={p.decidedBy} density="inline" shift={null} /></>}
            </h4>
            {accepted && (p.memberLine || track) && (
                <p className="text-[13px] text-ink-2" data-testid="case-decided-placement">
                    {[p.memberLine, track && day !== null && length !== null ? `Probation day ${Math.min(day, length).toLocaleString('en-GB')} of ${length.toLocaleString('en-GB')}` : null,
                        track ? `checklist ${track.track.tickedItemIds.length.toLocaleString('en-GB')} of ${track.checklist.toLocaleString('en-GB')}` : null].filter(Boolean).join(' · ')}
                </p>
            )}
            {accepted && p.track?.status === 'failed' && <ReadFailed what="their onboarding" onRetry={p.onRetryTrack} density="line" />}
            {accepted && p.onOpenOnboarding && (track || (p.made?.answer.trackId ?? null) !== null) && (
                <div><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={p.onOpenOnboarding} data-testid="case-decided-open-onboarding">Open their onboarding</ActionButton></div>
            )}
            {accepted && p.made && <AcceptOutcome ids="case-decide" answer={p.made.answer} names={p.made.names} sponsorName={p.made.sponsorName} />}
            {accepted && backfill && (
                <div className="flex flex-col gap-2 rounded-lg bg-well px-3.5 py-3" data-testid="case-decide-backfill">
                    <p className="text-[13px] font-semibold text-ink">{`${backfill.positionName ?? 'The position they left'} is vacant now`}</p>
                    <p className="text-[12.5px] text-mute">Nothing has been advertised. Post a vacancy if you want it filled.</p>
                    {p.onAdvertise && <div><ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={p.onAdvertise} data-testid="case-decide-advertise">Post a vacancy</ActionButton></div>}
                </div>
            )}
            {declined && (
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-[12.5px] sm:grid-cols-[auto_minmax(0,1fr)]">
                    {f.outcomeReason && <><dt className="text-mute">Reason, staff only</dt><dd className="text-ink" data-testid="case-decided-reason">{f.outcomeReason}</dd></>}
                    <dt className="text-mute">The line they read</dt>
                    <dd className="text-ink" data-testid="case-decided-shown">{f.outcomeShown ? `"${f.outcomeShown}"` : 'Only that it was declined.'}</dd>
                </dl>
            )}
            {!accepted && !declined && (
                <>
                    {f.outcomeReason && <p className="text-[12.5px] text-mute">{`Decided: ${f.outcomeReason}`}</p>}
                    {f.outcomeShown && <p className="text-[13px] text-ink">{f.outcomeShown}</p>}
                    {p.courtRef && <p className="text-[12.5px] text-mute">{`Court case ${p.courtRef}`}</p>}
                </>
            )}
            {p.interview}
        </div>
    );
}
