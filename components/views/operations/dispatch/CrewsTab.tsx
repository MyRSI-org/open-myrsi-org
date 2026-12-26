import React, { useMemo, useState } from 'react';
import { useMembers } from '../../../../contexts/MembersContext';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { DutyElementWire, DutyShiftWire, User } from '../../../../types';
import { isWireLive } from '../../../../lib/duty';
import { toChipData } from '../../../../lib/memberChip';
import { ActionButton, CrewCard, EmptyNote, LEASE_TICK_MS, MemberChip, MonoLabel, PageBody, Panel, ReadFailed, SectionHead } from '../../../shared/ui';
import { useNow } from '../../../shared/ui/surface/useNow';
import CrewBranch from '../../../shared/duty/CrewBranch';
import { crewHullWords, seatWords, useCrewActs } from '../../../shared/duty/crewActs';

/**
 * Dispatch's Crews tab, Elements mode and above, for a request:dispatch holder off the Client ROLE ID while the board does not
 * withhold the elements (lib/moduleNav.ts `dispatchCrewsOpen`, the console's element rule). Read from the board alone
 * (MembersContext `elements`, the two flags).
 *
 *   - the crews on duty, each in the kit's CrewCard (count, hull, net, Free or Tasked in words, where it is tasked) with who is
 *     in it (each member's chip, the seat and the lead in words, the lead first), and the officer's Stand down
 *     (`duty:stand_down_crew`, SessionContext `standDownCrewAsOfficer`; the lead's own `duty:stand_down` on the crew the viewer
 *     leads, as Personnel's Your crew), each behind the app's confirm;
 *   - the viewer's OWN crew acts (components/shared/duty: the header's CrewBranch and useCrewActs, one implementation): Form a
 *     crew, and Join beside each crew, while they are on a live shift and in no crew; Leave and their seat while crewed; the
 *     ship they fly, alone or crewed. They act on the
 *     caller's own shift, so off duty they are not drawn and the page says so in words.
 *
 * Elements the board could not read are said with Try again (the duty read), never "no crews". The callsign is free text that
 * may name a person: each crew carries the capture marking, as Your crew does.
 */
export interface CrewsTabProps {
    /** Where each element is tasked, by its id, from the console's window; absent: Tasked alone. */
    taskedOn: ReadonlyMap<string, string>;
}

export default function CrewsTab({ taskedOn }: CrewsTabProps) {
    const { allUsers, shifts, elements = [], elementsUnknown = false, myShift, myElement = null, refreshDuty } = useMembers();
    const { prefs } = useFormatDate();
    const { hasPermission, standDownCrew, standDownCrewAsOfficer } = useAuth();
    const { confirm, addToast } = useNotification();
    const crewActs = useCrewActs();
    // The kit's lease tick, so a lapsed shift leaves the own acts on the same clock as the header's control.
    const now = useNow(LEASE_TICK_MS);
    const [standingDown, setStandingDown] = useState<string | null>(null);

    const usersById = useMemo(() => new Map<number, User>(allUsers.map((u) => [u.id, u])), [allUsers]);
    const shiftById = useMemo(() => new Map<string, DutyShiftWire>(shifts.map((s) => [s.id, s])), [shifts]);
    const crews = useMemo(() => elements.filter((e) => e.kind === 'crew' && e.callsign), [elements]);

    // The own acts are on the caller's own live shift (the board's, at this tab's clock): none off duty or without the verb.
    const canHoldShift = hasPermission('user:toggle_duty');
    const isOfficer = hasPermission('request:dispatch');
    const ownShift = myShift && isWireLive(myShift, now) ? myShift : null;
    const myCrew = ownShift && myElement && myElement.kind === 'crew' ? myElement : null;
    const mayJoin = canHoldShift && ownShift !== null && myCrew === null;

    /** The viewer leads this crew from their own live shift: the lead's own stand-down is theirs (Personnel's Your crew). */
    const leads = (crew: DutyElementWire): boolean =>
        canHoldShift && ownShift !== null && crew.members.some((m) => m.shiftId === ownShift.id && m.isLead);

    const standDown = async (crew: DutyElementWire) => {
        if (standingDown !== null) return;
        const asLead = leads(crew);
        const ok = await confirm({
            title: `Stand down ${crew.callsign ?? 'the crew'}?`,
            message: asLead ? 'Everyone in it stays on duty.' : 'Everyone in it stays on duty and is told.',
            confirmText: 'Stand down',
            variant: 'danger',
        });
        if (!ok) return;
        setStandingDown(crew.id);
        try {
            await (await (asLead ? standDownCrew(crew.id) : standDownCrewAsOfficer(crew.id)))?.board;
        } catch (e: unknown) {
            addToast('The crew did not stand down', null, '', { variant: 'error', description: e instanceof Error ? e.message : 'Try again.' });
        } finally {
            setStandingDown(null);
        }
    };

    if (elementsUnknown) {
        return (
            <PageBody className="pt-4 pb-6 md:pt-5" data-testid="dispatch-crews">
                <ReadFailed density="band" words="Crews couldn't be read." onRetry={refreshDuty} data-testid="dispatch-crews-unknown" />
            </PageBody>
        );
    }

    return (
        <PageBody className="flex flex-col gap-5 pt-4 pb-6 md:pt-5" data-testid="dispatch-crews">
            {canHoldShift && (
                <section aria-label="Your crew" className="max-w-md" data-testid="dispatch-own-crew">
                    {ownShift ? (
                        <CrewBranch
                            elements={elements}
                            mine={myElement}
                            myShiftId={ownShift.id}
                            prefs={prefs}
                            unknown={false}
                            busy={crewActs.busy}
                            onForm={crewActs.form}
                            onJoin={crewActs.join}
                            onLeave={crewActs.leave}
                            listCrews={false}
                        />
                    ) : (
                        <p className="text-[12.5px] text-mute" data-testid="dispatch-crews-off-duty">Go on duty to form or join a crew.</p>
                    )}
                </section>
            )}
            <section aria-labelledby="dispatch-crews-head" className="flex flex-col gap-3">
                <SectionHead as="h2" id="dispatch-crews-head" title="Crews on duty" count={crews.length} />
                {crews.length === 0 ? (
                    <EmptyNote icon="fa-people-group" words="No crews on duty" />
                ) : (
                    <ul className="grid gap-3 xl:grid-cols-2">
                        {crews.map((crew) => {
                            const members = [...crew.members].sort((a, b) => Number(b.isLead) - Number(a.isLead));
                            const busy = standingDown === crew.id;
                            return (
                                <li key={crew.id}>
                                    <Panel as="article" padding="sm" aria-label={crew.callsign ?? undefined} data-testid="dispatch-crew" data-element-id={crew.id} data-capture="classified">
                                        <CrewCard
                                            kind="crew"
                                            name={crew.callsign}
                                            crewCount={crew.members.length}
                                            hull={crewHullWords(crew.hull)}
                                            net={crew.net?.name ?? null}
                                            state={crew.state}
                                            taskedOn={taskedOn.get(crew.id) ?? null}
                                        />
                                        <ul className="mt-3 flex flex-col gap-1.5" aria-label={`Who is in ${crew.callsign ?? 'the crew'}`} data-testid="dispatch-crew-members">
                                            {members.map((m) => {
                                                const shift = shiftById.get(m.shiftId) ?? null;
                                                const user = shift ? usersById.get(shift.userId) : undefined;
                                                return (
                                                    <li key={m.shiftId} className="flex min-h-10 items-center gap-2.5 px-1">
                                                        <div className="min-w-0 flex-1">
                                                            {shift
                                                                ? <MemberChip userId={shift.userId} person={user ? toChipData(user) : undefined} density="inline" shift={shift} now={now} />
                                                                : <span className="text-[12.5px] text-mute">A member</span>}
                                                        </div>
                                                        <MonoLabel size="xs" tone={m.isLead ? 'accent' : 'dim'} weight="semibold" className="shrink-0 tracking-[0.08em]">{seatWords(m.seat, m.isLead)}</MonoLabel>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                        {(mayJoin || isOfficer) && (
                                            <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-line-2 pt-3">
                                                {mayJoin && (
                                                    <ActionButton variant="ghost" size="sm" aria-label={`Join ${crew.callsign}`} disabled={crewActs.busy} onClick={() => { if (!crewActs.busy) crewActs.join(crew.id); }}>
                                                        Join
                                                    </ActionButton>
                                                )}
                                                {isOfficer && (
                                                    <ActionButton
                                                        variant="danger"
                                                        size="sm"
                                                        aria-label={`Stand down ${crew.callsign}`}
                                                        loading={busy}
                                                        disabled={standingDown !== null}
                                                        data-stand-down={leads(crew) ? 'lead' : 'officer'}
                                                        onClick={() => { void standDown(crew); }}
                                                    >
                                                        Stand down
                                                    </ActionButton>
                                                )}
                                            </div>
                                        )}
                                    </Panel>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>
        </PageBody>
    );
}
