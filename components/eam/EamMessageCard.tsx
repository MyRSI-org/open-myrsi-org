import React from 'react';
import { useAuth } from '../../contexts/AuthContext';
import {
    eamClock, eamHeadLineOf, eamLeadLineOf, eamStandDownWordsOf, eamUpdateOf, eamUpdatedWords, eamWordsOf, useEam,
} from '../../contexts/EamContext';
import { eamSurfaceFor } from '../../lib/eam';
import { formatUserDate, type FormatPrefs } from '../../lib/time';
import { Modal, MonoLabel, StatusChip } from '../shared/ui';
import type { LiveEam } from '../../types';

// =============================================================================
// One emergency message, opened from a link (a bell row or a push opened after the fact, for a
// member who is not on its takeover and cannot open Broadcasts). The kit Modal, so a bottom
// sheet on a phone. It shows the thread's current words, who sent it and when, and where it
// stands: Live, Stood down or Closed — and Acknowledged when this member did. Nothing else about
// the message (no reach, no list of people) is a member's to read.
// =============================================================================

export interface EamMessageCardViewProps {
    eam: LiveEam | null;
    /** The clock the provider took its decisions at. */
    now: number;
    prefs: FormatPrefs;
    onClose: () => void;
}

export function EamMessageCardView({ eam, now, prefs, onClose }: EamMessageCardViewProps) {
    if (!eam) return null;
    const head = eamHeadLineOf(eam);
    const lead = eamLeadLineOf(eam);
    const words = eamWordsOf(lead);
    // The consequence line names the thread (its first send); words another holder added name that holder.
    const update = eamUpdateOf(eam);
    const standDownWords = eamStandDownWordsOf(eam);
    const live = eamSurfaceFor(eam, now) !== 'none';
    const status = eam.stoodDown ? 'Stood down' : live ? 'Live' : 'Closed';
    const acknowledged = !eam.you.sender && eam.you.ackedRev !== null;
    const tz = prefs.timezone;

    return (
        <Modal
            open
            onClose={onClose}
            size="confirm"
            eyebrow={<span className="text-alert">Emergency action message</span>}
            title={words.headline}
            consequence={`${head.sender.name} · ${formatUserDate(head.at, prefs)} ${eamClock(head.at, tz)}`}
            data-testid="eam-message-card"
        >
            <div className="flex flex-col gap-3">
                {words.rest && <p className="text-[14px] leading-[1.6] text-ink text-pretty">{words.rest}</p>}
                {update && (
                    <MonoLabel as="p" size="sm" tone="alert" data-testid="eam-card-updated">{eamUpdatedWords(update, tz)}</MonoLabel>
                )}
                {eam.stoodDown && (
                    <div className="flex flex-col gap-1">
                        <p className="text-[13px] font-semibold text-alert">
                            Stood down by {eam.stoodDown.by.name} at {eamClock(eam.stoodDown.at, tz)}
                        </p>
                        {standDownWords && <p className="text-[13px] text-ink-2 text-pretty">{standDownWords}</p>}
                    </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                    <StatusChip word={status} size="sm" />
                    {acknowledged && <StatusChip word="Acknowledged" size="sm" />}
                </div>
            </div>
        </Modal>
    );
}

/**
 * The card as the dashboard mounts it: the provider's card thread. Mounted only for a member.
 * Never over a takeover: the card is a kit Modal (showModal), and one opened while a takeover is up
 * (a link to an older message followed at boot, Back to its address) would stack ABOVE the ringing
 * takeover, take its first Escape and hide what is owed. It waits, and shows once the takeover is
 * acknowledged; a takeover that arrives while it is open takes the screen the same way.
 */
export default function EamMessageCard() {
    const { card, takeover, live, now, closeCard } = useEam();
    const { currentUser } = useAuth();
    // The thread as the provider holds it now when it is still live (an update or a stand-down since
    // the card opened), else as it was read.
    const shown = card ? live.find((e) => e.id === card.id) ?? card : null;
    return (
        <EamMessageCardView
            eam={takeover ? null : shown}
            now={now}
            prefs={{ timezone: currentUser?.timezone, dateFormat: currentUser?.dateFormat }}
            onClose={closeCard}
        />
    );
}
