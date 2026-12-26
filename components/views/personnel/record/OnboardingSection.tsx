import React, { useState } from 'react';
import { MemberChip, MonoLabel } from '../../../shared/ui';
import { useNotification } from '../../../../contexts/NotificationContext';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import type { RecordOnboarding, RecordRead } from '../../../../types';
import OnboardingChecklist from '../../peopleOps/onboarding/OnboardingChecklist';
import { peopleOpsAct, wordsOf } from '../../peopleOps/peopleOpsClient';
import { SponsorWordEditor } from '../../peopleOps/onboarding/SponsorWord';
import RecordSection from './RecordSection';

/**
 * The member's onboarding on their record (1k "the member's side", 1b); the org's checklist with its ticks, the sponsor,
 * and the probation end where the viewer reads probation. The server sends it to the member and the track's own sponsor
 * only (`record.onboarding`); the sponsor ticks here (`hr:tick_checklist`, the writer's own check: hr:manager or the
 * track's sponsor), which is where their notice ("Open their record to see their onboarding") lands. The sponsor also
 * writes their word for the review here, sent to the sponsor only. The member reads it and never ticks their own. A read
 * that failed says so with Try again.
 */
export const ONBOARDING_AUDIENCE_SELF = 'You, your sponsor and People Ops';
export const ONBOARDING_AUDIENCE_OTHER = 'The member, their sponsor and People Ops';

interface OnboardingSectionProps {
    read: RecordRead<RecordOnboarding>;
    isSelf: boolean;
    prefs: FormatPrefs;
    /** Read the record again (after a tick, and Try again). */
    onRetry: () => void;
    enterIndex?: number;
}

export default function OnboardingSection({ read, isSelf, prefs, onRetry, enterIndex }: OnboardingSectionProps) {
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    // A tick answered by the server shows at once; the record read again then carries it.
    const [answered, setAnswered] = useState<Readonly<Record<string, boolean>>>({});
    const head = { id: 'record-onboarding', title: 'Onboarding', owner: 'hr' as const, icon: 'fa-solid fa-seedling', tone: 'accent' as const, enterIndex };
    if (read.state === 'unavailable') return <RecordSection {...head} state="unavailable" onRetry={onRetry} />;
    const o = read.data;
    const ticked = new Set(o.tickedItemIds.filter((id) => answered[id] !== false));
    for (const [id, on] of Object.entries(answered)) if (on) ticked.add(id);
    const done = o.checklist.filter((i) => ticked.has(i.id)).length;

    const tick = async (itemId: string, on: boolean) => {
        setBusy(itemId);
        try {
            await peopleOpsAct('hr:tick_checklist', { trackId: o.trackId, itemId, ticked: on });
            setAnswered((a) => ({ ...a, [itemId]: on }));
            onRetry();
        } catch (err) {
            addToast(wordsOf(err, 'That item was not changed. Try again.'), null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };

    return (
        <RecordSection {...head} audience={isSelf ? ONBOARDING_AUDIENCE_SELF : ONBOARDING_AUDIENCE_OTHER}>
            <div className="flex flex-col gap-3" data-testid="record-onboarding">
                <p className="text-[12.5px] text-ink-2" data-onboarding-state={o.started ? 'started' : 'accepted'}>
                    {!o.started
                        ? (isSelf ? 'Your onboarding has not started yet. People Ops starts it.' : 'Their onboarding has not started yet.')
                        : o.endsAt
                            ? `Probation ends ${formatUserDate(o.endsAt, prefs)}.`
                            : (isSelf ? 'Your probation is running.' : 'Their probation is running.')}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
                    {!isSelf ? (
                        <span>You are their sponsor. Tick what they have done.</span>
                    ) : o.sponsorUserId !== null ? (
                        <>Your sponsor <MemberChip userId={o.sponsorUserId} density="inline" shift={null} /></>
                    ) : (
                        <span className="text-mute">No sponsor assigned yet.</span>
                    )}
                </div>
                <div className="min-w-0">
                    {/* Dim on purpose: a sub-head inside the card, under the card's accent header (the card-header rule). */}
                    <MonoLabel as="h4" size="xs" tone="dim" className="mb-1.5">
                        {o.checklist.length > 0 ? `Checklist, set by the org · ${done} of ${o.checklist.length}` : 'Checklist, set by the org'}
                    </MonoLabel>
                    {o.checklist.length === 0 ? (
                        <p className="text-[12.5px] text-mute">The org has no checklist.</p>
                    ) : (
                        <OnboardingChecklist items={o.checklist} ticked={ticked} mayTick={o.mayTick} busyItemId={busy} onTick={(id, on) => { void tick(id, on); }} />
                    )}
                </div>
                {!isSelf && o.sponsorWord !== undefined && <SponsorWordEditor trackId={o.trackId} word={o.sponsorWord} onReload={onRetry} />}
            </div>
        </RecordSection>
    );
}
