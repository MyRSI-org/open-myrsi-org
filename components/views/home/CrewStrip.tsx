import React, { useMemo } from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';
import { toChipData } from '../../../lib/memberChip';
import { MemberChip, Panel, ReadFailed, SkeletonRows } from '../../shared/ui';
import { crewGroups } from './bridgeModel';

/**
 * Who's on duty, the Bridge home's crew strip. The duty board Home already holds, joined to the roster for a name (never the roster's `isDuty` flag, Foundation 03):
 * one member chip per LIVE shift read at `now`, grouped by the shift's declared capability when any shift carries one (the board's own field; a shift without one sits
 * under "Others"), who can go now first, then by name. The count is THE reading, never the rows. An org that runs no shifts gets no section; a board that could not be
 * read says so, never "nobody"; shift rows withheld from this viewer with a count above zero say the names are not theirs to see, and only then: a roster still being
 * read draws a skeleton, one that could not be read says so with Try again, and a count with no name to draw claims nothing more. No dot pulses here: the band's duty
 * dot is the page's one live pulse.
 */

const Note = ({ children }: { children: React.ReactNode }) => <p className="text-[13px] leading-[1.5] text-mute">{children}</p>;

export default function CrewStrip({ now }: { now: number }) {
    const fmt = useFormatDate();
    const { dutyMode, onDutyCount, shifts, allUsers, dutyUnknown, shiftsWithheld, rosterState, refreshRoster } = useMembers();
    const groups = useMemo(() => crewGroups(shifts, allUsers, now), [shifts, allUsers, now]);

    if (dutyMode === 'off') return null;

    let body: React.ReactNode;
    if (dutyUnknown) body = <Note>{"Couldn't read duty."}</Note>;
    else if (groups.length === 0 && onDutyCount === 0) body = <Note>Nobody is on duty.</Note>;
    else if (groups.length === 0 && shiftsWithheld) body = <Note>{`${onDutyCount} on duty. Names are not yours to see.`}</Note>;
    else if (groups.length === 0 && rosterState === 'pending') body = <SkeletonRows rows={2} label="Reading who is on duty" />;
    else if (groups.length === 0 && rosterState === 'missing') {
        body = <ReadFailed words={`${onDutyCount} on duty. Couldn't read their names.`} onRetry={() => refreshRoster()} data-testid="crew-names-failed" />;
    } else if (groups.length === 0) body = <Note>{`${onDutyCount} on duty.`}</Note>;
    else {
        body = (
            <div className="flex flex-wrap gap-x-8 gap-y-5">
                {groups.map((group) => (
                    <div key={group.key} role="group" aria-label={group.label ?? 'On duty'} data-crew-group={group.label ?? ''} className="flex min-w-0 flex-col gap-2.5">
                        {group.label && (
                            <span className="text-[12px] font-semibold leading-none text-ink-2">
                                {group.label}
                                <span className="text-mute">{` · ${group.units.length}`}</span>
                            </span>
                        )}
                        <ul className="flex list-none flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-5">
                            {group.units.map(({ shift, user, state }) => (
                                <li key={shift.id} data-testid="crew-member" className="min-w-0">
                                    <MemberChip
                                        person={toChipData(user)}
                                        userId={user.id}
                                        density="row"
                                        meta={state === 'tasked' ? 'Tasked' : `until ${fmt.time(shift.endsAt)}`}
                                        shift={null}
                                        now={now}
                                    />
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>
        );
    }

    return (
        <Panel as="section" aria-label="Who's on duty" data-testid="crew-strip" padding="none">
            <div className="flex flex-col gap-4 p-4 md:p-6">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="text-[19px] font-semibold leading-[1.3] tracking-[-0.01em] text-accent">Who&apos;s on duty</h2>
                {!dutyUnknown && (
                    <span data-testid="crew-count" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
                        {onDutyCount > 0 && <span aria-hidden="true" className="size-1.5 rounded-full bg-ok" />}
                        <span className="font-mono font-semibold tabular-nums text-ink">{onDutyCount}</span>
                        {' on shift'}
                    </span>
                )}
            </div>
            {body}
            </div>
        </Panel>
    );
}
