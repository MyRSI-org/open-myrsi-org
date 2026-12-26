/**
 * One HUD, and the viewer's role picks the layout: a member needs one sentence — what am I meant to be
 * doing — six tiles and one ready button; the commander needs everything at once, worst first, with a
 * nudge on each row. No score anywhere: readiness is a state right now, not a record about a person.
 */
import {
    OperationStatus, PhaseStatus, TaskStatus,
    type DutyShiftWire, type HydratedOperation, type OperationLogEntry, type OperationPhase, type OperationShipSlot,
} from '../../../../types';
import { wireShiftState } from '../../../../lib/duty';
import { ORDER_SECTION_WORDS } from '../plan/planModel';

const filled = (v: string | null | undefined): v is string => typeof v === 'string' && v.trim().length > 0;
const two = (n: number): string => String(n).padStart(2, '0');
const byTime = (a: OperationLogEntry, b: OperationLogEntry) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id;

// ── Phases ───────────────────────────────────────────────────────────────────────────────────────

/** The sequential phases in their order (advance_phase walks these; a contingency phase is not one of them). */
export function sequentialPhases(op: Pick<HydratedOperation, 'phases'>): OperationPhase[] {
    return [...(op.phases ?? [])]
        .filter((p) => (p.phaseType ?? 'sequential') === 'sequential')
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

export interface ActivePhase {
    phase: OperationPhase;
    /** 1-based, among the sequential phases. */
    index: number;
    total: number;
}

/** The open phase ("Phase 2 of 4"); null when none is open. */
export function activePhaseOf(op: Pick<HydratedOperation, 'phases'>): ActivePhase | null {
    const seq = sequentialPhases(op);
    const i = seq.findIndex((p) => p.status === PhaseStatus.Active);
    return i >= 0 ? { phase: seq[i], index: i + 1, total: seq.length } : null;
}

/** The phase advance_phase would open next, or null at the last one. */
export function nextPhaseOf(op: Pick<HydratedOperation, 'phases'>): { phase: OperationPhase; index: number } | null {
    const seq = sequentialPhases(op);
    const current = seq.findIndex((p) => p.status === PhaseStatus.Active);
    const after = current >= 0 ? seq.slice(current + 1) : seq;
    const next = after.find((p) => (p.status ?? PhaseStatus.Pending) === PhaseStatus.Pending);
    return next ? { phase: next, index: seq.indexOf(next) + 1 } : null;
}

// ── Your job right now ──────────────────────────────────────────────────────────

export interface Job {
    text: string;
    source: 'task' | 'phase' | 'mission' | 'none';
    taskId?: number;
}

const OPEN_TASK: ReadonlySet<string> = new Set([TaskStatus.Pending, TaskStatus.Active]);

export function jobOf(op: Pick<HydratedOperation, 'phases' | 'tasks' | 'description'>, viewerId: number | null | undefined): Job {
    const active = activePhaseOf(op);
    if (active && viewerId != null) {
        const mine = (op.tasks ?? [])
            .filter((t) => t.phaseId === active.phase.id && t.assignedUserId === viewerId && OPEN_TASK.has(t.status))
            .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)[0];
        if (mine && filled(mine.title)) return { text: mine.title.trim(), source: 'task', taskId: mine.id };
    }
    if (active && filled(active.phase.description)) return { text: active.phase.description.trim(), source: 'phase' };
    if (filled(op.description)) return { text: op.description.trim(), source: 'mission' };
    return { text: '', source: 'none' };
}

// ── Seats ────────────────────────────────────────────────────────────────────────────────────────

export interface SeatRef {
    seat: OperationShipSlot;
    /** The top-level element the seat sits on (the seat itself for an element held as one seat). */
    element: OperationShipSlot;
    /** "Seat 1 · Pilot" (the seat's name and role), or the element's name for an element held as one seat. */
    seatWords: string;
}

const held = (slot: OperationShipSlot) => slot.assignments.filter((a) => a.status === 'assigned');

/** Where someone sits, from the detail's slots; null when they hold no seat. */
export function seatOf(op: Pick<HydratedOperation, 'shipSlots'>, userId: number | null | undefined): SeatRef | null {
    if (userId == null) return null;
    const slots = op.shipSlots ?? [];
    const seat = slots.find((s) => held(s).some((a) => a.userId === userId));
    if (!seat) return null;
    const element = seat.parentSlotId != null ? slots.find((s) => s.id === seat.parentSlotId) ?? seat : seat;
    const seatWords = element === seat ? seat.label : seat.seatRole ? `${seat.label} · ${seat.seatRole}` : seat.label;
    return { seat, element, seatWords };
}

// ── The wall: readiness, worst first ────────────────────────────────────────────────────

export type ReadinessWord = 'Not ready' | 'Lapsed' | 'Ready';

/**
 * Worst first: not ready, then a seated member whose shift lapsed (the seat is held), then the ready. A seat is
 * optional (the Operations rework): someone on the roster without one is ready or not like anyone else, and their row
 * says "No seat" where a seat would be.
 */
export const READINESS_RANK: Readonly<Record<ReadinessWord, number>> = Object.freeze({ 'Not ready': 0, Lapsed: 1, Ready: 2 });

export interface ReadinessRow {
    userId: number;
    name: string;
    avatarUrl?: string;
    word: ReadinessWord;
    /** "Nightjar · Seat 2 · Scanner", or null without a seat. */
    seatWords: string | null;
    /** Their own live status ("Engaged"), when they set one. */
    liveStatus: string | null;
    /** The row's second line ("Shift ran out 6 min ago — seat held"), or null. */
    sub: string | null;
    /** Everyone but the ready may be nudged. */
    nudgeable: boolean;
}

export function readinessRows(
    op: Pick<HydratedOperation, 'participants' | 'shipSlots'>,
    { shiftOf, nowMs }: { shiftOf?: ((userId: number) => DutyShiftWire | null) | null; nowMs: number },
): ReadinessRow[] {
    const rows = (op.participants ?? []).filter((p) => !p.timeLeft).map((p): ReadinessRow => {
        const seat = seatOf(op, p.userId);
        const shift = shiftOf ? shiftOf(p.userId) : null;
        const lapsed = !!shift && wireShiftState(shift, nowMs) === 'lapsed';
        const word: ReadinessWord = p.isReady ? 'Ready' : lapsed && seat ? 'Lapsed' : 'Not ready';
        let sub: string | null = null;
        if (word === 'Lapsed' && shift) {
            const ended = Date.parse(shift.endedAt ?? shift.endsAt);
            const mins = Number.isFinite(ended) ? Math.max(0, Math.floor((nowMs - ended) / 60_000)) : null;
            sub = mins === null ? 'Shift ran out · seat held' : `Shift ran out ${mins} min ago · seat held`;
        }
        return {
            userId: p.userId,
            name: p.user?.name ?? 'A member',
            avatarUrl: p.user?.avatarUrl,
            word,
            seatWords: seat ? (seat.element === seat.seat ? seat.element.label : `${seat.element.label} · ${seat.seatWords}`) : null,
            liveStatus: p.liveStatus ?? null,
            sub,
            nudgeable: word !== 'Ready',
        };
    });
    return rows.sort((a, b) => READINESS_RANK[a.word] - READINESS_RANK[b.word] || a.name.localeCompare(b.name) || a.userId - b.userId);
}

/** "7 of 10 ready · 70%": the ready over everyone on the roster. */
export function readinessSummary(rows: readonly ReadinessRow[]): { ready: number; total: number; pct: number; notReady: number } {
    const ready = rows.filter((r) => r.word === 'Ready').length;
    return { ready, total: rows.length, pct: rows.length > 0 ? Math.round((ready / rows.length) * 100) : 0, notReady: rows.length - ready };
}

// ── The log ──────────────────────────────────────────────────────────────────────────────────────

/** The lines a late joiner reads first: what command said and how the op moved. */
const MISSED_KINDS: ReadonlySet<string> = new Set(['ORDER', 'ALERT', 'PHASE']);

/** The last three ORDER / ALERT / PHASE lines, oldest of them first (1e: numbered in the order they happened). */
export function whatYouMissed(log: readonly OperationLogEntry[] | null | undefined, n = 3): OperationLogEntry[] {
    return (log ?? []).filter((l) => MISSED_KINDS.has(l.entryType)).sort(byTime).slice(-n);
}

/** The key a member's last look at an operation's log is kept under (this browser only). */
export const lastLookKey = (operationId: string): string => `myrsi.op.${operationId}.lastLook`;

/** Who a broadcast reaches (the server's rule, alertRecipientsByOrg): everyone on the roster who has not declined. */
export function alertAudience(op: Pick<HydratedOperation, 'participants'>): number {
    return (op.participants ?? []).filter((p) => !p.timeLeft && p.rsvpStatus !== 'Declined').length;
}

/** A member's "What changed" leaves the money out (the treasury's lines are the ledger's). */
const MONEY_KINDS: ReadonlySet<string> = new Set(['UEC_DEPOSIT', 'UEC_COST', 'SETTLEMENT']);

/** The log a member reads on the HUD, newest first. */
export function changedLines(log: readonly OperationLogEntry[] | null | undefined): OperationLogEntry[] {
    return (log ?? []).filter((l) => !MONEY_KINDS.has(l.entryType)).sort(byTime).reverse();
}

/** How many of those lines are newer than the viewer's last look (none on a first look). */
export function newSince(lines: readonly OperationLogEntry[], lastLookMs: number | null): number {
    if (lastLookMs === null) return 0;
    return lines.filter((l) => Date.parse(l.createdAt) > lastLookMs).length;
}

export type LogFilter = 'all' | 'orders' | 'status';

const ORDER_KINDS: ReadonlySet<string> = new Set(['ORDER', 'ALERT', 'EAM']);
const STATUS_KINDS: ReadonlySet<string> = new Set(['STATUS_CHANGE', 'PHASE', 'JOIN', 'LEAVE', 'ADD_MEMBER']);

/** The wall's log (All · Orders · Status), newest first. */
export function filterLog(log: readonly OperationLogEntry[] | null | undefined, filter: LogFilter): OperationLogEntry[] {
    const lines = changedLines(log);
    if (filter === 'orders') return lines.filter((l) => ORDER_KINDS.has(l.entryType));
    if (filter === 'status') return lines.filter((l) => STATUS_KINDS.has(l.entryType));
    return lines;
}

/** A line's kind: its glyph and its mono word (kinds by icon and word, never a hue). */
export const LOG_KINDS: Readonly<Record<string, { icon: string; word: string }>> = Object.freeze({
    ORDER: { icon: 'fa-bullhorn', word: 'Order' },
    ALERT: { icon: 'fa-triangle-exclamation', word: 'Broadcast' },
    EAM: { icon: 'fa-tower-broadcast', word: 'Emergency message' },
    PHASE: { icon: 'fa-forward-step', word: 'Phase' },
    STATUS_CHANGE: { icon: 'fa-signal', word: 'Status change' },
    JOIN: { icon: 'fa-user-plus', word: 'Joined' },
    LEAVE: { icon: 'fa-person-walking-arrow-right', word: 'Left' },
    ADD_MEMBER: { icon: 'fa-user-plus', word: 'Added' },
    NOTE: { icon: 'fa-comment', word: 'Log' },
    UPDATE: { icon: 'fa-pen', word: 'Order details' },
});

export const logKindOf = (entryType: string) => LOG_KINDS[entryType] ?? { icon: 'fa-circle-info', word: 'Log' };

/** An ALERT line reads without the server's "Operations Alert:" prefix (the kind says it). */
export const lineText = (l: OperationLogEntry): string => (l.entryType === 'ALERT' ? (l.logEntry ?? '').replace(/^Operations Alert:\s*/, '') : (l.logEntry ?? ''));

/** The wall log's search: the words on a line as drawn (its text, its kind, an order's heading and who logged it), nothing else. */
export function searchLog(lines: readonly OperationLogEntry[], term: string): OperationLogEntry[] {
    const t = term.trim().toLowerCase();
    if (!t) return [...lines];
    return lines.filter((l) => lineText(l).toLowerCase().includes(t)
        || logKindOf(l.entryType).word.toLowerCase().includes(t)
        || (l.section ? ORDER_SECTION_WORDS[l.section].toLowerCase().includes(t) : false)
        || (l.author?.name ?? '').toLowerCase().includes(t));
}

/** How many lines each wall-log filter leaves (All · Orders · Status), under the search. */
export function logFilterCounts(log: readonly OperationLogEntry[] | null | undefined, term: string): Record<LogFilter, number> {
    return {
        all: searchLog(filterLog(log, 'all'), term).length,
        orders: searchLog(filterLog(log, 'orders'), term).length,
        status: searchLog(filterLog(log, 'status'), term).length,
    };
}

// ── The clock ────────────────────────────────────────────────────────────────────────────────────

/** "00:42:18" since go-live; "00:00:00" before a start is known. */
export function missionClock(startIso: string | null | undefined, nowMs: number): string {
    const from = startIso ? Date.parse(startIso) : NaN;
    const s = Number.isFinite(from) ? Math.max(0, Math.floor((nowMs - from) / 1000)) : 0;
    return `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
}

/** Minutes since go-live, for "Joining 42 minutes late"; null before go-live or without a start. */
export function lateMinutes(op: Pick<HydratedOperation, 'status' | 'activeStartTime'>, nowMs: number): number | null {
    if (op.status !== OperationStatus.Active || !op.activeStartTime) return null;
    const from = Date.parse(op.activeStartTime);
    return Number.isFinite(from) ? Math.max(0, Math.floor((nowMs - from) / 60_000)) : null;
}

// ── Crew and formation (1c) ──────────────────────────────────────────────────────────────────────

export interface CrewSeat {
    /** One row per holder: a seat of several places has a row for each, and one open row while a place is free. */
    key: string;
    seat: OperationShipSlot;
    words: string;
    holder: { userId: number; name: string; avatarUrl?: string; liveStatus: string | null; ready: boolean } | null;
    mine: boolean;
}

/**
 * The seats of the element the viewer sits on, with who holds each (1c "Your crew"). A seat of several places
 * (a group slot, capacity > 1) lists every holder — the viewer among them — then one open row while a place is
 * free: its first holder alone left the viewer out of their own crew.
 */
export function crewOf(op: Pick<HydratedOperation, 'shipSlots' | 'participants'>, viewerId: number | null | undefined): { element: OperationShipSlot; seats: CrewSeat[] } | null {
    const mine = seatOf(op, viewerId);
    if (!mine) return null;
    const slots = op.shipSlots ?? [];
    const seats = mine.element === mine.seat ? [mine.seat] : slots.filter((s) => s.parentSlotId === mine.element.id).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    const person = (userId: number) => (op.participants ?? []).find((p) => p.userId === userId);
    return {
        element: mine.element,
        seats: seats.flatMap((seat): CrewSeat[] => {
            const words = seat.seatRole ? `${seat.label} · ${seat.seatRole}` : seat.label;
            const rows: CrewSeat[] = held(seat).map((a) => {
                const p = person(a.userId);
                return {
                    key: `${seat.id}:${a.userId}`,
                    seat,
                    words,
                    holder: { userId: a.userId, name: p?.user?.name ?? a.applicant?.name ?? 'A member', avatarUrl: p?.user?.avatarUrl, liveStatus: p?.liveStatus ?? null, ready: !!p?.isReady && !p.timeLeft },
                    mine: a.userId === viewerId,
                };
            });
            if (rows.length < Math.max(1, Number(seat.capacity) || 1)) rows.push({ key: `${seat.id}:open`, seat, words, holder: null, mine: false });
            return rows;
        }),
    };
}

export interface FormationRow {
    element: OperationShipSlot;
    /** People seated on it. */
    pax: number;
    ready: number;
    /** Its status on the wall ("Engaged"), or null with none set. */
    liveStatus: string | null;
}

/** Every element with its people and its status (1c "Formation at a glance", the wall's elements). */
export function formationOf(op: Pick<HydratedOperation, 'shipSlots' | 'participants'>): FormationRow[] {
    const slots = op.shipSlots ?? [];
    const ready = new Set((op.participants ?? []).filter((p) => p.isReady && !p.timeLeft).map((p) => p.userId));
    return slots.filter((s) => s.parentSlotId == null).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((element) => {
        const seats = slots.filter((s) => s.parentSlotId === element.id);
        const holders = (seats.length > 0 ? seats : [element]).flatMap((s) => held(s).map((a) => a.userId));
        return { element, pax: holders.length, ready: holders.filter((id) => ready.has(id)).length, liveStatus: element.liveStatus ?? null };
    });
}

// ── Live: which body under the strip and the board ─────────────────────────────────────────────────

/** Which Desk Live draws (pure; the tests read it): the run staff's (with their own job when on the roster), a member's, or the join card. */
export type LiveBody = 'wall' | 'hud' | 'join';

export function liveBodyOf(abilities: { runStaff: boolean; onRoster: boolean }): LiveBody {
    if (abilities.runStaff) return 'wall';
    // Everyone on the roster gets the HUD, seated or not: a seat is optional (the rework); the join card is for
    // someone who is not on the operation yet.
    return abilities.onRoster ? 'hud' : 'join';
}

/** A nomination names a member of this org on this roster, and an officer does not put themselves up. A guest's id is a negative key. */
export const mayNominateOn = (memberId: number, meId: number | null): boolean => Number.isSafeInteger(memberId) && memberId > 0 && memberId !== meId;
