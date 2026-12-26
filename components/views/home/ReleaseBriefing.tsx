import React, { useRef, useState } from 'react';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { useReleaseBriefingAccess, useReleaseItems } from '../../../hooks/useReleaseBriefing';
import { BRIEFING_ACK_FAILED, briefingLead, briefingRows } from '../../../lib/releaseBriefing';
import { landWhatChangedWhole } from '../../../lib/help/landing';
import UpliftNotice from '../../shared/ui/surface/UpliftNotice';
import type { ReleaseBriefing as Briefing } from '../../../types';

/**
 * Day one on the member's home. The build speaking, once per release line, about what changed for
 * THIS viewer: the server chose the rows (getReleaseBriefing — the audience, the Client refusal, the
 * switches, the join date); this draws them under the home strip and records the acknowledgement.
 *
 *   - Shown only while the viewer has an unseen briefing with something in it, and never to a Client
 *     (the system Client ROLE ID, or a role that cannot be placed: lib/releaseBriefing.ts).
 *   - Got it, × and Read the full changelog each hide the card at once and acknowledge exactly once
 *     (`user:ack_release`); the changelog button then opens the changelog, where the same rows stay
 *     readable. NOTHING else acknowledges: not mounting, not a row's link, not "See all" (it opens the
 *     changelog's list to read, every row drawn, as the fold row's link does), and no key — Escape is the
 *     emergency message's.
 *   - An acknowledgement that does not save is said (a warning toast) and the card stays hidden for
 *     the rest of this page load; the server still has the line unseen, so it returns next time.
 *   - Focus goes to the home strip when the card goes, never to <body>.
 */

/**
 * Release lines dismissed in THIS page load. Module state is exactly "this load": the MemberHome may
 * unmount and mount again (a trip to another view) and a dismissed card must not come back before the
 * server has the acknowledgement, whatever became of the request. The server stays the truth across loads.
 */
const dismissedThisLoad = new Set<string>();

export interface ReleaseBriefingProps {
    /** Called as the card goes (any of its three ways out): the home moves focus to its strip. */
    onDismissed?: () => void;
}

export default function ReleaseBriefing({ onDismissed }: ReleaseBriefingProps) {
    const { allowed, briefing } = useReleaseBriefingAccess();
    // Nothing to show: no notices read, no opener built, and nothing that could acknowledge.
    if (!allowed || briefing === null || briefing.seen || !Array.isArray(briefing.notices) || briefing.notices.length === 0) return null;
    if (dismissedThisLoad.has(briefing.version)) return null;
    return <ReleaseBriefingCard briefing={briefing} onDismissed={onDismissed} />;
}

function ReleaseBriefingCard({ briefing, onDismissed }: { briefing: Briefing; onDismissed?: () => void }) {
    const { ackRelease } = useConfig();
    const { setActiveView } = useNavActions();
    const { addToast } = useNotification();
    const { openSubjects, toItems } = useReleaseItems();
    const [hidden, setHidden] = useState(false);
    // One acknowledgement per card, whichever button and however fast the clicks come.
    const acknowledgedRef = useRef(false);

    const { all, shown, more } = briefingRows(briefing.notices, openSubjects);
    if (hidden || all.length === 0) return null;

    const acknowledge = (then?: () => void) => {
        if (acknowledgedRef.current) return;
        acknowledgedRef.current = true;
        dismissedThisLoad.add(briefing.version);
        setHidden(true);
        onDismissed?.();
        then?.();
        ackRelease().catch(() => {
            addToast(BRIEFING_ACK_FAILED, null, '', { variant: 'warning' });
        });
    };

    return (
        <UpliftNotice
            version={briefing.version}
            lead={briefingLead(all.length)}
            items={toItems(shown)}
            moreCount={more}
            // "See all" opens the changelog's "What changed for you" list with every row drawn. Reading never acknowledges.
            onMore={() => { landWhatChangedWhole(); setActiveView('changelog'); }}
            onDismiss={() => acknowledge()}
            onChangelog={() => acknowledge(() => setActiveView('changelog'))}
            data-testid="release-briefing"
            // Pass 1i's card is 660px wide: its rows wrap where the drawing's do. Full width below that.
            className="w-full max-w-[660px]"
        />
    );
}
