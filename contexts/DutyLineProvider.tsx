import React, { useMemo } from 'react';
import { useMembers } from './MembersContext';
import { MemberChipRosterContext, useMemberChipRoster, type MemberChipRoster } from '../components/shared/ui/surface/memberChipRoster';
import type { DutyMyWatch } from '../types';

/**
 * The duty line's two facts beyond the shift, for the member chip and the record header, from what the board already
 * carries for this viewer and nothing else (no read of its own, no count).
 *   - crewed: the callsign of the crew a live shift sits in, from the board's `elements` (withheld for a Client by the
 *     Client ROLE ID and for a viewer without toggle_duty or dispatch class, so nothing for them);
 *   - rostered: the viewer's OWN running watch, the board's `myWatch` as MembersContext lands it (the one copy; self
 *     only on the wire: another member's watch is not on any projection this viewer holds, so "rostered" is said of
 *     the viewer alone).
 * It re-provides the chip roster MembersProvider publishes, adding `crewOf` and `watchOf`.
 */

const isWatch = (w: unknown): w is DutyMyWatch =>
    !!w && typeof w === 'object' && typeof (w as DutyMyWatch).startsAt === 'string' && typeof (w as DutyMyWatch).endsAt === 'string';

export const DutyLineProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const parent = useMemberChipRoster();
    const { elements, elementsWithheld, myShift, myWatch: landed } = useMembers();
    // MembersContext lands it with every board (a board without it clears it: below Watches, or none held).
    const myWatch = isWatch(landed) ? landed : null;

    const callsignByShift = useMemo(() => {
        const map = new Map<string, string>();
        if (elementsWithheld) return map;
        for (const e of elements ?? []) {
            if (e.kind !== 'crew' || !e.callsign) continue;
            for (const m of e.members) map.set(m.shiftId, e.callsign);
        }
        return map;
    }, [elements, elementsWithheld]);

    const ownId = myShift?.userId ?? null;
    const value = useMemo<MemberChipRoster>(() => ({
        ...parent,
        crewOf: (shiftId: string) => callsignByShift.get(shiftId) ?? null,
        watchOf: (userId: number) => (myWatch !== null && ownId !== null && userId === ownId ? myWatch : null),
    }), [parent, callsignByShift, myWatch, ownId]);

    return <MemberChipRosterContext value={value}>{children}</MemberChipRosterContext>;
};

export default DutyLineProvider;
