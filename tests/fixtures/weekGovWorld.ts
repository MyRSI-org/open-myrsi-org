// One fixture world, every row inside the week (Monday 23 November 2026) unless named otherwise, each placed where a viewer
// may not read it; another org's, a window spanning the week with no edge inside it, another member's Draft bill, a bill
// vote the viewer is not owed (resolved, another member's, another org's, not a vote row), a lapsed, ended or abolished
// seat, a seat ending after the week, a reversed era, an era begun before the week. Seeded into the in-memory PostgREST with
// its logic trees on, so the legs' SQL runs as written. weekMatrix, weekNoOracle, weekNeverLogs, weekAddressParity,
// weekWindow, weekUnitScope and weekPace read it.

import { makeFakePostgrest, type FakePostgrest } from '../helpers/fakePostgrest';
import { ORG, VIEWERS } from './weekWorld';
import { PEOPLE, OTHER, at } from './weekOpsWorld';

/** Words, figures and ids no answer may hold: a tally, a summary, a flag reason, a count outcome, a restriction list. */
export const GOV_SECRETS = ['SUMMARY-SECRET', 'FLAG-SECRET', 'OUTCOME-SECRET', '4242', '987654'];

/** The plan's viewers as Government sees them: gov:view added to each but the recruiter (outside the lists' gate). */
const withGov = <V extends { permissions: string[] }>(v: V): V => ({ ...v, permissions: [...v.permissions, 'gov:view'] });
export const GOV_VIEWERS = {
    member: withGov(VIEWERS.member),
    dispatcher: withGov(VIEWERS.dispatcher),
    admin: VIEWERS.admin,
    recruiter: VIEWERS.recruiter,
    noRoster: withGov(VIEWERS.noRoster),
    sponsorPlain: withGov(VIEWERS.sponsorPlain),
    sponsorProbation: withGov(VIEWERS.sponsorProbation),
};
export type GovViewerKey = keyof typeof GOV_VIEWERS;

export const E = { open: 101, cancelled: 102, other: 103, spans: 104 } as const;
export const B = { owed: 201, notOwed: 202, draftOther: 203, draftMine: 204, passed: 205, other: 206 } as const;
export const M = { owed: 301, restricted: 302, other: 303 } as const;
export const SEAT = { mine: 401, admin: 402, lapsed: 403, ended: 404, abolished: 405, after: 406, open: 407, other: 408 } as const;
export const ERA = { begun: 4, reversed: 5, before: 3, other: 9 } as const;

export interface GovWorldOpts {
    base?: boolean;
    /** Record ids (elections, bills, motions, seats, eras: their own numbers) left out. */
    leaveOut?: ReadonlySet<number>;
    elections?: Array<Record<string, unknown>>;
    bills?: Array<Record<string, unknown>>;
    motions?: Array<Record<string, unknown>>;
    seats?: Array<Record<string, unknown>>;
    eras?: Array<Record<string, unknown>>;
    notifications?: Array<Record<string, unknown>>;
    /** Leave out the base notices (the member's two owed votes and the noise around them). */
    noNotices?: true;
}

export const election = (id: number, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, title: `Election ${id}`, status: 'Candidacy', election_type: 'position', position_id: 5, is_by_election: false,
    parent_election_id: null, candidacy_start: null, candidacy_end: null, voting_start: null, voting_end: null,
    count_outcome: 'OUTCOME-SECRET', flag_reason: 'FLAG-SECRET', created_at: '2026-11-01T00:00:00.000Z', total_votes_cast: 4242, ...extra,
});
export const bill = (id: number, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, title: `Bill ${id}`, summary: 'SUMMARY-SECRET', status: 'Voting', author_id: 30, sponsor_position_id: null,
    is_constitutional_amendment: false, voting_start: null, voting_end: null, votes_for: 4242, votes_against: 4242, votes_abstain: 4242,
    created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', ...extra,
});
export const motion = (id: number, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, title: `Motion ${id}`, status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null, created_by_id: 30,
    voting_start: null, closes_at: null, concluded_at: null, flagged_at: null, votes_for: 4242, votes_against: 4242, votes_abstain: 4242,
    created_at: '2026-11-01T00:00:00.000Z', ...extra,
});
const OFFICES: Record<number, { id: number; name: string; organization_id: string; archived_at: string | null }> = {
    5: { id: 5, name: 'Quartermaster', organization_id: ORG, archived_at: null },
    6: { id: 6, name: 'Speaker', organization_id: ORG, archived_at: null },
    7: { id: 7, name: 'Herald', organization_id: ORG, archived_at: '2026-11-10T00:00:00.000Z' },
    8: { id: 8, name: 'Their office', organization_id: OTHER, archived_at: null },
};
export const seat = (id: number, user: number, office: number, termEnds: string | null, extra: Record<string, unknown> = {}) => ({
    id, organization_id: OFFICES[office]?.organization_id ?? ORG, position_id: office, user_id: user, appointed_by_id: 30, election_id: null,
    started_at: '2026-10-01T00:00:00.000Z', term_ends_at: termEnds, ended_at: null, end_reason: null,
    office: OFFICES[office] ? { ...OFFICES[office] } : null, ...extra,
});
export const era = (id: number, started: string, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, number: id, name: `Era name ${id}`, started_at: started, reversed_at: null, ...extra,
});
export const owedVote = (user: number, kind: 'bill' | 'motion', id: number, extra: Record<string, unknown> = {}) => ({
    id: user * 1000 + id, organization_id: ORG, user_id: user, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:00:00.000Z',
    source: 'government', source_id: `${kind}:${id}`, type: kind === 'bill' ? 'bill_vote_open' : 'motion_vote_open',
    link: kind === 'bill' ? `?view=government&page=bills&bill=${id}` : `?view=government&page=motions&motion=${id}`, ...extra,
});

/** NOW is Wednesday 25 November, noon. */
export const ELECTIONS = [
    election(E.open, { title: 'Quartermaster election', candidacy_start: '2026-11-16T00:00:00.000Z', candidacy_end: at(24, 12), voting_start: at(26, 12), voting_end: '2026-12-03T12:00:00.000Z' }),
    election(E.cancelled, { status: 'Cancelled', voting_start: at(27, 18), voting_end: '2026-12-04T18:00:00.000Z' }),
    election(E.other, { organization_id: OTHER, voting_start: at(25, 9) }),
    // A window spanning the week with no edge inside it: edges, not spans.
    election(E.spans, { status: 'Voting', candidacy_start: '2026-11-01T00:00:00.000Z', candidacy_end: '2026-11-10T00:00:00.000Z', voting_start: '2026-11-15T00:00:00.000Z', voting_end: '2026-12-15T00:00:00.000Z' }),
];
export const BILLS = [
    bill(B.owed, { title: 'Tax bill', voting_start: at(24, 9), voting_end: at(28, 9) }),
    bill(B.notOwed, { voting_start: at(25, 9), voting_end: '2026-12-02T09:00:00.000Z' }),
    bill(B.draftOther, { status: 'Draft', author_id: 20, voting_start: at(25, 14) }),
    bill(B.draftMine, { status: 'Draft', author_id: 10, voting_start: at(25, 15) }),
    bill(B.passed, { status: 'Passed', voting_start: '2026-11-16T10:00:00.000Z', voting_end: at(23, 10) }),
    bill(B.other, { organization_id: OTHER, voting_start: at(25, 9) }),
];
export const MOTIONS = [
    motion(M.owed, { title: 'Motion to adjourn', voting_start: at(25, 8), closes_at: at(27, 8) }),
    motion(M.restricted, { restricted_to_position_ids: [987654], voting_start: at(26, 8), closes_at: '2026-12-03T08:00:00.000Z' }),
    motion(M.other, { organization_id: OTHER, voting_start: at(25, 8) }),
];
export const SEATS = [
    seat(SEAT.mine, 10, 5, at(27, 12)),
    seat(SEAT.admin, 12, 6, at(29, 12)),
    seat(SEAT.lapsed, 11, 6, at(24, 12)),
    seat(SEAT.ended, 15, 5, at(28, 12), { ended_at: '2026-11-20T00:00:00.000Z', end_reason: 'resigned' }),
    seat(SEAT.abolished, 16, 7, at(28, 12)),
    seat(SEAT.after, 10, 5, '2026-12-02T12:00:00.000Z'),
    seat(SEAT.open, 14, 6, null),
    seat(SEAT.other, 10, 8, at(27, 12)),
];
export const ERAS = [
    era(ERA.begun, at(24, 10), { name: 'Pyro' }),
    era(ERA.reversed, at(26, 10), { reversed_at: at(26, 11) }),
    era(ERA.before, '2026-11-01T10:00:00.000Z'),
    era(ERA.other, at(24, 10), { organization_id: OTHER }),
];
/** The member (10) is owed the bill's and the motion's vote; nothing else here is an open vote of theirs in this org. */
export const NOTIFICATIONS = [
    owedVote(10, 'bill', B.owed),
    owedVote(10, 'motion', M.owed),
    owedVote(10, 'bill', B.notOwed, { id: 90001, resolved_at: '2026-11-21T00:00:00.000Z' }),
    owedVote(13, 'bill', B.notOwed),
    owedVote(10, 'bill', B.notOwed, { id: 90002, organization_id: OTHER }),
    owedVote(10, 'bill', B.notOwed, { id: 90003, type: 'bill_flagged' }),
    owedVote(10, 'bill', B.notOwed, { id: 90004, kind: 'fyi' }),
];

export function seedGovWorld(fake: FakePostgrest, opts: GovWorldOpts = {}): void {
    fake.logic = true;
    const leaveOut = opts.leaveOut ?? new Set<number>();
    const base = opts.base !== false;
    const keep = <R extends { id: unknown }>(rows: R[]) => rows.filter((r) => !leaveOut.has(r.id as number));
    fake.tables.users = PEOPLE.map((p) => ({ ...p }));
    fake.tables.units = [
        { id: 1, organization_id: ORG, name: 'Command', parent_unit_id: null },
        { id: 2, organization_id: ORG, name: 'Vanguard', parent_unit_id: 1 },
        { id: 3, organization_id: ORG, name: 'Recon', parent_unit_id: 2 },
    ];
    fake.tables.government_elections = keep([...(base ? ELECTIONS : []), ...(opts.elections ?? [])] as Array<{ id: unknown }>);
    fake.tables.government_legislation = keep([...(base ? BILLS : []), ...(opts.bills ?? [])] as Array<{ id: unknown }>);
    fake.tables.government_motions = keep([...(base ? MOTIONS : []), ...(opts.motions ?? [])] as Array<{ id: unknown }>);
    fake.tables.government_position_holders = keep([...(base ? SEATS : []), ...(opts.seats ?? [])] as Array<{ id: unknown }>);
    fake.tables.org_eras = keep([...(base ? ERAS : []), ...(opts.eras ?? [])] as Array<{ id: unknown }>);
    fake.tables.notifications = [...(base && opts.noNotices !== true ? NOTIFICATIONS : []), ...(opts.notifications ?? [])];
    fake.tables.member_profiles = [];
}

export function govWorld(opts: GovWorldOpts = {}): FakePostgrest {
    const fake = makeFakePostgrest();
    seedGovWorld(fake, opts);
    return fake;
}

const ELECTION_ROWS = [`election:${E.open}:candidacy_closes`, `election:${E.open}:voting_opens`, `election:${E.cancelled}:voting_opens`];
const OWED_ROWS = [`bill:${B.owed}:voting_opens`, `bill:${B.owed}:voting_closes`, `motion:${M.owed}:voting_opens`, `motion:${M.owed}:voting_closes`];
const ORG_WINDOWS = [...ELECTION_ROWS, ...OWED_ROWS, `bill:${B.notOwed}:voting_opens`, `bill:${B.passed}:voting_closes`, `motion:${M.restricted}:voting_opens`];
const TERMS = [`office:5:term_ends:${SEAT.mine}`, `office:6:term_ends:${SEAT.admin}`];
const sorted = (ids: string[]) => [...ids].sort();

/** The ids each viewer reads in each scope, sorted; a kind missing from a scope's entry is absent there. */
export const GOV_EXPECTED: Record<GovViewerKey, Record<'mine' | 'unit' | 'org', { government?: string[]; era?: string[] } | 'refused'>> = {
    member: {
        mine: { government: sorted([...ELECTION_ROWS, ...OWED_ROWS, TERMS[0]]), era: [String(ERA.begun)] },
        unit: {},
        org: { government: sorted([...ORG_WINDOWS, `bill:${B.draftMine}:voting_opens`, ...TERMS]), era: [String(ERA.begun)] },
    },
    dispatcher: { mine: { government: sorted(ELECTION_ROWS), era: [String(ERA.begun)] }, unit: {}, org: { government: sorted([...ORG_WINDOWS, ...TERMS]), era: [String(ERA.begun)] } },
    admin: { mine: { government: sorted([...ELECTION_ROWS, TERMS[1]]), era: [String(ERA.begun)] }, unit: {}, org: { government: sorted([...ORG_WINDOWS, ...TERMS]), era: [String(ERA.begun)] } },
    recruiter: { mine: { era: [String(ERA.begun)] }, unit: {}, org: { era: [String(ERA.begun)] } },
    noRoster: { mine: { government: sorted(ELECTION_ROWS), era: [String(ERA.begun)] }, unit: 'refused', org: { government: sorted([...ORG_WINDOWS, ...TERMS]), era: [String(ERA.begun)] } },
    sponsorPlain: { mine: { government: sorted(ELECTION_ROWS), era: [String(ERA.begun)] }, unit: {}, org: { government: sorted([...ORG_WINDOWS, ...TERMS]), era: [String(ERA.begun)] } },
    sponsorProbation: { mine: { government: sorted(ELECTION_ROWS), era: [String(ERA.begun)] }, unit: {}, org: { government: sorted([...ORG_WINDOWS, ...TERMS]), era: [String(ERA.begun)] } },
};
