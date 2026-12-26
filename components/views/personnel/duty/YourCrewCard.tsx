import React from 'react';
import type { DutyElementWire, DutyShiftWire } from '../../../../types';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import { ActionButton, MemberChip, MonoLabel, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { seatWords } from '../../../shared/duty/crewActs';
import { CrewSeat, CrewShip } from '../../../shared/duty/CrewShip';

/**
 * The viewer's own crew, on the Roster tab, only while they are crewed. Who is in it (each member's chip with their seat,
 * the lead as a word beside it) with the viewer's own seat to change, what it is flying (./././shared/duty/CrewShip: the
 * ship as the board projected it, absent and the part is left out, with the control that sets it) and its net (the board's
 * words: "a net" when the viewer cannot hear it), when it stands down. Leave is the member's; Stand down is the lead's own
 * act, or, for a request:dispatch holder who does not lead it, the officer's (attributed, each member told). A control the
 * viewer may not use is not drawn.
 *
 * The callsign is free text that may name a person: the card carries the capture marking.
 */
export interface YourCrewCardProps {
    crew: DutyElementWire;
    /** The board's shift by id (a member is read through their shift). */
    shiftById: (shiftId: string) => DutyShiftWire | null;
    prefs: FormatPrefs;
    now: number;
    /** The viewer's own live shift, which sits in this crew. */
    myShiftId: string;
    /** user:toggle_duty: Leave, the seat, the ship, and the lead's Stand down. */
    canHoldShift: boolean;
    /** The viewer leads this crew. */
    isLead: boolean;
    /** request:dispatch: the officer's Stand down, offered when the viewer does not lead it. */
    isOfficer: boolean;
    busy: boolean;
    onLeave: () => void;
    onStandDown: (as: 'lead' | 'officer') => void;
}

const EYEBROW = 'font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint';

export default function YourCrewCard({ crew, shiftById, myShiftId, prefs, now, canHoldShift, isLead, isOfficer, busy, onLeave, onStandDown }: YourCrewCardProps) {
    const tasked = crew.state === 'tasked';
    const facts = [
        crew.net ? crew.net.name : null,
        crew.standsDownAt ? `Stands down ${formatUserTime(crew.standsDownAt, prefs)}` : null,
    ].filter((f): f is string => !!f);
    const standDownAs: 'lead' | 'officer' | null = isLead && canHoldShift ? 'lead' : isOfficer ? 'officer' : null;
    // The lead first, then the rest in the order they joined (10b and 2c draw it so); the sort is stable.
    const members = [...crew.members].sort((a, b) => Number(b.isLead) - Number(a.isLead));

    return (
        <section
            aria-labelledby="your-crew-head"
            data-testid="your-crew"
            data-capture="classified"
            className="@container/crew overflow-hidden rounded-[12px] border border-line bg-panel"
        >
            <header className="flex items-center justify-between gap-3 border-b border-line bg-panel-2 px-4 py-2.5">
                <h2 id="your-crew-head" className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em] text-accent">Your crew</h2>
                <StatusChip word={tasked ? 'Tasked' : 'Available'} dot size="sm" />
            </header>
            <div className="flex flex-col gap-4 p-4">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <p className="min-w-0 truncate text-[18px] font-bold leading-tight text-ink" data-testid="your-crew-callsign">{crew.callsign}</p>
                        {crew.capability && (
                            <MonoLabel size="xs" tone="accent" weight="semibold" className="rounded-[5px] border border-accent-line px-1.5 py-0.5 tracking-[0.08em]">{crew.capability}</MonoLabel>
                        )}
                    </div>
                    {facts.length > 0 && (
                        <MonoLabel as="p" size="xs" tone="mute" weight="normal" className="mt-1.5 tracking-[0.06em] tabular-nums">{facts.join(' · ')}</MonoLabel>
                    )}
                </div>

                <div className="grid gap-4 @2xl/crew:grid-cols-2">
                    <div className="min-w-0">
                        <p className={EYEBROW}>{`Who is in it · ${crew.members.length}`}</p>
                        <ul className="mt-2 flex flex-col gap-1.5" data-testid="your-crew-members">
                            {members.map((m) => {
                                const shift = shiftById(m.shiftId);
                                return (
                                    <li key={m.shiftId} className="flex min-h-10 items-center gap-2.5 rounded-[8px] border border-line px-3 py-1.5">
                                        <div className="min-w-0 flex-1">
                                            {shift
                                                ? <MemberChip userId={shift.userId} density="inline" shift={shift} now={now} />
                                                : <span className="text-[12.5px] text-mute">A member</span>}
                                        </div>
                                        <MonoLabel size="xs" tone={m.isLead ? 'accent' : 'dim'} weight="semibold" className="shrink-0 tracking-[0.08em]">{seatWords(m.seat, m.isLead)}</MonoLabel>
                                    </li>
                                );
                            })}
                        </ul>
                        {canHoldShift && <div className="mt-2.5"><CrewSeat crew={crew} myShiftId={myShiftId} /></div>}
                    </div>
                    {(crew.hull !== undefined || crew.net) && (
                        <div className="min-w-0">
                            <p className={EYEBROW}>What it is flying</p>
                            <div className="mt-2 flex flex-col gap-1.5">
                                <CrewShip element={crew} prefs={prefs} canSet={canHoldShift} />
                                {crew.net && (
                                    <div className="flex min-h-10 items-center gap-2.5 rounded-[8px] border border-line px-3 py-1.5" data-testid="your-crew-net">
                                        <i aria-hidden="true" className="fa-solid fa-headset text-[12px] text-faint" />
                                        <div className="min-w-0">
                                            <p className={cx('truncate text-[12.5px] font-semibold', crew.net.heard ? 'text-ink' : 'text-ink-2')}>{crew.net.name}</p>
                                            {typeof crew.net.connected === 'number' && (
                                                <MonoLabel as="p" size="xs" tone="dim" weight="normal" className="tracking-[0.06em] tabular-nums">{`${crew.net.connected} connected`}</MonoLabel>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>

                {(canHoldShift || standDownAs) && (
                    <div className="flex flex-wrap justify-end gap-2 border-t border-line-2 pt-3">
                        {canHoldShift && <ActionButton variant="ghost" size="sm" onClick={onLeave} disabled={busy}>Leave</ActionButton>}
                        {standDownAs && (
                            <ActionButton variant="danger" size="sm" onClick={() => onStandDown(standDownAs)} disabled={busy} data-stand-down={standDownAs}>
                                Stand down
                            </ActionButton>
                        )}
                    </div>
                )}
            </div>
        </section>
    );
}
