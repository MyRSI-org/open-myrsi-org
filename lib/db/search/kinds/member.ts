// The people a search names, gated as the roster (user:view:roster), the record's own rule for who is listed (live, off the
// Client role), ranked on the ladder across every name that matches before the cut, then read through the roster's select
// and the roster's strip for this viewer. Matches a name or the RSI handle, never a note, a Discord id or a conduct record.
// Opens the member's record (their own is `me`, addressable.ts).

import { placedClientRoleId } from '../../common.js';
import { MEMBER_SEARCH_COLUMNS, readLiveMemberIds, readRosterMembers, searchMemberNames, type MemberSearchRow } from '../../users.js';
import { stripSensitiveUserFieldsBulk, type RequesterContext } from '../../userFilters.js';
import { compareLadder, ladderRung, type LadderFields } from '../../../search/ladder.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { User } from '../../../../types.js';

const nameFields = (r: MemberSearchRow): LadderFields => {
    const names = [r.display_name, r.name, r.rsi_handle].filter((s): s is string => typeof s === 'string');
    return { exact: names, names, body: [] };
};

const userFields = (u: User): LadderFields => {
    const names = [u.name, u.discordName, u.rsiHandle].filter((s): s is string => typeof s === 'string' && s !== '');
    return { exact: names, names, body: [] };
};

/** A member as a row names them (the search hit and the recents' row alike), from the roster's stripped user. */
const memberRecordOf = (u: User): SearchRecord => ({
    kind: 'member',
    id: String(u.id),
    title: u.name,
    sub: [u.rank?.name, u.unit?.name].filter((s): s is string => typeof s === 'string' && s !== '').join(' · '),
    link: `?view=member-record&member=${u.id}`,
    mono: u.rsiHandle || undefined,
});

export const memberAdapter: SearchAdapter = {
    kind: 'member',
    mirrors: { permission: 'user:view:roster' },
    dated: false,
    involves: false,
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return MEMBER_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap }) {
        if (since !== null || before !== null || involves !== null) throw new Error('member: no date or member narrows a name');
        // The record refuses a Client subject; a Client role that cannot be placed fails the group, never lists one.
        const clientRoleId = await placedClientRoleId(organizationId);
        if (clientRoleId === null) throw new Error('member: the Client role could not be placed');
        const named = await searchMemberNames(organizationId, clientRoleId, words);
        const ranked = named
            .map((r) => ({ r, rung: ladderRung(words, nameFields(r)) }))
            .filter((x): x is { r: MemberSearchRow; rung: NonNullable<typeof x.rung> } => x.rung !== null)
            .sort((a, b) => compareLadder(
                { rung: a.rung, mine: false, at: a.r.created_at, id: String(a.r.id).padStart(12, '0') },
                { rung: b.rung, mine: false, at: b.r.created_at, id: String(b.r.id).padStart(12, '0') },
            ));
        const top = ranked.slice(0, cap);
        const users = await readRosterMembers(organizationId, top.map((x) => x.r.id));
        const shown = stripSensitiveUserFieldsBulk(users, viewer as unknown as RequesterContext, { clientRoleId });
        const byId = new Map(shown.map((u) => [u.id, u]));
        const rows: SearchHit[] = [];
        for (const { r } of top) {
            const u = byId.get(r.id);
            if (!u) continue;
            const hit = hitOf(words, userFields(u), { ...memberRecordOf(u), at: u.createdAt ?? null, mine: false });
            if (hit) rows.push(hit);
        }
        return { rows, more: ranked.length > cap, state: 'server' };
    },
    // The same rule for who is named (live, off the Client role), then the roster's select and its strip for this viewer.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            const clientRoleId = await placedClientRoleId(organizationId);
            if (clientRoleId === null) throw new Error('member: the Client role could not be placed');
            const live = await readLiveMemberIds(organizationId, clientRoleId, ids.map(Number));
            const users = await readRosterMembers(organizationId, live);
            return stripSensitiveUserFieldsBulk(users, viewer as unknown as RequesterContext, { clientRoleId }).map(memberRecordOf);
        },
    },
};
