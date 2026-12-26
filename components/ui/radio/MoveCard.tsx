import React, { useEffect, useState } from 'react';
import { ActionButton, MonoLabel } from '../../shared/ui';
import type { CommsMoveAnswer } from '../../../types';
import type { DockOrder } from '../../../contexts/RadioContext';
import { DOCK_WORDS } from '../../../lib/voiceDock';
import { eamClock } from '../../../lib/eam';

/**
 * An order addressed to the member, named for who gave it — the bell row stays generic, the card says who.
 *
 *   - MOVED (on duty, on voice): "{Actor} moved you to {Net}." The dock switches by itself after three seconds;
 *     Undo stops it and answers `undo`. With voice off by the time it lands (or once voice goes off), nothing
 *     switches: Turn on and join — or Join, once voice is on — or Undo.
 *   - ASKED (on voice, off duty): "{Actor} asks you to join {Net}." with the reason quoted, until its time runs
 *     out. Join or Stay; it never switches on its own.
 *   - INVITED (not on voice): "{Actor} invited you to {Net}." Join (Turn on and join when voice is off) or Not now.
 *
 * A card never touches the mic or the volume; answering is the member's, through the dock (radio:answer_move).
 */
export interface MoveCardProps {
    order: DockOrder;
    /** The hot net's name ("Stay on {Hot}"), or null when the radio holds no net. */
    hotName: string | null;
    voiceOn: boolean;
    timezone?: string | null;
    onAnswer: (id: string, answer: CommsMoveAnswer) => void;
}

const MoveCard: React.FC<MoveCardProps> = ({ order, hotName, voiceOn, timezone, onAnswer }) => {
    const answer = (a: CommsMoveAnswer) => () => onAnswer(order.id, a);
    const reason = order.reason ? <p className="text-[12px] leading-[1.5] text-ink-2 italic">“{order.reason}”</p> : null;

    if (order.outcome === 'moved') {
        return (
            <div data-testid="move-card" data-outcome="moved" className="radio-card relative overflow-hidden rounded-[10px] border border-accent-line bg-accent-soft p-3 flex flex-col gap-2.5" role="status">
                <div className="flex items-start gap-2.5">
                    <i className="fa-solid fa-people-arrows text-[12px] text-accent mt-0.5" aria-hidden="true" />
                    <p className="flex-1 text-[12.5px] leading-[1.45] text-ink font-medium">{DOCK_WORDS.moved(order.actorName, order.netName)}</p>
                </div>
                {reason}
                <div className="flex flex-wrap items-center gap-2">
                    {/* No switch pending (it landed with voice off, or the switch could not join): the member joins
                        it themselves, whichever way voice came on — never a card left holding Undo alone. */}
                    {order.switchesAt === null && (
                        <ActionButton variant="primary" size="sm" onClick={answer('accept')}>
                            {voiceOn ? DOCK_WORDS.join(order.netName) : DOCK_WORDS.turnOnAndJoin}
                        </ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" onClick={answer('undo')} data-testid="move-undo">{DOCK_WORDS.undo}</ActionButton>
                </div>
                {order.switchesAt !== null && <UndoDrain until={order.switchesAt} />}
            </div>
        );
    }

    const asked = order.outcome === 'asked';
    return (
        <div data-testid="move-card" data-outcome={order.outcome} className="radio-card rounded-[10px] border border-line-strong bg-panel-2 p-3 flex flex-col gap-2.5" role="status">
            <div className="flex items-start gap-2.5">
                <i className={`fa-solid ${asked ? 'fa-hand' : 'fa-envelope-open-text'} text-[12px] text-accent mt-0.5`} aria-hidden="true" />
                <p className="flex-1 text-[12.5px] leading-[1.45] text-ink font-medium">
                    {asked ? DOCK_WORDS.asked(order.actorName, order.netName) : DOCK_WORDS.invited(order.actorName, order.netName)}
                </p>
            </div>
            {reason}
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="primary" size="sm" onClick={answer('accept')}>
                    {!voiceOn && !asked ? DOCK_WORDS.turnOnAndJoin : DOCK_WORDS.join(order.netName)}
                </ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={answer('decline')}>
                    {asked ? (hotName !== null ? DOCK_WORDS.stayOn(hotName) : DOCK_WORDS.stayPut) : DOCK_WORDS.notNow}
                </ActionButton>
                {asked && (
                    <MonoLabel size="xs" tone="faint" className="ml-auto">{DOCK_WORDS.until(eamClock(order.expiresAt, timezone))}</MonoLabel>
                )}
            </div>
        </div>
    );
};

/** The three seconds before a move switches the dock, draining (the word Undo carries it; the bar only shows it). */
const UndoDrain: React.FC<{ until: number }> = ({ until }) => {
    // The remaining time is read once, when the bar appears; the CSS transition does the rest.
    const [ms] = useState(() => Math.max(0, until - Date.now()));
    const [drained, setDrained] = useState(false);
    useEffect(() => {
        const raf = requestAnimationFrame(() => setDrained(true));
        return () => cancelAnimationFrame(raf);
    }, []);
    return (
        <span aria-hidden="true" className="absolute left-0 bottom-0 h-[3px] w-full bg-accent/15">
            <span
                data-testid="move-undo-drain"
                className="block h-full bg-accent origin-left transition-transform ease-linear"
                style={{ transform: drained ? 'scaleX(0)' : 'scaleX(1)', transitionDuration: `${ms}ms` }}
            />
        </span>
    );
};

export default MoveCard;
