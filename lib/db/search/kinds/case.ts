//   - `board`: People Ops' case search (people_ops_search: hr:recruiter, the People Ops switch, never a Client), every match in
//     the viewer's scope read and decided by caseAccess one statement at a time, kept at full access only
//     (lib/db/peopleOpsReads/search.ts searchCases): a case they read as its row, withheld or not at all is never a result
//     and never counted. Matched on the subject's name and handle and the opening's title. Opens the case's file.
//   - `self`, the "else": a member who holds no case search finds only their own requests (people_my_requests, the self
//     rule: what they filed, open or decided this year), matched on what they asked. Opens their record's Requests tab.
// A case about the viewer is never theirs to find through the board, and nobody finds anyone's case by a note, a log entry
// or an interview.

import { CASE_SEARCH_COLUMNS, searchCases, searchOwnRequests, type CaseFound } from '../../peopleOpsReads/search.js';
import type { MyRequestRow } from '../../peopleOpsReads/myRequests.js';
import { hitOf } from '../text.js';
import type { SearchPart, SearchPartsAdapter, SearchReadArgs } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { User } from '../../../../types.js';

/** People Ops' words for a case's kind (components/views/peopleOps/peopleOpsWords.ts CASE_KIND_WORDS). */
const CASE_KIND: Readonly<Record<string, string>> = Object.freeze({
    application: 'Application', transfer: 'Transfer', vetting: 'Vetting', conduct: 'Conduct', ban_appeal: 'Ban appeal',
});
/** A member's words for what they asked (components/views/personnel/record/requestsModel.ts REQUEST_KIND_WORDS). */
const REQUEST_KIND: Readonly<Record<string, string>> = Object.freeze({
    application: 'Application', transfer: 'Transfer', vetting: 'Clearance', ban_appeal: 'Ban appeal',
});
const DAY_MS = 86_400_000;

const actorOf = (viewer: User) => ({ userId: viewer.id, permissions: viewer.permissions ?? [] });

const noNarrowing = ({ since, before, involves }: SearchReadArgs): void => {
    if (since !== null || before !== null || involves !== null) throw new Error('case: `since:`, `before:` and `@` arrive with T3');
};

/** A case as the board part draws it and the recents re-check names it. */
function caseRecordOf({ row, opening }: CaseFound): SearchRecord {
    const open = row.outcome === null || row.outcome === 'referred_command';
    return {
        kind: 'case',
        id: row.id,
        title: row.subject.name !== '' ? row.subject.name : (row.subject.handle ?? CASE_KIND[row.kind] ?? 'Case'),
        sub: [CASE_KIND[row.kind] ?? 'Case', open ? 'Open' : 'Decided', opening].filter((s): s is string => !!s).join(' · '),
        link: `?view=people-ops&case=${row.id}`,
        status: open ? 'Open' : 'Closed',
        ...(row.subject.handle ? { mono: row.subject.handle } : {}),
    };
}

/** One of the viewer's own requests as the self part draws it: what they asked, never a staff word. */
function requestRecordOf(r: MyRequestRow): SearchRecord {
    const open = r.decidedAt === null;
    return {
        kind: 'case',
        id: r.id,
        title: r.title ?? REQUEST_KIND[r.kind] ?? 'Request',
        sub: [REQUEST_KIND[r.kind] ?? 'Request', open ? 'Open' : 'Decided'].join(' · '),
        link: '?view=me&tab=requests',
        status: open ? 'Open' : 'Closed',
    };
}

const boardPart: SearchPart = {
    key: 'board',
    mirrors: { subset: 'people_ops_search' },
    // Every read one statement at a time: the scope, the openings a word names, the matches, caseAccess, the names.
    statements: 1,
    async read(args) {
        noNarrowing(args);
        const found = await searchCases(args.organizationId, actorOf(args.viewer), { words: args.words }, args.nowMs);
        const rows: SearchHit[] = [];
        for (const f of found.rows) {
            const r = caseRecordOf(f);
            const hit = hitOf(args.words, { exact: f.row.subject.handle ? [f.row.subject.handle] : [], names: [f.row.subject.name, ...(f.row.subject.handle ? [f.row.subject.handle] : [])], body: f.opening ? [f.opening] : [] },
                { ...r, at: f.row.createdAt, mine: false });
            if (hit) rows.push(hit);
        }
        // Every match was read to the ceiling: the cut and `truncated` are run.ts's; a scope past it is the newest only.
        return { rows, more: false, state: found.cut ? 'recent' : 'server' };
    },
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids, nowMs }) {
            return (await searchCases(organizationId, actorOf(viewer), { ids }, nowMs)).rows.map(caseRecordOf);
        },
    },
};

const selfPart: SearchPart = {
    key: 'self',
    mirrors: { subset: 'people_my_requests' },
    otherwise: true,
    statements: 1,
    async read(args) {
        noNarrowing(args);
        const found = await searchOwnRequests(args.organizationId, args.viewer.id, { words: args.words }, args.nowMs);
        const rows: SearchHit[] = [];
        for (const r of found.rows) {
            const changed = Date.parse(r.decidedAt ?? r.createdAt);
            const mine = Number.isFinite(changed) && args.nowMs - changed <= 30 * DAY_MS;
            const hit = hitOf(args.words, { exact: [], names: r.title ? [r.title] : [], body: [] }, { ...requestRecordOf(r), at: r.createdAt, mine });
            if (hit) rows.push(hit);
        }
        // A list of theirs cut at its own cap: the words reached its newest rows only.
        return { rows, more: false, state: found.saturated ? 'recent' : 'server' };
    },
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids, nowMs }) {
            return (await searchOwnRequests(organizationId, viewer.id, { ids }, nowMs)).rows.map(requestRecordOf);
        },
    },
};

export const caseAdapter: SearchPartsAdapter = {
    kind: 'case',
    parts: [boardPart, selfPart],
    dated: true,
    involves: false,
    // The board's columns, and what a member asked (a transfer's units, the clearance level). A getter: read when asked, never at load.
    get matches() { return [...CASE_SEARCH_COLUMNS, 'units.name', 'security_clearances.level', 'security_clearances.name']; },
};
