// =============================================================================
// `@handle`, records involving that member. Resolved only from a roster the viewer reads: the member kind's own gate
// (user:view:roster, never a Client; run.ts holds it first) and its own rule for who is named (live, off the Client role:
// searchMemberNames' rule). A viewer without the roster, or a handle naming nobody on it, searches the handle as a word,
// exactly as if they had typed it without the `@`, so the answer says nothing a word would not. The rule a handle names a
// member by is lib/search/parseQuery.ts memberNamedBy, shared with the browser's chips.
// =============================================================================

import { placedClientRoleId, supabase } from '../common.js';
import type { MemberSearchRow } from '../users.js';
import { escapeRegexLiteral, quoteFilterValue } from '../../pgrest.js';
import { memberNamedBy, shownMemberName } from '../../search/parseQuery.js';
import { rowsOrThrow } from './text.js';

const MEMBER_COLS = 'id, name, display_name, rsi_handle, created_at';

/**
 * The live members off the system Client role (searchMemberNames' rule) a handle could name (memberNamedBy): those whose RSI
 * handle is exactly it, case and outer spaces aside, else those whose shown name (a display name over the Discord name) is.
 * Exact in SQL, so a roster with a thousand names CONTAINING the handle never cuts off the one that IS it (the word scan stops
 * at MEMBER_SEARCH_SCAN); two rows a rule, since a second makes the handle name nobody. A failure throws with its code alone.
 */
async function membersNamedExactly(organizationId: string, clientRoleId: number, handle: string): Promise<MemberSearchRow[]> {
    const exact = quoteFilterValue('^\\s*' + escapeRegexLiteral(handle.trim()) + '\\s*$');
    const blank = quoteFilterValue('^\\s*$');
    // One rule, its order and its cap in the chain (two rows: a second makes the handle name nobody).
    const named = (filter: string) => supabase.from('users').select(MEMBER_COLS)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .is('departed_at', null)
        .neq('role_id', clientRoleId)
        .or(filter)
        .order('id', { ascending: true })
        .limit(2);
    const byHandle = rowsOrThrow<MemberSearchRow>(
        await named(`rsi_handle.imatch.${exact}`), 'the members a handle names');
    if (byHandle.length > 0) return byHandle;
    const shown = [
        `display_name.imatch.${exact}`,
        `and(display_name.is.null,name.imatch.${exact})`,
        `and(display_name.imatch.${blank},name.imatch.${exact})`,
    ].join(',');
    return rowsOrThrow<MemberSearchRow>(await named(shown), 'the members a name names');
}

/**
 * The member a handle names on this org's roster, or null. The caller has already held the member kind's gate for this
 * viewer. A failure throws with its code alone (the read's filter holds the handle).
 */
export async function resolveHandle(organizationId: string, handle: string): Promise<number | null> {
    if (!organizationId) throw new Error('resolveHandle: organizationId is required');
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) throw new Error('resolveHandle: the Client role could not be placed');
    const rows = await membersNamedExactly(organizationId, clientRoleId, handle);
    // The name the member is shown under (a display name over the Discord name), as the browser's chips read it.
    return memberNamedBy(handle, rows.map((r) => ({ id: r.id, name: shownMemberName(r.name, r.display_name), handle: r.rsi_handle })));
}
