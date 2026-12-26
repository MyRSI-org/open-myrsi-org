// The Overview and the decisions both it and the citizen strip list. It leads with what is broken: vacant seats with
// how long each chair has been empty, terms ending within 14 days, stalled bills, counts waiting for certification and
// flagged elections; then the floor's counts and the last decisions. Each block is its own read and its own `ok |
// unavailable`: one that fails never empties the others, and none is ever a 0 or a [] for a failure.
import { supabase } from '../../common.js';
import { readExactlyAfter, chunksOf } from '../../exactReads.js';
import { startRead } from '../../../startRead.js';
import { isApexPosition, liveSeatFilter } from '../internal.js';
import { listMetaOf } from '../../../listMeta.js';
import { isSeatLive, standsInCount } from '../../../governmentReadTime.js';
import { BILL_STALL_DAYS, TERM_WARNING_DAYS } from '../../../governmentClock.js';
import {
    DECIDED_COUNT,
    type GovBlock, type GovDecided, type GovElectionAttention, type GovernmentFloorCounts, type GovList, type GovOverview, type GovStalledBill, type GovStructure, type GovStructureOffice,
    type GovTermEnding, type GovVacancy,
} from '../../../governmentReads.js';
import { block, countOf, log, oneOf, readOfficeRefs, readPeople, rowsOf, toGovPerson, toOfficeRef, quotedInstant, UNAVAILABLE, type GovViewer } from './common.js';
import { readSeatsVoted } from './records.js';
import { handSeatOf } from './handSeat.js';
import { readJusticeSetting } from '../justice/mode.js';
import { countReadableHearings } from './justice/lists.js';
import { readJusticeDeskRows, readJusticeOwed } from './justice/viewer.js';

const DAY_MS = 86_400_000;
/** Each attention list's window: the newest this many, said when cut. */
export const ATTENTION_CAP = 50;
/** An org's offices and the seats in them one Overview will hold (refused rather than trusted past these). */
const OFFICE_CAP = 1_000;
const SEAT_CAP = 5_000;
/** The short offices' seat history the empty-chair replay will read; past it their chairs say Vacant only. */
const OFFICE_HISTORY_CAP = 10_000;

interface OfficeRow {
    id: number; name: string | null; branch_id: number | null; max_holders: number; created_at: string; archived_at: string | null; sort_order: number | null;
    // What the structure draws, and what the apex ceiling reads.
    icon?: string | null; fill_method: string; term_length_days?: number | null;
    can_propose_legislation?: boolean | null; can_vote_legislation?: boolean | null; can_veto_legislation?: boolean | null;
    can_call_elections?: boolean | null; can_issue_orders?: boolean | null; can_judge?: boolean | null; permissions_granted?: string[] | null;
}
interface BranchRow { id: number; name: string | null; archived_at: string | null; branch_type?: string | null; icon?: string | null; sort_order?: number | null }

const OFFICE_COLS = 'id, name, branch_id, max_holders, created_at, archived_at, sort_order, icon, fill_method, term_length_days, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, can_issue_orders, can_judge, permissions_granted';
/** The branches one structure will hold (refused rather than trusted past this). */
const BRANCH_CAP = 200;
interface HolderRow { id: number; position_id: number; user_id: number; started_at: string; ended_at: string | null; term_ends_at: string | null }
const HOLDER_COLS = 'id, position_id, user_id, started_at, ended_at, term_ends_at';
/** The builder every exact read here filters (ById, below). */
type GovQuery = ById<GovQuery>;

/**
 * The order the structure and Vacancies draw offices and branches in: sort_order ascending, NULLS LAST (Postgres's ascending
 * default, which the reads ordered by before they were keyset on id), then id. Pure.
 */
export function byStoredOrder(a: { id: number; sort_order?: number | null }, b: { id: number; sort_order?: number | null }): number {
    const x = a.sort_order ?? null;
    const y = b.sort_order ?? null;
    if (x !== y) {
        if (x === null) return 1;
        if (y === null) return -1;
        return x - y;
    }
    return a.id - b.id;
}

/**
 * One exact read keyset on id (readExactlyAfter: the count on the first page, so a list one page holds is one statement, where
 * readExactly's count then page was two). `filters` are the read's own, the same on every page and the recount.
 */
function readExactlyById<T extends { id: number }, Q extends ById<Q>>(what: string, cap: number, table: string, cols: string, filters: (q: Q) => Q): Promise<T[]> {
    const from = () => (supabase as unknown as { from(t: string): { select(cols: string, opts?: { count: 'exact'; head?: boolean }): Q } }).from(table);
    return readExactlyAfter<T>(what, cap, (r) => r.id,
        (after, take) => {
            const q = filters(from().select(cols, after === null ? { count: 'exact' } : undefined)).order('id', { ascending: true }).limit(take);
            return after === null ? q : q.gt('id', after.id);
        },
        () => filters(from().select('id', { count: 'exact', head: true })) as unknown as PromiseLike<{ count: number | null; error: unknown }>);
}
/** The query shape readExactlyById builds on (the generated client's builder, narrowed to what it calls). */
interface ById<Q> extends PromiseLike<{ data: unknown; error: unknown; count?: number | null }> {
    eq(column: string, value: unknown): Q;
    is(column: string, value: null): Q;
    in(column: string, values: readonly unknown[]): Q;
    or(filters: string): Q;
    gt(column: string, value: unknown): Q;
    order(column: string, opts: { ascending: boolean }): Q;
    limit(n: number): Q;
}

/** The org's live offices (not abolished, and not in an abolished branch), with their branch names, in byStoredOrder. Exact. */
export async function readLiveOffices(organizationId: string): Promise<{ offices: OfficeRow[]; branches: Map<number, BranchRow> }> {
    const offices = (await readExactlyById<OfficeRow, GovQuery>("the government's offices", OFFICE_CAP, 'government_positions', OFFICE_COLS,
        (q) => q.eq('organization_id', organizationId).is('archived_at', null))).sort(byStoredOrder);
    const branches = new Map<number, BranchRow>();
    const branchIds = [...new Set(offices.map((o) => o.branch_id).filter((id): id is number => typeof id === 'number'))];
    for (const ids of chunksOf(branchIds)) {
        for (const b of rowsOf<BranchRow>(await supabase.from('government_branches')
            .select('id, name, archived_at')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length), "the government's branches")) branches.set(b.id, b);
    }
    // An office in an abolished branch seats nobody (022): it is not a vacancy to fill.
    return { offices: offices.filter((o) => o.branch_id == null || branches.get(o.branch_id)?.archived_at == null), branches };
}

/** The live seats of these offices (liveSeatFilter's rule), exact. */
async function readLiveSeatRows(organizationId: string, officeIds: readonly number[], nowIso: string): Promise<HolderRow[]> {
    const out: HolderRow[] = [];
    for (const ids of chunksOf([...officeIds])) {
        out.push(...await readExactlyById<HolderRow, GovQuery>('the seats', SEAT_CAP, 'government_position_holders', HOLDER_COLS,
            (q) => liveSeatFilter(q.eq('organization_id', organizationId).in('position_id', ids), nowIso)));
    }
    return out;
}

/** When a seat stopped being held: its recorded end, or a recorded term that has run out; null while it is live. */
function seatEnd(h: HolderRow, nowMs: number): number | null {
    if (h.ended_at) return Date.parse(h.ended_at);
    if (!isSeatLive(h, nowMs) && h.term_ends_at) return Date.parse(h.term_ends_at);
    return null;
}

/**
 * When each empty chair of an office was left empty, oldest first: the seat history replayed in time order (a start
 * fills a chair, an end empties one), and each chair above today's occupancy dates from the last time the office fell
 * below it; a chair never filled dates from the office's creation. Pure.
 */
export function emptyChairsSince(history: readonly HolderRow[], maxHolders: number, createdAt: string, nowMs: number): string[] {
    const events: Array<{ at: number; delta: 1 | -1 }> = [];
    for (const h of history) {
        const start = Date.parse(h.started_at);
        if (!Number.isFinite(start) || start > nowMs) continue;
        events.push({ at: start, delta: 1 });
        const end = seatEnd(h, nowMs);
        if (end !== null && Number.isFinite(end) && end <= nowMs) events.push({ at: end, delta: -1 });
    }
    // At one instant an end comes before a start (a certification ends the old seat and seats the new one together).
    events.sort((a, b) => a.at - b.at || a.delta - b.delta);
    const lastDrop = new Map<number, number>();
    let occupied = 0;
    for (const e of events) {
        if (e.delta === -1) {
            lastDrop.set(occupied, e.at);
            occupied = Math.max(0, occupied - 1);
        } else {
            occupied += 1;
        }
    }
    const out: number[] = [];
    const created = Date.parse(createdAt);
    for (let level = occupied + 1; level <= maxHolders; level++) {
        const dropped = lastDrop.get(level);
        out.push(dropped ?? (Number.isFinite(created) ? created : nowMs));
    }
    return out.sort((a, b) => a - b).map((ms) => new Date(ms).toISOString());
}

/** The org's live offices and their live seats: one read each, which Vacancies and Structure share on an Overview. */
export interface LiveSeatReads {
    live: Promise<{ offices: OfficeRow[]; branches: Map<number, BranchRow> }>;
    seats: Promise<HolderRow[]>;
}

/**
 * Start the live offices, and their live seats as soon as the offices land. Either failing fails every block that shares them;
 * neither is ever unhandled.
 */
export function startLiveSeatReads(organizationId: string, nowIso: string): LiveSeatReads {
    const live = startRead(() => readLiveOffices(organizationId));
    const seats = startRead(async () => readLiveSeatRows(organizationId, (await live).offices.map((o) => o.id), nowIso));
    return { live, seats };
}

async function readVacancies(organizationId: string, nowIso: string, shared: LiveSeatReads): Promise<GovList<GovVacancy>> {
    const nowMs = Date.parse(nowIso);
    const { offices, branches } = await shared.live;
    const seats = await shared.seats;
    const held = new Map<number, number>();
    for (const s of seats) held.set(s.position_id, (held.get(s.position_id) ?? 0) + 1);
    const short = offices.filter((o) => (held.get(o.id) ?? 0) < o.max_holders).slice(0, ATTENTION_CAP);
    // Every seat these offices ever had, in one exact read: the empty chairs' dates are replayed from it. A history that
    // cannot be read whole leaves each chair undated ("Vacant" only), never a guessed 0.
    let history: HolderRow[] | null = [];
    try {
        for (const ids of chunksOf(short.map((o) => o.id))) {
            history.push(...await readExactlyById<HolderRow, GovQuery>("the offices' seats", OFFICE_HISTORY_CAP, 'government_position_holders', HOLDER_COLS,
                (q) => q.eq('organization_id', organizationId).in('position_id', ids)));
        }
    } catch {
        history = null;
    }
    const rows: GovVacancy[] = short.map((o) => ({
        office: { id: o.id, name: o.name ?? '', abolished: false },
        branchName: o.branch_id == null ? null : branches.get(o.branch_id)?.name ?? null,
        vacant: o.max_holders - (held.get(o.id) ?? 0),
        emptySince: history === null ? null : emptyChairsSince(history.filter((h) => h.position_id === o.id), o.max_holders, o.created_at, nowMs),
    }));
    // The meta is over the offices found short (every office was read): a cut at ATTENTION_CAP says so.
    return { rows, meta: listMetaOf(short, ATTENTION_CAP) };
}

async function readTermsEnding(organizationId: string, nowIso: string): Promise<GovList<GovTermEnding>> {
    const until = new Date(Date.parse(nowIso) + TERM_WARNING_DAYS * DAY_MS).toISOString();
    const rows = rowsOf<HolderRow>(await liveSeatFilter(supabase.from('government_position_holders')
        .select('id, position_id, user_id, started_at, ended_at, term_ends_at')
        .eq('organization_id', organizationId)
        .lte('term_ends_at', until)
        .order('term_ends_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(ATTENTION_CAP), nowIso), 'the terms ending');
    const offices = await readOfficeRefs(organizationId, rows.map((r) => r.position_id));
    const people = await readPeople(organizationId, rows.map((r) => r.user_id));
    // Every row read is drawn, so the meta counts what is shown: 022 refuses to abolish an office while a seat in it is
    // live, and `lte` on term_ends_at already leaves out an open-ended seat.
    return {
        rows: rows.map((r) => ({
            holderId: r.id,
            office: toOfficeRef(offices.get(r.position_id)) ?? { id: r.position_id, name: '', abolished: false },
            person: toGovPerson(people.get(r.user_id)),
            termEndsAt: r.term_ends_at as string,
        })),
        meta: listMetaOf(rows, ATTENTION_CAP),
    };
}

async function readStalledBills(organizationId: string, nowIso: string): Promise<GovList<GovStalledBill>> {
    const cutoff = new Date(Date.parse(nowIso) - BILL_STALL_DAYS * DAY_MS).toISOString();
    const rows = rowsOf<{ id: number; title: string; voting_start: string }>(await supabase.from('government_legislation')
        .select('id, title, voting_start')
        .eq('organization_id', organizationId)
        .eq('status', 'Voting')
        .lte('voting_start', cutoff)
        .order('voting_start', { ascending: true })
        .order('id', { ascending: true })
        .limit(ATTENTION_CAP), 'the stalled bills');
    // "3 of 7 seats have voted" on each row, the division's own rule, exact; a read that fails says Unavailable on every
    // row (null), never 0, and never empties the list.
    let voted: Map<number, { voted: number; seats: number }> | null = null;
    if (rows.length > 0) {
        try {
            voted = await readSeatsVoted(organizationId, rows.map((r) => r.id), nowIso);
        } catch (err) {
            log.warn('government read unavailable', { organizationId, what: 'the stalled bills\' seats voted', err });
        }
    }
    return {
        rows: rows.map((r) => ({ id: r.id, title: r.title, votingStart: r.voting_start, seatsVoted: voted?.get(r.id) ?? null })),
        meta: listMetaOf(rows, ATTENTION_CAP),
    };
}

/** Elections still in progress (a flag on a settled one is not work). */
const IN_PROGRESS = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted', 'Runoff'];

async function readElectionAttention(organizationId: string, viewer?: GovViewer): Promise<{ awaitingCertification: GovList<GovElectionAttention>; flagged: GovList<GovElectionAttention> }> {
    type Row = { id: number; title: string; status: string; position_id: number | null; flag_reason: string | null; counted_at: string | null; polls_closed_at?: string | null };
    const cols = 'id, title, status, position_id, flag_reason, counted_at, polls_closed_at';
    const [counted, flagged] = await Promise.all([
        supabase.from('government_elections').select(cols)
            .eq('organization_id', organizationId).eq('status', 'Counted')
            .order('counted_at', { ascending: true }).order('id', { ascending: true }).limit(ATTENTION_CAP),
        supabase.from('government_elections').select(cols)
            .eq('organization_id', organizationId).in('status', IN_PROGRESS).not('flag_reason', 'is', null)
            .order('id', { ascending: true }).limit(ATTENTION_CAP),
    ]);
    const a = rowsOf<Row>(counted, 'the counts awaiting certification');
    const f = rowsOf<Row>(flagged, 'the flagged elections');
    const offices = await readOfficeRefs(organizationId, [...a, ...f].map((r) => r.position_id));
    // Which of these the viewer stands in, by the certify gate's own rule (standsInCount; still standing, or
    // withdrawn at or after the polls closed), so Certify is offered exactly where the server takes it. Only the
    // viewer's own rows are read; no ballot is.
    let standing: Set<number> | null = null;
    if (viewer) {
        const closedAt = new Map([...a, ...f].map((r) => [r.id, r.polls_closed_at ?? null] as const));
        const ids = [...closedAt.keys()];
        standing = new Set<number>();
        for (const chunk of chunksOf(ids)) {
            for (const c of rowsOf<{ election_id: number; withdrawn_at: string | null }>(await supabase.from('government_election_candidates')
                .select('election_id, withdrawn_at')
                .eq('organization_id', organizationId).eq('user_id', viewer.id).in('election_id', chunk)
                .order('election_id', { ascending: true }).limit(1000), 'your candidacies')) {
                if (standsInCount(c.withdrawn_at, closedAt.get(c.election_id))) standing.add(c.election_id);
            }
        }
    }
    const map = (r: Row): GovElectionAttention => ({
        id: r.id, title: r.title, status: r.status,
        office: r.position_id == null ? null : toOfficeRef(offices.get(r.position_id)),
        flagReason: r.flag_reason ?? null, countedAt: r.counted_at ?? null,
        ...(standing ? { viewerStands: standing.has(r.id) } : {}),
    });
    return { awaitingCertification: { rows: a.map(map), meta: listMetaOf(a, ATTENTION_CAP) }, flagged: { rows: f.map(map), meta: listMetaOf(f, ATTENTION_CAP) } };
}

async function countFloorBills(organizationId: string): Promise<number> {
    return countOf(await supabase.from('government_legislation').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).in('status', ['Proposed', 'Debate', 'Voting']), 'the bills on the floor');
}

async function countFloorMotions(organizationId: string): Promise<number> {
    return countOf(await supabase.from('government_motions').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).in('status', ['Open', 'Voting']), 'the open motions');
}

/**
 * The elections under way (Draft to Counted, the statuses the header has always counted as open), exact. The bundle's
 * election list is a safeFetch over the newest 50, which can neither tell "none" from a failed read nor count past its
 * window, so the header no longer counts from it.
 */
export const OPEN_ELECTION_STATUSES = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted'] as const;

async function countOpenElections(organizationId: string): Promise<number> {
    return countOf(await supabase.from('government_elections').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).in('status', [...OPEN_ELECTION_STATUSES]), 'the elections under way');
}

/**
 * The `government` bundle's three section counts (Elections, Legislation, Motions), each its own exact head count, never
 * cut at a window and never read from the bundle's lists; a count that could not be read is null (no count is drawn),
 * never 0.
 */
export async function readGovernmentFloor(organizationId: string): Promise<GovernmentFloorCounts> {
    if (!organizationId) throw new Error('readGovernmentFloor: organizationId is required');
    const [elections, bills, motions] = await Promise.all([
        block('the elections under way', organizationId, () => countOpenElections(organizationId)),
        block('the bills on the floor', organizationId, () => countFloorBills(organizationId)),
        block('the open motions', organizationId, () => countFloorMotions(organizationId)),
    ]);
    return {
        elections: elections.state === 'ok' ? elections.data : null,
        bills: bills.state === 'ok' ? bills.data : null,
        motions: motions.state === 'ok' ? motions.data : null,
    };
}

async function countOrdersInForce(organizationId: string, nowIso: string): Promise<number> {
    return countOf(await supabase.from('government_orders').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('status', 'active')
        .or(`expires_at.is.null,expires_at.gt.${quotedInstant(nowIso)}`), 'the orders in force');
}

/**
 * The last DECIDED_COUNT decisions across the instruments: an election certified or voided, a bill passed, failed,
 * vetoed, repealed or amended, a motion passed or failed, an order issued or revoked. A Draft never; a decision is
 * read from each source's newest DECIDED_COUNT, so the merge holds the true newest. One source failing fails the block
 * (the newest five cannot be known without it).
 */
export async function readDecided(organizationId: string): Promise<GovDecided[]> {
    if (!organizationId) throw new Error('readDecided: organizationId is required');
    const n = DECIDED_COUNT;
    const [elections, bills, motions, issued, revoked] = await Promise.all([
        supabase.from('government_elections').select('id, title, status, concluded_at')
            .eq('organization_id', organizationId).in('status', ['Concluded', 'Void']).not('concluded_at', 'is', null)
            .order('concluded_at', { ascending: false }).order('id', { ascending: false }).limit(n),
        // A settled bill is never edited (only its author's Draft), so its last change IS its decision.
        supabase.from('government_legislation').select('id, title, status, updated_at')
            .eq('organization_id', organizationId).in('status', ['Passed', 'Failed', 'Vetoed', 'Repealed', 'Amended'])
            .order('updated_at', { ascending: false }).order('id', { ascending: false }).limit(n),
        supabase.from('government_motions').select('id, title, status, concluded_at')
            .eq('organization_id', organizationId).in('status', ['Passed', 'Failed']).not('concluded_at', 'is', null)
            .order('concluded_at', { ascending: false }).order('id', { ascending: false }).limit(n),
        supabase.from('government_orders').select('id, title, issued_at')
            .eq('organization_id', organizationId).neq('status', 'draft').not('issued_at', 'is', null)
            .order('issued_at', { ascending: false }).order('id', { ascending: false }).limit(n),
        supabase.from('government_orders').select('id, title, revoked_at')
            .eq('organization_id', organizationId).eq('status', 'revoked').not('revoked_at', 'is', null)
            .order('revoked_at', { ascending: false }).order('id', { ascending: false }).limit(n),
    ]);
    const out: GovDecided[] = [];
    for (const r of rowsOf<{ id: number; title: string; status: string; concluded_at: string }>(elections, 'the decided elections')) {
        out.push({ kind: 'election', id: r.id, title: r.title, outcome: r.status, at: r.concluded_at });
    }
    for (const r of rowsOf<{ id: number; title: string; status: string; updated_at: string }>(bills, 'the decided bills')) {
        out.push({ kind: 'bill', id: r.id, title: r.title, outcome: r.status, at: r.updated_at });
    }
    for (const r of rowsOf<{ id: number; title: string; status: string; concluded_at: string }>(motions, 'the decided motions')) {
        out.push({ kind: 'motion', id: r.id, title: r.title, outcome: r.status, at: r.concluded_at });
    }
    for (const r of rowsOf<{ id: string; title: string; issued_at: string }>(issued, 'the issued orders')) out.push({ kind: 'order', id: r.id, title: r.title, outcome: 'Issued', at: r.issued_at });
    for (const r of rowsOf<{ id: string; title: string; revoked_at: string }>(revoked, 'the revoked orders')) out.push({ kind: 'order', id: r.id, title: r.title, outcome: 'Revoked', at: r.revoked_at });
    return out
        .filter((d) => Number.isFinite(Date.parse(d.at)))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, n);
}

/**
 * The government and its live structure, strictly: the Overview's columns, and the one read that may say "no government
 * yet" (the `government` bundle reads through safeFetch and cannot tell a failure from an absence). Branches and offices
 * are the LIVE ones (an office in an abolished branch is history, not structure); seats are live by liveSeatFilter's rule;
 * people are hydrated by their own org-scoped read. Exact, or it throws (the block is unavailable).
 *
 * The government, its branches and its offices are read together (a failure of one is still the one thrown, in that order,
 * and the others' statements are spent), then the seats beside the hand-seat rule, then the people. On an Overview the
 * offices and seats are the ones Vacancies reads.
 */
export async function readStructure(organizationId: string, nowIso: string, viewer?: GovViewer, shared?: LiveSeatReads): Promise<GovStructure> {
    if (!organizationId) throw new Error('readStructure: organizationId is required');
    const configRead = startRead(async () => oneOf<{ name: string | null; description: string | null; government_type: string | null; created_at: string | null }>(await supabase
        .from('government_configs')
        .select('name, description, government_type, created_at')
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the government'));
    const branchRead = startRead(() => readExactlyById<BranchRow, GovQuery>("the government's branches", BRANCH_CAP, 'government_branches',
        'id, name, archived_at, branch_type, icon, sort_order',
        (q) => q.eq('organization_id', organizationId).is('archived_at', null)));
    const liveRead = shared?.live ?? startRead(() => readLiveOffices(organizationId));
    const config = await configRead;
    const branchRows = (await branchRead).sort(byStoredOrder);
    const { offices } = await liveRead;
    const seatRead = shared?.seats ?? startRead(() => readLiveSeatRows(organizationId, offices.map((o) => o.id), nowIso));
    // Whether THIS viewer may seat by hand in each office (the delegation rule); null when it could not be read.
    const handSeatRead = startRead(() => handSeatOf(organizationId, viewer, offices));
    const seats = await seatRead;
    const people = await readPeople(organizationId, seats.map((s) => s.user_id));
    const handSeat = await handSeatRead;
    const seatsOf = new Map<number, HolderRow[]>();
    for (const s of seats) seatsOf.set(s.position_id, [...(seatsOf.get(s.position_id) ?? []), s]);
    const glyph = (v: string | null | undefined): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
    const toOffice = (o: OfficeRow): GovStructureOffice => ({
        id: o.id,
        name: o.name ?? '',
        icon: glyph(o.icon),
        fillMethod: o.fill_method,
        maxHolders: o.max_holders,
        termLengthDays: o.term_length_days ?? null,
        apex: isApexPosition(o),
        mayHandSeat: handSeat?.get(o.id) ?? null,
        powers: {
            propose: o.can_propose_legislation === true,
            vote: o.can_vote_legislation === true,
            veto: o.can_veto_legislation === true,
            call: o.can_call_elections === true,
            issue: o.can_issue_orders === true,
            judge: o.can_judge === true,
        },
        holders: (seatsOf.get(o.id) ?? [])
            .sort((x, y) => Date.parse(x.started_at) - Date.parse(y.started_at) || x.id - y.id)
            .map((s) => ({ holderId: s.id, person: toGovPerson(people.get(s.user_id)), startedAt: s.started_at, termEndsAt: s.term_ends_at ?? null })),
    });
    return {
        government: config
            ? { name: config.name ?? null, description: config.description ?? null, type: config.government_type ?? null, foundedAt: config.created_at ?? null }
            : null,
        branches: branchRows.map((b) => ({
            id: b.id,
            name: b.name ?? '',
            branchType: b.branch_type ?? 'Custom',
            icon: glyph(b.icon),
            offices: offices.filter((o) => o.branch_id === b.id).map(toOffice),
        })),
        unbranched: offices.filter((o) => o.branch_id == null).map(toOffice),
    };
}

/** The floor's open cases for this viewer: null while Justice is off, unavailable when the mode or the count could not be read. */
async function readFloorCases(organizationId: string, viewer: GovViewer): Promise<GovBlock<number> | null> {
    let mode: string;
    try {
        mode = (await readJusticeSetting(organizationId)).mode;
    } catch {
        return UNAVAILABLE;
    }
    if (mode === 'off') return null;
    return block('the open cases', organizationId, () => countReadableHearings(organizationId, viewer));
}

/** `gov_overview`. With a viewer, each election waiting on an officer says whether that viewer stands in it. */
export async function readGovOverview(organizationId: string, viewer?: GovViewer): Promise<GovOverview> {
    if (!organizationId) throw new Error('readGovOverview: organizationId is required');
    const nowIso = new Date().toISOString();
    const liveSeats = startLiveSeatReads(organizationId, nowIso);
    const [vacancies, termsEnding, stalledBills, elections, bills, motions, orders, decided, structure, cases, justice] = await Promise.all([
        block('the vacant seats', organizationId, () => readVacancies(organizationId, nowIso, liveSeats)),
        block('the terms ending', organizationId, () => readTermsEnding(organizationId, nowIso)),
        block('the stalled bills', organizationId, () => readStalledBills(organizationId, nowIso)),
        block('the elections needing an officer', organizationId, () => readElectionAttention(organizationId, viewer)),
        block('the bills on the floor', organizationId, () => countFloorBills(organizationId)),
        block('the open motions', organizationId, () => countFloorMotions(organizationId)),
        block('the orders in force', organizationId, () => countOrdersInForce(organizationId, nowIso)),
        block('the decisions', organizationId, () => readDecided(organizationId)),
        block('the structure', organizationId, () => readStructure(organizationId, nowIso, viewer, liveSeats)),
        // A closed hearing only when they are in it. A mode that could not be read is unavailable.
        viewer ? readFloorCases(organizationId, viewer) : Promise.resolve(null),
        // The court's attention rows, for whoever holds the act: judgment due (or a panel draft to sign), an owed unseat,
        // revoke or void.
        viewer ? block('the court', organizationId, async () => {
            const [owed, desk] = await Promise.all([readJusticeOwed(organizationId, viewer), readJusticeDeskRows(organizationId, viewer)]);
            return { judgmentDue: owed.filter((o) => o.kind === 'judgment' || o.kind === 'sign'), desk };
        }) : Promise.resolve(undefined),
    ]);
    const overview: GovOverview = { vacancies, termsEnding, stalledBills, elections, floor: { bills, motions, orders }, decided, structure };
    if (cases !== null) overview.floor.cases = cases;
    else if (viewer) overview.floor.cases = null;
    if (justice) overview.justice = justice;
    return overview;
}
