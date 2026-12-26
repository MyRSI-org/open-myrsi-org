import type { GovMemberSeat, GovMemberSeats } from '../../../../lib/governmentReads';
import type { User } from '../../../../types';
import { useGovRead, type GovRead } from '../../government/shell/useGovRead';

/**
 * A member's live Government seats (`gov_member_seats`), read ONCE for the record's Overview and shared by the two parts that
 * draw them: Posts held (its seats, when the postings carry an open Government seat) and, on your own record, From your offices
 * (which office gives each permission, when an office gives you any). Each part keeps its own gate and draws the read only when
 * it wants it; the read is made when either does, and never twice.
 */
export function landMemberSeats(raw: unknown): GovMemberSeat[] | null {
    const seats = (raw as Partial<GovMemberSeats> | null)?.seats;
    return Array.isArray(seats) && seats.every((s) => s && typeof s === 'object' && typeof s.office?.id === 'number' && typeof s.office.name === 'string')
        ? seats
        : null;
}

/** A Government change that can move a seat: the structure (an office abolished) or an election (a seat taken or left). */
const seatsRelay = (d: { kind?: string }) => d.kind === 'structure' || d.kind === 'election';

/** The permissions an office gives the viewer on their OWN record (their session's set; none on anybody else's). */
export function ownOfficePermissions(currentUser: Pick<User, 'id' | 'officePermissions'> | null | undefined, memberId: number): readonly string[] | null {
    const perms = currentUser?.id === memberId ? currentUser.officePermissions : undefined;
    return Array.isArray(perms) ? perms : null;
}

/** The member's seats, read when `wanted` (null subset otherwise: nothing is read). */
export function useMemberSeats(memberId: number, wanted: boolean): GovRead<GovMemberSeat[]> {
    return useGovRead<GovMemberSeat[]>(wanted ? `gov_member_seats&id=${memberId}` : null, landMemberSeats, seatsRelay);
}
