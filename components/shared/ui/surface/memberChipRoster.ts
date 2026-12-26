import { createContext, use } from 'react';
import type { DutyMyWatch, DutyShiftWire, User } from '../../../../types';
import type { FormatPrefs } from '../../../../lib/time';

/**
 * What the member chip knows about the org's people.
 *
 * MembersProvider publishes this beside its own context, so the chip never reaches for a data
 * context of its own: it resolves an id, picks the duty pip and formats a time from what the
 * roster read already carries, and it never fetches anything by id (no enumeration oracle).
 *
 * It lives in its own module, apart from contexts/MembersContext.tsx, on purpose. The default
 * value is an EMPTY roster, so a chip rendered outside the provider draws the person it was
 * handed as plain text and links nowhere, rather than throwing.
 */
export interface MemberChipRoster {
    /** Directory members by id (lib/directory.ts: the Client ROLE ID and departed rows are out). A chip links only to an id here. */
    byId: ReadonlyMap<number, User>;
    /** The board's row for a member, or null (Off is the absence of a lease). */
    shiftFor: (userId: number) => DutyShiftWire | null;
    /**
     * The board is a reading this viewer may use: the org runs shifts, the board was read, and the
     * rows were not withheld. False means no chip draws a pip from the board.
     */
    shiftsVisible: boolean;
    /** The org's system Client role id; null while it is not known. */
    clientRoleId: number | null;
    /** The viewer's time preferences, for the duty line's "ends 21:40". */
    prefs: FormatPrefs;
    /**
     * The callsign of the crew a live shift sits in, from the board's elements as the server projected them for this
     * viewer (withheld, nothing). Absent outside the provider: no "Crewed".
     */
    crewOf?: (shiftId: string) => string | null;
    /** The viewer's OWN watch (the board's `myWatch`) for their own id, else null. Absent: no "Rostered". */
    watchOf?: (userId: number) => Pick<DutyMyWatch, 'startsAt' | 'endsAt'> | null;
}

const NOBODY: ReadonlyMap<number, User> = new Map();

export const EMPTY_MEMBER_CHIP_ROSTER: MemberChipRoster = Object.freeze({
    byId: NOBODY,
    shiftFor: () => null,
    shiftsVisible: false,
    clientRoleId: null,
    prefs: {},
});

export const MemberChipRosterContext = createContext<MemberChipRoster>(EMPTY_MEMBER_CHIP_ROSTER);

/** The roster the chip reads. Never throws: outside the provider it is empty. */
export function useMemberChipRoster(): MemberChipRoster {
    return use(MemberChipRosterContext);
}
