// =============================================================================
// The reads a split's basis is worked out from (lib/operations/splitBasis.ts)
// =============================================================================
// Server, reads only, org-scoped (fail closed on a missing org). It imports nothing of the treasury (settlement,
// ledgerSpine, finances): the op side reads the basis under the ESLint money ban (tests/opSideImportBan.test.ts).
//
// A settled operation reads its stored basis and NOTHING else (never the org's settings: a settled split never moves). An unsettled
// one reads, exactly and with explicit columns, only what its split needs: the org's settings row by itself, the seats' roles and
// the seat log and held seats under By role weight, and the hulls the close recorded (operations.closed_hulls, on the op row the
// caller read). A read that fails, or a stored list, percent or hull record out of its shape, is `unread`: never a dropped role or
// an allowance of 0. No settings row is no list and the allowance off. Custom reads nothing.
import { supabase } from './common.js';
import { readExactly } from './exactReads.js';
import { readHeldSeats, readSeatLog } from './opDebrief.js';
import { closedSpansOf, type HeldSeatInput, type SeatEventInput } from '../operations/seatTime.js';
import {
    closedHullsOf, draftSplitBasis, hullAllowancePercentOf, memberSeatRoles, seatRolesOf, storedSplitBasisRead,
    type SeatRoleWeight, type SplitBasisRead,
} from '../operations/splitBasis.js';
import { debriefLock } from '../operations/phase.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.splitBasis' });

/** The most seats one operation's basis reads (a refusal past it, never a silent cut). */
const SPLIT_SLOT_READ_CAP = 2000;

/** The operation as the basis reads it: the caller's own org-scoped read of the row. */
export interface SplitBasisOp {
    id: string;
    /** operations.status as read: the debrief's lock is a Concluded operation's alone (debriefLock). */
    status: string | null;
    payoutMode: string | null;
    settledAt: string | null;
    /** operations.split_basis as read. */
    splitBasis: unknown;
    /** operations.closed_hulls as read. */
    closedHulls: unknown;
    activeStartTime: string | null;
    activeEndTime: string | null;
    closedSpans: unknown;
    debriefLocksAt: string | null;
}

/** The seat log and the held seats, when the caller has read them already (null: that read failed). */
export interface SeatLogRead {
    events: SeatEventInput[];
    holds: HeldSeatInput[];
}

/** The split's settings: the org's seat-role list and its allowance (0: off). */
export interface SplitSettings {
    seatRoles: SeatRoleWeight[];
    percent: number;
}

/**
 * The split's settings as the org's operationsConfig row holds them, the way every unsettled operation's basis reads them:
 * no row is no seat roles and no allowance; null when the row is out of shape (the basis is then unread). The one reading,
 * shared by readSplitSettings and by the settings save (lib/db/ops.ts updateOperationsConfig), which compares its two sides.
 */
export function splitSettingsOf(row: { value?: unknown } | null): SplitSettings | null {
    if (!row) return { seatRoles: [], percent: 0 };
    const value = row.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const v = value as { seatRoles?: unknown; hullAllowancePercent?: unknown };
    const seatRoles = seatRolesOf(v.seatRoles);
    const percent = hullAllowancePercentOf(v.hullAllowancePercent);
    return seatRoles === null || percent === null ? null : { seatRoles, percent };
}

/**
 * The most changes of the split's settings the row's history keeps while a change no locked payout reads can go; a change one
 * reads is never dropped (splitHistoryAfterSave), so the history may hold more.
 */
export const SPLIT_HISTORY_MAX = 50;

/** The split's settings that stood until `until` (an ISO time: the save that replaced them). */
type SplitSettingsChange = SplitSettings & { until: string };

/**
 * The operationsConfig row's `splitHistory` (written only by the settings save, lib/db/ops.ts updateOperationsConfig): every
 * change of the seat roles or the allowance, the settings that stood before it and when they stopped, oldest first.
 * `since` is null while the history is whole, else the time before which it no longer says what stood (a history reset).
 * None stored is a whole, empty history; one out of its shape is null.
 */
function splitHistoryOf(raw: unknown): { since: string | null; changes: SplitSettingsChange[] } | null {
    if (raw === undefined || raw === null) return { since: null, changes: [] };
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;
    const h = raw as { since?: unknown; changes?: unknown };
    const since = h.since === undefined || h.since === null ? null : h.since;
    if ((since !== null && (typeof since !== 'string' || !Number.isFinite(Date.parse(since)))) || !Array.isArray(h.changes)) return null;
    const changes: SplitSettingsChange[] = [];
    for (const c of h.changes as unknown[]) {
        if (typeof c !== 'object' || c === null || Array.isArray(c)) return null;
        const e = c as { seatRoles?: unknown; hullAllowancePercent?: unknown; until?: unknown };
        const seatRoles = seatRolesOf(e.seatRoles);
        const percent = hullAllowancePercentOf(e.hullAllowancePercent);
        if (seatRoles === null || percent === null || typeof e.until !== 'string' || !Number.isFinite(Date.parse(e.until))) return null;
        changes.push({ seatRoles, percent, until: e.until });
    }
    changes.sort((a, b) => Date.parse(a.until) - Date.parse(b.until));
    return { since: since as string | null, changes };
}

/**
 * The split's settings an operation past its debrief lock reads (a split is fixed when its debrief locks, so a later save
 * moves only operations not yet locked): those that stood at `lockMs`, the first change saved at or after the lock (a save
 * at the lock's own instant finds the operation locked, lib/db/ops.ts), else the settings now. `lockMs` null is a lock
 * whose time nobody can say (debriefLock): the oldest the history holds. Null when that cannot be told: the history out of
 * shape, or cut after the lock; and when the settings it lands on are out of shape (splitSettingsOf).
 */
export function splitSettingsAtLock(row: { value?: unknown } | null, lockMs: number | null): SplitSettings | null {
    const now = splitSettingsOf(row);
    if (!row) return now;
    const value = row.value;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const history = splitHistoryOf((value as { splitHistory?: unknown }).splitHistory);
    if (history === null) return null;
    if (history.since !== null && (lockMs === null || lockMs <= Date.parse(history.since))) return null;
    const stood = lockMs === null ? history.changes[0] : history.changes.find((c) => Date.parse(c.until) >= lockMs);
    return stood ? { seatRoles: stood.seatRoles, percent: stood.percent } : now;
}

const sameSplitSettings = (a: SplitSettings, b: SplitSettings): boolean => a.percent === b.percent
    && a.seatRoles.length === b.seatRoles.length
    && a.seatRoles.every((r, i) => r.label === b.seatRoles[i].label && r.tenths === b.seatRoles[i].tenths);

/**
 * The changes a locked payout reads kept (for each lock, the first change saved at or after it; for a lock nobody can date,
 * the oldest), and while the history is past SPLIT_HISTORY_MAX the others dropped, oldest first. Dropping a change no lock
 * reads moves no lookup (splitSettingsAtLock reads the first change at or after a lock; a later lock reads the settings now).
 */
function dropUnread(changes: SplitSettingsChange[], locks: ReadonlyArray<number | null>): SplitSettingsChange[] {
    const read = new Set<number>();
    for (const lock of locks) {
        const i = lock === null ? 0 : changes.findIndex((c) => Date.parse(c.until) >= lock);
        if (i >= 0) read.add(i);
    }
    let over = changes.length - SPLIT_HISTORY_MAX;
    return changes.filter((_, i) => {
        if (over > 0 && !read.has(i)) {
            over -= 1;
            return false;
        }
        return true;
    });
}

/**
 * The `splitHistory` a settings save writes (undefined: none to write). `was` the split's settings stored before the save,
 * `now` after it (splitSettingsOf). A change appends `was`, until `nowIso`; a `was` out of shape appends nothing (the
 * operations locked while it stood read the next settings saved). A stored history out of shape starts again from `nowIso`
 * (the operations locked before it then read as unread, never a guess). `locks`: the lock times of the org's unsettled
 * money operations past their lock (null for one nobody can date); with them, a history past SPLIT_HISTORY_MAX drops only
 * changes none of them reads (dropUnread), so no locked payout ever loses its split. Without them (null, the default)
 * nothing is dropped.
 */
export function splitHistoryAfterSave(
    raw: unknown, was: SplitSettings | null, now: SplitSettings | null, nowIso: string, locks: ReadonlyArray<number | null> | null = null,
): unknown {
    const read = splitHistoryOf(raw);
    if (read === null) log.warn('split basis: the stored history of the split settings is out of shape; it starts again');
    const since = read === null ? nowIso : read.since;
    const appended = read === null ? [] : read.changes;
    if (was !== null && (now === null || !sameSplitSettings(was, now))) appended.push({ seatRoles: was.seatRoles, percent: was.percent, until: nowIso });
    const changes = locks !== null && appended.length > SPLIT_HISTORY_MAX ? dropUnread(appended, locks) : appended;
    if (since === null && changes.length === 0) return undefined;
    return {
        since,
        changes: changes.map((c) => ({ seatRoles: c.seatRoles.map((r) => ({ label: r.label, tenths: r.tenths })), hullAllowancePercent: c.percent, until: c.until })),
    };
}

/** Whether a history as splitHistoryAfterSave writes it holds more than SPLIT_HISTORY_MAX changes (the save then reads the locks). */
export function splitHistoryOverCap(history: unknown): boolean {
    const changes = typeof history === 'object' && history !== null ? (history as { changes?: unknown }).changes : undefined;
    return Array.isArray(changes) && changes.length > SPLIT_HISTORY_MAX;
}

/**
 * The split's settings (splitSettingsOf); with `lockMs` (an operation past its debrief lock), as they stood at the lock
 * (splitSettingsAtLock). Null when they could not be read or are out of shape.
 */
export async function readSplitSettings(organizationId: string, lockMs?: number | null): Promise<SplitSettings | null> {
    if (!organizationId) throw new Error('readSplitSettings: organizationId is required');
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'operationsConfig')
        .maybeSingle();
    if (error) {
        log.warn('split basis: the operations settings could not be read', { organizationId, code: error.code });
        return null;
    }
    const row = data as { value?: unknown } | null;
    const settings = lockMs === undefined ? splitSettingsOf(row) : splitSettingsAtLock(row, lockMs);
    if (settings === null) log.warn('split basis: the stored seat roles, allowance or their history are out of shape', { organizationId });
    return settings;
}

/** Every seat of one operation and its typed role, read exactly (the caller has the operation in its org). */
async function readSeatRoles(operationId: string): Promise<Array<{ id: number; seatRole: string | null }>> {
    const rows = await readExactly<{ id: number; seat_role: string | null }>(
        "the operation's seats", SPLIT_SLOT_READ_CAP,
        () => supabase.from('operation_ship_slots').select('id', { count: 'exact', head: true }).eq('operation_id', operationId),
        (from, to) => supabase.from('operation_ship_slots').select('id, seat_role')
            .eq('operation_id', operationId).order('id', { ascending: true }).range(from, to),
    );
    return rows.map((r) => ({ id: Number(r.id), seatRole: r.seat_role }));
}

/**
 * By role weight's seat reads, all at once: the seat log and the held seats (or the caller's, null when its read failed: then
 * nothing more is read) and every seat's role. Rejects when any read fails; its rejection is held until readSplitBasis awaits
 * it, after the settings.
 */
function readRoleSeats(
    organizationId: string, op: SplitBasisOp, seats: SeatLogRead | null | undefined,
): Promise<(SeatLogRead & { slots: Array<{ id: number; seatRole: string | null }> }) | null> {
    const read: Promise<(SeatLogRead & { slots: Array<{ id: number; seatRole: string | null }> }) | null> = seats === null
        ? Promise.resolve(null)
        : Promise.all([
            seats === undefined ? Promise.all([readSeatLog(organizationId, op.id), readHeldSeats(op.id)]) : [seats.events, seats.holds] as const,
            readSeatRoles(op.id),
        ]).then(([[events, holds], slots]) => ({ events, holds, slots }));
    read.catch(() => undefined);
    return read;
}

/**
 * The basis of one operation of THIS org, as its readers hand it on (SplitBasisRead). `op` is the caller's org-scoped
 * read of the operation's row; `rosterUserIds` every roster member. `seats` is the seat log and held seats when the
 * caller read them (null: its read failed); left out, they are read here when the split needs them. Never throws for a
 * failed read: that is `unread`.
 */
export async function readSplitBasis(
    organizationId: string,
    op: SplitBasisOp,
    rosterUserIds: readonly number[],
    seats?: SeatLogRead | null,
): Promise<SplitBasisRead> {
    if (!organizationId) throw new Error('readSplitBasis: organizationId is required');
    if (op.settledAt !== null) return storedSplitBasisRead(op.splitBasis);
    const mode = op.payoutMode;
    if (mode === 'custom') {
        return { state: 'live', basis: draftSplitBasis({ mode, percent: 0, seatRoles: [], rosterUserIds, memberRoles: null, closedHulls: [] }) };
    }
    const closedHulls = closedHullsOf(op.closedHulls);
    if (closedHulls === null) {
        log.warn('split basis: the hulls recorded at close are out of shape', { organizationId, operationId: op.id });
        return { state: 'unread' };
    }
    // Past the debrief lock the split stands as it stood at the lock: a later save moves live operations only.
    const lock = debriefLock({ status: op.status, debriefLocksAt: op.debriefLocksAt, activeEndTime: op.activeEndTime });
    const settingsRead = readSplitSettings(organizationId, lock.locked ? (lock.locksAt === null ? null : Date.parse(lock.locksAt)) : undefined);
    // By role weight's seat reads go beside the settings: none reads another's answer. Any of them failing is `unread`, as is
    // the settings read failing; the seats' answer is never read before the settings'.
    const seatsRead = mode === 'role' ? readRoleSeats(organizationId, op, seats) : null;
    const settings = await settingsRead;
    if (settings === null) return { state: 'unread' };
    let memberRoles: Map<number, string | null> | null = null;
    if (seatsRead) {
        try {
            const read = await seatsRead;
            if (read === null) return { state: 'unread' };
            const startMs = op.activeStartTime ? Date.parse(op.activeStartTime) : Number.NaN;
            const endMs = op.activeEndTime ? Date.parse(op.activeEndTime) : Number.NaN;
            memberRoles = memberSeatRoles({
                slots: read.slots,
                events: read.events,
                holds: read.holds,
                startMs,
                endMs,
                closed: closedSpansOf(op.closedSpans),
                stamped: !!op.debriefLocksAt,
            });
        } catch (err) {
            log.warn('split basis: the seats or the seat log could not be read', { organizationId, operationId: op.id, err });
            return { state: 'unread' };
        }
    }
    return {
        state: 'live',
        basis: draftSplitBasis({ mode, percent: settings.percent, seatRoles: settings.seatRoles, rosterUserIds, memberRoles, closedHulls }),
    };
}
