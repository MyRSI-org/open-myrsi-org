import { createContext, use } from 'react';
import type { User } from '../../../../types';

/**
 * Where a chip may go, and how it goes there, decided once by the shell (`components/layout/ChipLinksProvider.tsx`) and read
 * by every MemberChip, MemberPeek and SubjectChip under it. The chips import nothing of the app (no auth, no Government, no
 * navigation, no view gates): this module is the whole of what they know, so a page with no app around it (the apex landing's
 * demos) carries none of that code.
 *
 * No provider above a chip: it never links and never peeks, which draws exactly what `link="none"` draws. It is not a security
 * boundary: the address is gated again where it lands, and every read on the server.
 */
export interface ChipLinks {
    /** The viewer may open a member's record (`canOpenView('member-record')`). A chip links only to an id on the roster as well. */
    readonly memberRecord: boolean;
    /** Opens the member's record (the shell's `viewMemberProfile`). */
    readonly openMember: (user: User) => void;
    /**
     * A SubjectChip with an id on file links (`subjectChipLinks`: Intelligence's view gate, never a Client, and `intel:view`).
     * A `SubjectChipGateContext` set by its host takes precedence.
     */
    readonly subjectFile: boolean;
    /** Opens Intelligence on the subject's address. */
    readonly openSubject: (id: string) => void;
}

export const ChipLinksContext = createContext<ChipLinks | null>(null);

/** The shell's chip links, or null outside it (a chip then never links). */
export function useChipLinks(): ChipLinks | null {
    return use(ChipLinksContext);
}
