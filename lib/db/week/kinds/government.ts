// The week's `government`: the edges of the windows and the terms inside the week, gated as the four lists are (subsets
// gov_elections, gov_bills, gov_motions, gov_office: gov:view, the Government switch, never a Client), four parts read one
// after another (one statement at a time); one that fails makes the kind partial with the others' rows, all failing is
// `failed`. Mine: every election's windows (every member may stand or vote), a bill's or motion's voting window only while the
// spine owes the viewer that vote (one strict read of their own open owed votes, lib/db/government/reads/lists.ts
// readWeekOwedVotes; past 100 or unread, those two parts are unread and the kind partial), the viewer's own term. The org:
// every window, every live seat's term in a live office, its holder named. Edges, not spans: each its own row on its own day.
// Never a tally, a ballot, whether anyone voted, a candidate, an electorate or a motion's restriction list; whether the viewer
// may vote is the owed tag's.

import {
    readWeekElections, readWeekBills, readWeekMotions, readWeekTerms, readWeekOwedVotes,
    type WeekGovEdgeRow, type WeekGovTermRow,
} from '../../government/reads/lists.js';
import { electionLink, billLink, motionLink, officeLink } from '../../../governmentLinks.js';
import { pgCodeOf } from '../../search/text.js';
import { log as baseLog } from '../../../log.js';
import type { WeekAdapter, WeekReadArgs } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

const log = baseLog.child({ module: 'db.week' });

/** The edges' and terms' words. */
export const GOVERNMENT_WEEK_WORDS = Object.freeze({
    candidacy_opens: 'Candidacy opens',
    candidacy_closes: 'Candidacy closes',
    voting_opens: 'Voting opens',
    voting_closes: 'Voting closes',
    yourTerm: (office: string) => `Your term as ${office} ends`,
    term: (office: string) => `Term ends: ${office}`,
});

/** The statuses a row says (the record called off); any other status is the record's page's to say. */
const SAID_STATUSES: ReadonlySet<string> = new Set(['Cancelled', 'Void']);
/** A bill that passed sits on the statute book (lib/governmentLinks.ts billLink). */
const STATUTE: ReadonlySet<string> = new Set(['Passed', 'Repealed', 'Amended']);

const linkOf = (r: WeekGovEdgeRow): string =>
    r.record === 'election' ? electionLink(r.id) : r.record === 'bill' ? billLink(r.id, STATUTE.has(r.status) ? 'statute' : 'bills') : motionLink(r.id);

/** A week row of one edge, field by field. Mine: every row is the viewer's. */
export function governmentEdgeRow(r: WeekGovEdgeRow, scope: WeekScope): WeekRow {
    const row: WeekRow = {
        kind: 'government',
        id: `${r.record}:${r.id}:${r.edge}`,
        title: GOVERNMENT_WEEK_WORDS[r.edge],
        sub: typeof r.title === 'string' ? r.title : '',
        at: r.at,
        endsAt: null,
        edge: r.edge,
        link: linkOf(r),
        mine: scope === 'mine',
    };
    if (SAID_STATUSES.has(r.status)) row.status = r.status;
    return row;
}

/** A week row of one term's end: the viewer's own in Mine; The org names the holder (as the office record does). */
export function governmentTermRow(t: WeekGovTermRow, scope: WeekScope, viewerId: number): WeekRow {
    const own = t.userId === viewerId;
    const row: WeekRow = {
        kind: 'government',
        id: `office:${t.officeId}:term_ends:${t.seatId}`,
        title: scope === 'mine' ? GOVERNMENT_WEEK_WORDS.yourTerm(t.officeName) : GOVERNMENT_WEEK_WORDS.term(t.officeName),
        sub: '',
        at: t.termEndsAt,
        endsAt: null,
        edge: 'term_ends',
        link: officeLink(t.officeId),
        mine: own,
    };
    if (scope !== 'mine') row.people = [t.userId];
    return row;
}

const NOT_UNIT: readonly WeekScope[] = ['mine', 'org'];

/** One part's read, alone: its rows, or null when it did not answer (logged by its code, never its words). */
async function part<T>(organizationId: string, key: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read();
    } catch (err) {
        log.warn('week: a part did not answer', { organizationId, kind: 'government', part: key, code: pgCodeOf(err) });
        return null;
    }
}

export const governmentWeekAdapter: WeekAdapter = {
    kind: 'government',
    // The four lists, each its own part on its own mirror (one switch, one permission: held together, read one at a time).
    parts: [
        { key: 'elections', mirrors: { subset: 'gov_elections' }, scopes: NOT_UNIT },
        { key: 'bills', mirrors: { subset: 'gov_bills' }, scopes: NOT_UNIT },
        { key: 'motions', mirrors: { subset: 'gov_motions' }, scopes: NOT_UNIT },
        { key: 'terms', mirrors: { subset: 'gov_office' }, scopes: NOT_UNIT },
    ],
    scopes: NOT_UNIT,
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, cap, nowMs }: WeekReadArgs) {
        const ask = { from: window.from, to: window.to, cap };
        const mine = scope === 'mine';
        const rows: WeekRow[] = [];
        let more = false;
        let asked = 0;
        let unread = 0;
        const take = <T extends { rows: unknown[]; more: boolean }>(got: T | null, row: (r: T['rows'][number]) => WeekRow) => {
            asked++;
            if (got === null) { unread++; return; }
            for (const r of got.rows) rows.push(row(r));
            if (got.more) more = true;
        };

        if (parts.includes('elections')) {
            take(await part(organizationId, 'elections', () => readWeekElections(organizationId, ask)), (r: WeekGovEdgeRow) => governmentEdgeRow(r, scope));
        }
        // Mine: a bill's or a motion's window only while the viewer is owed that vote; the owed read unread leaves both unread.
        const wantsVotes = parts.includes('bills') || parts.includes('motions');
        const owed = mine && wantsVotes ? await part(organizationId, 'owed', () => readWeekOwedVotes(organizationId, viewer.id)) : undefined;
        for (const key of ['bills', 'motions'] as const) {
            if (!parts.includes(key)) continue;
            if (mine && (owed === null || owed === undefined)) { asked++; unread++; continue; }
            const ids = mine && owed ? (key === 'bills' ? owed.bills : owed.motions) : null;
            const got = key === 'bills'
                ? await part(organizationId, key, () => readWeekBills(organizationId, viewer, { ...ask, ids }))
                : await part(organizationId, key, () => readWeekMotions(organizationId, { ...ask, ids }));
            take(got, (r: WeekGovEdgeRow) => governmentEdgeRow(r, scope));
        }
        if (parts.includes('terms')) {
            take(await part(organizationId, 'terms', () => readWeekTerms(organizationId, { ...ask, nowMs, userId: mine ? viewer.id : null })),
                (t: WeekGovTermRow) => governmentTermRow(t, scope, viewer.id));
        }
        // Every part unread is the kind's failure (never an empty week); some unread is partial beside the rest.
        if (asked > 0 && unread === asked) throw new Error('the government parts did not answer');
        return { rows, more, partial: unread > 0 };
    },
};
