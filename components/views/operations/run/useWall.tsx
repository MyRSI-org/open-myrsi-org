import React, { useCallback, useMemo, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { useMembers } from '../../../../contexts/MembersContext';
import type { OpAbilities } from '../shell/shellModel';
import type { SeatBoardProps } from '../seats/SeatBoard';
import NominateControl from './NominateControl';
import { mayNominateOn, readinessRows, readinessSummary, type ReadinessRow } from './runModel';

/** What the run staff's Desk and Command bar both read (direction B): readiness, who a nudge reaches, and this visit's nominations. */
export interface WallFacts {
    rows: ReadinessRow[];
    summary: ReturnType<typeof readinessSummary>;
    /** Who a nudge can reach: everyone not ready, never the viewer (nudging yourself pushes "Command is waiting on you" to you). */
    targets: ReadinessRow[];
    /** The host's staff and deputies nominate while it runs; never a Client, by the role id. */
    canNominate: boolean;
    clientIds: ReadonlySet<number>;
    /** Who the viewer nominated this visit (they have no read of it): the readiness rows and the seat board share it. */
    nominated: ReadonlySet<number>;
    markNominated: (memberId: number) => void;
    /** The seat board's holder action for the run staff (Nominate beside seating), or none. */
    holderAction: SeatBoardProps['holderAction'];
}

/** The wall's facts for one operation. The caller keys its frame by the operation, so a nomination never carries to another. */
export function useWall(operation: HydratedOperation, abilities: OpAbilities, nowMs: number): WallFacts {
    const { dutyMode, shiftFor, clientRoleId } = useMembers();
    const [nominated, setNominated] = useState<ReadonlySet<number>>(() => new Set<number>());
    const markNominated = useCallback((id: number) => setNominated((was) => new Set(was).add(id)), []);
    // A role that cannot be placed offers no press at all (the server refuses a Client too).
    const canNominate = abilities.live && abilities.host && abilities.runStaff && typeof clientRoleId === 'number';
    const clientIds = useMemo(() => new Set(operation.participants.filter((p) => p.user?.roleId === clientRoleId).map((p) => p.userId)), [operation.participants, clientRoleId]);
    // A lapsed shift is the duty board's to say (nothing about duty with duty off).
    const shiftOf = dutyMode === 'off' ? null : shiftFor;
    const rows = useMemo(() => readinessRows(operation, { shiftOf, nowMs }), [operation, shiftOf, nowMs]);
    const summary = readinessSummary(rows);
    const targets = rows.filter((r) => r.nudgeable && r.userId !== abilities.meId);
    const holderAction: SeatBoardProps['holderAction'] = canNominate
        ? (h) => mayNominateOn(h.userId, abilities.meId) && !clientIds.has(h.userId) && (
            <NominateControl operationId={operation.id} memberId={h.userId} name={h.name} nominated={nominated.has(h.userId)} onNominated={markNominated} look="line" />
        )
        : undefined;
    return { rows, summary, targets, canNominate, clientIds, nominated, markNominated, holderAction };
}
