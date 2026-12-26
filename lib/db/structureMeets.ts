// The checker's server half; the facts lib/structure/requirements.ts reads about the org's members, and "who meets this
// position" for any caller (the console's preview today). ADVICE ONLY: an answer here ranks and warns, it never refuses
// anybody.
//
// One read of the org's live members (Clients aside, by the system Client ROLE ID), and the awards a bar names read by
// those award ids — never every award of every member. Every read is exact under a cap (lib/db/exactReads.ts): a read
// that fails or is cut throws, and the caller says "couldn't check", never a smaller number. A Client role that cannot
// be placed (the roles read failed, or the org has no Client slot) is UNKNOWN, not "nobody is a Client": it throws
// too.

import { supabase, getSystemRoles } from './common.js';
import { readExactly, readExactlyAfter, chunksOf } from './exactReads.js';
import { readOpenHoldings } from './positionHoldings.js';
import { currencyByMember, readCertIntervals, type HoldingRow } from './certCurrency.js';
import { ladderOf, meetsPosition, type MemberFacts, type PositionBar, type PositionRequirement } from '../structure/requirements.js';

/** One org's live members read for a count (lib/db/users.ts ROSTER_CAP). */
export const STRUCTURE_MEMBER_CAP = 10_000;

export type LiveMemberRow = {
    id: number; name: string | null; display_name: string | null; role_id: number | null;
    unit_id: number | null; rank_id: number | null;
    clearance_level_id: number | null; clearance_reviewed_at: string | null; tenure_start_date: string | null; created_at: string | null;
};
// clearance_reviewed_at: the 12-month lapse needs the stamp beside the level (lib/db/structure.ts classificationBlock).
const MEMBER_COLS = 'id, name, display_name, role_id, unit_id, rank_id, clearance_level_id, clearance_reviewed_at, tenure_start_date, created_at';

/**
 * The org's system Client ROLE ID — or a throw when it cannot be placed (the roles read failed, or no Client slot), so
 * a caller never counts Clients as members or a failed read as "no Clients".
 */
export async function clientRoleIdOf(organizationId: string): Promise<number> {
    if (!organizationId) throw new Error('clientRoleIdOf: organizationId is required');
    const id = (await getSystemRoles(organizationId))?.client?.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('the Client role could not be placed');
    return id;
}

/** The PostgREST filter "not on the Client role" (a member with no role is not a Client). */
export const notClientFilter = (clientRoleId: number): string => `role_id.is.null,role_id.neq.${clientRoleId}`;

/** The org's live members, Clients aside (the system Client ROLE ID; throws when it cannot be placed). */
export async function readLiveMembers(organizationId: string): Promise<LiveMemberRow[]> {
    if (!organizationId) throw new Error('readLiveMembers: organizationId is required');
    // The rows do not wait on the Client role (they are filtered by it after): both go out together, and the read keyset-pages
    // by id with the count on its first page (readExactlyAfter: one statement up to 1,000 members). A Client role that cannot
    // be placed still throws first.
    const rowsRead = readExactlyAfter<LiveMemberRow>("the org's members", STRUCTURE_MEMBER_CAP, (m) => m.id,
        (after, take) => {
            const q = supabase.from('users').select(MEMBER_COLS, after === null ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId).is('deleted_at', null)
                .order('id', { ascending: true }).limit(take);
            return after === null ? q : q.gt('id', after.id);
        },
        () => supabase.from('users').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('deleted_at', null));
    rowsRead.catch(() => undefined);
    const clientRoleId = await clientRoleIdOf(organizationId);
    const rows = await rowsRead;
    return rows.filter((m) => m.role_id !== clientRoleId);
}

/** toUser's name rule: the trimmed display name, else the Discord name. */
export const memberLabel = (m: { name: string | null; display_name: string | null }): string => {
    const display = typeof m.display_name === 'string' ? m.display_name.trim() : '';
    return display || m.name || 'Unknown';
};

/** A live member's facts, with every position they hold (their open holdings, in the order taken up). */
export type MemberFactsRow = MemberFacts & { name: string; positionIds: number[] };

/**
 * The award tables, read UNTYPED: the table and its column are named at run time, and the typed client would parse the
 * select against both tables at the type level — the frontend typecheck sits at the build's 3072 MB ceiling.
 */
interface AwardRows extends PromiseLike<{ data: unknown; error: unknown; count: number | null }> {
    in(col: string, vals: readonly unknown[]): AwardRows;
    order(col: string, opts?: { ascending?: boolean }): AwardRows;
    range(from: number, to: number): AwardRows;
}
const awardTable = (table: string) =>
    (supabase as unknown as { from: (t: string) => { select: (c: string, o?: { count: 'exact'; head: true }) => AwardRows } }).from(table);

/** The awards `ids` names, held by `memberIds`: user → the ones they hold. */
async function heldAwards(
    table: 'user_certifications' | 'user_specializations',
    column: 'certification_id' | 'specialization_id',
    ids: readonly number[],
    memberIds: ReadonlySet<number>,
): Promise<Map<number, Set<number>>> {
    const out = new Map<number, Set<number>>();
    for (const chunk of chunksOf([...ids])) {
        const rows = await readExactly<Record<string, number>>('the awards a position names', STRUCTURE_MEMBER_CAP * 4,
            () => awardTable(table).select('user_id', { count: 'exact', head: true }).in(column, chunk),
            (from, to) => awardTable(table).select(`user_id, ${column}`).in(column, chunk)
                .order('user_id', { ascending: true }).order(column, { ascending: true }).range(from, to));
        for (const r of rows) {
            if (!memberIds.has(r.user_id)) continue;
            const set = out.get(r.user_id);
            if (set) set.add(r[column]); else out.set(r.user_id, new Set([r[column]]));
        }
    }
    return out;
}

/**
 * The certifications `ids` names, held by `memberIds`, each holding with its award and review dates (what its currency is
 * counted from, lib/db/certCurrency.ts), then held and stale per member at `nowMs` against `organizationId`'s intervals.
 * Exact, like heldAwards.
 */
async function heldCertifications(
    organizationId: string,
    ids: readonly number[],
    memberIds: ReadonlySet<number>,
    nowMs: number,
): Promise<{ held: Map<number, Set<number>>; stale: Map<number, Set<number>> }> {
    const rows: HoldingRow[] = [];
    for (const chunk of chunksOf([...ids])) {
        const page = await readExactly<HoldingRow>('the awards a position names', STRUCTURE_MEMBER_CAP * 4,
            () => awardTable('user_certifications').select('user_id', { count: 'exact', head: true }).in('certification_id', chunk),
            (from, to) => awardTable('user_certifications').select('user_id, certification_id, awarded_at, reviewed_at').in('certification_id', chunk)
                .order('user_id', { ascending: true }).order('certification_id', { ascending: true }).range(from, to));
        for (const r of page) if (memberIds.has(r.user_id)) rows.push(r);
    }
    return currencyByMember(rows, await readCertIntervals(organizationId, ids), nowMs);
}

/**
 * The live members' facts, with the certifications and specialisations named here (the ones a bar names). A held
 * certification past its refresh interval at `nowMs` is in `staleCertificationIds` too.
 */
export async function readMemberFacts(
    organizationId: string,
    certificationIds: readonly number[],
    specialisationIds: readonly number[],
    nowMs: number = Date.now(),
): Promise<MemberFactsRow[]> {
    if (!organizationId) throw new Error('readMemberFacts: organizationId is required');
    const members = await readLiveMembers(organizationId);
    const memberIds = new Set(members.map((m) => m.id));
    const none = { held: new Map<number, Set<number>>(), stale: new Map<number, Set<number>>() };
    const [certs, specs, holdings] = await Promise.all([
        certificationIds.length > 0 ? heldCertifications(organizationId, certificationIds, memberIds, nowMs) : Promise.resolve(none),
        specialisationIds.length > 0 ? heldAwards('user_specializations', 'specialization_id', specialisationIds, memberIds) : Promise.resolve(new Map<number, Set<number>>()),
        readOpenHoldings(organizationId),
    ]);
    return members.map((m) => ({
        userId: m.id,
        name: memberLabel(m),
        unitId: m.unit_id ?? null,
        rankId: m.rank_id ?? null,
        positionIds: holdings.get(m.id) ?? [],
        certificationIds: certs.held.get(m.id) ?? new Set<number>(),
        staleCertificationIds: certs.stale.get(m.id) ?? new Set<number>(),
        specialisationIds: specs.get(m.id) ?? new Set<number>(),
        serviceStart: m.tenure_start_date ?? m.created_at ?? null,
    }));
}

/** The certification and specialisation ids a set of bars names. */
export function awardIdsOf(bars: readonly PositionBar[]): { certificationIds: number[]; specialisationIds: number[] } {
    const certs = new Set<number>();
    const specs = new Set<number>();
    for (const bar of bars) {
        for (const r of bar.requirements) {
            if (r.kind === 'certification') certs.add(r.certificationId);
            if (r.kind === 'specialisation') specs.add(r.specialisationId);
        }
    }
    return { certificationIds: [...certs], specialisationIds: [...specs] };
}

/** The org's rank ladder (most senior first), read whole. */
export async function readRankLadder(organizationId: string): Promise<Map<number, number>> {
    if (!organizationId) throw new Error('readRankLadder: organizationId is required');
    const ranks = await readExactly<{ id: number; sort_order: number | null }>("the org's ranks", 1_000,
        () => supabase.from('ranks').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => supabase.from('ranks').select('id, sort_order').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    return ladderOf(ranks.map((r) => ({ id: r.id, sortOrder: r.sort_order })));
}

/** Every live member ranked against a bar: who meets it, and by how much each falls short. Advice only. */
export async function membersAgainst(organizationId: string, bar: PositionBar, nowMs: number = Date.now()): Promise<Array<{ userId: number; name: string; met: number; of: number; meets: boolean }>> {
    const { certificationIds, specialisationIds } = awardIdsOf([bar]);
    const [members, ladder] = await Promise.all([
        readMemberFacts(organizationId, certificationIds, specialisationIds, nowMs),
        readRankLadder(organizationId),
    ]);
    return members.map((m) => {
        const r = meetsPosition(m, bar, ladder, nowMs);
        return { userId: m.userId, name: m.name, met: r.met, of: r.of, meets: r.meets };
    });
}

/** The requirement rows of a position, as the checker reads them (re-exported for callers that hold only this module). */
export type MeetsRequirement = PositionRequirement;
