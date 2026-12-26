import type { RosterState } from '../../contexts/MembersContext';

/**
 * Nobody is held and no roster has landed (it is being read, or it came back without one): a list over it that found nobody says
 * so (`MemberPickEmpty`), and a tally over it is not drawn. A roster held over a failed refresh still answers.
 */
export const rosterUnread = (rosterState: RosterState | undefined, held: number): boolean =>
    held === 0 && (rosterState === 'pending' || rosterState === 'missing');
