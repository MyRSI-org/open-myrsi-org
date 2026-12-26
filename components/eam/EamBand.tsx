import React, { useId, useRef, useState } from 'react';
import {
    eamClock, eamHeadLineOf, eamLeadLineOf, eamStandDownWordsOf, eamUpdateOf, eamUpdatedWords, eamWordsOf,
    type EamAckState,
} from '../../contexts/EamContext';
import { eamSurfaceFor } from '../../lib/eam';
import { MonoLabel, StatusChip } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import type { LiveEam } from '../../types';

// =============================================================================
// One pinned band. The message stays readable at the top of the app for as long as it is live,
// because "what did he say" is the next question. It cannot be dismissed while live; Hide folds
// it to a chip for this tab, and a new revision (an update, a stand-down) unfolds it. EAM ·
// {HH:MM} · {Sender} — the words; More for the rest Acknowledged (or Acknowledge, for a thread
// still owed) · Updated {HH:MM} · Stood down by … holders: Who didn't get it → · Stand down
// With several live, only the first band is drawn, and it carries "+{n} more", which opens the
// others in place under it.
// =============================================================================

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-alert';
const LINK = cx('inline-flex items-center gap-1.5 min-h-8 text-[12px] font-semibold text-ink-2 hover:text-ink rounded-md', FOCUS);

/**
 * The band's alert wash, and the wash of a pill laid on it ("+{n} more", a folded band's chip), at the wash-scale
 * (styles/surfaces.css): 8%, 10% and 15% hovered on dark, as drawn; half that on light, where the Acknowledged chip's word on
 * its own wash over the band and a pill's word on the band fall under 4.5:1 at the dark strength.
 */
export const EAM_BAND_WASH = 'bg-alert/[calc(8%*var(--sf-wash-scale))]';
export const EAM_PILL_WASH = 'bg-alert/[calc(10%*var(--sf-wash-scale))] hover:bg-alert/[calc(15%*var(--sf-wash-scale))]';

export interface EamBandProps {
    eam: LiveEam;
    /** The clock the provider took its decisions at (an unacknowledged thread offers Acknowledge here). */
    now: number;
    timezone?: string | null;
    /** The viewer holds `admin:broadcast:eam` and may open Broadcasts: "Who didn't get it" and "Stand down". */
    holder: boolean;
    /** This tab's acknowledgement, while it is being sent or after it did not land. */
    ackState?: EamAckState;
    onAcknowledge: () => void;
    onRetryAck: () => void;
    onWhoDidntGetIt: () => void;
    onStandDown: () => void;
    onHide: () => void;
    /** On the first of several bands: "+{n} more" opens the others in place under it. */
    more?: { count: number; open: boolean; controls: string; onToggle: () => void };
    /** A line under the words (the dock's band: this browser could not read it aloud). */
    note?: string | null;
}

export default function EamBand({
    eam, now, timezone, holder, ackState, onAcknowledge, onRetryAck, onWhoDidntGetIt, onStandDown, onHide, more, note,
}: EamBandProps) {
    const [expanded, setExpanded] = useState(false);
    const restId = useId();
    const head = eamHeadLineOf(eam);
    const lead = eamLeadLineOf(eam);
    const words = eamWordsOf(lead);
    // "EAM · {HH:MM} · {Sender}" names the thread; words another holder added name that holder.
    const update = eamUpdateOf(eam);
    const standDownWords = eamStandDownWordsOf(eam);
    const owed = eamSurfaceFor(eam, now) === 'takeover';
    const acknowledged = !owed && !eam.you.sender && eam.you.ackedRev !== null;
    const sentAt = eamClock(head.at, timezone);
    const bandRef = useRef<HTMLElement>(null);

    // "Try again" goes once the acknowledgement is on its way again: focus stays on this band
    // rather than falling to <body> with the button.
    const retryAck = () => {
        bandRef.current?.focus();
        onRetryAck();
    };

    return (
        <article
            ref={bandRef}
            tabIndex={-1}
            className={cx(
                'relative border-b border-alert/30 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-alert',
                EAM_BAND_WASH,
                'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-alert',
            )}
            aria-label={`EAM ${sentAt}`}
            data-testid="eam-band"
            data-eam-id={eam.id}
        >
            <div className="max-w-7xl mx-auto pl-5 pr-3 sm:pr-4 py-2.5 flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                    <MonoLabel size="md" tone="alert" weight="bold" className="tracking-[0.16em]">EAM</MonoLabel>
                    <MonoLabel size="md" tone="mute" className="tracking-[0.08em] tabular-nums min-w-0 truncate">
                        {sentAt} · {head.sender.name}
                    </MonoLabel>
                    {update && (
                        <MonoLabel size="sm" tone="alert" data-testid="eam-band-updated">{eamUpdatedWords(update, timezone)}</MonoLabel>
                    )}
                    {eam.stoodDown && (
                        <span className="text-[12px] font-semibold text-alert" data-testid="eam-band-stood-down">
                            Stood down by {eam.stoodDown.by.name} at {eamClock(eam.stoodDown.at, timezone)}
                        </span>
                    )}
                    <span className="ml-auto flex items-center gap-2">
                        {more && (
                            <button
                                type="button"
                                onClick={more.onToggle}
                                aria-expanded={more.open}
                                aria-controls={more.controls}
                                className={cx(
                                    'inline-flex items-center gap-1.5 min-h-8 px-2.5 rounded-full border border-alert/40',
                                    EAM_PILL_WASH,
                                    'font-mono text-[11px] font-bold tabular-nums text-alert',
                                    FOCUS,
                                )}
                                data-testid="eam-band-more"
                            >
                                {more.open ? 'Show less' : `+${more.count} more`}
                                <i
                                    className={cx('fa-solid fa-chevron-down text-[9px] transition-transform duration-200 motion-reduce:transition-none', more.open && 'rotate-180')}
                                    aria-hidden="true"
                                />
                            </button>
                        )}
                        {acknowledged && ackState !== 'failed' && <StatusChip word="Acknowledged" size="sm" />}
                        {owed && (
                            <button
                                type="button"
                                onClick={onAcknowledge}
                                className={cx('min-h-8 px-3 rounded-lg bg-alert text-ground text-[11.5px] font-semibold', FOCUS)}
                            >
                                Acknowledge
                            </button>
                        )}
                        {!owed && (
                            <button type="button" onClick={onHide} className={cx(LINK, 'px-1.5 text-mute')} data-testid="eam-band-hide">
                                {eam.stoodDown ? 'Dismiss' : 'Hide'}
                            </button>
                        )}
                    </span>
                </div>

                <div className="min-w-0">
                    <p className={cx('text-[13.5px] leading-snug text-pretty', eam.stoodDown ? 'text-ink-2' : 'text-ink')}>
                        <span className="font-semibold">{words.headline}</span>
                        {words.rest && expanded && <span id={restId}> {words.rest}</span>}
                        {words.rest && (
                            <button
                                type="button"
                                onClick={() => setExpanded((v) => !v)}
                                aria-expanded={expanded}
                                aria-controls={expanded ? restId : undefined}
                                className={cx('ml-2 text-[12px] font-semibold text-alert hover:underline rounded-sm', FOCUS)}
                            >
                                {expanded ? 'Less' : 'More'}
                            </button>
                        )}
                    </p>
                    {eam.stoodDown && standDownWords && (
                        <p className="mt-0.5 text-[12.5px] text-ink-2 text-pretty">{standDownWords}</p>
                    )}
                    {note && <p className="mt-0.5 text-[12px] text-mute text-pretty" data-testid="eam-band-note">{note}</p>}
                </div>

                {ackState === 'failed' && (
                    <p role="alert" className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-warn" data-testid="eam-band-ack-failed">
                        <i className="fa-solid fa-triangle-exclamation text-[11px]" aria-hidden="true" />
                        <span>Your acknowledgement didn’t reach the server.</span>
                        <button type="button" onClick={retryAck} className={cx('font-semibold underline underline-offset-2 rounded-sm', FOCUS)}>
                            Try again
                        </button>
                    </p>
                )}

                {holder && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <button type="button" onClick={onWhoDidntGetIt} className={LINK} data-testid="eam-band-delivery">
                            Who didn’t get it
                            <i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />
                        </button>
                        {!eam.stoodDown && (
                            <button type="button" onClick={onStandDown} className={LINK} data-testid="eam-band-stand-down">
                                Stand down
                            </button>
                        )}
                    </div>
                )}
            </div>
        </article>
    );
}
