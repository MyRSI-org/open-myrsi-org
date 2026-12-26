// The bench. Who can judge is a SEAT, never a permission: the pool is the distinct live holders of this org's live
// judging offices (liveSeatHoldersOf), less the system Client ROLE ID, a deleted or departed member, the actively banned
// and anyone away today. Recusal is People Ops' recusalOf, STRICT, with the court's relations in ctx.extra; nothing here
// reads an override or a break glass, and no role, permission or ownership lifts a recusal. The draw is lib/justice.ts
// drawBench over the eligible ids ascending, with crypto.randomInt; fewer eligible than the bench needs is NO_BENCH,
// never a smaller bench. Every read is org-scoped and strict: a pool that could not be read is never drawn from.

import { randomInt } from 'crypto';
import { supabase, getSystemRoles } from '../../common.js';
import { liveSeatFilter, liveSeatHoldersOf, log } from '../internal.js';
import { readAwayUntil } from '../../absences.js';
import { recusalOf } from '../../recusal.js';
import { BENCH_SIZES, drawBench, judgmentDueAt, type BenchDraw, type DrawRng, type HearingMode } from '../../../justice.js';
import type { RecusalContext } from '../../../peopleOpsContract.js';
import { noticeJudgmentDue, noticeSignDue, resolveJudgeLeft } from '../notices.js';
import { justiceDenial, justiceUnread } from './denial.js';
import { courtRecusalContext, owesSignature, planOf, readCase } from './caseRow.js';
import { relayCase } from './relay.js';

/** An org has a handful of offices; a full page is refused rather than trusted. */
const OFFICE_CAP = 500;
/** Ids per `.in()` read. */
const ID_CHUNK = 100;
/** A keyset page of bench rows (PostgREST cuts every response at 1,000). */
const BENCH_PAGE = 500;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The org's live offices that can judge (not abolished). Throws on a failed read. */
export async function liveJudgingOfficeIds(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('liveJudgingOfficeIds: organizationId is required');
    const { data, error } = await supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('can_judge', true)
        .is('archived_at', null)
        .order('id', { ascending: true })
        .limit(OFFICE_CAP);
    if (error) throw new Error(`liveJudgingOfficeIds: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as Array<{ id: number }>;
    if (rows.length >= OFFICE_CAP) throw new Error('liveJudgingOfficeIds: too many offices');
    return rows.map((r) => r.id).filter(isId);
}

/** Each member's standing: on the Client role (by ROLE ID), and gone (deleted or departed). Every id must be the org's. */
export async function readStanding(organizationId: string, ids: readonly number[]): Promise<Map<number, { client: boolean; gone: boolean }>> {
    const roles = await getSystemRoles(organizationId);
    const clientRoleId = roles?.client?.id;
    // A Client role that cannot be placed refuses (503): a Client must never sit because the role could not be read.
    if (typeof clientRoleId !== 'number') throw new Error('readStanding: the Client role cannot be placed');
    const out = new Map<number, { client: boolean; gone: boolean }>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, role_id, deleted_at, departed_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(ID_CHUNK);
        if (error) throw new Error(`readStanding: ${error.code ?? 'read failed'}`);
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }>) {
            out.set(u.id, { client: u.role_id === clientRoleId, gone: u.deleted_at != null || u.departed_at != null });
        }
    }
    // gov_open_case never checks that the eligible ids are this org's members, so the pool asserts it here.
    for (const id of ids) if (!out.has(id)) throw new Error(`readStanding: member ${id} is not in the org`);
    return out;
}

/** Which of these members are under an active ban (not lifted, not expired: permanent or temporary). Throws on a failed read. */
export async function activelyBannedAmong(organizationId: string, ids: readonly number[], nowIso: string): Promise<Set<number>> {
    const out = new Set<number>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const { data, error } = await supabase.from('organization_bans')
            .select('user_id')
            .eq('organization_id', organizationId)
            .in('user_id', ids.slice(i, i + ID_CHUNK))
            .is('lifted_at', null)
            .or(`expires_at.is.null,expires_at.gt."${nowIso}"`)
            .limit(ID_CHUNK * 2);
        if (error) throw new Error(`activelyBannedAmong: ${error.code ?? 'read failed'}`);
        for (const b of (data ?? []) as Array<{ user_id: number | null }>) if (isId(b.user_id)) out.add(b.user_id);
    }
    return out;
}

export interface JudgePool {
    /** The live judging offices the pool was read from. */
    offices: number[];
    /** Distinct members who can sit, ascending. */
    pool: number[];
}

/** The judges who can sit today, before recusal. Throws on any failed read. */
export async function judgePool(organizationId: string, now: Date = new Date()): Promise<JudgePool> {
    if (!organizationId) throw new Error('judgePool: organizationId is required');
    const nowIso = now.toISOString();
    const offices = await liveJudgingOfficeIds(organizationId);
    if (offices.length === 0) return { offices, pool: [] };
    const holders = await liveSeatHoldersOf(organizationId, offices, nowIso);
    if (holders.length === 0) return { offices, pool: [] };
    const [standing, banned, away] = await Promise.all([
        readStanding(organizationId, holders),
        activelyBannedAmong(organizationId, holders, nowIso),
        readAwayUntil(organizationId, now),
    ]);
    const pool = holders.filter((id) => {
        const s = standing.get(id);
        return s !== undefined && !s.client && !s.gone && !banned.has(id) && !away.has(id);
    });
    return { offices, pool: [...new Set(pool)].sort((a, b) => a - b) };
}

export interface BenchChoice {
    offices: number[];
    /** The pool before recusal. */
    poolSize: number;
    /** The pool less every recused member and every party, ascending: the draw's audit record. */
    eligible: number[];
    /** How many of the pool were left out for a conflict (a count only: who and why is never stored). */
    recusedCount: number;
    size: number;
}

/**
 * The eligible judges for a case: the pool less everyone recusalOf gives a reason for (the court's relations ride
 * ctx.extra) and, belt and braces, every party (gov_open_case refuses a party on the bench). STRICT: any failed read is
 * a 503 in words, never a smaller pool.
 */
export async function eligibleJudges(
    organizationId: string,
    mode: HearingMode,
    ctx: RecusalContext,
    parties: readonly number[],
    now: Date = new Date(),
): Promise<BenchChoice> {
    const fields = { organizationId };
    try {
        const { offices, pool } = await judgePool(organizationId, now);
        const reasons = pool.length > 0 ? await recusalOf(organizationId, ctx, pool) : new Map();
        const party = new Set(parties.filter(isId));
        const eligible = pool.filter((id) => (reasons.get(id) ?? []).length === 0 && !party.has(id));
        return { offices, poolSize: pool.length, eligible, recusedCount: pool.length - eligible.length, size: BENCH_SIZES[mode] };
    } catch (err) {
        log.warn('justice: the bench could not be read', { organizationId, err: (err as Error)?.message });
        throw justiceUnread('bench', fields);
    }
}

/** The draw over the eligible: crypto.randomInt unless a test injects its own. NO_BENCH is never a smaller bench. */
export function drawFrom(choice: BenchChoice, rng: DrawRng = (n) => randomInt(n)): BenchDraw {
    return drawBench(choice.eligible, choice.size, rng);
}

/**
 * The seat each drawn member sits by: their lowest live holding in a judging office the pool was read from. A member
 * whose seat ended between the pool and this read is BENCH_STALE (gov_open_case re-reads every seat FOR SHARE anyway).
 */
export async function benchSeatsFor(
    organizationId: string,
    drawn: readonly number[],
    offices: readonly number[],
    now: Date = new Date(),
): Promise<Array<{ memberId: number; holderId: number; positionId: number }>> {
    const fields = { organizationId };
    const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .select('id, user_id, position_id')
        .eq('organization_id', organizationId)
        .in('user_id', [...drawn])
        .in('position_id', [...offices])
        .order('id', { ascending: true })
        .limit(OFFICE_CAP), now.toISOString());
    if (error) throw justiceUnread('bench', fields);
    const first = new Map<number, { holderId: number; positionId: number }>();
    for (const r of (data ?? []) as Array<{ id: number; user_id: number; position_id: number }>) {
        if (isId(r.id) && isId(r.user_id) && isId(r.position_id) && !first.has(r.user_id)) first.set(r.user_id, { holderId: r.id, positionId: r.position_id });
    }
    return drawn.map((memberId) => {
        const seat = first.get(memberId);
        if (seat === undefined) throw justiceDenial('BENCH_STALE', fields);
        return { memberId, ...seat };
    });
}

// ── A judge leaving a bench, and the redraw ─────────────────────────

interface LiveBenchRow { id: string; case_id: string; member_id: number; holder_id: number }
type BenchScope = { positionId: number } | { memberIds: readonly number[] } | { all: true };

/** The live bench rows in scope on cases still being heard, keyset-paged on id. Throws on a failed read. */
async function liveBenchRows(organizationId: string, scope: BenchScope): Promise<LiveBenchRow[]> {
    const groups: Array<number[] | null> = 'memberIds' in scope
        ? Array.from({ length: Math.ceil(scope.memberIds.length / ID_CHUNK) }, (_, i) => scope.memberIds.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK).filter(isId))
        : [null];
    const rows: LiveBenchRow[] = [];
    for (const members of groups) {
        if (members !== null && members.length === 0) continue;
        let after = '';
        for (;;) {
            let q = supabase.from('government_case_bench')
                .select('id, case_id, member_id, holder_id')
                .eq('organization_id', organizationId)
                .is('left_at', null);
            if ('positionId' in scope) q = q.eq('position_id', scope.positionId);
            if (members !== null) q = q.in('member_id', members);
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(BENCH_PAGE);
            if (error) throw new Error(`liveBenchRows: ${error.code ?? 'read failed'}`);
            const page = (data ?? []) as LiveBenchRow[];
            rows.push(...page);
            if (page.length < BENCH_PAGE) break;
            const last = page[page.length - 1].id;
            if (last <= after) throw new Error('liveBenchRows: the read did not advance');
            after = last;
        }
    }
    const caseIds = [...new Set(rows.map((r) => r.case_id))];
    const open = new Set<string>();
    for (let i = 0; i < caseIds.length; i += ID_CHUNK) {
        const chunk = caseIds.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('government_cases')
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .eq('state', 'hearing')
            .limit(chunk.length);
        if (error) throw new Error(`liveBenchRows: ${error.code ?? 'read failed'}`);
        for (const c of (data ?? []) as Array<{ id: string }>) open.add(c.id);
    }
    return rows.filter((r) => open.has(r.case_id));
}

/** Of these bench rows, the ones whose seat is no longer live (ended, its term past, or gone). Throws on a failed read. */
async function endedSeatRows(organizationId: string, rows: readonly LiveBenchRow[], nowIso: string): Promise<LiveBenchRow[]> {
    const holderIds = [...new Set(rows.map((r) => r.holder_id).filter(isId))];
    const live = new Set<number>();
    for (let i = 0; i < holderIds.length; i += ID_CHUNK) {
        const chunk = holderIds.slice(i, i + ID_CHUNK);
        const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), nowIso);
        if (error) throw new Error(`endedSeatRows: ${error.code ?? 'read failed'}`);
        for (const h of (data ?? []) as Array<{ id: number }>) live.add(h.id);
    }
    return rows.filter((r) => !live.has(r.holder_id));
}

/** Take these rows off their benches (one guarded write per chunk); the rows this call actually closed. */
async function leaveBench(organizationId: string, rows: readonly LiveBenchRow[], reason: 'seat_ended' | 'left_org' | 'case_ended', nowIso: string): Promise<Array<{ case_id: string; member_id: number }>> {
    const out: Array<{ case_id: string; member_id: number }> = [];
    const ids = rows.map((r) => r.id);
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const { data, error } = await supabase.from('government_case_bench')
            .update({ left_at: nowIso, left_reason: reason })
            .eq('organization_id', organizationId)
            .in('id', ids.slice(i, i + ID_CHUNK))
            .is('left_at', null)
            .select('case_id, member_id');
        if (error) throw new Error(`leaveBench: ${error.code ?? 'write failed'}`);
        out.push(...((data ?? []) as Array<{ case_id: string; member_id: number }>));
    }
    return out;
}

export interface RedrawOptions { rng?: DrawRng; now?: Date }

/** Each judge who left: their bench rows close for them alone; each case that lost one is redrawn. Never throws. */
async function afterLeaving(organizationId: string, left: ReadonlyArray<{ case_id: string; member_id: number }>, opts: RedrawOptions): Promise<string[]> {
    for (const r of left) await resolveJudgeLeft(organizationId, r.case_id, r.member_id);
    const cases = [...new Set(left.map((r) => r.case_id))].sort();
    for (const caseId of cases) {
        try {
            await redrawCase(organizationId, caseId, 'seat_ended', opts);
        } catch (err) {
            log.warn('justice: a bench that lost a judge could not be redrawn', { organizationId, caseId, err: (err as Error)?.message });
        }
    }
    return cases;
}

/**
 * The seat-end hook: every site that ends seats (the term clock, remove, resign, certify, the restructure, deleteUser, a
 * permanent ban, a departure) calls this with the members whose seats it ended. A judge whose bench seat is no longer live
 * leaves the bench (`seat_ended`); `left_org` takes every live bench seat of a member who left. Each case that lost a judge is
 * redrawn (a recorded draw, reason `seat_ended`). `memberIds` null: every live bench seat in the org (a restructure whose seats
 * could not be read). Returns the cases that lost a judge. Never throws: the seat has ended.
 */
export async function releaseBenchSeatsOf(
    organizationId: string, memberIds: readonly number[] | null, reason: 'seat_ended' | 'left_org' = 'seat_ended', opts: RedrawOptions = {},
): Promise<string[]> {
    if (!organizationId || (memberIds !== null && !memberIds.some(isId))) return [];
    try {
        const nowIso = (opts.now ?? new Date()).toISOString();
        const rows = await liveBenchRows(organizationId, memberIds === null ? { all: true } : { memberIds });
        if (rows.length === 0) return [];
        const leaving = reason === 'left_org' ? rows : await endedSeatRows(organizationId, rows, nowIso);
        if (leaving.length === 0) return [];
        return await afterLeaving(organizationId, await leaveBench(organizationId, leaving, reason, nowIso), opts);
    } catch (err) {
        log.warn('justice: benches could not be released after seats ended', { organizationId, err: (err as Error)?.message });
        return [];
    }
}

/**
 * A member moved to the system Client ROLE ID leaves every bench of a case still being heard (`seat_ended`, as the
 * judgment's bench gate reads a Client), and each case is redrawn, rather than stalling until its next enter or sign. The
 * role is read here by its ROLE ID, never taken on the caller's word: a member not on the Client role now (moved back in
 * between) keeps the bench, and a Client role that cannot be placed releases nothing (the gate still refuses a Client).
 * Returns the cases whose bench lost them. Never throws: the move has landed.
 */
export async function releaseBenchSeatsOfClient(organizationId: string, memberId: number, opts: RedrawOptions = {}): Promise<string[]> {
    if (!organizationId || !isId(memberId)) return [];
    try {
        const standing = (await readStanding(organizationId, [memberId])).get(memberId);
        if (standing?.client !== true) return [];
        const nowIso = (opts.now ?? new Date()).toISOString();
        const rows = await liveBenchRows(organizationId, { memberIds: [memberId] });
        if (rows.length === 0) return [];
        return await afterLeaving(organizationId, await leaveBench(organizationId, rows, 'seat_ended', nowIso), opts);
    } catch (err) {
        log.warn('justice: a member moved to the Client role could not be taken off their benches', { organizationId, userId: memberId, err: (err as Error)?.message });
        return [];
    }
}

/**
 * An office that no longer judges takes its holders off the benches of the cases still being heard (left_reason
 * seat_ended), and each case is redrawn. Returns the cases whose bench lost a judge. Never throws: the office edit has
 * happened, and gov_enter_judgment refuses a seat in an office that cannot judge whatever the bench row says.
 */
export async function releaseBenchSeatsOfOffice(organizationId: string, positionId: number, opts: RedrawOptions = {}): Promise<string[]> {
    if (!organizationId || !isId(positionId)) return [];
    try {
        const nowIso = (opts.now ?? new Date()).toISOString();
        const rows = await liveBenchRows(organizationId, { positionId });
        if (rows.length === 0) return [];
        return await afterLeaving(organizationId, await leaveBench(organizationId, rows, 'seat_ended', nowIso), opts);
    } catch (err) {
        log.warn('justice: an office that stopped judging could not release its benches', { organizationId, positionId, err: (err as Error)?.message });
        return [];
    }
}

/** A case's whole bench leaves with it (`case_ended`): withdrawn, or the member left. Throws on a failed write. */
export async function releaseCaseBench(organizationId: string, caseId: string, nowIso: string): Promise<void> {
    const { error } = await supabase.from('government_case_bench')
        .update({ left_at: nowIso, left_reason: 'case_ended' })
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .is('left_at', null);
    if (error) throw new Error(`releaseCaseBench: ${error.code ?? 'write failed'}`);
}

/** Everyone who ever sat on this case: a judge who left a case never returns to it. Throws on a failed read. */
async function everSatOn(organizationId: string, caseId: string): Promise<Set<number>> {
    const { data, error } = await supabase.from('government_case_bench')
        .select('member_id')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .order('member_id', { ascending: true })
        .limit(BENCH_PAGE);
    if (error) throw new Error(`everSatOn: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as Array<{ member_id: number }>;
    if (rows.length >= BENCH_PAGE) throw new Error('everSatOn: too many bench rows');
    return new Set(rows.map((r) => r.member_id).filter(isId));
}

/** The case's next draw number. Throws on a failed read. */
async function nextDrawNo(organizationId: string, caseId: string): Promise<number> {
    const { data, error } = await supabase.from('government_case_draws')
        .select('draw_no')
        .eq('organization_id', organizationId)
        .eq('case_id', caseId)
        .order('draw_no', { ascending: false })
        .limit(1);
    if (error) throw new Error(`nextDrawNo: ${error.code ?? 'read failed'}`);
    const top = ((data ?? []) as Array<{ draw_no: number }>)[0]?.draw_no;
    return (Number.isInteger(top) ? top : 0) + 1;
}

/**
 * The redraw: a case still being heard with fewer live judges than its mode sits draws the missing seats from the pool
 * less recusal (the court's context as the hearing stands now), the parties and everyone who ever sat on it, and records
 * the draw with its reason. Fewer eligible than missing draws who there are; none at all draws nothing and the case cannot
 * proceed (the 30-day lapse protects the accused). A new judge on a case whose turns are all heard owes the judgment.
 * Returns the members drawn. Throws on a failed read or write (callers decide; the seat-end hooks log).
 */
export async function redrawCase(organizationId: string, caseId: string, reason: 'seat_ended' | 'conflicted', opts: RedrawOptions = {}): Promise<number[]> {
    if (!organizationId) throw new Error('redrawCase: organizationId is required');
    const now = opts.now ?? new Date();
    const nowIso = now.toISOString();
    // Two redraws of one case at once: the draw number is the case's (unique), so the second writes nothing and looks again.
    for (let attempt = 0; attempt < 2; attempt++) {
        const c = await readCase(organizationId, caseId);
        if (!c || c.row.state !== 'hearing') return [];
        const missing = BENCH_SIZES[c.row.mode] - c.bench.length;
        if (missing <= 0) return [];
        const ctx = await courtRecusalContext(organizationId, c.row, nowIso);
        const parties = [c.row.referred_by_id, c.row.putter_id, c.row.accused_id, c.row.other_party_id].filter(isId);
        const [choice, sat] = await Promise.all([eligibleJudges(organizationId, c.row.mode, ctx, parties, now), everSatOn(organizationId, caseId)]);
        const eligible = choice.eligible.filter((id) => !sat.has(id));
        if (eligible.length === 0) {
            log.warn('justice: no judge is left to redraw; the case cannot proceed and lapses in time', { organizationId, caseId });
            return [];
        }
        const draw = drawBench(eligible, Math.min(missing, eligible.length), opts.rng ?? ((n) => randomInt(n)));
        if (!draw.ok) return [];
        const seats = await benchSeatsFor(organizationId, draw.drawn, choice.offices, now);
        const drawNo = await nextDrawNo(organizationId, caseId);
        const { data: drawRow, error: drawError } = await supabase.from('government_case_draws')
            .insert({
                organization_id: organizationId, case_id: caseId, draw_no: drawNo, reason,
                eligible: draw.eligible, drawn: draw.drawn, recused_count: choice.recusedCount, drawn_at: nowIso,
            })
            .select('id')
            .single();
        if (drawError?.code === '23505') continue;
        if (drawError || !drawRow) throw new Error(`redrawCase: ${drawError?.code ?? 'the draw was not recorded'}`);
        const drawId = (drawRow as { id: string }).id;
        const { error: benchError } = await supabase.from('government_case_bench')
            .insert(seats.map((s) => ({
                organization_id: organizationId, case_id: caseId, member_id: s.memberId, position_id: s.positionId,
                holder_id: s.holderId, draw_id: drawId, seated_at: nowIso,
            })));
        if (benchError) throw new Error(`redrawCase: ${benchError.code ?? 'the bench was not seated'}`);
        // The judgment is due from a new judge too (the bench's turn, or every turn heard); on a Tribunal whose draft is up
        // for signature, the new judge owes a signature on it, not a judgment of their own. A paused hearing (Government off)
        // owes nothing: the off save closed the court's work, and the resume's reopenJusticeWork tells whoever sits on the
        // bench then.
        if (c.row.paused_at === null && judgmentDueAt(planOf(c.row), c.row.turn)) {
            try {
                const signers = new Set(await owesSignature(organizationId, { row: c.row, bench: draw.drawn }));
                if (signers.size > 0) await noticeSignDue(organizationId, caseId, [...signers]);
                const rest = draw.drawn.filter((id) => !signers.has(id));
                if (rest.length > 0) await noticeJudgmentDue(organizationId, caseId, rest);
            } catch (err) {
                log.warn('justice: a judge drawn onto a case was not told what they owe', { organizationId, caseId, err: (err as Error)?.message });
            }
        }
        // The bench changed. The one write a seat-end reaches the relay by, the term clock's included: a drawn bench is
        // the case page's own fact, and no other relay names the case.
        relayCase(organizationId, c.row);
        return draw.drawn;
    }
    return [];
}
