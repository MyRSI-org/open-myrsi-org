/**
 * A hull's condition, its two markers and its archive. Pure.
 *
 * Four conditions, declared by a person, never simulated. The v15 `status` enum stays and is written beside them until
 * 16.1: `mirrorStatus` is the one map from the new facts to the old word, and `conditionOf` the read fallback for a
 * hull the uplift has not carried yet (condition NULL = "as the v15 status says").
 */

export const HULL_CONDITIONS = ['flyable', 'needs_work', 'in_repair', 'destroyed'] as const;
export type HullCondition = typeof HULL_CONDITIONS[number];

export const CONDITION_WORDS: Readonly<Record<HullCondition, string>> = Object.freeze({
    flyable: 'Flyable',
    needs_work: 'Needs work',
    in_repair: 'In repair',
    destroyed: 'Destroyed',
});

export const isHullCondition = (v: unknown): v is HullCondition => typeof v === 'string' && (HULL_CONDITIONS as readonly string[]).includes(v);

/** The v15 status words (the `ship_status` enum). */
export type LegacyShipStatus = 'Active' | 'Stored' | 'Damaged' | 'Lent' | 'Sold';

/** A hull's condition: the stored one, else the v15 status's (Damaged → needs work; everything else flyable). */
export function conditionOf(row: { condition?: string | null; status?: string | null }): HullCondition {
    if (isHullCondition(row.condition)) return row.condition;
    return row.status === 'Damaged' ? 'needs_work' : 'flyable';
}

/**
 * The "Lent out" and "In storage" markers: the stored flag, else the v15 status — but the status only while the hull
 * has not been carried (condition NULL). Once 020's columns hold the hull, a stray v15 status write is not read. The ONE
 * rule for every read and writer (the card, the register's funnel, readiness, set_markers).
 */
export const lentOf = (row: { lent_out?: boolean | null; condition?: string | null; status?: string | null }): boolean =>
    !!row.lent_out || (row.condition == null && row.status === 'Lent');
export const storedOf = (row: { in_storage?: boolean | null; condition?: string | null; status?: string | null }): boolean =>
    !!row.in_storage || (row.condition == null && row.status === 'Stored');

/** Retired from the register: archived, or a v15 'Sold' the uplift leaves as a status (read as archived). */
export const isArchivedRow = (row: { archived_at?: string | null; status?: string | null }): boolean =>
    row.archived_at != null || row.status === 'Sold';

/** ARCHIVE_REASONS (020's CHECK). */
export const ARCHIVE_REASONS = ['sold', 'destroyed'] as const;
export type ArchiveReason = typeof ARCHIVE_REASONS[number];
export const isArchiveReason = (v: unknown): v is ArchiveReason => typeof v === 'string' && (ARCHIVE_REASONS as readonly string[]).includes(v);
/** Hulls one Retire several takes, at most (My hangar picks no more). */
export const RETIRE_SEVERAL_MAX = 25;

/**
 * The v15 status a hull's v16 facts write beside them, first match wins: archived → Sold · lent
 * out → Lent · not flyable → Damaged · in storage → Stored · else Active.
 */
export function mirrorStatus(f: { archived: boolean; lentOut: boolean; condition: HullCondition; inStorage: boolean }): LegacyShipStatus {
    if (f.archived) return 'Sold';
    if (f.lentOut) return 'Lent';
    if (f.condition !== 'flyable') return 'Damaged';
    if (f.inStorage) return 'Stored';
    return 'Active';
}

/** What the uplift carries from a v15 status: condition and the two markers. Sold is left a status. */
export function carryFromStatus(status: string | null | undefined): { condition: HullCondition; lentOut: boolean; inStorage: boolean } | null {
    switch (status) {
        case 'Damaged': return { condition: 'needs_work', lentOut: false, inStorage: false };
        case 'Lent': return { condition: 'flyable', lentOut: true, inStorage: false };
        case 'Stored': return { condition: 'flyable', lentOut: false, inStorage: true };
        case 'Active': return { condition: 'flyable', lentOut: false, inStorage: false };
        default: return null;
    }
}

// ── Cover: a date the owner declares, or LTI, or neither ("not recorded"). Never an in-game year. ──

export type CoverState = 'lti' | 'covered' | 'lapsed' | 'not_recorded';

/** The cover a hull has on a given day (YYYY-MM-DD, UTC). Cover runs THROUGH its date. */
export function coverStateOn(c: { coverUntil: string | null; coverLti: boolean }, dayIso: string): CoverState {
    if (c.coverLti) return 'lti';
    if (!c.coverUntil) return 'not_recorded';
    return c.coverUntil < dayIso ? 'lapsed' : 'covered';
}

/** A YYYY-MM-DD cover date off the wire (a real calendar day, 2000–2199). Null when it is not one. */
export function coverDateOf(v: unknown): string | null {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
    const ms = Date.parse(`${v}T00:00:00Z`);
    if (!Number.isFinite(ms)) return null;
    if (new Date(ms).toISOString().slice(0, 10) !== v) return null;
    const year = Number(v.slice(0, 4));
    // A real date, never an in-game year.
    return year >= 2000 && year <= 2199 ? v : null;
}

/** Days from `todayIso` to `untilIso` (negative once lapsed). */
export function daysUntil(untilIso: string, todayIso: string): number {
    return Math.round((Date.parse(`${untilIso}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000);
}

/** The cover sweep (fleet_clock): told once at COVER_WARN_DAYS out, once on the day, never a third time. */
export const COVER_WARN_DAYS = 14;
