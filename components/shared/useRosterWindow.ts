import { useMembers } from '../../contexts/MembersContext';
import { rosterUnread } from './rosterUnread';

/**
 * What a picker over the org's roster (MembersContext) knows of its window (MemberPick's `mayBeCut` and `unread`): whether it
 * may be cut (no meta, or a saturated one), and whether it has not landed at all for the `held` members passed.
 */
export function useRosterWindow(held: number): { mayBeCut: boolean; unread: boolean } {
    const { usersMeta, rosterState } = useMembers();
    return { mayBeCut: !usersMeta || usersMeta.saturated === true, unread: rosterUnread(rosterState, held) };
}
