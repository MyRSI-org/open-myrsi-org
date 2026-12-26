// =============================================================================
// What By role weight and the hull allowance are worked out from
// =============================================================================
// Pure (no database, no clock), both programs: the browser and the server read the same shapes and the same rules
// (clientProgramBoundary). It imports nothing of the treasury: the op side may use it under the ESLint money ban
// (tests/opSideImportBan.test.ts).
//
// The basis (operations.split_basis, 041) is ONE flat shape, `{ v: 1, mode, percent, per_hull, weights, hulls }`, the
// same object the settle sends as `p_expect.basis` and the database keeps for ever once settled. finance_settle_operation
// checks it exactly, so the arithmetic here equals the SQL's.
//   - weights: only and always under `role`, one per roster member, tenths 1-50 (10 = ×1), the role it came from (the
//     org's label when the seat's role is on its list, else the seat's own words, at most 40 characters; null: no seat,
//     or a seat with no role). An unlisted role, a seat with none and a member who never sat weigh ×1.
//   - hulls: each paid owner's hulls from operations.closed_hulls ONLY (recorded by the database at the close and
//     never read again): an org-owned hull (no owner) counts for nobody; a lent hull counts for its owner; an owner
//     the split pays nothing counts none, and the hull's portion stays with the crew. At most 20 per owner (the SQL's
//     bound).
//   - per_hull: LEAST(floor(pool × percent / 100), floor(floor(pool / 2) / the hulls counted)), 0 with none counted
//     (each hull takes the percentage; all of them together never pass half the pool).
//   - percent: the org's allowance, and always 0 under Custom.
// A member's seat role is the seat they held longest while the operation ran where the seat log vouches for it
// (seatLogVouches), else the seat they hold at the close, else none. Labels match case-folded and trimmed.
import { seatLogVouches, seatTimeByMember, type ClosedSpan, type HeldSeatInput, type SeatEventInput } from './seatTime.js';
import { stripHtmlWords } from '../textSanitize.js';

/** One roster member's weight under By role weight. */
export type SplitBasisWeight = { user_id: number; tenths: number; role: string | null };

/** The hulls counted for one paid owner. */
export type SplitBasisHulls = { user_id: number; count: number };

/**
 * What a settlement split on (operations.split_basis). One flat type alias of two flat arrays, so it stays assignable to the
 * generated `Json` argument (the settle's `p_expect`) without deepening that check.
 */
export type SplitBasis = {
    v: 1;
    mode: string | null;
    percent: number;
    per_hull: number;
    weights: SplitBasisWeight[];
    hulls: SplitBasisHulls[];
};

/**
 * The basis as a reader hands it on: `stored` for a settled operation that kept one; `none_before_041` for one
 * settled with none on record (no weights and no allowance, which is what it was); `live` for an unsettled operation,
 * worked out from the org's settings now; `unread` when anything it needs could not be read: never a confident split.
 */
export type SplitBasisRead =
    | { state: 'stored'; basis: SplitBasis }
    | { state: 'none_before_041' }
    | { state: 'live'; basis: SplitBasis }
    | { state: 'unread' };

/** One entry of the org's seat-role list (`settings.operationsConfig.seatRoles`). */
export type SeatRoleWeight = { label: string; tenths: number };

/** One hull operations.closed_hulls recorded at the close. */
export type ClosedHull = { ship_id: number; owner_id: number | null; via: 'operation' | 'loan' };

export const SEAT_ROLES_MAX = 30;
export const SEAT_ROLE_LABEL_MAX = 40;
export const ROLE_TENTHS_MIN = 1;
export const ROLE_TENTHS_MAX = 50;
/** ×1: an unlisted role, a seat with no role, a member who never sat. */
export const DEFAULT_ROLE_TENTHS = 10;
export const HULL_ALLOWANCE_PERCENT_MAX = 20;
/** The most hulls one owner may be counted for (041's bound on each count). */
export const HULLS_PER_OWNER_MAX = 20;

const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isTenths = (v: unknown): v is number => isWhole(v) && v >= ROLE_TENTHS_MIN && v <= ROLE_TENTHS_MAX;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** How a seat role matches the org's list: case-folded, outer spaces trimmed. */
export const roleKeyOf = (label: string): string => label.trim().toLowerCase();

/** "×1.5": a weight in tenths of ×1 as the screens write it (the debrief's rows, the settlement sheet, the settings). */
export const weightWords = (tenths: number): string => `×${(tenths / 10).toLocaleString('en-GB', { maximumFractionDigits: 1 })}`;

/** "+10%": a row's hull allowance as its part of the pool (the amount beside it says the rest). Null with none. */
export function hullPercentWords(allowance: number, pool: number): string | null {
    if (!(allowance > 0) || !(pool > 0)) return null;
    return `+${((allowance / pool) * 100).toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`;
}

/** A seat's typed role as the basis keeps it: trimmed, at most 40 characters (code points, as the SQL counts), null when empty. */
export function seatRoleWords(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const chars = [...raw.trim()];
    if (chars.length === 0) return null;
    return chars.slice(0, SEAT_ROLE_LABEL_MAX).join('').trim() || null;
}

/**
 * A seat role as every writer cleans it, so a list label and a typed role written the same way match (roleKeyOf): the
 * settings' list (lib/db/ops.ts seatRolesToSave), the slot editor (addShipSlot / updateShipSlot), the create intake and a
 * template (lib/operation-template-validate.ts, lib/db/operation-templates.ts). HTML and control characters out, line
 * breaks and tabs to one space, the outer spaces trimmed; inner spaces kept. The list refuses a label past 40; a seat cuts.
 */
export const seatRoleText = (raw: string): string => stripHtmlWords(raw).replace(/[\r\n\t]+/g, ' ').trim();

/** The words a seat's role past its bound is refused with, never cut (the writers; seat fields carry no maxLength). */
export const SEAT_ROLE_TOO_LONG_WORDS = `A seat's role is at most ${SEAT_ROLE_LABEL_MAX} characters.`;

/** A seat's role past its bound as a writer would clean it (code points, as the SQL counts). */
export const seatRoleTooLong = (raw: unknown): boolean => typeof raw === 'string' && [...seatRoleText(raw)].length > SEAT_ROLE_LABEL_MAX;

/** A seat's role as a seat stores it: seatRoleText, then at most 40 characters (seatRoleWords); null when nothing is left. */
export const seatRoleToStore = (raw: unknown): string | null => (typeof raw === 'string' ? seatRoleWords(seatRoleText(raw)) : null);

/**
 * `operationsConfig.seatRoles` as stored: absent is no list ([]); the list when every entry is in shape (at most 30; a
 * label of 1-40 characters, no two the same case-folded; tenths 1-50); null when ANY of it is not (the caller says it
 * could not read the basis, never a list with a role dropped).
 */
export function seatRolesOf(raw: unknown): SeatRoleWeight[] | null {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > SEAT_ROLES_MAX) return null;
    const seen = new Set<string>();
    const out: SeatRoleWeight[] = [];
    for (const e of raw) {
        if (!isObject(e) || typeof e.label !== 'string' || !isTenths(e.tenths)) return null;
        const label = e.label.trim();
        if (label.length < 1 || [...label].length > SEAT_ROLE_LABEL_MAX) return null;
        const key = roleKeyOf(label);
        if (seen.has(key)) return null;
        seen.add(key);
        out.push({ label, tenths: e.tenths });
    }
    return out;
}

/** `operationsConfig.hullAllowancePercent` as stored: absent is off; a whole 0-20; null when out of shape. */
export function hullAllowancePercentOf(raw: unknown): number | null {
    if (raw === undefined) return 0;
    return isWhole(raw) && raw >= 0 && raw <= HULL_ALLOWANCE_PERCENT_MAX ? raw : null;
}

/** operations.closed_hulls as read: NULL is no hull record ([]); the hulls when in shape; null when not. */
export function closedHullsOf(raw: unknown): ClosedHull[] | null {
    if (raw === null || raw === undefined) return [];
    if (!Array.isArray(raw)) return null;
    const out: ClosedHull[] = [];
    for (const e of raw) {
        if (!isObject(e) || !isWhole(e.ship_id) || !(e.owner_id === null || isWhole(e.owner_id)) || (e.via !== 'operation' && e.via !== 'loan')) return null;
        out.push({ ship_id: e.ship_id, owner_id: e.owner_id, via: e.via });
    }
    return out;
}

/**
 * operations.split_basis as read on a SETTLED operation: NULL is none on record; the basis when in its one shape;
 * `unread` otherwise (never a guess at what was paid).
 */
export function storedSplitBasisRead(raw: unknown): SplitBasisRead {
    if (raw === null || raw === undefined) return { state: 'none_before_041' };
    if (!isObject(raw) || raw.v !== 1 || !(raw.mode === null || typeof raw.mode === 'string')
        || !isWhole(raw.percent) || raw.percent < 0 || raw.percent > HULL_ALLOWANCE_PERCENT_MAX
        || !isWhole(raw.per_hull) || raw.per_hull < 0 || !Array.isArray(raw.weights) || !Array.isArray(raw.hulls)) {
        return { state: 'unread' };
    }
    const weights: SplitBasisWeight[] = [];
    for (const w of raw.weights) {
        if (!isObject(w) || !isWhole(w.user_id) || !isTenths(w.tenths) || !(w.role === null || typeof w.role === 'string')) return { state: 'unread' };
        weights.push({ user_id: w.user_id, tenths: w.tenths, role: w.role });
    }
    const hulls: SplitBasisHulls[] = [];
    for (const h of raw.hulls) {
        if (!isObject(h) || !isWhole(h.user_id) || !isWhole(h.count) || h.count < 1 || h.count > HULLS_PER_OWNER_MAX) return { state: 'unread' };
        hulls.push({ user_id: h.user_id, count: h.count });
    }
    return { state: 'stored', basis: { v: 1, mode: raw.mode, percent: raw.percent, per_hull: raw.per_hull, weights, hulls } };
}

/** The basis a read carries, when it carries one (`stored` or `live`). A bare basis is itself. */
export function basisOfRead(v: SplitBasis | SplitBasisRead | null | undefined): SplitBasis | null {
    if (!v) return null;
    if ('state' in v) return v.state === 'stored' || v.state === 'live' ? v.basis : null;
    return v;
}

/**
 * What each counted hull takes off the top. LEAST(floor(pool × percent / 100), floor(floor(pool / 2) / hulls)), 0 with
 * no hull, no allowance or nothing to share. Whole aUEC, exact (BigInt), as 041's settle checks it.
 */
export function perHullAllowance(pool: number, percent: number, hulls: number): number {
    const whole = Math.floor(pool);
    if (!Number.isSafeInteger(whole) || whole <= 0 || !isWhole(percent) || percent <= 0 || !isWhole(hulls) || hulls <= 0) return 0;
    const p = BigInt(whole);
    const byPercent = (p * BigInt(percent)) / 100n;
    const byHalf = (p / 2n) / BigInt(hulls);
    return Number(byPercent < byHalf ? byPercent : byHalf);
}

/** What a member's seat role is read from. */
export interface SeatRoleSource {
    /** Every seat of the operation: its id and its typed role. */
    slots: ReadonlyArray<{ id: number; seatRole: string | null }>;
    /** The seat log (015), every event. */
    events: readonly SeatEventInput[];
    /** The seats held now: once the operation has closed, the seats held at its close (seat edits are refused then). */
    holds: readonly HeldSeatInput[];
    /** The run: go-live and close (ms; NaN when unknown) and the spans a reopened operation stood closed. */
    startMs: number;
    endMs: number;
    closed: readonly ClosedSpan[];
    /** The debrief lock was stamped at a close under 015 (debrief_locks_at): only then can the log vouch. */
    stamped: boolean;
}

/**
 * Each member's seat role: the seat they held longest while the operation ran, where the seat log vouches for the seats
 * (seatLogVouches); else the seat they hold at the close; else none (absent from the map). The role is the seat's own
 * words (seatRoleWords), null for a seat with none.
 */
export function memberSeatRoles(src: SeatRoleSource): Map<number, string | null> {
    const roleOfSlot = new Map<number, string | null>(src.slots.map((s) => [s.id, seatRoleWords(s.seatRole)]));
    const out = new Map<number, string | null>();
    const ran = Number.isFinite(src.startMs) && Number.isFinite(src.endMs);
    if (ran && src.stamped && seatLogVouches(src.events, src.holds, src.startMs)) {
        for (const t of seatTimeByMember(src.events, { startMs: src.startMs, endMs: src.endMs, closed: src.closed }).values()) {
            if (t.mainSlotId !== null && roleOfSlot.has(t.mainSlotId)) out.set(t.userId, roleOfSlot.get(t.mainSlotId) ?? null);
        }
    }
    for (const h of src.holds) {
        if (h.userId === null || out.has(h.userId) || h.slotId === null || !roleOfSlot.has(h.slotId)) continue;
        out.set(h.userId, roleOfSlot.get(h.slotId) ?? null);
    }
    return out;
}

/** A member's weight from their seat role and the org's list: the list's weight and label on a match, else ×1 and their own words. */
export function roleWeightOf(role: string | null, list: readonly SeatRoleWeight[]): { tenths: number; role: string | null } {
    if (role === null) return { tenths: DEFAULT_ROLE_TENTHS, role: null };
    const key = roleKeyOf(role);
    const hit = list.find((r) => roleKeyOf(r.label) === key);
    return hit ? { tenths: hit.tenths, role: hit.label } : { tenths: DEFAULT_ROLE_TENTHS, role };
}

export interface SplitBasisDraftInput {
    /** operations.payout_mode as stored. */
    mode: string | null;
    /** The org's allowance (0: off). */
    percent: number;
    /** The org's seat-role list. */
    seatRoles: readonly SeatRoleWeight[];
    /** Every roster member's user id. */
    rosterUserIds: readonly number[];
    /** Each member's seat role (memberSeatRoles); read only under By role weight, else null. */
    memberRoles: ReadonlyMap<number, string | null> | null;
    /** operations.closed_hulls as read (closedHullsOf). */
    closedHulls: readonly ClosedHull[];
}

/**
 * The basis before the split is worked out: the weights (By role weight only, every roster member), the percent (none
 * under Custom) and every rostered owner's hulls from closed_hulls (an org-owned hull none; a lent one its owner's).
 * computePayouts then counts a hull only for an owner it pays, and finalSplitBasis keeps exactly those.
 */
export function draftSplitBasis(input: SplitBasisDraftInput): SplitBasis {
    const roster = [...new Set(input.rosterUserIds)].sort((a, b) => a - b);
    const percent = input.mode === 'custom' ? 0 : input.percent;
    const weights: SplitBasisWeight[] = input.mode === 'role'
        ? roster.map((id) => {
            const w = roleWeightOf(input.memberRoles?.get(id) ?? null, input.seatRoles);
            return { user_id: id, tenths: w.tenths, role: w.role };
        })
        : [];
    const onRoster = new Set(roster);
    const counts = new Map<number, number>();
    if (percent > 0) {
        for (const h of input.closedHulls) {
            if (h.owner_id === null || !onRoster.has(h.owner_id)) continue;
            counts.set(h.owner_id, (counts.get(h.owner_id) ?? 0) + 1);
        }
    }
    const hulls = [...counts].sort((a, b) => a[0] - b[0]).map(([user_id, count]) => ({ user_id, count }));
    return { v: 1, mode: input.mode, percent, per_hull: 0, weights, hulls };
}

/**
 * The basis a settlement sends and keeps, from its draft and the rows computePayouts wrote: the hulls of the owners it
 * paid (a row above 0 that counted a hull), in user order, and per_hull for them over the pool (0 with none).
 */
export function finalSplitBasis(draft: SplitBasis, rows: ReadonlyArray<{ userId: number; amount: number; hulls: number }>, pool: number): SplitBasis {
    const hulls = rows
        .filter((r) => r.hulls > 0 && r.amount > 0)
        .map((r) => ({ user_id: r.userId, count: r.hulls }))
        .sort((a, b) => a.user_id - b.user_id);
    const counted = hulls.reduce((s, h) => s + h.count, 0);
    return {
        v: 1,
        mode: draft.mode,
        percent: draft.percent,
        per_hull: perHullAllowance(Math.max(pool, 0), draft.percent, counted),
        weights: draft.weights.map((w) => ({ user_id: w.user_id, tenths: w.tenths, role: w.role })),
        hulls,
    };
}
