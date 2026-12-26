/**
 * The debrief and what closing an operation writes besides its status.
 *
 * The facts are written from the SEAT LOG, read exactly (every row, or a refusal — never a page cut at
 * PostgREST's 1,000): run time, who took a seat and for how long, who joined late, who never sat. A
 * read that fails gives `facts: null`, never zeros. false` (the log does not vouch, seatLogVouches),
 * the debrief says so, and nothing written from the log claims a seat fact it cannot stand behind (the
 * pre-write and the AI's facts keep to the run time and the phases; nobody is marked from it).
 *
 * At close (onOperationConcluded, every status writer): the log's line under the run (closeSeatLog: a
 * release of every held seat, so seat time stops); derived attendance marks — seat time makes a
 * Registered / Pending / unmarked member Attended, or Late when their first seat came more than ten
 * minutes after go-live; a member already marked keeps the mark; nobody is marked No Show — and the
 * deterministic paragraph into an EMPTY aar_summary. Close writes no ledger row: settling is the
 * treasury's.
 *
 * Debrief actions are action items on a named person, each an OWED-WORK notice (source
 * `operation_action`, the entry's id) written together with its resolve path: completing it, deleting
 * it and reassigning it each resolve it.
 */
import { supabase, handleSupabaseError } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { readExactly } from './exactReads.js';
import { notify, resolveNotifications } from './notifications.js';
import { userHoldsPermission } from './permissionHolders.js';
import { debriefLock, OPERATION_TEXT_LIMITS, operationLink } from '../operations/phase.js';
import { closedSpansOf, openMs, seatLogVouches, seatTimeByMember, type HeldSeatInput, type MemberSeatTime, type SeatEventInput } from '../operations/seatTime.js';
import { debriefFacts, SEATS_NOT_LOGGED, whatHappenedWithoutSeats, type DebriefFacts } from '../operations/debriefFacts.js';
import { snapshotSeats } from './opSeats.js';
import { stripHtml } from '../textSanitize.js';
import { cleanOperationText, mayHoldLinks, planOperationDebrief, writeOperationDebrief } from './opTextLinks.js';
import type { WikiViewerCtx } from './wikiGate.js';
import { log as baseLog } from '../log.js';
import type { OperationDebrief, OperationNeverSeated, OperationWhoFlew } from '../../types.js';

const log = baseLog.child({ module: 'db.opDebrief' });

/** The most seat events one operation's debrief reads (a refusal past it, never a silent cut). */
export const SEAT_LOG_READ_CAP = 20_000;
/** The most seats held on one operation that the debrief reads (more refuses: it cannot vouch past it). */
const HELD_SEAT_READ_CAP = 1000;

/**
 * Every seat held now on one operation (status 'assigned'). Throws on a failed read, and past the cap:
 * a list the debrief cannot see the end of cannot vouch for anyone.
 */
export async function readHeldSeats(operationId: string): Promise<HeldSeatInput[]> {
    if (!operationId) throw new Error('readHeldSeats: operationId is required');
    const { data, error } = await supabase.from('operation_slot_assignments')
        .select('user_id, slot_id')
        .eq('operation_id', operationId)
        .eq('status', 'assigned')
        .order('id', { ascending: true })
        .limit(HELD_SEAT_READ_CAP);
    if (error) throw new Error('Failed to read the held seats');
    const rows = (data ?? []) as Array<{ user_id: number | null; slot_id: number | null }>;
    if (rows.length >= HELD_SEAT_READ_CAP) throw new Error('Too many held seats to read whole');
    return rows.map((r) => ({ userId: r.user_id == null ? null : Number(r.user_id), slotId: r.slot_id == null ? null : Number(r.slot_id) }));
}

export const DEBRIEF_WORDS = Object.freeze({
    cantOpen: "They can't open operations, so they wouldn't see it.",
    /** The assignee can open operations, but not this one (its clearance, its markers, or its code). */
    cantSee: "They can't open this operation, so they wouldn't see it.",
    actionText: `An action is 1-${OPERATION_TEXT_LIMITS.action} characters.`,
    debriefText: `The debrief is ${OPERATION_TEXT_LIMITS.debrief} characters at most.`,
    contributionText: `A contribution is 1-${OPERATION_TEXT_LIMITS.contribution} characters.`,
    observationOnly: 'You can add an observation.',
    notYours: "You can't change that entry.",
    notAnAction: "That isn't an action.",
});

/** Every seat event of one operation, in the log's order. Throws (ExactReadError) on any failure. */
export async function readSeatLog(organizationId: string, operationId: string): Promise<SeatEventInput[]> {
    if (!organizationId) throw new Error('readSeatLog: organizationId is required');
    const rows = await readExactly<{ id: number; kind: string; user_id: number | null; slot_id: number | null; created_at: string }>(
        "the operation's seat log", SEAT_LOG_READ_CAP,
        () => supabase.from('operation_seat_events').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('operation_id', operationId),
        (from, to) => supabase.from('operation_seat_events').select('id, kind, user_id, slot_id, created_at')
            .eq('organization_id', organizationId).eq('operation_id', operationId)
            .order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to),
    );
    return rows.map((r) => ({
        id: Number(r.id),
        kind: r.kind === 'release' ? 'release' : 'claim',
        userId: r.user_id,
        slotId: r.slot_id == null ? null : Number(r.slot_id),
        at: r.created_at,
    }));
}

export interface DebriefSource {
    id: string;
    status: string;
    activeStartTime?: string | null;
    activeEndTime?: string | null;
    /** 025: the spans it stood closed between a close and a reopen (operations.closed_spans). */
    closedSpans?: unknown;
    debriefLocksAt?: string | null;
    participants: ReadonlyArray<{ userId: number; timeJoined: string }>;
    slots: ReadonlyArray<{ id: number; label: string; parentSlotId?: number }>;
    phases: ReadonlyArray<{ status: string }>;
    /** The seats held now (the detail's own read), or null when they could not be read. */
    holds: ReadonlyArray<HeldSeatInput> | null;
}

/**
 * The debrief block of a Concluded operation's detail read. `nowMs` decides the lock. A seat log (or a
 * list of held seats) that cannot be read leaves the facts null and both lists empty; the lock still
 * reads. `logged` is the log VOUCHING for the seats (seatLogVouches); no log ran beside it). `vouched` is
 * that verdict whether or not the log holds entries: vouched and not logged is a v16 operation nobody sat
 * in, the one "Nobody took a seat" (a log of releases only, from an operation live across the upgrade,
 * does not vouch).
 *
 * `seatLog` is this operation's readSeatLog already under way (the detail read starts it beside its children, the
 * 16.0.6 performance pass): it fails here exactly as the read made here would. Left out, the log is read here.
 */
export async function getOperationDebrief(
    organizationId: string, op: DebriefSource, nowMs: number = Date.now(), seatLog?: Promise<SeatEventInput[]>,
): Promise<OperationDebrief> {
    const lock = debriefLock(op, nowMs);
    const base = { locksAt: lock.locksAt, locked: lock.locked };
    let events: SeatEventInput[];
    try {
        events = await (seatLog ?? readSeatLog(organizationId, op.id));
    } catch (err) {
        log.warn('debrief: the seat log could not be read; facts withheld', { organizationId, operationId: op.id, err });
        return { ...base, logged: false, vouched: false, facts: null, whoFlew: [], neverSeated: [] };
    }
    if (op.holds === null) {
        log.warn('debrief: the held seats could not be read; facts withheld', { organizationId, operationId: op.id });
        return { ...base, logged: false, vouched: false, facts: null, whoFlew: [], neverSeated: [] };
    }
    const startMs = op.activeStartTime ? Date.parse(op.activeStartTime) : NaN;
    const endMs = op.activeEndTime ? Date.parse(op.activeEndTime) : NaN;
    const window = Number.isFinite(startMs) && Number.isFinite(endMs) ? { startMs, endMs, closed: closedSpansOf(op.closedSpans) } : { startMs: 0, endMs: 0 };
    const seatTime = seatTimeByMember(events, window);
    const vouched = !!op.debriefLocksAt && seatLogVouches(events, op.holds, startMs);
    const counted = debriefFacts({
        goLiveAt: op.activeStartTime ?? null,
        closedAt: op.activeEndTime ?? null,
        closed: closedSpansOf(op.closedSpans),
        rosterUserIds: op.participants.map((p) => p.userId),
        seatTime,
        phases: { done: op.phases.filter((p) => p.status === 'Completed').length, total: op.phases.length },
    });
    const facts = vouched ? counted : { ...counted, paragraph: whatHappenedWithoutSeats(counted) };
    const slotById = new Map(op.slots.map((s) => [s.id, s]));
    const whoFlew: OperationWhoFlew[] = [...seatTime.values()]
        .sort((a, b) => (a.firstSeatMs ?? 0) - (b.firstSeatMs ?? 0) || a.userId - b.userId)
        .map((t) => {
            const seat = t.mainSlotId != null ? slotById.get(t.mainSlotId) : undefined;
            const parent = seat?.parentSlotId != null ? slotById.get(seat.parentSlotId) : undefined;
            return { userId: t.userId, seat: seat?.label ?? '', element: parent?.label ?? null, minutes: t.minutes, late: t.late };
        });
    const neverSeated: OperationNeverSeated[] = op.participants
        .filter((p) => !seatTime.has(p.userId))
        .map((p) => {
            const joined = Date.parse(p.timeJoined);
            const from = Number.isFinite(joined) ? Math.max(joined, window.startMs) : window.startMs;
            return { userId: p.userId, rosterMinutes: Math.floor(openMs(from, window.endMs, window.closed) / 60000) };
        })
        .sort((a, b) => a.userId - b.userId);
    return { ...base, logged: events.length > 0 && vouched, vouched, facts, whoFlew, neverSeated };
}

const MARKABLE = ['Pending', 'Registered'];

/** What a close (and a reopen, and the AI's facts) are written from: one read, one computation. */
interface CloseFacts {
    aarSummary: string | null;
    /** The lock is stamped: the operation closed under 015 (a log ran beside it). */
    stamped: boolean;
    participants: Array<{ user_id: number; attendance_status: string | null; joined_at: string }>;
    seatTime: Map<number, MemberSeatTime>;
    /** The seat log saw every seat held during the run (seatLogVouches). */
    vouched: boolean;
    facts: DebriefFacts;
    /** What the close pre-writes: the whole paragraph from a log that vouches, else the run and the phases. */
    paragraph: string;
}

/** The close's facts, or null when anything could not be read (the caller then writes nothing). */
async function closeFacts(organizationId: string, operationId: string): Promise<CloseFacts | null> {
    const { data: op, error: opErr } = await supabase.from('operations')
        .select('id, active_start_time, active_end_time, closed_spans, aar_summary, debrief_locks_at')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (opErr || !op) {
        log.warn('close: the operation could not be read; nothing written', { organizationId, operationId, code: opErr?.code });
        return null;
    }
    const row = op as { active_start_time: string | null; active_end_time: string | null; closed_spans: unknown; aar_summary: string | null; debrief_locks_at: string | null };
    let events: SeatEventInput[];
    let participants: CloseFacts['participants'];
    let phases: Array<{ status: string }>;
    let holds: HeldSeatInput[];
    try {
        events = await readSeatLog(organizationId, operationId);
        const p = await supabase.from('operation_participants').select('user_id, attendance_status, joined_at')
            .eq('operation_id', operationId).order('user_id', { ascending: true }).limit(1000);
        if (p.error) throw p.error;
        participants = (p.data ?? []) as CloseFacts['participants'];
        const ph = await supabase.from('operation_phases').select('status')
            .eq('operation_id', operationId).order('sort_order', { ascending: true }).limit(1000);
        if (ph.error) throw ph.error;
        phases = (ph.data ?? []) as typeof phases;
        holds = await readHeldSeats(operationId);
    } catch (err) {
        log.warn('close: the seat log, the roster or the held seats could not be read; nothing written', { organizationId, operationId, err });
        return null;
    }
    const startMs = row.active_start_time ? Date.parse(row.active_start_time) : NaN;
    const endMs = row.active_end_time ? Date.parse(row.active_end_time) : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
    const closed = closedSpansOf(row.closed_spans);
    const seatTime = seatTimeByMember(events, { startMs, endMs, closed });
    const vouched = seatLogVouches(events, holds, startMs);
    const facts = debriefFacts({
        goLiveAt: row.active_start_time,
        closedAt: row.active_end_time,
        closed,
        rosterUserIds: participants.map((p) => p.user_id),
        seatTime,
        phases: { done: phases.filter((p) => p.status === 'Completed').length, total: phases.length },
    });
    return {
        aarSummary: row.aar_summary,
        stamped: !!row.debrief_locks_at,
        participants,
        seatTime,
        vouched,
        facts,
        paragraph: vouched ? facts.paragraph : whatHappenedWithoutSeats(facts),
    };
}

/**
 * At close: the derived marks and the pre-write. Runs only for the row the org-scoped conclude
 * matched. Best-effort and logged (the status is already written): a seat log that cannot be read
 * marks nobody and writes no paragraph. A log that cannot VOUCH for the seats marks nobody either —
 * seat time from it would call a member who sat from the start late, or nothing at all — and its
 * pre-write keeps to the run time and the phases: never "Nobody took a seat" beside held seats.
 */
export async function onCloseWrites(organizationId: string, operationId: string): Promise<{ attended: number; late: number; preWritten: boolean }> {
    const none = { attended: 0, late: 0, preWritten: false };
    const f = await closeFacts(organizationId, operationId);
    if (!f) return none;

    // Only an unmarked row is marked (Pending, Registered or NULL): a mark an officer gave stays.
    const unmarked = new Set(f.participants.filter((p) => p.attendance_status === null || MARKABLE.includes(p.attendance_status)).map((p) => p.user_id));
    const timed = f.vouched ? [...f.seatTime.values()] : [];
    const attendedIds = timed.filter((t) => unmarked.has(t.userId) && !t.late).map((t) => t.userId);
    const lateIds = timed.filter((t) => unmarked.has(t.userId) && t.late).map((t) => t.userId);
    const mark = async (ids: number[], status: 'Attended' | 'Late'): Promise<number> => {
        if (ids.length === 0) return 0;
        let n = 0;
        for (const guard of ['pending', 'null'] as const) {
            let q = supabase.from('operation_participants').update({ attendance_status: status })
                .eq('operation_id', operationId).in('user_id', ids);
            q = guard === 'pending' ? q.in('attendance_status', MARKABLE) : q.is('attendance_status', null);
            const { data, error } = await q.select('user_id');
            if (error) { log.warn('close: an attendance mark failed', { organizationId, operationId, code: error.code }); continue; }
            n += (data ?? []).length;
        }
        return n;
    };
    const attended = await mark(attendedIds, 'Attended');
    const late = await mark(lateIds, 'Late');

    // The pre-write, into an empty summary only (staff words are never overwritten).
    let preWritten = false;
    if (!f.aarSummary || !f.aarSummary.trim()) {
        for (const empty of ['null', 'blank'] as const) {
            let q = supabase.from('operations')
                .update({ aar_summary: f.paragraph })
                .eq('id', operationId)
                .eq('organization_id', organizationId);
            q = empty === 'null' ? q.is('aar_summary', null) : q.eq('aar_summary', '');
            const { data, error } = await q.select('id');
            if (error) { log.warn('close: the debrief pre-write failed', { organizationId, operationId, code: error.code }); break; }
            if ((data ?? []).length > 0) { preWritten = true; break; }
        }
    }
    return { attended, late, preWritten };
}

/**
 * At close, before the marks: the seat log's line under the run — a release, decided by nobody (actor
 * NULL), of every seat still held, so seat time stops at the close (who flew and for how long are
 * logged DURING RUN). The holds stay (the debrief and the board still show who flew where); a reopen
 * claims them again (onReopenWrites), so the time an operation stood closed is never seat time. Throws
 * on a failed read or write: the caller logs it (the status is already written).
 */
export async function closeSeatLog(organizationId: string, operationId: string): Promise<number> {
    if (!organizationId) throw new Error('closeSeatLog: organizationId is required');
    const holds = (await readHeldSeats(operationId)).filter((h) => h.userId !== null);
    if (holds.length === 0) return 0;
    const { error } = await supabase.from('operation_seat_events').insert(holds.map((h) => ({
        organization_id: organizationId, operation_id: operationId, slot_id: h.slotId, user_id: h.userId, kind: 'release', actor_id: null,
    })));
    handleSupabaseError({ error, message: 'Failed to log the seats at the close' });
    return holds.length;
}

/**
 * At reopen (moveOperationStatus checked: the staff's, unsettled, before the lock): the close's
 * machine pre-write is taken back when it is still exactly what the close wrote — a compare-and-set on
 * the text, so staff words are never touched — and the next close writes the run as it then stands; and
 * the held seats are claimed again (operation_seat_snapshot: the close released them in the log), so
 * seat time runs again from now. Best-effort and logged; never throws.
 */
export async function onReopenWrites(organizationId: string, operationId: string): Promise<{ cleared: boolean; claimed: number }> {
    let cleared = false;
    try {
        const f = await closeFacts(organizationId, operationId);
        if (f && f.aarSummary && f.aarSummary === f.paragraph) {
            const { data, error } = await supabase.from('operations')
                .update({ aar_summary: null })
                .eq('id', operationId)
                .eq('organization_id', organizationId)
                .eq('aar_summary', f.paragraph)
                .select('id');
            if (error) log.warn('reopen: the pre-write could not be taken back', { organizationId, operationId, code: error.code });
            else cleared = (data ?? []).length > 0;
        }
    } catch (err) {
        log.warn('reopen: the pre-write could not be checked', { organizationId, operationId, err });
    }
    let claimed = 0;
    try {
        claimed = await snapshotSeats(organizationId, operationId);
    } catch (err) {
        log.error('reopen: the seat log could not claim the held seats again', { organizationId, operationId, err });
    }
    return { cleared, claimed };
}

/**
 * The "what happened" paragraph of a Concluded operation, from the seat log (the AI draft's facts).
 * Null when anything could not be read — the draft then says nothing was recorded, never zeros. When
 * the log cannot vouch for the seats, the facts keep to the run time and the phases and say the seats
 * were not logged: the AI is told to treat these as true, so a seat sentence the log cannot stand
 * behind is never among them.
 */
export async function debriefParagraphFor(organizationId: string, operationId: string): Promise<string | null> {
    try {
        const f = await closeFacts(organizationId, operationId);
        if (!f) return null;
        return f.stamped && f.vouched ? f.facts.paragraph : `${whatHappenedWithoutSeats(f.facts)} ${SEATS_NOT_LOGGED}`;
    } catch (err) {
        log.warn('debrief facts could not be read for the draft', { organizationId, operationId, err });
        return null;
    }
}

// ── The debrief's writes (all after the write guard: Concluded, before the lock) ─────────────────────

/**
 * Fail closed: the debrief's rows carry no organization_id of their own, so every write is scoped by
 * the (org-verified) operation id the dispatcher threads through — a missing one is never "every row".
 */
function scoped(fn: string, organizationId: string | null | undefined, operationId: string | null | undefined): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!operationId) throw new Error(`${fn}: operationId is required`);
}

/**
 * save_debrief: the "what happened" text, at most 8,000 characters (HTML stripped). Its `[[` links through the Wiki's link walk
 * as the writer (the debrief its own source), the text and its rows written as one (052). The strip runs on the words between
 * its tokens alone, never cutting one, and a text holding `[[` is bounded on the text the walk stores (a reader's editor carries
 * each live link's title, which is not stored).
 */
export async function saveDebrief(organizationId: string, operationId: string, text: unknown, writer?: (WikiViewerCtx & { organizationId?: string | null }) | null): Promise<void> {
    scoped('saveDebrief', organizationId, operationId);
    if (typeof text !== 'string') throw new Error(DEBRIEF_WORDS.debriefText);
    let clean = cleanOperationText(text);
    if (clean.length > OPERATION_TEXT_LIMITS.debrief && !mayHoldLinks(clean)) throw new Error(DEBRIEF_WORDS.debriefText);
    let rows: Awaited<ReturnType<typeof planOperationDebrief>>['rows'] | null = null;
    const { data: stored, error: readError } = await supabase.from('operations').select('aar_summary')
        .eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'Failed to save the debrief' });
    const was = (stored as { aar_summary: string | null } | null)?.aar_summary ?? null;
    if (mayHoldLinks(clean, was)) {
        const planned = await planOperationDebrief(organizationId, writer, operationId, clean, was);
        clean = planned.text;
        rows = planned.rows;
    }
    if (clean.length > OPERATION_TEXT_LIMITS.debrief) throw new Error(DEBRIEF_WORDS.debriefText);
    if (rows) return writeOperationDebrief(organizationId, operationId, clean.trim() || null, rows);
    const { error } = await supabase.from('operations')
        .update({ aar_summary: clean.trim() || null })
        .eq('id', operationId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to save the debrief' });
}

/** The debrief link a notice carries (a 1c address; the rework's tabs: `&tab=debrief`). */
export const debriefLink = (operationId: string): string => operationLink(operationId, 'debrief');

export const ACTION_SOURCE = 'operation_action';
const ACTION_TITLE = 'You have an action from an operation';
const ACTION_BODY = 'Open the debrief to see it.';

/**
 * A member an action can land on: a live host-org member who can open operations (not a Client) AND this
 * operation in full (`seesOperation`: its clearance, its markers, its code). An action is owed work its
 * assignee completes behind the write guard; one who could never open the operation could never complete
 * it, and an open action cannot be deleted.
 */
async function assertAssignee(organizationId: string, operationId: string, assigneeId: unknown, seesOperation: (userId: number) => Promise<boolean>): Promise<number> {
    const refuse = (message: string) => new RenderableDenial(message, {
        auditEvent: 'operations.action.refused', outcome: 'refused', clientCode: 'ACTION_ASSIGNEE', httpStatus: 409,
        fields: { organizationId, operationId },
    });
    const ok = typeof assigneeId === 'number' && Number.isInteger(assigneeId) && assigneeId > 0
        && await userHoldsPermission(organizationId, assigneeId, 'operations:view');
    if (!ok) throw refuse(DEBRIEF_WORDS.cantOpen);
    if (!(await seesOperation(assigneeId as number))) throw refuse(DEBRIEF_WORDS.cantSee);
    return assigneeId as number;
}

async function notifyAction(organizationId: string, operationId: string, entryId: number, assigneeId: number, actorId: number): Promise<void> {
    if (assigneeId === actorId) return;
    try {
        await notify({
            organizationId,
            to: { users: [assigneeId] },
            kind: 'action',
            category: 'work',
            source: ACTION_SOURCE,
            sourceId: String(entryId),
            type: 'operation_action',
            title: ACTION_TITLE,
            body: ACTION_BODY,
            link: debriefLink(operationId),
            push: false,
        });
    } catch (err) {
        log.warn('debrief action: the notice failed', { organizationId, operationId, entryId, err });
    }
}

async function resolveAction(organizationId: string, entryId: number, resolvedBy: { by: 'user'; userId: number } | { by: 'system'; reason: string }): Promise<void> {
    try {
        await resolveNotifications({ organizationId, source: ACTION_SOURCE, sourceId: String(entryId), resolvedBy, scope: 'group' });
    } catch (err) {
        log.warn('debrief action: resolving its notice failed', { organizationId, entryId, err });
    }
}

/**
 * add_action: an action item on a named person. With `entryId` it REASSIGNS an existing open action:
 * the old assignee's notice is resolved (withdrawn) and the new one notified. `seesOperation` is the
 * write guard's own reading of a member (lib/db/opPhase.ts memberSeesOperation): required, so no
 * caller lands owed work on someone who cannot open the operation.
 */
export async function addAction(
    organizationId: string,
    operationId: string,
    input: { text?: unknown; assigneeId?: unknown; entryId?: unknown },
    actorId: number,
    seesOperation: (userId: number) => Promise<boolean>,
): Promise<{ id: number }> {
    scoped('addAction', organizationId, operationId);
    const assigneeId = await assertAssignee(organizationId, operationId, input.assigneeId, seesOperation);
    if (input.entryId !== undefined) {
        const entryId = Number(input.entryId);
        const { data: entry, error } = await supabase.from('operation_aar_entries')
            .select('id, category, assignee_id, done_at')
            .eq('id', entryId)
            .eq('operation_id', operationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the action' });
        const e = entry as { id: number; category: string; assignee_id: number | null; done_at: string | null } | null;
        if (!e) throw new SecurityDenial("That action isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { organizationId, operationId } });
        if (e.category !== 'action_item') throw new Error(DEBRIEF_WORDS.notAnAction);
        if (e.assignee_id === assigneeId) return { id: e.id };
        const { error: upErr } = await supabase.from('operation_aar_entries')
            .update({ assignee_id: assigneeId })
            .eq('id', e.id)
            .eq('operation_id', operationId);
        handleSupabaseError({ error: upErr, message: 'Failed to reassign the action' });
        await resolveAction(organizationId, e.id, { by: 'system', reason: 'withdrawn' });
        if (!e.done_at) await notifyAction(organizationId, operationId, e.id, assigneeId, actorId);
        return { id: e.id };
    }
    const text = typeof input.text === 'string' ? (stripHtml(input.text, OPERATION_TEXT_LIMITS.action + 1)).trim() : '';
    if (text.length < 1 || text.length > OPERATION_TEXT_LIMITS.action) throw new Error(DEBRIEF_WORDS.actionText);
    const { data, error } = await supabase.from('operation_aar_entries')
        .insert({ operation_id: operationId, author_id: actorId, category: 'action_item', content: text, assignee_id: assigneeId })
        .select('id')
        .single();
    handleSupabaseError({ error, message: 'Failed to add the action' });
    const id = Number((data as { id: number }).id);
    await notifyAction(organizationId, operationId, id, assigneeId, actorId);
    return { id };
}

/** complete_action: its assignee or the operation's staff marks it done; its notice resolves. */
export async function completeAction(organizationId: string, operationId: string, entryId: unknown, actorId: number, staff: boolean): Promise<{ done: boolean }> {
    scoped('completeAction', organizationId, operationId);
    const id = Number(entryId);
    const { data: entry, error } = await supabase.from('operation_aar_entries')
        .select('id, category, assignee_id, done_at')
        .eq('id', id)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the action' });
    const e = entry as { id: number; category: string; assignee_id: number | null; done_at: string | null } | null;
    if (!e) throw new SecurityDenial("That action isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { organizationId, operationId } });
    if (e.category !== 'action_item') throw new Error(DEBRIEF_WORDS.notAnAction);
    if (!staff && e.assignee_id !== actorId) {
        throw new SecurityDenial(DEBRIEF_WORDS.notYours, { auditEvent: 'authz.ownership.denied', fields: { organizationId, operationId, entryId: id } });
    }
    if (e.done_at) return { done: false };
    const { data: done, error: upErr } = await supabase.from('operation_aar_entries')
        .update({ done_by: actorId, done_at: new Date().toISOString() })
        .eq('id', e.id)
        .eq('operation_id', operationId)
        .is('done_at', null)
        .select('id');
    handleSupabaseError({ error: upErr, message: 'Failed to mark the action done' });
    const wrote = Array.isArray(done) && done.length > 0;
    if (wrote) await resolveAction(organizationId, e.id, { by: 'user', userId: actorId });
    return { done: wrote };
}

/**
 * add_aar_entry: a contribution. Anyone who can see the operation adds an observation; its staff may
 * also add what to keep doing and what to fix. Actions go through addAction (they land on a person).
 */
export async function addContribution(operationId: string, input: { category?: unknown; content?: unknown }, authorId: number, staff: boolean): Promise<{ id: number }> {
    if (!operationId) throw new Error('addContribution: operationId is required');
    // The author is the dispatcher's member, passed explicitly — never a field of the nested input.
    if (typeof authorId !== 'number' || !Number.isInteger(authorId) || authorId <= 0) throw new Error('addContribution: authorUserId is required');
    const category = input.category === undefined ? 'observation' : input.category;
    const allowed = staff ? ['observation', 'sustain', 'improve'] : ['observation'];
    if (typeof category !== 'string' || !allowed.includes(category)) throw new Error(DEBRIEF_WORDS.observationOnly);
    const content = typeof input.content === 'string' ? (stripHtml(input.content, OPERATION_TEXT_LIMITS.contribution + 1)).trim() : '';
    if (content.length < 1 || content.length > OPERATION_TEXT_LIMITS.contribution) throw new Error(DEBRIEF_WORDS.contributionText);
    const { data, error } = await supabase.from('operation_aar_entries')
        .insert({ operation_id: operationId, author_id: authorId, category, content })
        .select('id')
        .single();
    handleSupabaseError({ error, message: 'Failed to add the contribution' });
    return { id: Number((data as { id: number }).id) };
}

/** delete_aar_entry: its author or the staff. An open action's notice is withdrawn with it. */
export async function deleteContribution(organizationId: string, operationId: string, entryId: unknown, actorId: number, staff: boolean): Promise<void> {
    scoped('deleteContribution', organizationId, operationId);
    const id = Number(entryId);
    const { data: entry, error } = await supabase.from('operation_aar_entries')
        .select('id, author_id, category, done_at')
        .eq('id', id)
        .eq('operation_id', operationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the entry' });
    const e = entry as { id: number; author_id: number; category: string; done_at: string | null } | null;
    if (!e) throw new SecurityDenial("That entry isn't on this operation.", { auditEvent: 'authz.cross_org.denied', fields: { organizationId, operationId } });
    if (!staff && e.author_id !== actorId) {
        throw new SecurityDenial(DEBRIEF_WORDS.notYours, { auditEvent: 'authz.ownership.denied', fields: { organizationId, operationId, entryId: id } });
    }
    const { error: delErr } = await supabase.from('operation_aar_entries').delete().eq('id', e.id).eq('operation_id', operationId);
    handleSupabaseError({ error: delErr, message: 'Failed to delete the entry' });
    if (e.category === 'action_item' && !e.done_at) await resolveAction(organizationId, e.id, { by: 'system', reason: 'withdrawn' });
}
