// The Government lists (elections, bills, the statute book, motions), each keyset-paged newest first by id and
// filtered IN SQL, so each carries a ListMeta from listMetaOf on the same query as its rows. A Draft bill is its
// author's alone (the filter is SQL, before the cap). A secret motion's tally is withheld until its vote concluded
// (secretTallyWithheld), on every row.
import { supabase } from '../../common.js';
import { listMetaOf } from '../../../listMeta.js';
import { containsForOr } from '../../../pgrest.js';
import { isBillStalled } from '../../../governmentReadTime.js';
import {
    secretTallyWithheld,
    BILL_LIST_STATUSES, ELECTION_LIST_STATUSES, MOTION_LIST_STATUSES, STATUTE_LIST_STATUSES,
    type GovBillRow, type GovElectionRow, type GovMotionRow, type GovPage, type GovPerson, type GovStatusCounts, type GovStatuteRow, type GovTally,
} from '../../../governmentReads.js';
import { readOfficeRefs, readPeople, rowsOf, statusCountsOf, toGovPerson, toOfficeRef, type GovViewer } from './common.js';
import { readWithRepealReason } from '../repealReason.js';
import { matchWords, rowsOrThrow } from '../../search/text.js';
import { GOV_SOURCE, BILL_VOTE_TYPE, MOTION_VOTE_TYPE } from '../notices.js';

/** A hard ceiling on one page (the kit's sizes are 25, 50 and 100). */
export const GOV_LIST_PAGE_MAX = 100;

/** Statuses whose poll has opened: the viewer's own "have I voted" is answered for these. */
const POLL_OPENED: ReadonlySet<string> = new Set(['Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Runoff']);

export interface IdPageQuery {
    limit: number;
    /** Every row with a smaller id. */
    before: number | null;
    statuses: readonly string[] | null;
}

const clampLimit = (n: number): number => Math.min(Math.max(Math.trunc(n) || 1, 1), GOV_LIST_PAGE_MAX);

/** The page's keyset (every row with a smaller id; checked), its statuses, and how many rows to take (N+1, so `next` is known). */
function pageArgs(q: IdPageQuery): { before: number | null; statuses: string[] | null; take: number } {
    if (q.before !== null && (!Number.isSafeInteger(q.before) || q.before <= 0)) throw new Error('government list: invalid cursor');
    return { before: q.before, statuses: q.statuses && q.statuses.length > 0 ? [...q.statuses] : null, take: clampLimit(q.limit) + 1 };
}

/** The page (the first `limit` of the N+1 read), its meta on the same rows (the oldest row's created_at), and the cursor. */
function pageOf<R extends { id: number; created_at: string }, T>(rows: readonly R[], q: IdPageQuery, map: (r: R) => T): GovPage<T, number> {
    const limit = clampLimit(q.limit);
    const cut = rows.slice(0, limit);
    const last = cut[cut.length - 1];
    return { rows: cut.map(map), meta: listMetaOf(cut, limit, (r) => r.created_at), next: rows.length > limit && last ? last.id : null };
}

/** The statuses a page reads: those asked (each one of the page's own), or every one of the page's. */
function pageStatuses(asked: readonly string[] | null, page: readonly string[]): readonly string[] {
    if (!asked || asked.length === 0) return page;
    const kept = asked.filter((s) => page.includes(s));
    if (kept.length !== asked.length) throw new Error('government list: a status outside this page');
    return kept;
}

/** What a list's count filter needs of a head-count query. */
interface Filterable<Q> {
    eq(column: string, value: unknown): Q;
    or(filters: string): Q;
}

/** A head count's query on `table`: `{ count: 'exact', head: true }`, never a row read. */
const headOf = (table: 'government_elections' | 'government_legislation' | 'government_motions') =>
    supabase.from(table).select('id', { count: 'exact', head: true });

const viewerIdOf = (viewer: GovViewer): number => {
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('government list: the viewer is required');
    return viewer.id;
};

// ── Elections ────────────────────────────────────────────────────────────────────────────────────────────────────

const ELECTION_LIST_COLS = 'id, title, status, election_type, position_id, is_by_election, parent_election_id, candidacy_start, candidacy_end, voting_start, voting_end, count_outcome, flag_reason, created_at';

interface ElectionListRow {
    id: number; title: string; status: string; election_type: string; position_id: number | null;
    is_by_election: boolean | null; parent_election_id: number | null;
    candidacy_start: string | null; candidacy_end: string | null; voting_start: string | null; voting_end: string | null;
    count_outcome: string | null; flag_reason: string | null; created_at: string;
}

/** The ids of these elections the viewer has a registry row in (has voted), never how. Strict. */
export async function votedElectionIds(organizationId: string, viewerId: number, electionIds: readonly number[]): Promise<Set<number>> {
    if (electionIds.length === 0) return new Set();
    const rows = rowsOf<{ election_id: number }>(await supabase.from('government_election_voter_registry')
        .select('election_id')
        .eq('organization_id', organizationId)
        .eq('user_id', viewerId)
        .in('election_id', electionIds)
        .order('election_id', { ascending: true })
        .limit(electionIds.length), 'whether you have voted');
    return new Set(rows.map((r) => r.election_id));
}

/**
 * The elections list's filter (org, office, search), for its counts. The page applies the same three inline (routing the
 * page's typed row read through this generic is too deep for the checker); tests/govReadingCounts.test.ts holds the two
 * to one answer.
 */
function electionFilter<Q extends Filterable<Q>>(query: Q, organizationId: string, q: { search?: string | null; officeId?: number | null }): Q {
    let out = query.eq('organization_id', organizationId);
    if (q.officeId != null) out = out.eq('position_id', q.officeId);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    if (q.search) out = out.or(`title.imatch.${containsForOr(q.search)}`);
    return out;
}

const assertOfficeFilter = (officeId: number | null | undefined): void => {
    if (officeId != null && (!Number.isSafeInteger(officeId) || officeId <= 0)) throw new Error('government list: invalid office');
};

/**
 * `gov_elections`. `search` matches the title and `officeId` names one office, both IN SQL before the cap, so the page's
 * meta still speaks for the filtered list.
 */
export async function readElectionsPage(
    organizationId: string,
    viewer: GovViewer,
    q: IdPageQuery & { search?: string | null; officeId?: number | null },
): Promise<GovPage<GovElectionRow, number>> {
    if (!organizationId) throw new Error('readElectionsPage: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const p = pageArgs(q);
    assertOfficeFilter(q.officeId);
    let query = supabase.from('government_elections').select(ELECTION_LIST_COLS).eq('organization_id', organizationId);
    if (p.before !== null) query = query.lt('id', p.before);
    if (p.statuses) query = query.in('status', p.statuses);
    if (q.officeId != null) query = query.eq('position_id', q.officeId);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    if (q.search) query = query.or(`title.imatch.${containsForOr(q.search)}`);
    const rows = rowsOf<ElectionListRow>(await query.order('id', { ascending: false }).limit(p.take), 'the elections');
    const limit = clampLimit(q.limit);
    const cut = rows.slice(0, limit);
    const offices = await readOfficeRefs(organizationId, cut.map((r) => r.position_id));
    const voted = await votedElectionIds(organizationId, viewerId, cut.filter((r) => POLL_OPENED.has(r.status)).map((r) => r.id));
    const winners = await electionWinners(organizationId, cut.filter((r) => WINNERS_NAMED.has(r.status)).map((r) => r.id));
    return pageOf(rows, q, (r): GovElectionRow => ({
        id: r.id,
        title: r.title,
        status: r.status,
        electionType: r.election_type,
        office: r.position_id == null ? null : toOfficeRef(offices.get(r.position_id)),
        isByElection: r.is_by_election === true,
        parentElectionId: r.parent_election_id ?? null,
        candidacyStart: r.candidacy_start ?? null,
        candidacyEnd: r.candidacy_end ?? null,
        votingStart: r.voting_start ?? null,
        votingEnd: r.voting_end ?? null,
        countOutcome: r.count_outcome ?? null,
        flagReason: r.flag_reason ?? null,
        createdAt: r.created_at,
        ...(POLL_OPENED.has(r.status) ? { hasVoted: voted.has(r.id) } : {}),
        ...(WINNERS_NAMED.has(r.status) ? { winners: winners.get(r.id) ?? [] } : {}),
    }));
}

/** `govElectionsCounts`: the stage row's counts under the search and the office, exact (statusCountsOf). */
export async function readElectionCounts(organizationId: string, q: { search?: string | null; officeId?: number | null }): Promise<GovStatusCounts> {
    if (!organizationId) throw new Error('readElectionCounts: organizationId is required');
    assertOfficeFilter(q.officeId);
    return statusCountsOf("the elections' counts", organizationId, ELECTION_LIST_STATUSES, (status) => {
        const query = electionFilter(headOf('government_elections'), organizationId, q);
        return status === null ? query : query.eq('status', status);
    });
}

/** Statuses whose row names its winners (the count marked them; the record shows the same count to every gov:view holder). */
const WINNERS_NAMED: ReadonlySet<string> = new Set(['Counted', 'Concluded']);

/** More winner rows than this on one page: the read is refused (a 500), never cut to a part. */
const WINNERS_READ_CAP = 1_000;

/**
 * The standing winners the count marked on these elections, by name, IN THIS ORG (the candidates and the people alike).
 * Strict: a failed read throws, so a row never says "nobody won" for "could not tell".
 */
async function electionWinners(organizationId: string, electionIds: readonly number[]): Promise<Map<number, Array<GovPerson | null>>> {
    const out = new Map<number, Array<GovPerson | null>>();
    if (electionIds.length === 0) return out;
    const rows = rowsOf<{ election_id: number; user_id: number }>(await supabase.from('government_election_candidates')
        .select('election_id, user_id')
        .eq('organization_id', organizationId)
        .in('election_id', [...electionIds])
        .eq('is_winner', true)
        .is('withdrawn_at', null)
        .order('election_id', { ascending: true })
        .order('id', { ascending: true })
        .limit(WINNERS_READ_CAP), "the elections' winners");
    if (rows.length >= WINNERS_READ_CAP) throw new Error("government list: too many winners to name on one page");
    const people = await readPeople(organizationId, rows.map((r) => r.user_id));
    for (const r of rows) {
        // A member this org can no longer show is still a winner: null, said as a former member.
        out.set(r.election_id, [...(out.get(r.election_id) ?? []), toGovPerson(people.get(r.user_id))]);
    }
    return out;
}

// ── Bills and the statute book ───────────────────────────────────────────────────────────────────────────────────

const BILL_LIST_COLS = 'id, title, summary, status, author_id, sponsor_position_id, is_constitutional_amendment, voting_start, voting_end, votes_for, votes_against, votes_abstain, created_at, updated_at';

interface BillListRow {
    id: number; title: string; summary: string | null; status: string; author_id: number; sponsor_position_id: number | null;
    is_constitutional_amendment: boolean | null; voting_start: string | null; voting_end: string | null;
    votes_for: number | null; votes_against: number | null; votes_abstain: number | null; created_at: string; updated_at: string;
}

const tallyOf = (r: { votes_for: number | null; votes_against: number | null; votes_abstain: number | null }): GovTally =>
    ({ for: r.votes_for ?? 0, against: r.votes_against ?? 0, abstain: r.votes_abstain ?? 0 });

/** The bills page's own statuses: a bill in passage, or one that did not pass or its author withdrew. */
const BILL_PAGE: readonly string[] = ['Draft', 'Proposed', 'Debate', 'Voting', 'Failed', 'Vetoed', 'Withdrawn'];

/** The bills list's filter (org, a Draft only its author's, the search), for its counts: the page applies the same inline. */
function billFilter<Q extends Filterable<Q>>(query: Q, organizationId: string, viewerId: number, search: string | null | undefined): Q {
    // A Draft is its author's alone, decided here in SQL (before the cap).
    let out = query.eq('organization_id', organizationId).or(`status.neq.Draft,author_id.eq.${viewerId}`);
    if (search) {
        // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
        const value = containsForOr(search);
        out = out.or(`title.imatch.${value},summary.imatch.${value}`);
    }
    return out;
}

/**
 * `gov_bills`: a Draft only to its author, in SQL. `search` matches the title and summary IN SQL before the cap, so the
 * page's meta still speaks for the filtered list.
 */
export async function readBillsPage(organizationId: string, viewer: GovViewer, q: IdPageQuery & { search?: string | null }): Promise<GovPage<GovBillRow, number>> {
    if (!organizationId) throw new Error('readBillsPage: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const statuses = pageStatuses(q.statuses, BILL_PAGE);
    const p = pageArgs({ ...q, statuses });
    let query = supabase.from('government_legislation')
        .select(BILL_LIST_COLS)
        .eq('organization_id', organizationId)
        // A Draft is its author's alone, decided here in SQL (before the cap).
        .or(`status.neq.Draft,author_id.eq.${viewerId}`);
    if (q.search) {
        // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
        const value = containsForOr(q.search);
        query = query.or(`title.imatch.${value},summary.imatch.${value}`);
    }
    if (p.before !== null) query = query.lt('id', p.before);
    if (p.statuses) query = query.in('status', p.statuses);
    const rows = rowsOf<BillListRow>(await query.order('id', { ascending: false }).limit(p.take), 'the bills');
    const nowMs = Date.now();
    const cut = rows.slice(0, clampLimit(q.limit));
    const people = await readPeople(organizationId, cut.map((r) => r.author_id));
    const offices = await readOfficeRefs(organizationId, cut.map((r) => r.sponsor_position_id));
    return pageOf(rows, q, (r): GovBillRow => ({
        id: r.id,
        title: r.title,
        summary: r.summary ?? null,
        status: r.status,
        author: toGovPerson(people.get(r.author_id)),
        sponsorOffice: r.sponsor_position_id == null ? null : toOfficeRef(offices.get(r.sponsor_position_id)),
        isConstitutionalAmendment: r.is_constitutional_amendment === true,
        votingStart: r.voting_start ?? null,
        votingEnd: r.voting_end ?? null,
        tally: tallyOf(r),
        stalled: isBillStalled({ status: r.status, votingStart: r.voting_start }, nowMs),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    }));
}

/** `govBillsCounts`: the quick row's counts under the search, a Draft only the viewer's own, exact. */
export async function readBillCounts(organizationId: string, viewer: GovViewer, search: string | null | undefined): Promise<GovStatusCounts> {
    if (!organizationId) throw new Error('readBillCounts: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    return statusCountsOf("the bills' counts", organizationId, BILL_LIST_STATUSES, (status) => {
        const query = billFilter(headOf('government_legislation'), organizationId, viewerId, search);
        return status === null ? query.in('status', [...BILL_PAGE]) : query.eq('status', status);
    });
}

const STATUTE_COLS = 'id, title, summary, status, passed_at, repealed_at, repealed_by_legislation_id, parent_legislation_id, parent_action, is_constitutional_amendment, created_at';

interface StatuteRow {
    id: number; title: string; summary: string | null; status: string; passed_at: string | null; repealed_at: string | null;
    repealed_by_legislation_id: number | null; parent_legislation_id: number | null; parent_action: string | null;
    is_constitutional_amendment: boolean | null; created_at: string;
    /** Migration 023: absent on a database without it. */
    repeal_reason?: string | null;
}

const STATUTE_PAGE: readonly string[] = ['Passed', 'Repealed', 'Amended'];

/** The statute book's filter (org, the search), for its counts: the page applies the same inline. */
function statuteFilter<Q extends Filterable<Q>>(query: Q, organizationId: string, search: string | null | undefined): Q {
    let out = query.eq('organization_id', organizationId);
    if (search) {
        // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
        const value = containsForOr(search);
        out = out.or(`title.imatch.${value},summary.imatch.${value}`);
    }
    return out;
}

/**
 * `gov_statutes`: acts that passed and what became of them; the search matches the title and summary IN SQL. A repealed
 * act names the act that repealed it and carries the direct repeal's reason, read where the column exists (without it
 * the list still answers, the reason left out).
 */
export async function readStatutesPage(organizationId: string, viewer: GovViewer, q: IdPageQuery & { search: string | null }): Promise<GovPage<GovStatuteRow, number>> {
    if (!organizationId) throw new Error('readStatutesPage: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const statuses = pageStatuses(q.statuses, STATUTE_PAGE);
    const p = pageArgs({ ...q, statuses });
    const read = await readWithRepealReason((withReason) => {
        let query = supabase.from('government_legislation')
            .select(withReason ? `${STATUTE_COLS}, repeal_reason` : STATUTE_COLS)
            .eq('organization_id', organizationId);
        if (q.search) {
            // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
            const value = containsForOr(q.search);
            query = query.or(`title.imatch.${value},summary.imatch.${value}`);
        }
        if (p.before !== null) query = query.lt('id', p.before);
        if (p.statuses) query = query.in('status', p.statuses);
        return query.order('id', { ascending: false }).limit(p.take);
    });
    const rows = rowsOf<StatuteRow>(read.answer, 'the statute book');
    const cut = rows.slice(0, clampLimit(q.limit));
    const repealers = await readRepealers(organizationId, viewerId, cut.map((r) => r.repealed_by_legislation_id));
    return pageOf(rows, q, (r): GovStatuteRow => ({
        id: r.id,
        title: r.title,
        summary: r.summary ?? null,
        status: r.status,
        passedAt: r.passed_at ?? null,
        repealedAt: r.repealed_at ?? null,
        repealedByBillId: r.repealed_by_legislation_id ?? null,
        parentBillId: r.parent_legislation_id ?? null,
        parentAction: r.parent_action === 'repeals' ? 'repeals' : r.parent_legislation_id != null ? 'amends' : null,
        isConstitutionalAmendment: r.is_constitutional_amendment === true,
        repealedBy: r.repealed_by_legislation_id == null ? null : repealers.get(r.repealed_by_legislation_id) ?? null,
        ...(read.reasonRead ? { repealReason: typeof r.repeal_reason === 'string' ? r.repeal_reason : null } : {}),
    }));
}

/** `govStatutesCounts`: the quick row's counts under the search, exact. */
export async function readStatuteCounts(organizationId: string, search: string | null | undefined): Promise<GovStatusCounts> {
    if (!organizationId) throw new Error('readStatuteCounts: organizationId is required');
    return statusCountsOf("the statute book's counts", organizationId, STATUTE_LIST_STATUSES, (status) => {
        const query = statuteFilter(headOf('government_legislation'), organizationId, search);
        return status === null ? query.in('status', [...STATUTE_PAGE]) : query.eq('status', status);
    });
}

/** The repealing acts a page names, by id, in this org (someone else's Draft never named). Strict. */
async function readRepealers(organizationId: string, viewerId: number, ids: readonly (number | null)[]): Promise<Map<number, { id: number; title: string }>> {
    const wanted = [...new Set(ids.filter((n): n is number => Number.isSafeInteger(n) && (n as number) > 0))];
    const out = new Map<number, { id: number; title: string }>();
    if (wanted.length === 0) return out;
    const rows = rowsOf<{ id: number; title: string; status: string; author_id: number }>(await supabase.from('government_legislation')
        .select('id, title, status, author_id')
        .eq('organization_id', organizationId)
        .in('id', wanted)
        .order('id', { ascending: true })
        .limit(wanted.length), 'the repealing acts');
    for (const r of rows) if (r.status !== 'Draft' || r.author_id === viewerId) out.set(r.id, { id: r.id, title: r.title });
    return out;
}

// ── Motions ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const MOTION_READ_COLS = 'id, title, status, is_secret_ballot, restricted_to_position_ids, created_by_id, voting_start, closes_at, concluded_at, flagged_at, votes_for, votes_against, votes_abstain, created_at';

export interface MotionReadRow {
    id: number; title: string; status: string; is_secret_ballot: boolean | null; restricted_to_position_ids: number[] | null;
    created_by_id: number; voting_start: string | null; closes_at: string | null; concluded_at: string | null;
    flagged_at: string | null; votes_for: number | null; votes_against: number | null; votes_abstain: number | null;
    created_at: string;
}

/**
 * Which of these motions the viewer has voted on: an open ballot carries the voter, a secret one only the registry. The
 * CHOICE is read for neither: `myVote` is the record's (and only on an open motion). Strict.
 */
export async function votedMotionIds(organizationId: string, viewerId: number, motionIds: readonly number[]): Promise<Set<number>> {
    if (motionIds.length === 0) return new Set();
    const [open, secret] = await Promise.all([
        supabase.from('government_motion_votes')
            .select('motion_id')
            .eq('organization_id', organizationId)
            .eq('user_id', viewerId)
            .in('motion_id', motionIds)
            .order('motion_id', { ascending: true })
            .limit(motionIds.length),
        supabase.from('government_motion_voter_registry')
            .select('motion_id')
            .eq('organization_id', organizationId)
            .eq('user_id', viewerId)
            .in('motion_id', motionIds)
            .order('motion_id', { ascending: true })
            .limit(motionIds.length),
    ]);
    const ids = new Set<number>();
    for (const r of rowsOf<{ motion_id: number }>(open, 'whether you have voted')) ids.add(r.motion_id);
    for (const r of rowsOf<{ motion_id: number }>(secret, 'whether you have voted')) ids.add(r.motion_id);
    return ids;
}

/** A motion row as every read shows it: the tally withheld where it must be (null), never a myVote. */
export function toMotionRow(r: MotionReadRow, people: Map<number, { id: number; name: string | null; avatar_url: string | null }>, voted: ReadonlySet<number> | null): GovMotionRow {
    const isSecretBallot = r.is_secret_ballot === true;
    return {
        id: r.id,
        title: r.title,
        status: r.status,
        isSecretBallot,
        restrictedToOfficeIds: Array.isArray(r.restricted_to_position_ids) ? r.restricted_to_position_ids.filter((n) => Number.isSafeInteger(n)) : [],
        createdBy: toGovPerson(people.get(r.created_by_id)),
        votingStart: r.voting_start ?? null,
        closesAt: r.closes_at ?? null,
        concludedAt: r.concluded_at ?? null,
        flaggedAt: r.flagged_at ?? null,
        tally: secretTallyWithheld({ isSecretBallot, status: r.status }) ? null : tallyOf(r),
        ...(voted && r.status === 'Voting' ? { hasVoted: voted.has(r.id) } : {}),
        createdAt: r.created_at,
    };
}

/** The motions list's filter (org, the search), for its counts: the page applies the same inline. */
function motionFilter<Q extends Filterable<Q>>(query: Q, organizationId: string, search: string | null | undefined): Q {
    const out = query.eq('organization_id', organizationId);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    return search ? out.or(`title.imatch.${containsForOr(search)}`) : out;
}

/** `gov_motions`. `search` matches the title IN SQL before the cap (the meta still speaks for the list). */
export async function readMotionsPage(organizationId: string, viewer: GovViewer, q: IdPageQuery & { search?: string | null }): Promise<GovPage<GovMotionRow, number>> {
    if (!organizationId) throw new Error('readMotionsPage: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const p = pageArgs(q);
    let query = supabase.from('government_motions').select(MOTION_READ_COLS).eq('organization_id', organizationId);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    if (q.search) query = query.or(`title.imatch.${containsForOr(q.search)}`);
    if (p.before !== null) query = query.lt('id', p.before);
    if (p.statuses) query = query.in('status', p.statuses);
    const rows = rowsOf<MotionReadRow>(await query.order('id', { ascending: false }).limit(p.take), 'the motions');
    const cut = rows.slice(0, clampLimit(q.limit));
    const people = await readPeople(organizationId, cut.map((r) => r.created_by_id));
    const voted = await votedMotionIds(organizationId, viewerId, cut.filter((r) => r.status === 'Voting').map((r) => r.id));
    return pageOf(rows, q, (r) => toMotionRow(r, people, voted));
}

/** `govMotionsCounts`: the quick row's counts under the search, exact. */
export async function readMotionCounts(organizationId: string, search: string | null | undefined): Promise<GovStatusCounts> {
    if (!organizationId) throw new Error('readMotionCounts: organizationId is required');
    return statusCountsOf("the motions' counts", organizationId, MOTION_LIST_STATUSES, (status) => {
        const query = motionFilter(headOf('government_motions'), organizationId, search);
        return status === null ? query : query.eq('status', status);
    });
}

// ── The search's leg (lib/db/search/kinds/law.ts) ───────────────────────────────────────────────────────────

/** What a search matches on a bill or an act: what both lists match and show, the title and the summary. */
export const LAW_SEARCH_COLUMNS: readonly string[] = Object.freeze(['title', 'summary']);

/** The statuses a law sits on a list in: the bills page's and the statute book's (any other is on neither). */
export const LAW_STATUSES: readonly string[] = Object.freeze([...BILL_PAGE, ...STATUTE_PAGE]);

/** The search's row of a bill or an act: only what the hit names. */
const LAW_SEARCH_COLS = 'id, title, summary, status, author_id, created_at, updated_at';

export interface LawSearchRow { id: number; title: string; summary: string | null; status: string; author_id: number; created_at: string; updated_at: string }

/**
 * `search:global`'s laws: the bills page and the statute book as one read of their table, a Draft only its author's (in
 * SQL, as the bills list decides it), every word in the title or the summary in SQL, newest first, cut at `take`. Throws
 * with a code alone (the term never in an error): lib/db/search/text.ts rowsOrThrow.
 */
export async function searchLawRows(organizationId: string, viewer: GovViewer, q: { words: readonly string[]; take: number }): Promise<LawSearchRow[]> {
    if (!organizationId) throw new Error('searchLawRows: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const take = Math.min(Math.max(Math.trunc(q.take) || 1, 1), 200);
    let query = supabase.from('government_legislation')
        .select(LAW_SEARCH_COLS)
        .eq('organization_id', organizationId)
        .in('status', [...LAW_STATUSES])
        // A Draft is its author's alone, decided here in SQL (before the cap).
        .or(`status.neq.Draft,author_id.eq.${viewerId}`);
    query = matchWords(query, LAW_SEARCH_COLUMNS, q.words);
    return rowsOrThrow<LawSearchRow>(await query.order('id', { ascending: false }).limit(take), 'the laws searched');
}

/** The recents' re-check: these bills and acts, each one a list would show this viewer (another member's draft never). */
export async function readLawRowsById(organizationId: string, viewer: GovViewer, ids: readonly number[]): Promise<LawSearchRow[]> {
    if (!organizationId) throw new Error('readLawRowsById: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const wanted = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
    if (wanted.length === 0) return [];
    return rowsOrThrow<LawSearchRow>(await supabase.from('government_legislation')
        .select(LAW_SEARCH_COLS)
        .eq('organization_id', organizationId)
        .in('id', wanted)
        .in('status', [...LAW_STATUSES])
        .or(`status.neq.Draft,author_id.eq.${viewerId}`)
        .order('id', { ascending: true })
        .limit(wanted.length), 'the laws re-checked');
}

// ── The week's legs ───────────────────────────────────
// Each list's own rule in SQL with the window, at cap + 1, its own column const (read parity), throwing its PostgREST code
// alone (rowsOrThrow): never a tally, a ballot, whether anyone voted, a candidate, an electorate or a restriction list (the
// legs answer the edges alone). The caller (lib/db/week/kinds/government.ts) has run the gate: gov:view, the Government
// switch, never a Client.

/** An edge of a window (lib/week/kinds.ts WEEK_EDGES), on its own day. */
export type WeekGovEdge = 'candidacy_opens' | 'candidacy_closes' | 'voting_opens' | 'voting_closes';

/** One edge of an election's, a bill's or a motion's window inside the week: the record, the edge, its instant. */
export interface WeekGovEdgeRow {
    record: 'election' | 'bill' | 'motion';
    id: number;
    title: string;
    status: string;
    edge: WeekGovEdge;
    at: string;
}

/** A live seat whose term ends inside the week: the seat, its office (live), its holder. */
export interface WeekGovTermRow { seatId: number; officeId: number; officeName: string; userId: number; termEndsAt: string }

/** The viewer's own open owed votes read past this many are unread. */
export const WEEK_OWED_VOTES_MAX = 100;

const WEEK_GOV_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** A window end as PostgREST compares it: an ISO instant this code wrote, never a caller's text. */
function weekGovInstant(v: unknown, what: string): string {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
    if (!WEEK_GOV_ISO.test(iso)) throw new Error(`the week's ${what} is not an instant`);
    return iso;
}
const weekGovCap = (cap: number): number => Math.min(Math.max(Math.trunc(cap) || 1, 1), 999);
const weekGovIds = (ids: readonly number[] | null): number[] | null =>
    ids === null ? null : [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];

/** Any of these columns inside [from, to): one `or` of `and`s, the values instants written above. */
const edgeInWindow = (columns: readonly string[], from: string, to: string): string =>
    columns.map((c) => `and(${c}.gte.${from},${c}.lt.${to})`).join(',');

/**
 * An edge's instant: the step's recorded time once it happened (a person may move it early, the clock a little late), else
 * the scheduled one. [recorded, scheduled] column pairs.
 */
type EdgeColumns = readonly [recorded: string, scheduled: string];
/** Any edge's instant inside [from, to), exactly as edgeAt reads it: the recorded column there, else the scheduled one. */
const recordedEdgeInWindow = (pairs: readonly EdgeColumns[], from: string, to: string): string =>
    pairs.flatMap(([rec, sched]) => [`and(${rec}.gte.${from},${rec}.lt.${to})`, `and(${rec}.is.null,${sched}.gte.${from},${sched}.lt.${to})`]).join(',');
const edgeAt = (recorded: string | null | undefined, scheduled: string | null | undefined): string | null | undefined =>
    recorded !== null && recorded !== undefined ? recorded : scheduled;

/** An election's edges: candidacy opened, nominations closed, voting opened, the polls closed. */
const ELECTION_EDGE_COLUMNS: readonly EdgeColumns[] = [
    ['candidacy_opened_at', 'candidacy_start'], ['nominations_closed_at', 'candidacy_end'], ['voting_opened_at', 'voting_start'], ['polls_closed_at', 'voting_end'],
];
/** A motion's close: the seal its conclude writes (voting_end, early by hand or at closes_at), else closes_at. */
const MOTION_CLOSE_COLUMNS: EdgeColumns = ['voting_end', 'closes_at'];

/** The edges of one record that fall inside [from, to), each on its own instant. */
function edgesOf(
    record: WeekGovEdgeRow['record'],
    r: { id: number; title: string; status: string },
    cols: ReadonlyArray<readonly [WeekGovEdge, string | null | undefined]>,
    fromMs: number,
    toMs: number,
): WeekGovEdgeRow[] {
    const out: WeekGovEdgeRow[] = [];
    for (const [edge, at] of cols) {
        const ms = typeof at === 'string' ? Date.parse(at) : NaN;
        if (Number.isFinite(ms) && ms >= fromMs && ms < toMs) out.push({ record, id: r.id, title: r.title, status: r.status, edge, at: new Date(ms).toISOString() });
    }
    return out;
}

export interface WeekGovAsk { from: string; to: string; cap: number }

/**
 * The week's elections: readElectionsPage's rule (every election of the org on the list's statuses, no row gate: every
 * member may stand or vote) with an edge of its candidacy or voting window inside the week, at cap + 1 elections, oldest
 * first. Mine and The org alike. Each edge on its recorded step once taken (an officer's early open or close, the clock's),
 * else on the schedule: a scheduled time a step already passed is never a row.
 */
export async function readWeekElections(organizationId: string, ask: WeekGovAsk): Promise<{ rows: WeekGovEdgeRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekElections: organizationId is required');
    const from = weekGovInstant(ask.from, 'start');
    const to = weekGovInstant(ask.to, 'end');
    const cap = weekGovCap(ask.cap);
    type Row = ElectionListRow & { candidacy_opened_at?: string | null; nominations_closed_at?: string | null; voting_opened_at?: string | null; polls_closed_at?: string | null };
    const rows = rowsOrThrow<Row>(await supabase.from('government_elections')
        .select(`${ELECTION_LIST_COLS}, ${ELECTION_EDGE_COLUMNS.map(([rec]) => rec).join(', ')}`)
        .eq('organization_id', organizationId)
        .in('status', [...ELECTION_LIST_STATUSES])
        .or(recordedEdgeInWindow(ELECTION_EDGE_COLUMNS, from, to))
        .order('id', { ascending: true }).limit(cap + 1), "the week's elections");
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    return {
        rows: rows.slice(0, cap).flatMap((r) => edgesOf('election', r, [
            ['candidacy_opens', edgeAt(r.candidacy_opened_at, r.candidacy_start)], ['candidacy_closes', edgeAt(r.nominations_closed_at, r.candidacy_end)],
            ['voting_opens', edgeAt(r.voting_opened_at, r.voting_start)], ['voting_closes', edgeAt(r.polls_closed_at, r.voting_end)],
        ], fromMs, toMs)),
        more: rows.length > cap,
    };
}

/**
 * The week's bills and acts: the bills page and the statute book as one read of their table (the search's law rule:
 * LAW_STATUSES, a Draft only its author's, in SQL) with an edge of its voting window inside the week, at cap + 1, oldest first.
 * `ids` narrows it to the bills the viewer is owed a vote on (Mine); null reads every one (The org).
 */
export async function readWeekBills(organizationId: string, viewer: GovViewer, ask: WeekGovAsk & { ids: readonly number[] | null }): Promise<{ rows: WeekGovEdgeRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekBills: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const from = weekGovInstant(ask.from, 'start');
    const to = weekGovInstant(ask.to, 'end');
    const cap = weekGovCap(ask.cap);
    const ids = weekGovIds(ask.ids);
    if (ids !== null && ids.length === 0) return { rows: [], more: false };
    let query = supabase.from('government_legislation').select(BILL_LIST_COLS)
        .eq('organization_id', organizationId)
        .in('status', [...LAW_STATUSES])
        // A Draft is its author's alone, decided here in SQL (before the cap).
        .or(`status.neq.Draft,author_id.eq.${viewerId}`)
        .or(edgeInWindow(['voting_start', 'voting_end'], from, to));
    if (ids !== null) query = query.in('id', ids);
    const rows = rowsOrThrow<BillListRow>(await query.order('id', { ascending: true }).limit(cap + 1), "the week's bills");
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    return {
        rows: rows.slice(0, cap).filter((r) => r.status !== 'Draft' || r.author_id === viewerId)
            .flatMap((r) => edgesOf('bill', r, [['voting_opens', r.voting_start], ['voting_closes', r.voting_end]], fromMs, toMs)),
        more: rows.length > cap,
    };
}

/**
 * The week's motions: readMotionsPage's rule (every motion on the list's statuses) with an edge of its voting window
 * (voting_start; the close its conclude sealed, else closes_at) inside the week, at cap + 1, oldest first. `ids` narrows it to the motions the viewer is owed a
 * vote on (Mine); null reads every one (The org: a motion limited to offices the viewer does not hold is there only).
 */
export async function readWeekMotions(organizationId: string, ask: WeekGovAsk & { ids: readonly number[] | null }): Promise<{ rows: WeekGovEdgeRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekMotions: organizationId is required');
    const from = weekGovInstant(ask.from, 'start');
    const to = weekGovInstant(ask.to, 'end');
    const cap = weekGovCap(ask.cap);
    const ids = weekGovIds(ask.ids);
    if (ids !== null && ids.length === 0) return { rows: [], more: false };
    let query = supabase.from('government_motions').select(`${MOTION_READ_COLS}, ${MOTION_CLOSE_COLUMNS[0]}`)
        .eq('organization_id', organizationId)
        .in('status', [...MOTION_LIST_STATUSES])
        .or(`${edgeInWindow(['voting_start'], from, to)},${recordedEdgeInWindow([MOTION_CLOSE_COLUMNS], from, to)}`);
    if (ids !== null) query = query.in('id', ids);
    const rows = rowsOrThrow<MotionReadRow & { voting_end?: string | null }>(await query.order('id', { ascending: true }).limit(cap + 1), "the week's motions");
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    return {
        rows: rows.slice(0, cap).flatMap((r) => edgesOf('motion', r, [['voting_opens', r.voting_start], ['voting_closes', edgeAt(r.voting_end, r.closes_at)]], fromMs, toMs)),
        more: rows.length > cap,
    };
}

/** A live seat and its live office, as the office record holds it (the office an inner embed: this org's, not abolished). */
const WEEK_TERM_SELECT = 'id, position_id, user_id, ended_at, term_ends_at, office:government_positions!inner(id, name, organization_id, archived_at)';

/**
 * The week's terms: every live seat (no end recorded, its term not yet run out: the office record's liveSeatFilter, the term
 * a date) in a live office whose term ends inside the week, at cap + 1, earliest first; `userId` narrows it to the viewer's
 * own seats (Mine). A term already run out is a lapse, the office's history, never a row.
 */
export async function readWeekTerms(organizationId: string, ask: WeekGovAsk & { nowMs: number; userId: number | null }): Promise<{ rows: WeekGovTermRow[]; more: boolean }> {
    if (!organizationId) throw new Error('readWeekTerms: organizationId is required');
    if (ask.userId !== null && (!Number.isSafeInteger(ask.userId) || ask.userId <= 0)) throw new Error('readWeekTerms: a viewer is required');
    const from = weekGovInstant(ask.from, 'start');
    const to = weekGovInstant(ask.to, 'end');
    const now = weekGovInstant(new Date(ask.nowMs).toISOString(), 'clock');
    const cap = weekGovCap(ask.cap);
    let query = supabase.from('government_position_holders').select(WEEK_TERM_SELECT)
        .eq('organization_id', organizationId)
        .eq('office.organization_id', organizationId)
        .is('office.archived_at', null)
        .is('ended_at', null)
        .gt('term_ends_at', now)
        .gte('term_ends_at', from)
        .lt('term_ends_at', to);
    if (ask.userId !== null) query = query.eq('user_id', ask.userId);
    type Row = { id: number; position_id: number; user_id: number; ended_at: string | null; term_ends_at: string | null; office: unknown };
    const rows = rowsOrThrow<Row>(await query.order('term_ends_at', { ascending: true }).order('id', { ascending: true }).limit(cap + 1), "the week's terms");
    const nowMs = Date.parse(now);
    const out: WeekGovTermRow[] = [];
    for (const r of rows.slice(0, cap)) {
        const office = (Array.isArray(r.office) ? r.office[0] : r.office) as { id?: unknown; name?: unknown; organization_id?: unknown; archived_at?: unknown } | null | undefined;
        const ends = typeof r.term_ends_at === 'string' ? Date.parse(r.term_ends_at) : NaN;
        // Held again after SQL: a seat that ended or lapsed, in an abolished or another org's office, or not the viewer's.
        if (r.ended_at !== null && r.ended_at !== undefined) continue;
        if (!Number.isFinite(ends) || ends <= nowMs) continue;
        if (!office || office.id !== r.position_id || office.organization_id !== organizationId || (office.archived_at !== null && office.archived_at !== undefined)) continue;
        if (ask.userId !== null && r.user_id !== ask.userId) continue;
        out.push({ seatId: r.id, officeId: r.position_id, officeName: typeof office.name === 'string' ? office.name : '', userId: r.user_id, termEndsAt: new Date(ends).toISOString() });
    }
    return { rows: out, more: rows.length > cap };
}

/**
 * The bills and motions the spine owes the viewer a vote on: ONE strict statement over the viewer's own open action rows
 * (source `government`, the bill or motion vote type, the subject in `source_id`, lib/db/government/notices.ts), read at
 * WEEK_OWED_VOTES_MAX + 1. Null past it (the votes unread: the kind is partial); a failed read throws its code alone.
 */
export async function readWeekOwedVotes(organizationId: string, viewerId: number): Promise<{ bills: number[]; motions: number[] } | null> {
    if (!organizationId) throw new Error('readWeekOwedVotes: organizationId is required');
    if (!Number.isSafeInteger(viewerId) || viewerId <= 0) throw new Error('readWeekOwedVotes: a viewer is required');
    const rows = rowsOrThrow<{ source_id: unknown; type: unknown }>(await supabase.from('notifications')
        .select('source_id, type')
        .eq('organization_id', organizationId)
        .eq('user_id', viewerId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .eq('source', GOV_SOURCE)
        .in('type', [BILL_VOTE_TYPE, MOTION_VOTE_TYPE])
        .order('created_at', { ascending: true })
        .limit(WEEK_OWED_VOTES_MAX + 1), 'your owed votes');
    if (rows.length > WEEK_OWED_VOTES_MAX) return null;
    const bills = new Set<number>();
    const motions = new Set<number>();
    for (const r of rows) {
        const m = typeof r.source_id === 'string' ? /^(bill|motion):([1-9][0-9]{0,9})$/.exec(r.source_id) : null;
        if (!m) continue;
        const id = Number(m[2]);
        if (m[1] === 'bill' && r.type === BILL_VOTE_TYPE) bills.add(id);
        if (m[1] === 'motion' && r.type === MOTION_VOTE_TYPE) motions.add(id);
    }
    return { bills: [...bills], motions: [...motions] };
}
