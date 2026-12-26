import React, { ReactNode } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { crewCardFacts } from './dutyKitMeasure';

/**
 * An element, the one thing dispatch tasks. A solo and a crew are ONE shape: the dot, the name, one mono line of facts,
 * the state word. A crew reads its callsign, its count, the hull and the net ("3 crew · Cutlass Red · MED-NET"); a solo
 * reads its member, Alone, the capability and the hull or No hull ("Alone · Escort · No hull"). Tasked adds where ("On
 * Req #4471") and wears amber, the warn tone the registry gives Tasked wherever it is said (10b; the unit card's
 * StatusChip beside it); a free crew the ok tint; a free solo stays neutral. The state is said in words, never by the
 * dot alone.
 *
 * Presentational: the caller resolves the member (a MemberChip, never a raw id), the hull's name and the net's words
 * (the board projects "a net" for a viewer who cannot hear it). A fact the viewer may not see is left out, never
 * guessed: `hull` absent draws no hull part at all (Fleet off, or no `fleet:view`), `null` says No hull.
 *
 * The callsign is free text that may name a person, so the card carries the capture marking.
 */
export type CrewCardKind = 'solo' | 'crew';
export type CrewCardState = 'free' | 'tasked';

export interface CrewCardProps {
    kind: CrewCardKind;
    /** A crew's callsign, or a solo's member (the caller's MemberChip, or their name). */
    name: ReactNode;
    /** A crew's open members. */
    crewCount?: number;
    /** A solo's capability (a crew's is its own word, drawn by its screen). */
    capability?: string | null;
    /** The hull's name; null: No hull; absent: no hull part (not this viewer's to see). */
    hull?: string | null;
    /** A crew's net, in the words the board gave this viewer; absent or null: none. */
    net?: string | null;
    state: CrewCardState;
    /** Where it is tasked ("Req #4471"); drawn only while tasked. */
    taskedOn?: string | null;
    className?: string;
    'data-testid'?: string;
}

const STATE_WORD: Readonly<Record<CrewCardState, string>> = { free: 'Free', tasked: 'Tasked' };

export default function CrewCard({ kind, name, crewCount, capability, hull, net, state, taskedOn, className = '', 'data-testid': testId }: CrewCardProps) {
    const facts = crewCardFacts({ kind, crewCount, capability, hull, net, state, taskedOn });
    const tasked = state === 'tasked';
    return (
        <div
            data-testid={testId}
            data-crew-card={kind}
            data-state={state}
            data-capture="classified"
            className={cx(
                'flex items-center gap-[11px] min-w-0 rounded-[10px] border px-[13px] py-3',
                tasked ? 'border-warn/40 bg-warn/7' : kind === 'crew' ? 'border-ok/30 bg-ok/5' : 'border-line-strong bg-panel-2',
                className,
            )}
        >
            <span aria-hidden="true" className={cx('size-[7px] flex-none rounded-full', tasked ? 'bg-warn' : 'bg-ok')} />
            <div className="min-w-0 flex-1">
                <div className={cx('min-w-0 truncate text-[12.5px] font-semibold leading-[1.2]', kind === 'crew' ? 'text-ink' : 'text-ink-2')}>{name}</div>
                {facts.length > 0 && (
                    <MonoLabel as="div" size="xs" tone="dim" weight="normal" className="mt-1.5 tracking-[0.04em] wrap-break-word" data-crew-facts="">
                        {facts.join(' · ')}
                    </MonoLabel>
                )}
            </div>
            <MonoLabel size="xs" tone={tasked ? 'warn' : 'ok'} weight="bold" className="flex-none tracking-[0.04em]" data-crew-state="">
                {STATE_WORD[state]}
            </MonoLabel>
        </div>
    );
}
