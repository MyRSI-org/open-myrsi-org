// =============================================================================
// `marketplace:contracts` and what every contract read shares
// =============================================================================
// A contract has no organization_id of its own: it names a seller side and a buyer side, each a member or an org, each
// in its own org (036). So every contract read here is bounded in SQL by the caller's org on a side column:
//   - `mine`: the viewer's own MEMBER side (their id, in their org, the side not an org's);
//   - `org`: the org's side (the side an org's, that org ours), for a member who may act for it (sides.ts mayActForOrg:
//     a role holder of marketplace:sell_as_org, never the system Client role by id); anyone else is NOT_FOR_ORG;
//   - a by-id read (./contractPage.ts, ./thread.ts): either side's org ours, then the side rule (sides.ts standingOn),
//     else the ONE 404.
// The list's filter (scope and status band) is entirely in SQL, so the page carries listMetaOf; the band counts are exact
// head counts over the same scope, and a count that could not be read is `unavailable`, never 0. The keyset is the
// proposal time then the id, newest first, at most CONTRACTS_PAGE_MAX. The other side is a face (./traders.ts): a foreign
// member the guest label, never an id. Reads never re-check reach: a live contract reads after a trade term drops.
// Strict: a failed row read throws.

import { supabase, handleSupabaseError } from '../../common.js';
import { chunksOf, countExactly } from '../../exactReads.js';
import { log as baseLog } from '../../../log.js';
import { containsForOr, quoteFilterValue, requireIntId, requireUuid } from '../../../pgrest.js';
import { listMetaOf } from '../../../listMeta.js';
import { contractRef, type ContractSide } from '../../../marketplace.js';
import {
    CONTRACT_BANDS, CONTRACT_BAND_STATUSES, CONTRACTS_PAGE_MAX,
    type ContractBand, type ContractCursor, type ContractRail, type ContractRow, type ContractScope, type ContractsPage,
    type ContractStanding, type MarketplaceBlock, type TraderFace,
} from '../../../marketplaceReads.js';
import { mayActForOrg, marketplaceRefusal, recordGone, sideIsOrg, standingOn, type ContractSideColumns } from '../sides.js';
import { isStage } from '../stages.js';
import { facesFor, faceKey, type TraderRef } from './traders.js';

const log = baseLog.child({ module: 'db.marketplace.reads.contracts' });

/**
 * Every column a contract read answers from, the list's and the page's alike (read parity: the page reuses this const,
 * tests/marketplaceReadParity.test.ts). No account, stock link or desk stamp: the money is read from the ledger pair.
 */
export const CONTRACT_READ_COLS = 'id, listing_id, seller_id, seller_org_id, seller_is_org, seller_org_name, buyer_id, buyer_org_id, '
    + 'buyer_is_org, buyer_org_name, kind, title, quantity, agreed_price_uec, terms_note, status, proposed_at, accepted_at, '
    + 'delivered_at, completed_at, cancelled_at, cancel_reason, blueprint_id, updated_at';

export interface ContractReadRow extends ContractSideColumns {
    id: string;
    listing_id: string | null;
    seller_is_org: boolean;
    buyer_is_org: boolean;
    seller_org_name: string | null;
    buyer_org_name: string | null;
    kind: string;
    title: string;
    quantity: number | null;
    agreed_price_uec: number | null;
    terms_note: string | null;
    status: string;
    proposed_at: string;
    accepted_at: string | null;
    delivered_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
    cancel_reason: string | null;
    blueprint_id: number | null;
    updated_at: string;
}

/** Contracts the org is a side of at all (either org column): the outer bound of every by-id contract read. */
export const partyOrgFilter = (organizationId: string): string => {
    const o = requireUuid(organizationId, 'organizationId');
    return `seller_org_id.eq.${o},buyer_org_id.eq.${o}`;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One contract the viewer is a party to, with where they stand: read with the list's columns, bounded in SQL by our org
 * on a side, then the side rule (sides.ts standingOn: their member side, or an org side of their org they may act for,
 * never the system Client role by id). Missing, another org's, or not theirs: the ONE 404, whichever. Reach is never
 * re-checked (1j). Strict: a failed read throws.
 */
export async function partyContract(organizationId: string, userId: number, contractId: unknown): Promise<{ row: ContractReadRow; standing: ContractStanding }> {
    if (!organizationId) throw new Error('partyContract: organizationId is required');
    if (typeof contractId !== 'string' || !UUID_RE.test(contractId)) throw recordGone(organizationId, { userId });
    const { data, error } = await supabase.from('marketplace_contracts')
        .select(CONTRACT_READ_COLS)
        .eq('id', contractId)
        .or(partyOrgFilter(organizationId))
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the contract' });
    const row = data as unknown as ContractReadRow | null;
    const standing = row && row.id === contractId ? await standingOn(row, userId, organizationId) : null;
    if (!row || !standing) throw recordGone(organizationId, { contractId, userId });
    return { row, standing };
}

/** The viewer's own member side: their id, in their org, on a side that is not an org's. */
const mineFilter = (organizationId: string, userId: number): string => {
    const o = requireUuid(organizationId, 'organizationId');
    const u = requireIntId(userId, 'userId');
    return `and(seller_is_org.eq.false,seller_id.eq.${u},seller_org_id.eq.${o}),and(buyer_is_org.eq.false,buyer_id.eq.${u},buyer_org_id.eq.${o})`;
};

/** The org's own side: a side that is an org's, that org ours. */
export const orgSideFilter = (organizationId: string): string => {
    const o = requireUuid(organizationId, 'organizationId');
    return `and(seller_is_org.eq.true,seller_org_id.eq.${o}),and(buyer_is_org.eq.true,buyer_org_id.eq.${o})`;
};

/** The rows strictly after a keyset position, newest first (or oldest first with `asc`). */
const keysetFilter = (c: ContractCursor, asc: boolean): string => {
    const t = quoteFilterValue(c.proposedAt);
    const id = quoteFilterValue(c.id);
    const op = asc ? 'gt' : 'lt';
    return `proposed_at.${op}.${t},and(proposed_at.eq.${t},id.${op}.${id})`;
};

const byKeyset = (asc: boolean) => (a: ContractReadRow, b: ContractReadRow): number => {
    const d = a.proposed_at < b.proposed_at ? -1 : a.proposed_at > b.proposed_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    return asc ? d : -d;
};

export interface ContractListQuery {
    /** The scope's SQL filter (mineFilter, orgSideFilter). */
    scope: string;
    statuses: readonly string[] | null;
    after?: ContractCursor;
    limit: number;
    /** Oldest first (Org trades' offers); newest first otherwise. */
    asc?: boolean;
}

/** One keyset page of contracts in a scope. Strict: a failed read throws. */
export async function contractRowsPage(q: ContractListQuery): Promise<ContractReadRow[]> {
    const asc = q.asc === true;
    let query = supabase.from('marketplace_contracts').select(CONTRACT_READ_COLS).or(q.scope);
    if (q.statuses) query = query.in('status', [...q.statuses]);
    if (q.after) query = query.or(keysetFilter(q.after, asc));
    const { data, error } = await query
        .order('proposed_at', { ascending: asc })
        .order('id', { ascending: asc })
        .limit(q.limit);
    handleSupabaseError({ error, message: 'Failed to read the contracts' });
    return ((data ?? []) as unknown as ContractReadRow[]).slice().sort(byKeyset(asc));
}

/** The next keyset position: the last row's, when the page came back full; null at the end. */
export const contractCursorOf = (rows: readonly ContractReadRow[], limit: number): ContractCursor | null => {
    const last = rows[rows.length - 1];
    return rows.length >= limit && last ? { proposedAt: last.proposed_at, id: last.id } : null;
};

/** An exact head count of the scope in these statuses, or a throw. */
export const countContracts = (scope: string, statuses: readonly string[], what: string): Promise<number> =>
    countExactly(what, () => supabase.from('marketplace_contracts').select('id', { count: 'exact', head: true }).or(scope).in('status', [...statuses]));

// ── The rail ─────────────────────────────────────────────────────────────────

/** A contract's milestone rows: v15's 20 plain milestones and 12 stages, with room (stages.ts). */
const MILESTONE_ROWS_PER_CONTRACT = 50;
/** Contracts per stage read, so one read never asks for more than 500 rows. */
const RAIL_CHUNK = 10;

interface RailStageRow { contract_id: string; quantity: number | null; amount_uec: number | null; delivered_at: string | null; received_at: string | null }

/** Each contract's stage counts (plain milestones left out), read in chunks under the row ceiling. Strict. */
export async function railStagesOf(contractIds: readonly string[]): Promise<Map<string, ContractRail['stages']>> {
    const out = new Map<string, ContractRail['stages']>();
    for (const id of contractIds) out.set(id, { total: 0, delivered: 0, received: 0 });
    for (const chunk of chunksOf([...out.keys()], RAIL_CHUNK)) {
        // The milestones table has no org column: these contracts were read in the caller's org scope.
        const { data, error } = await supabase.from('marketplace_contract_milestones')
            .select('id, contract_id, quantity, amount_uec, delivered_at, received_at')
            .in('contract_id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length * MILESTONE_ROWS_PER_CONTRACT);
        handleSupabaseError({ error, message: 'Failed to read the contracts' });
        for (const s of (data ?? []) as RailStageRow[]) {
            const counts = out.get(s.contract_id);
            if (!counts || !isStage(s)) continue;
            counts.total += 1;
            if (s.delivered_at) counts.delivered += 1;
            if (s.received_at) counts.received += 1;
        }
    }
    return out;
}

// ── Faces ────────────────────────────────────────────────────────────────────

const sideOrgOf = (row: ContractReadRow, side: ContractSide): string | null => (side === 'seller' ? row.seller_org_id : row.buyer_org_id);
const frozenNameOf = (row: ContractReadRow, side: ContractSide): string | null => (side === 'seller' ? row.seller_org_name : row.buyer_org_name);

/** A side as a trader reference, or null when its org has left the platform. */
export function sideRefOf(row: ContractReadRow, side: ContractSide): TraderRef | null {
    const orgId = sideOrgOf(row, side);
    if (!orgId) return null;
    const isOrg = sideIsOrg(row, side);
    return { orgId, isOrg, memberId: isOrg ? null : (side === 'seller' ? row.seller_id : row.buyer_id) };
}

/** Each side's face for the viewer, keyed `<contractId>:<side>`. A gone org's side is its frozen name. Strict. */
export async function sideFacesOf(viewerOrgId: string, wanted: ReadonlyArray<{ row: ContractReadRow; side: ContractSide }>): Promise<Map<string, TraderFace>> {
    const refs: TraderRef[] = [];
    for (const w of wanted) {
        const ref = sideRefOf(w.row, w.side);
        if (ref) refs.push(ref);
    }
    const faces = await facesFor(viewerOrgId, refs);
    const out = new Map<string, TraderFace>();
    for (const w of wanted) {
        const ref = sideRefOf(w.row, w.side);
        const face = ref ? faces.get(faceKey(ref)) : { kind: 'gone' as const, name: frozenNameOf(w.row, w.side) };
        if (!face) throw new Error('The contract\'s sides could not be named');
        out.set(`${w.row.id}:${w.side}`, face);
    }
    return out;
}

// ── The list ─────────────────────────────────────────────────────────────────

export interface ContractsQuery {
    scope: ContractScope;
    band?: ContractBand;
    after?: ContractCursor;
    limit?: number;
    /** False: no band is counted (the navigation's "any live work?" ask reads the row alone, lib/marketplaceLiveWork.ts). */
    counts?: false;
}

/** A page asked with `counts: false`: its counts say skipped, which no screen draws as a number. */
export type UncountedContractsPage = Omit<ContractsPage, 'counts'> & { counts: { state: 'skipped' } };

const other = (side: ContractSide): ContractSide => (side === 'seller' ? 'buyer' : 'seller');

/** The side a row of this scope has the viewer on (the scope's SQL put it there). */
function standingIn(row: ContractReadRow, scope: ContractScope, organizationId: string, userId: number): ContractStanding {
    if (scope === 'org') {
        return { side: row.seller_is_org === true && row.seller_org_id === organizationId ? 'seller' : 'buyer', asOrg: true };
    }
    const seller = row.seller_is_org !== true && row.seller_id === userId && row.seller_org_id === organizationId;
    return { side: seller ? 'seller' : 'buyer', asOrg: false };
}

/** Rows as the list draws them: the rail and the other side's face. Strict. */
export async function contractRowsOf(organizationId: string, rows: readonly ContractReadRow[], standingOf: (row: ContractReadRow) => ContractStanding): Promise<ContractRow[]> {
    const standings = rows.map(standingOf);
    const [rails, faces] = await Promise.all([
        railStagesOf(rows.map((r) => r.id)),
        sideFacesOf(organizationId, rows.map((row, i) => ({ row, side: other(standings[i].side) }))),
    ]);
    return rows.map((r, i) => ({
        id: r.id,
        reference: contractRef(r.id),
        title: r.title,
        kind: r.kind,
        status: r.status,
        rail: { status: r.status, stages: rails.get(r.id) ?? { total: 0, delivered: 0, received: 0 } },
        standing: standings[i],
        counterparty: faces.get(`${r.id}:${other(standings[i].side)}`) as TraderFace,
        quantity: r.quantity,
        totalUec: r.agreed_price_uec,
        proposedAt: r.proposed_at,
        updatedAt: r.updated_at,
    }));
}

/** The scope's SQL filter for this viewer, refusing `org` to anyone who may not act for the org (NOT_FOR_ORG). */
export async function scopeFilterFor(organizationId: string, userId: number, scope: ContractScope): Promise<string> {
    if (scope === 'mine') return mineFilter(organizationId, userId);
    if (!(await mayActForOrg(organizationId, userId))) throw marketplaceRefusal(organizationId, 'NOT_FOR_ORG', { userId });
    return orgSideFilter(organizationId);
}

/** Every band's exact count over the scope; `unavailable` when any could not be read (never 0). */
async function bandCountsOf(scope: string): Promise<MarketplaceBlock<Record<ContractBand, number>>> {
    try {
        const counted = await Promise.all(CONTRACT_BANDS.map((b) => countContracts(scope, CONTRACT_BAND_STATUSES[b], `the ${b} contracts`)));
        const data = {} as Record<ContractBand, number>;
        CONTRACT_BANDS.forEach((b, i) => { data[b] = counted[i]; });
        return { state: 'ok', data };
    } catch (err) {
        log.warn('marketplace contract counts unavailable', { err });
        return { state: 'unavailable' };
    }
}

/**
 * `marketplace:contracts { scope, band, after, limit, counts }` for the viewer. Strict for the rows; counts honest, and with
 * `counts: false` not read at all (four exact counts the live-work ask does not need).
 */
export async function readContracts(organizationId: string, userId: number, query: ContractsQuery & { counts?: undefined }): Promise<ContractsPage>;
export async function readContracts(organizationId: string, userId: number, query: ContractsQuery): Promise<ContractsPage | UncountedContractsPage>;
export async function readContracts(organizationId: string, userId: number, query: ContractsQuery): Promise<ContractsPage | UncountedContractsPage> {
    if (!organizationId) throw new Error('readContracts: organizationId is required');
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? CONTRACTS_PAGE_MAX), 1), CONTRACTS_PAGE_MAX);
    const scope = await scopeFilterFor(organizationId, userId, query.scope);
    const statuses = query.band ? CONTRACT_BAND_STATUSES[query.band] : null;
    const [raw, counts] = await Promise.all([
        contractRowsPage({ scope, statuses, after: query.after, limit }),
        query.counts === false ? Promise.resolve({ state: 'skipped' as const }) : bandCountsOf(scope),
    ]);
    const rows = await contractRowsOf(organizationId, raw, (r) => standingIn(r, query.scope, organizationId, userId));
    const page: Omit<ContractsPage, 'counts'> = {
        scope: query.scope,
        band: query.band ?? null,
        rows,
        next: contractCursorOf(raw, limit),
        meta: listMetaOf(rows, limit, (r) => r.proposedAt),
    };
    return counts.state === 'skipped' ? { ...page, counts } : { ...page, counts };
}

// ── The contracts a search finds ─────────────────────────────────────────

/** What a contract search matches, for the contract and searchMatrix: the title, and the reference (`MKT-` and the id's first eight). */
export const CONTRACT_SEARCH_COLUMNS: readonly string[] = Object.freeze(['title', 'id (the reference)']);
const REFERENCE_WORD_RE = /^(?:mkt-)?([0-9a-f]{8})$/i;

/** A word's arms: the title, and a reference's id range when the word is one (`MKT-1A2B3C4D` or its eight hex digits). */
const contractWordArms = (word: string): string => {
    const arms = [`title.imatch.${containsForOr(word)}`];
    const ref = REFERENCE_WORD_RE.exec(word)?.[1]?.toLowerCase();
    if (ref) arms.push(`and(id.gte.${ref}-0000-0000-0000-000000000000,id.lte.${ref}-ffff-ffff-ffff-ffffffffffff)`);
    return arms.join(',');
};

/**
 * The contracts this member is a party to (their own member side, and the org's side when they may act for the org: the
 * list's two scopes, in SQL), holding every word in the title or the reference, newest first, at most `limit` (the caller
 * asks one more than it shows); or, for the recents' re-check, these ids under the same scopes. Never another party's.
 * A failure throws with its code alone (a message can quote the filter).
 */
export async function searchContractRows(organizationId: string, userId: number, narrow: { words: readonly string[]; partyId?: number | null } | { ids: readonly string[] }, limit: number): Promise<ContractReadRow[]> {
    if (!organizationId) throw new Error('searchContractRows: organizationId is required');
    const scopes = [mineFilter(organizationId, userId)];
    if (await mayActForOrg(organizationId, userId)) scopes.push(orgSideFilter(organizationId));
    let query = supabase.from('marketplace_contracts').select(CONTRACT_READ_COLS).or(scopes.join(','));
    if ('words' in narrow) {
        for (const w of narrow.words) query = query.or(contractWordArms(w));
        // The contracts that member is a party to on a member side of ours (the face the list draws for every party of the
        // row; lib/db/marketplace/reads/traders.ts), in SQL beside the scopes, before the cut.
        if (narrow.partyId != null) query = query.or(mineFilter(organizationId, narrow.partyId));
    } else query = query.in('id', narrow.ids.filter((id) => UUID_RE.test(id)));
    const { data, error } = await query.order('proposed_at', { ascending: false }).order('id', { ascending: false })
        .limit(Math.min(Math.max(Math.trunc(limit) || 1, 1), 51));
    if (error || !Array.isArray(data)) {
        const e = new Error('could not read the contracts searched') as Error & { code?: string };
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code)) e.code = code;
        throw e;
    }
    return data as unknown as ContractReadRow[];
}

// ── The week ─────────────────────────────

/** The four acts a milestone records, each on the instant it happened. */
export const MILESTONE_ACTS = ['delivered', 'received', 'done', 'unwound'] as const;
export type MilestoneAct = typeof MILESTONE_ACTS[number];
const ACT_COLUMN: Readonly<Record<MilestoneAct, 'delivered_at' | 'received_at' | 'completed_at' | 'unwound_at'>> = Object.freeze({
    delivered: 'delivered_at', received: 'received_at', done: 'completed_at', unwound: 'unwound_at',
});

/**
 * A milestone's columns the week reads: its acts' instants and what places a stage among its contract's (the rail's own
 * test, stages.ts isStage). Never the description; an amount is read only to tell a stage from a plain milestone.
 */
const WEEK_MILESTONE_COLS = 'id, contract_id, sort_order, quantity, amount_uec, delivered_at, received_at, completed_at, unwound_at';
/** The contract as an inner embed: the side columns the scope filters, its title, and its milestones' places (the rail's). */
const WEEK_MILESTONE_CONTRACT = 'contract:marketplace_contracts!marketplace_contract_milestones_contract_id_fkey!inner('
    + 'id, title, seller_id, seller_org_id, seller_is_org, buyer_id, buyer_org_id, buyer_is_org, '
    + 'stages:marketplace_contract_milestones!marketplace_contract_milestones_contract_id_fkey(id, sort_order, quantity, amount_uec))';

/** One act of one milestone inside the week. `stage`: its place among the contract's stages, null for a plain milestone. */
export interface WeekMilestoneAct {
    milestoneId: number;
    act: MilestoneAct;
    at: string;
    contractId: string;
    contractTitle: string;
    stage: { n: number; of: number } | null;
}

type StageShape = { id: number; sort_order: number; quantity: number | null; amount_uec: number | null };

/** A stage's place among its contract's stages (the rail's order, sort_order then id), or null for a plain milestone. */
function stagePlaceOf(m: StageShape, siblings: readonly StageShape[]): { n: number; of: number } | null {
    if (!isStage(m)) return null;
    const stages = siblings.filter(isStage).slice().sort((a, b) => (a.sort_order - b.sort_order) || (a.id - b.id));
    const n = stages.findIndex((s) => s.id === m.id);
    return n < 0 ? null : { n: n + 1, of: stages.length };
}

/**
 * The week: one statement per act column, one after the other, over the milestones with the contract an inner embed
 * carrying the contract list's side filter (Mine: the viewer's own member side; The org: the org's side, read only for a
 * member who may act for it, mayActForOrg; anyone else is answered `notForOrg` with no read, as the list refuses them the
 * scope with NOT_FOR_ORG), each windowed in SQL on its own column and ordered on it, at cap+1, never the scope's contracts
 * first (an org side passes 1,000). Each act whose instant falls in the week is its own entry; the week's earliest cap acts
 * lie within the legs' first cap each, so the cut is earliest first by act time, as every other kind (never by milestone
 * id). Never the description, an amount, the money state, the thread or the counterparty. Strict: a failed read throws its
 * code alone.
 */
export async function readWeekMilestones(
    organizationId: string, userId: number, scope: ContractScope, ask: { from: string; to: string; cap: number },
): Promise<{ acts: WeekMilestoneAct[]; more: boolean; notForOrg?: true }> {
    if (!organizationId) throw new Error('readWeekMilestones: organizationId is required');
    const fromMs = Date.parse(ask.from);
    const toMs = Date.parse(ask.to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) throw new Error('readWeekMilestones: the window is not two instants');
    const cap = Math.min(Math.max(Math.trunc(ask.cap) || 1, 1), 999);
    if (scope === 'org' && !(await mayActForOrg(organizationId, userId))) return { acts: [], more: false, notForOrg: true };
    const sides = scope === 'org' ? orgSideFilter(organizationId) : mineFilter(organizationId, userId);
    const from = new Date(fromMs).toISOString();
    const to = new Date(toMs).toISOString();
    type Row = StageShape & Record<'delivered_at' | 'received_at' | 'completed_at' | 'unwound_at', string | null> & {
        contract_id: string;
        contract?: (ContractSideColumns & { id: string; title: string | null; seller_is_org: boolean; buyer_is_org: boolean; stages?: StageShape[] | null }) | null;
    };
    const acts: WeekMilestoneAct[] = [];
    let more = false;
    for (const act of MILESTONE_ACTS) {
        const column = ACT_COLUMN[act];
        const { data, error } = await supabase.from('marketplace_contract_milestones')
            .select(`${WEEK_MILESTONE_COLS}, ${WEEK_MILESTONE_CONTRACT}`)
            .or(sides, { referencedTable: 'contract' })
            .gte(column, from)
            .lt(column, to)
            .order(column, { ascending: true })
            .order('id', { ascending: true })
            .limit(cap + 1);
        if (error || !Array.isArray(data)) {
            const e = new Error('could not read the milestones') as Error & { code?: string };
            const code = (error as { code?: unknown } | null)?.code;
            if (typeof code === 'string' && /^[0-9A-Z]{2,8}$/.test(code)) e.code = code;
            throw e;
        }
        const rows = data as unknown as Row[];
        if (rows.length > cap) more = true;
        for (const m of rows.slice(0, cap)) {
            const c = m.contract;
            // Fail closed: the embed is the only boundary on the row (the milestones have no org of their own).
            if (!c || c.id !== m.contract_id) continue;
            const mine = c.seller_is_org !== true && c.seller_id === userId && c.seller_org_id === organizationId
                || c.buyer_is_org !== true && c.buyer_id === userId && c.buyer_org_id === organizationId;
            const ours = c.seller_is_org === true && c.seller_org_id === organizationId || c.buyer_is_org === true && c.buyer_org_id === organizationId;
            if (scope === 'org' ? !ours : !mine) continue;
            // This leg's act alone: each act is read on its own column's leg.
            const v = m[column];
            const ms = typeof v === 'string' ? Date.parse(v) : NaN;
            if (!Number.isFinite(ms) || ms < fromMs || ms >= toMs) continue;
            const stage = stagePlaceOf(m, Array.isArray(c.stages) ? c.stages : [m]);
            acts.push({ milestoneId: m.id, act, at: new Date(ms).toISOString(), contractId: c.id, contractTitle: typeof c.title === 'string' ? c.title : '', stage });
        }
    }
    acts.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.milestoneId - b.milestoneId));
    return { acts: acts.slice(0, cap), more: more || acts.length > cap };
}
