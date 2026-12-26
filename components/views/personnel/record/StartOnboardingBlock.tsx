import React, { useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { answerDataOf, peopleOpsAct, wordsOf } from '../../peopleOps/peopleOpsClient';
import ManageBlock, { ManageButton } from './ManageBlock';

/** What a press does, said before it (the org's probation length is People Ops' setting, not read here). */
export const START_ONBOARDING_LINE = 'Their probation starts today and runs for your probation length.';

/**
 * The record's Start onboarding, for a member already here with no open track (promoted from Client, raised by Discord sync,
 * accepted before they had an account). hr:manager's, never on your own record, offered only while the record says they hold
 * no open track (`record.onboardingOpen === false`). The press opens their track (hr:open_track: accepted, no case) and starts
 * it (hr:start_onboarding), as Onboarding's Start does for a hire. A refusal is said in the block; a track opened but not
 * started says where to start it. The record is read again either way, and the block goes with the open track.
 */
export default function StartOnboardingBlock({ memberId, memberName, enterIndex, onDone }: {
    memberId: number;
    memberName: string;
    enterIndex?: number;
    onDone: () => void;
}) {
    const { addToast, confirm } = useNotification();
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const start = async () => {
        const ok = await confirm({ title: `Start onboarding for ${memberName}?`, message: START_ONBOARDING_LINE, confirmText: 'Start onboarding' });
        if (!ok) return;
        setBusy(true);
        setRefusal(null);
        try {
            const trackId = (answerDataOf(await peopleOpsAct('hr:open_track', { memberId })) as { trackId?: unknown } | undefined)?.trackId;
            try {
                if (typeof trackId !== 'string') throw new Error('');
                await peopleOpsAct('hr:start_onboarding', { trackId });
                addToast('Onboarding started.', null, '', { variant: 'success' });
            } catch (err) {
                addToast('Onboarding opened, not started', null, '', { variant: 'error', description: wordsOf(err, 'Start it from People Ops, Onboarding.') });
            }
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, 'Onboarding was not started. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ManageBlock title="Onboarding" enterIndex={enterIndex} testId="Onboarding">
            <ManageButton icon="fa-seedling" busy={busy} onClick={() => { void start(); }}>Start onboarding</ManageButton>
            <p className="px-2.5 text-[12px] leading-[1.5] text-mute">{START_ONBOARDING_LINE}</p>
            {refusal && <p role="alert" className="px-2.5 text-[12.5px] text-risk" data-testid="manage-onboarding-refusal">{refusal}</p>}
        </ManageBlock>
    );
}
