import React, { useMemo, useState } from 'react';
import { ActionButton, Field, Modal, TextArea } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { MemberPick, type ChipMember } from '../../../shared/MemberPick';
import { useRosterWindow } from '../../../shared/useRosterWindow';
import { DEPARTURE_CONSEQUENCES, DEPARTURE_OWED_LINE } from '../../../../lib/departureWords';
import { answerDataOf, peopleOpsAct, wordsOf } from '../peopleOpsClient';
import { VERDICT_REASON_LIMIT, VERDICT_WORDS, type Verdict } from './onboardingModel';

/**
 * Onboarding's two dialogs. A verdict takes a reason, and says what it does before the click: Part ways lists the
 * departure's consequences FIRST, or, for someone who may not record a departure, that the verdict stands now and the
 * departure waits for someone who may; the server decides which it is and the toast says what it did. A sponsor is a
 * live member (never a Client, someone who left, or the member themselves).
 */

export interface VerdictDialogProps {
    verdict: Verdict;
    trackId: string;
    memberName: string;
    /** The viewer holds personnel:record_departure: Part ways records the departure in the same act. */
    mayRecordDeparture: boolean;
    onClose: () => void;
    onDone: (result: { verdict: Verdict; departure?: 'recorded' | 'owed' }) => void;
}

export function VerdictDialog({ verdict, trackId, memberName, mayRecordDeparture, onClose, onDone }: VerdictDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const words = VERDICT_WORDS[verdict];
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const why = reason.trim();
    const ready = why.length > 0 && why.length <= VERDICT_REASON_LIMIT && !busy;
    const partWays = verdict === 'part_ways';

    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            const res = answerDataOf(await peopleOpsAct('hr:probation_verdict', { trackId, verdict, reason: why })) as { departure?: unknown } | undefined;
            const departure = res?.departure === 'recorded' || res?.departure === 'owed' ? res.departure : undefined;
            onDone({ verdict, ...(departure ? { departure } : {}) });
        } catch (err) {
            setRefusal(wordsOf(err, 'The verdict was not recorded. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`${words.title}: ${memberName}`}
            consequence={words.consequence}
            size="standard"
            tone={partWays ? 'danger' : undefined}
            dirty={why !== '' && !busy}
            confirmDiscard={discardQuestion}
            onSubmit={() => { void submit(); }}
            data-testid="onboarding-verdict"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant={partWays ? 'danger' : 'primary'} type="submit" loading={busy} disabled={!ready} data-testid="onboarding-verdict-submit">{words.label}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {partWays && (
                    // The departure's consequences come first, before the reason and the one confirm.
                    <div className="rounded-[10px] border border-risk/30 bg-risk/5 px-3.5 py-3" data-testid="part-ways-consequences">
                        {mayRecordDeparture ? (
                            <ul className="flex flex-col gap-1.5 text-[12.5px] leading-[1.5] text-ink-2">
                                {DEPARTURE_CONSEQUENCES.map((line) => (
                                    <li key={line} className="flex gap-2"><i className="fa-solid fa-arrow-right mt-[5px] text-[9px] text-risk" aria-hidden="true" />{line}</li>
                                ))}
                            </ul>
                        ) : (
                            <p className="text-[12.5px] leading-[1.5] text-ink-2">{DEPARTURE_OWED_LINE}</p>
                        )}
                    </div>
                )}
                <Field label="Reason" required hint="Staff read it. The member is told the verdict, not the reason." aside={`${reason.length} / ${VERDICT_REASON_LIMIT}`}>
                    <TextArea rows={4} value={reason} maxLength={VERDICT_REASON_LIMIT} onChange={(e) => setReason(e.target.value)} data-testid="onboarding-verdict-reason" />
                </Field>
                {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
            </div>
        </Modal>
    );
}

export interface SponsorDialogProps {
    trackId: string;
    memberName: string;
    current: number | null;
    /** Who may be named: live members, the track's own member and Clients already left out; searched by name or handle. */
    candidates: readonly ChipMember[];
    onClose: () => void;
    onDone: () => void;
}

export function SponsorDialog({ trackId, memberName, current, candidates, onClose, onDone }: SponsorDialogProps) {
    const discardQuestion = useDiscardQuestion();
    const sorted = useMemo(() => [...candidates].filter((c) => c.id !== current).sort((a, b) => a.name.localeCompare(b.name)), [candidates, current]);
    const [pick, setPick] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const roster = useRosterWindow(candidates.length);

    const submit = async () => {
        if (!pick || busy) return;
        setBusy(true);
        setRefusal(null);
        try {
            await peopleOpsAct('hr:assign_sponsor', { trackId, sponsorUserId: Number(pick) });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, 'The sponsor was not assigned. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={current === null ? `Assign a sponsor for ${memberName}` : `Change ${memberName}'s sponsor`}
            dirty={pick !== ''}
            confirmDiscard={discardQuestion}
            consequence="A named member who answers their questions. They and the sponsor are told."
            size="confirm"
            onSubmit={() => { void submit(); }}
            data-testid="onboarding-sponsor"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!pick || busy}>Assign sponsor</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-3">
                <MemberPick
                    label="Sponsor" required name="onboarding-sponsor-pick" testId="onboarding-sponsor-pick"
                    members={sorted} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={[]}
                    value={pick === '' ? null : Number(pick)} onPick={(id) => setPick(String(id))}
                />
                {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
            </div>
        </Modal>
    );
}
