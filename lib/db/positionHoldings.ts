// A member's positions are their OPEN holdings: `user_hr_position_history` rows (028), one open row per (member,
// position), each carrying who assigned it (`assigned_by`), why (`reason`) and the position's name when it was taken up
// (`position_label`, a snapshot: deleting the position unlinks the row and keeps the name). A member holds any number of
// positions, most hold none. `users.position_id` and `users.secondary_position_id` are retired: 028 nulled them once, and
// nothing reads or writes them again (tests/positionSlotRetired.test.ts freezes the list of files that still name them,
// and it only shrinks).
//
// Every writer here is org-scoped (fail closed) and asserts the member and every position id in the org before it
// writes. Writes are idempotent: opening a held position, or closing one not held, changes nothing. A concurrent open
// meets the one-open index (23505) and reads as "already held".

import { supabase, handleSupabaseError } from './common.js';
import { readExactly, readExactlyAfter, chunksOf } from './exactReads.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { HOLDING_REASON_MAX } from '../peopleOps.js';

/** The most positions one save may name for one member (the editor refuses more in words, never truncates). */
export const POSITIONS_PER_MEMBER_MAX = 50;
/** One org's open holdings, read whole for a count (lib/db/structureMeets.ts STRUCTURE_MEMBER_CAP × 5). */
export const HOLDINGS_ROWS_CAP = 50_000;
/** One member's open rows, read whole before a write. */
const MEMBER_HOLDINGS_CAP = 1_000;

export const POSITIONS_SHAPE_WORDS = 'Choose positions from the list.';
export const POSITIONS_TOO_MANY_WORDS = `A member can hold at most ${POSITIONS_PER_MEMBER_MAX} positions.`;
export const POSITION_NOT_HERE_WORDS = 'That position is not in this organisation.';
export const MEMBER_NOT_HERE_WORDS = 'That member is not in this organisation.';

/** The users selects' embed (lib/db/users.ts): the member's holdings, the position each one names. toUser keeps the open ones. */
export const HOLDINGS_EMBED = 'holdings:user_hr_position_history!user_hr_position_history_user_id_fkey(id, started_at, ended_at, position:personnel_positions(id, name, description, icon, department))';

/**
 * Every read that carries a `holdings` embed filters it with `.is(OPEN_HOLDINGS_ONLY, null)`, so the server sends a
 * member's OPEN holdings only (the positions the screens draw), never their whole closed history with every member read.
 * A filter on a to-many embed narrows the embed, never the members. No screen draws the closed rows; the record's
 * history of position moves is the personnel record (lib/db/personnelChanges.ts).
 */
export const OPEN_HOLDINGS_ONLY = 'holdings.ended_at';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * A client-supplied position list: whole positive ids, each once (a repeat is dropped), at most
 * POSITIONS_PER_MEMBER_MAX. Anything else is refused in words, never coerced.
 */
export function parsePositionIds(raw: unknown): number[] {
    if (!Array.isArray(raw)) throw new RenderableDenial(POSITIONS_SHAPE_WORDS, { auditEvent: 'personnel.positions.refused', clientCode: 'POSITIONS_SHAPE', httpStatus: 400 });
    const out: number[] = [];
    for (const v of raw) {
        if (!isId(v)) throw new RenderableDenial(POSITIONS_SHAPE_WORDS, { auditEvent: 'personnel.positions.refused', clientCode: 'POSITIONS_SHAPE', httpStatus: 400 });
        if (!out.includes(v)) out.push(v);
    }
    if (out.length > POSITIONS_PER_MEMBER_MAX) throw new RenderableDenial(POSITIONS_TOO_MANY_WORDS, { auditEvent: 'personnel.positions.refused', clientCode: 'POSITIONS_TOO_MANY', httpStatus: 400 });
    return out;
}

/** A reason as the CHECK takes it: trimmed, blank ⇒ null, clamped to HOLDING_REASON_MAX code points. */
export function holdingReason(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (t === '') return null;
    const points = Array.from(t);
    return points.length > HOLDING_REASON_MAX ? points.slice(0, HOLDING_REASON_MAX).join('') : t;
}

/**
 * The names of `ids` in THIS org — and the in-org assert: any id not the org's is a SecurityDenial, never a silent
 * skip. A failed read throws (a write never runs on a guess).
 */
export async function positionLabelsInOrg(organizationId: string, ids: readonly number[], userId?: number): Promise<Map<number, string>> {
    if (!organizationId) throw new Error('positionLabelsInOrg: organizationId is required');
    const out = new Map<number, string>();
    if (ids.length === 0) return out;
    for (const chunk of chunksOf([...ids])) {
        const { data, error } = await supabase.from('personnel_positions').select('id, name')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: "Couldn't read the positions. Try again." });
        for (const row of (data ?? []) as Array<{ id: number; name: string | null }>) out.set(row.id, typeof row.name === 'string' ? row.name : '');
    }
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length > 0) {
        throw new SecurityDenial(POSITION_NOT_HERE_WORDS, {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, ...(userId !== undefined ? { targetUserId: userId } : {}), positionIds: missing },
        });
    }
    return out;
}

/** The member is this org's (any state): the write's BOLA guard. */
async function assertMemberInOrg(organizationId: string, userId: number): Promise<void> {
    if (!isId(userId)) throw new SecurityDenial(MEMBER_NOT_HERE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId } });
    const { data, error } = await supabase.from('users').select('id')
        .eq('id', userId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the member. Try again." });
    if (!data) throw new SecurityDenial(MEMBER_NOT_HERE_WORDS, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, targetUserId: userId } });
}

type OpenRow = { id: number; position_id: number | null; position_label: string | null };

/** One member's open holdings in the org, oldest first. */
async function openRowsOf(organizationId: string, userId: number): Promise<OpenRow[]> {
    return readExactly<OpenRow>("the member's positions", MEMBER_HOLDINGS_CAP,
        () => supabase.from('user_hr_position_history').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_id', userId).is('ended_at', null),
        (from, to) => supabase.from('user_hr_position_history').select('id, position_id, position_label')
            .eq('organization_id', organizationId).eq('user_id', userId).is('ended_at', null)
            .order('id', { ascending: true }).range(from, to));
}

export interface HoldingMove { positionId: number; label: string | null }
export interface HoldingChange { opened: HoldingMove[]; closed: HoldingMove[] }

export interface HoldingWriteOptions {
    /** Who assigned it (the dispatcher-forced caller), or null for a system act. */
    actorUserId: number | null;
    /** Why, on the opened rows (≤ HOLDING_REASON_MAX). */
    reason?: string | null;
    /** The closed rows' end_reason. */
    endReason?: string;
}

async function insertHolding(organizationId: string, userId: number, positionId: number, label: string, opts: HoldingWriteOptions): Promise<boolean> {
    const { error } = await supabase.from('user_hr_position_history').insert({
        organization_id: organizationId,
        user_id: userId,
        position_id: positionId,
        position_label: label,
        assigned_by: isId(opts.actorUserId) ? opts.actorUserId : null,
        reason: holdingReason(opts.reason),
    });
    // The one-open index: a concurrent writer opened it first. Held is held.
    if (error && error.code === '23505') return false;
    handleSupabaseError({ error, message: "Couldn't save the positions. Try again." });
    return true;
}

async function closeRows(organizationId: string, userId: number, ids: readonly number[], endReason: string): Promise<void> {
    if (ids.length === 0) return;
    const { error } = await supabase.from('user_hr_position_history')
        .update({ ended_at: new Date().toISOString(), end_reason: endReason })
        .eq('organization_id', organizationId).eq('user_id', userId).is('ended_at', null).in('id', [...ids]);
    handleSupabaseError({ error, message: "Couldn't save the positions. Try again." });
}

/**
 * Make `wanted` the member's held positions: every open holding not in it is closed, every position in it not held is
 * opened (with who, why and the name now). The member and every id are asserted in the org first; nothing is written on
 * a refusal. Answers what moved, for the record's history lines.
 */
export async function setHeldPositions(organizationId: string, userId: number, wanted: readonly number[], opts: HoldingWriteOptions): Promise<HoldingChange> {
    if (!organizationId) throw new Error('setHeldPositions: organizationId is required');
    const ids = parsePositionIds([...wanted]);
    await assertMemberInOrg(organizationId, userId);
    const labels = await positionLabelsInOrg(organizationId, ids, userId);
    const open = await openRowsOf(organizationId, userId);
    const want = new Set(ids);
    const held = new Set<number>();
    const toClose: OpenRow[] = [];
    for (const row of open) {
        // An unlinked open row (its position deleted) is closed with the rest: it holds nothing.
        if (row.position_id !== null && want.has(row.position_id) && !held.has(row.position_id)) held.add(row.position_id);
        else toClose.push(row);
    }
    await closeRows(organizationId, userId, toClose.map((r) => r.id), opts.endReason ?? 'unassigned');
    const opened: HoldingMove[] = [];
    for (const id of ids) {
        if (held.has(id)) continue;
        const label = labels.get(id) ?? '';
        if (await insertHolding(organizationId, userId, id, label, opts)) opened.push({ positionId: id, label: label || null });
    }
    const closed = toClose.filter((r) => r.position_id !== null).map((r) => ({ positionId: r.position_id as number, label: r.position_label }));
    return { opened, closed };
}

/** Open one holding (the hire, a bulk assignment): false when the member already holds it. Asserts both in the org. */
export async function takeUpPosition(organizationId: string, userId: number, positionId: number, opts: HoldingWriteOptions): Promise<{ opened: boolean; label: string | null }> {
    if (!organizationId) throw new Error('takeUpPosition: organizationId is required');
    await assertMemberInOrg(organizationId, userId);
    const labels = await positionLabelsInOrg(organizationId, [positionId], userId);
    const label = labels.get(positionId) ?? '';
    const open = await openRowsOf(organizationId, userId);
    if (open.some((r) => r.position_id === positionId)) return { opened: false, label: label || null };
    return { opened: await insertHolding(organizationId, userId, positionId, label, opts), label: label || null };
}

/**
 * Open `positionId` for each of `userIds` that is this org's and does not hold it (a bulk assignment). Members not in the
 * org, and members already holding it, are skipped, never refused one by one; the position is asserted first.
 */
export async function takeUpPositionMany(organizationId: string, userIds: readonly number[], positionId: number, opts: HoldingWriteOptions): Promise<{ opened: number[]; label: string | null }> {
    if (!organizationId) throw new Error('takeUpPositionMany: organizationId is required');
    const labels = await positionLabelsInOrg(organizationId, [positionId]);
    const label = labels.get(positionId) ?? '';
    const wanted = [...new Set(userIds.filter(isId))];
    const inOrg = new Set<number>();
    for (const chunk of chunksOf(wanted)) {
        const { data, error } = await supabase.from('users').select('id')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: "Couldn't read the members. Try again." });
        for (const row of (data ?? []) as Array<{ id: number }>) inOrg.add(row.id);
    }
    const holding = new Set(await holdersOfPosition(organizationId, positionId));
    const opened: number[] = [];
    for (const userId of wanted) {
        if (!inOrg.has(userId) || holding.has(userId)) continue;
        if (await insertHolding(organizationId, userId, positionId, label, opts)) opened.push(userId);
    }
    return { opened, label: label || null };
}

/** Every open holding in the org that still names a position: member id → position ids, in the order taken up. */
export async function readOpenHoldings(organizationId: string): Promise<Map<number, number[]>> {
    if (!organizationId) throw new Error('readOpenHoldings: organizationId is required');
    // A keyset on the row id with the count on the first page (readExactlyAfter): one statement up to 1,000 open holdings.
    const rows = await readExactlyAfter<{ id: number; user_id: number; position_id: number }>("the org's position holdings", HOLDINGS_ROWS_CAP, (r) => r.id,
        (after, take) => {
            const q = supabase.from('user_hr_position_history').select('id, user_id, position_id', after === null ? { count: 'exact' } : undefined)
                .eq('organization_id', organizationId).is('ended_at', null).not('position_id', 'is', null)
                .order('id', { ascending: true }).limit(take);
            return after === null ? q : q.gt('id', after.id);
        },
        () => supabase.from('user_hr_position_history').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('ended_at', null).not('position_id', 'is', null));
    const out = new Map<number, number[]>();
    for (const r of rows) {
        if (!isId(r.position_id)) continue;
        const list = out.get(r.user_id);
        if (list) { if (!list.includes(r.position_id)) list.push(r.position_id); } else out.set(r.user_id, [r.position_id]);
    }
    return out;
}

/** The members holding `positionId` now (open holdings), by id. */
export async function holdersOfPosition(organizationId: string, positionId: number): Promise<number[]> {
    if (!organizationId) throw new Error('holdersOfPosition: organizationId is required');
    const rows = await readExactly<{ id: number; user_id: number }>('the holders of the position', HOLDINGS_ROWS_CAP,
        () => supabase.from('user_hr_position_history').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('position_id', positionId).is('ended_at', null),
        (from, to) => supabase.from('user_hr_position_history').select('id, user_id')
            .eq('organization_id', organizationId).eq('position_id', positionId).is('ended_at', null)
            .order('id', { ascending: true }).range(from, to));
    return [...new Set(rows.map((r) => r.user_id))];
}

/** Close every open holding of one member (a departure): history rows ended with the reason, never deleted or nulled. */
export async function closeAllHoldingsOf(organizationId: string, userId: number, endReason: string): Promise<number> {
    if (!organizationId) throw new Error('closeAllHoldingsOf: organizationId is required');
    if (!isId(userId)) return 0;
    const { data, error } = await supabase.from('user_hr_position_history')
        .update({ ended_at: new Date().toISOString(), end_reason: endReason })
        .eq('organization_id', organizationId).eq('user_id', userId).is('ended_at', null)
        .select('id');
    handleSupabaseError({ error, message: "Couldn't end the positions. Try again." });
    return ((data ?? []) as unknown[]).length;
}

/** Close every open holding of `positionId` whose member is in `userIds` (a delete's departed and Clients). */
export async function closeHoldingsOf(organizationId: string, positionId: number, userIds: readonly number[], endReason: string): Promise<void> {
    if (!organizationId) throw new Error('closeHoldingsOf: organizationId is required');
    for (const chunk of chunksOf([...userIds])) {
        const { error } = await supabase.from('user_hr_position_history')
            .update({ ended_at: new Date().toISOString(), end_reason: endReason })
            .eq('organization_id', organizationId).eq('position_id', positionId).is('ended_at', null).in('user_id', chunk);
        handleSupabaseError({ error, message: 'Failed to delete it' });
    }
}
