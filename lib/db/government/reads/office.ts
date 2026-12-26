// An office's record. What it is and how it is filled; who holds it now, since when, until when, who seated them by hand
// or the election that did, with its figures; who held it before, each in the end-reason vocabulary (legacy free text
// reads Ended; never who removed someone or why); its orders in force; and what it carries (its seat powers and the
// permissions it names). ONE 404 for a missing or another org's id; an abolished office is still a record ("Abolished").
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { isApexPosition, liveSeatFilter } from '../internal.js';
import { listMetaOf } from '../../../listMeta.js';
import { isSeatLive } from '../../../governmentReadTime.js';
import { effectiveOfficeGrants } from '../../../officeGrants.js';
import { endReasonOf, turnoutOf, type GovList, type GovOffice, type GovOfficeHistoryRow, type GovOfficeHolder } from '../../../governmentReads.js';
import { readGrantingPolicy } from '../../officeGrants.js';
import { block, log, oneOf, readPeople, rowsOf, toGovPerson, type GovViewer } from './common.js';
import { countVoters, electorateOf } from './records.js';
import { readOrdersPage } from './orders.js';
import { emptyChairsSince } from './overview.js';
import { grantableNamesOf, handSeatOf } from './handSeat.js';

/** The office's past seats on its record: the newest this many, said when cut. */
export const OFFICE_HISTORY_ROWS = 200;
/** Unrecorded lapses one office may have before its history is refused rather than trusted. */
const LAPSED_CAP = 100;
/** An office's live seats one record holds (an office this size is refused rather than trusted). */
const LIVE_SEAT_CAP = 1_000;
/** Its orders in force on the record (the Orders page lists them all). */
const OFFICE_ORDERS = 25;

/** An office's whole seat history the empty-chair replay will read; past it each chair says Vacant only. */
const EMPTY_CHAIR_HISTORY_CAP = 10_000;

const OFFICE_COLS = 'id, name, description, fill_method, term_length_days, max_holders, created_at, archived_at, branch_id, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, can_issue_orders, can_judge, permissions_granted, icon';

interface OfficeRow {
    icon?: string | null;
    id: number; name: string | null; description: string | null; fill_method: string; term_length_days: number | null;
    max_holders: number; created_at: string; archived_at: string | null; branch_id: number | null;
    can_propose_legislation: boolean | null; can_vote_legislation: boolean | null; can_veto_legislation: boolean | null;
    can_call_elections: boolean | null; can_issue_orders: boolean | null; can_judge?: boolean | null; permissions_granted: string[] | null;
}

interface SeatRow {
    id: number; user_id: number; appointed_by_id: number | null; election_id: number | null;
    started_at: string; term_ends_at: string | null; ended_at: string | null; end_reason: string | null;
}

const SEAT_COLS = 'id, user_id, appointed_by_id, election_id, started_at, term_ends_at, ended_at, end_reason';

const pctOf = (v: number | string | null | undefined): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

async function readHolders(organizationId: string, officeId: number, nowIso: string): Promise<GovOfficeHolder[]> {
    const seats = await readExactly<SeatRow>("the office's seats", LIVE_SEAT_CAP,
        () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', officeId), nowIso),
        (from, to) => liveSeatFilter(supabase.from('government_position_holders').select(SEAT_COLS)
            .eq('organization_id', organizationId).eq('position_id', officeId)
            .order('started_at', { ascending: true }).order('id', { ascending: true }).range(from, to), nowIso));
    const people = await readPeople(organizationId, seats.flatMap((s) => [s.user_id, s.appointed_by_id]));

    // The mandate: the election that seated each elected holder, and their own figures in it. In-org reads only.
    const electionIds = [...new Set(seats.map((s) => s.election_id).filter((id): id is number => typeof id === 'number'))];
    type SeatingElection = { id: number; title: string; total_votes_cast: number | null; status: string; eligible_voter_count: number | null };
    const elections = new Map<number, SeatingElection>();
    const results = new Map<string, { vote_count: number | null; vote_percentage: number | string | null }>();
    const turnouts = new Map<number, number | null>();
    if (electionIds.length > 0) {
        for (const e of rowsOf<SeatingElection>(await supabase.from('government_elections')
            .select('id, title, total_votes_cast, status, eligible_voter_count')
            .eq('organization_id', organizationId)
            .in('id', electionIds)
            .order('id', { ascending: true })
            .limit(electionIds.length), 'the elections that seated them')) elections.set(e.id, e);
        const userIds = [...new Set(seats.map((s) => s.user_id))];
        for (const c of rowsOf<{ election_id: number; user_id: number; vote_count: number | null; vote_percentage: number | string | null }>(await supabase.from('government_election_candidates')
            .select('election_id, user_id, vote_count, vote_percentage')
            .eq('organization_id', organizationId)
            .in('election_id', electionIds)
            .in('user_id', userIds)
            .order('id', { ascending: true })
            .limit(1000), 'their results')) results.set(`${c.election_id}:${c.user_id}`, c);
        // The seating election's turnout, its voters (an exact head count of the registry) over its electorate (the
        // snapshot; turnoutOf), each election once. One that cannot be told is null, never a guess or 0.
        await Promise.all([...elections.values()].map(async (e) => {
            try {
                const [voters, { electorate, source }] = await Promise.all([countVoters(organizationId, e.id), electorateOf(organizationId, e)]);
                turnouts.set(e.id, turnoutOf(voters, electorate, source, null).percent);
            } catch (err) {
                log.warn('government read unavailable', { organizationId, what: 'a seating election\'s turnout', electionId: e.id, err });
                turnouts.set(e.id, null);
            }
        }));
    }
    return seats.map((s) => {
        const e = s.election_id == null ? undefined : elections.get(s.election_id);
        const r = s.election_id == null ? undefined : results.get(`${s.election_id}:${s.user_id}`);
        return {
            holderId: s.id,
            person: toGovPerson(people.get(s.user_id)),
            startedAt: s.started_at,
            termEndsAt: s.term_ends_at ?? null,
            appointedBy: s.appointed_by_id == null ? null : toGovPerson(people.get(s.appointed_by_id)),
            mandate: e ? { electionId: e.id, title: e.title, votes: r?.vote_count ?? null, percent: pctOf(r?.vote_percentage), ballotsCast: e.total_votes_cast ?? null, turnout: turnouts.get(e.id) ?? null } : null,
        };
    });
}

/**
 * Who held it before: every seat that ended, newest end first, and every seat whose recorded term has run out (ended
 * at that term, read as "Term ended" whether or not the clock has written it down). The reason is the vocabulary word,
 * never the stored text, and never who acted.
 */
async function readHistory(organizationId: string, officeId: number, nowIso: string): Promise<GovList<GovOfficeHistoryRow>> {
    const nowMs = Date.parse(nowIso);
    const [ended, lapsed] = await Promise.all([
        supabase.from('government_position_holders').select(SEAT_COLS)
            .eq('organization_id', organizationId).eq('position_id', officeId).not('ended_at', 'is', null)
            .order('ended_at', { ascending: false }).order('id', { ascending: false }).limit(OFFICE_HISTORY_ROWS),
        // Open rows past their recorded term (a lapse the hourly clock has not written down yet: a handful at most).
        supabase.from('government_position_holders').select(SEAT_COLS)
            .eq('organization_id', organizationId).eq('position_id', officeId).is('ended_at', null)
            .not('term_ends_at', 'is', null).lte('term_ends_at', nowIso)
            .order('term_ends_at', { ascending: false }).order('id', { ascending: false }).limit(LAPSED_CAP),
    ]);
    const endedRows = rowsOf<SeatRow>(ended, "the office's history");
    const lapsedAll = rowsOf<SeatRow>(lapsed, "the office's history");
    // Refused rather than trusted: so many unrecorded lapses means the clock is not running, and a cut here would hide some.
    if (lapsedAll.length >= LAPSED_CAP) throw new Error('office history: too many unrecorded lapses to read whole');
    const lapsedRows = lapsedAll.filter((s) => !isSeatLive(s, nowMs));
    const merged = [...endedRows.map((s) => ({ s, endedAt: s.ended_at as string, lapsed: false })),
        ...lapsedRows.map((s) => ({ s, endedAt: s.term_ends_at as string, lapsed: true }))]
        .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt) || b.s.id - a.s.id);
    const people = await readPeople(organizationId, merged.map((m) => m.s.user_id));
    // The recorded leg is the one a window can cut; the lapsed leg is read whole (above), so the meta is the recorded leg's.
    const meta = listMetaOf(endedRows, OFFICE_HISTORY_ROWS, (s) => s.ended_at);
    return {
        rows: merged.map(({ s, endedAt, lapsed: isLapsed }) => ({
            holderId: s.id,
            person: toGovPerson(people.get(s.user_id)),
            startedAt: s.started_at,
            endedAt,
            reason: isLapsed ? 'term_ended' : endReasonOf(s.end_reason),
        })),
        meta,
    };
}

/**
 * When each empty chair of a live office was left empty, oldest first: the Overview's replay (emptyChairsSince) over every
 * seat the office ever had, read exactly. A history too large to read whole throws (the block is unavailable: each chair
 * says Vacant only, never a guessed 0).
 */
async function readEmptySince(organizationId: string, office: { id: number; max_holders: number; created_at: string }, nowIso: string): Promise<string[]> {
    const history = await readExactly<{ id: number; position_id: number; user_id: number; started_at: string; ended_at: string | null; term_ends_at: string | null }>("the office's seats", EMPTY_CHAIR_HISTORY_CAP,
        () => supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', office.id),
        (from, to) => supabase.from('government_position_holders')
            .select('id, position_id, user_id, started_at, ended_at, term_ends_at')
            .eq('organization_id', organizationId).eq('position_id', office.id)
            .order('id', { ascending: true }).range(from, to));
    return emptyChairsSince(history, office.max_holders, office.created_at, Date.parse(nowIso));
}

/**
 * Which of the office's named permissions are in force for this org now, decided here (never on the client): the org's
 * office policy is on and releases the name, and Government is on (lib/db/officeGrants.ts readGrantingPolicy, the
 * resolver's own read). A policy or switch that cannot be read throws (the block is unavailable, never "not in force").
 * An ABOLISHED office confers nothing (the resolver skips an archived office, lib/db/officeGrants.ts), whatever it names.
 */
async function readGrantsInForce(organizationId: string, named: readonly string[], abolished: boolean): Promise<{ on: boolean; inForce: string[] }> {
    const policy = await readGrantingPolicy(organizationId);
    if (!policy.ok) throw new Error('office grants: the policy could not be read');
    if (!policy.on) return { on: false, inForce: [] };
    return { on: true, inForce: abolished ? [] : effectiveOfficeGrants(named, policy.released) };
}

/** A named permission's words from the catalogue (the platform's own list, not a tenant's): its description, by name. */
const GRANT_LABELS_CAP = 200;
async function readGrantLabels(named: readonly string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    if (named.length === 0) return out;
    for (const r of rowsOf<{ name: string; description: string | null }>(await supabase.from('permissions')
        .select('name, description')
        .in('name', named.slice(0, GRANT_LABELS_CAP))
        .order('id', { ascending: true })
        .limit(GRANT_LABELS_CAP), 'the permission catalogue')) {
        const words = typeof r.description === 'string' ? r.description.trim() : '';
        if (words !== '') out[r.name] = words;
    }
    return out;
}

/** `gov_office`: the record, or null (ONE 404). */
export async function readOfficeRecord(organizationId: string, viewer: GovViewer, officeId: number): Promise<GovOffice | null> {
    if (!organizationId) throw new Error('readOfficeRecord: organizationId is required');
    if (!Number.isSafeInteger(officeId) || officeId <= 0) return null;
    const row = oneOf<OfficeRow>(await supabase.from('government_positions')
        .select(OFFICE_COLS)
        .eq('id', officeId)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the office');
    if (!row) return null;
    const branch = row.branch_id == null ? null : oneOf<{ id: number; name: string | null; branch_type: string; archived_at: string | null }>(await supabase.from('government_branches')
        .select('id, name, branch_type, archived_at')
        .eq('id', row.branch_id)
        .eq('organization_id', organizationId)
        .maybeSingle(), "the office's branch");

    const nowIso = new Date().toISOString();
    const abolished = row.archived_at != null || branch?.archived_at != null;
    const namedGrants = grantableNamesOf(row.permissions_granted);
    const [holders, history, ordersInForce, emptySince, grants, grantLabels, handSeat] = await Promise.all([
        block("the office's holders", organizationId, () => readHolders(organizationId, row.id, nowIso)),
        block("the office's history", organizationId, () => readHistory(organizationId, row.id, nowIso)),
        block("the office's orders in force", organizationId, async () => {
            const page = await readOrdersPage(organizationId, viewer, { scope: 'in_force', limit: OFFICE_ORDERS, cursor: null, officeId: row.id });
            return { rows: page.rows, meta: page.meta };
        }),
        // An abolished office seats nobody: it has no empty chair to date.
        abolished ? Promise.resolve(null) : block("the office's empty chairs", organizationId, () => readEmptySince(organizationId, row, nowIso)),
        block("the office's grants in force", organizationId, () => readGrantsInForce(organizationId, namedGrants, abolished)),
        block('the permission catalogue', organizationId, () => readGrantLabels(namedGrants)),
        // Never asked of an abolished office (it seats nobody).
        abolished ? Promise.resolve(null) : handSeatOf(organizationId, viewer, [row]),
    ]);
    return {
        office: {
            id: row.id,
            name: row.name ?? '',
            description: row.description ?? null,
            fillMethod: row.fill_method,
            termLengthDays: row.term_length_days ?? null,
            maxHolders: row.max_holders,
            createdAt: row.created_at,
            state: abolished ? 'abolished' : 'live',
            abolishedAt: row.archived_at ?? branch?.archived_at ?? null,
            branch: branch ? { id: branch.id, name: branch.name ?? '', branchType: branch.branch_type, abolished: branch.archived_at != null } : null,
            icon: typeof row.icon === 'string' && row.icon.trim() !== '' ? row.icon : null,
        },
        holders,
        emptySince,
        history,
        ordersInForce,
        carries: {
            powers: {
                propose: row.can_propose_legislation === true,
                vote: row.can_vote_legislation === true,
                veto: row.can_veto_legislation === true,
                call: row.can_call_elections === true,
                issue: row.can_issue_orders === true,
                judge: row.can_judge === true,
            },
            namedGrants,
            apex: isApexPosition(row),
            grants,
            grantLabels,
        },
        mayHandSeat: abolished ? false : handSeat?.get(row.id) ?? null,
    };
}
