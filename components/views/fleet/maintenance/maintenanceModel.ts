import type { FleetConditionMark, FleetHull, FleetMaintenanceView } from '../../../../types';
import { daysUntil } from '../../../../lib/fleet/condition';
import { coverDate } from '../fleetModel';

/** Pure. */

/** One condition card (a kit FigureCard with a `count`): the state's word, its exact count, its hue. */
export interface ConditionCell {
    key: 'flyable' | 'needs_work' | 'in_repair' | 'destroyed';
    label: string;
    /** The exact count; null when it could not be read (no figure). */
    value: number | null;
    tone: 'ok' | 'warn' | 'info' | 'risk';
    focal?: boolean;
    /** False: nothing under it to narrow to, so the card is no button. */
    selectable?: boolean;
}

/**
 * The four condition cards, each with its exact count (null when the block could not be read: no figure). Needs work
 * is the focal card; it and In repair narrow the list under them (Flyable and Destroyed have no rows there).
 */
export function conditionCells(c: FleetMaintenanceView['conditions']): ConditionCell[] {
    const n = (k: 'flyable' | 'needsWork' | 'inRepair' | 'destroyed') => (c.status === 'ok' ? c[k] : null);
    return [
        { key: 'flyable', label: 'Flyable', value: n('flyable'), tone: 'ok', selectable: false },
        { key: 'needs_work', label: 'Needs work', value: n('needsWork'), tone: 'warn', focal: true },
        { key: 'in_repair', label: 'In repair', value: n('inRepair'), tone: 'info' },
        { key: 'destroyed', label: 'Destroyed', value: n('destroyed'), tone: 'risk', selectable: false },
    ];
}

/** The page head's mono summary: what needs the viewer, worst first ("3 NEED WORK · 1 IN REPAIR · 1 COVER LAPSED"). */
export function maintenanceSummary(view: FleetMaintenanceView): string | null {
    const c = view.conditions.status === 'ok' ? view.conditions : null;
    const lapsed = view.cover.status === 'ok' ? view.cover.lapsed.length : 0;
    if (!c) return lapsed > 0 ? `${lapsed} cover lapsed` : null;
    const parts = [
        c.needsWork > 0 ? `${c.needsWork} ${c.needsWork === 1 ? 'needs' : 'need'} work` : null,
        c.inRepair > 0 ? `${c.inRepair} in repair` : null,
        c.destroyed > 0 ? `${c.destroyed} destroyed` : null,
        lapsed > 0 ? `${lapsed} cover lapsed` : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : `${c.flyable} flyable`;
}

/** No shared hull at all: every count read and every count zero. */
export function maintenanceEmpty(view: FleetMaintenanceView): boolean {
    const c = view.conditions;
    return c.status === 'ok' && c.flyable + c.needsWork + c.inRepair + c.destroyed === 0;
}

/** Whole days since an instant (0 on the day). */
export function daysSince(iso: string, nowMs: number): number {
    const ms = nowMs - Date.parse(iso);
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 86_400_000) : 0;
}

/** "11 days" · "1 day" · "today". */
export function ageText(days: number): string {
    if (days <= 0) return 'today';
    return days === 1 ? '1 day' : `${days} days`;
}

/**
 * The needs-work rows with their marks (the server's order: the longest waiting first). `unread`: the history behind
 * this row was not read, so "no date" is unknown, never "none on record".
 */
export function needsWorkRows(block: FleetMaintenanceView['needsWork']): Array<{ hull: FleetHull; mark: FleetConditionMark | null; unread: boolean; markFlyable: boolean }> {
    if (block.status !== 'ok') return [];
    const marks = new Map((block.marks ?? []).map((m) => [m.userShipId, { at: m.at, actorId: m.actorId }] as const));
    const unread = new Set(block.marksUnread ?? []);
    // Mark flyable only on the read's own flag (never over a live repair; absent: hidden).
    return block.rows.map((hull) => ({ hull, mark: marks.get(hull.id) ?? null, unread: !marks.has(hull.id) && unread.has(hull.id), markFlyable: block.can?.[String(hull.id)]?.markFlyable === true }));
}

/** Who has been told of a lapse coming, from the cover notice's claim (twice at most, then never). */
export function toldWords(told: number, orgOwned: boolean): string | null {
    const who = orgOwned ? 'Fleet staff' : 'Owner';
    if (told >= 2) return `${who} told twice`;
    if (told === 1) return `${who} told once`;
    return null;
}

/** "12 Oct, in 9 days" for a lapse ahead. */
export function lapseText(coverUntil: string, todayIso: string): string {
    return `${coverDate(coverUntil, todayIso)}, ${daysUntilWords(coverUntil, todayIso)}`;
}

/** A cover date's distance in words: "in 9 days", "tomorrow", "today". */
export function daysUntilWords(untilIso: string, todayIso: string): string {
    const d = daysUntil(untilIso, todayIso);
    if (d <= 0) return 'today';
    if (d === 1) return 'tomorrow';
    return `in ${d} days`;
}

const DAY_MS = 86_400_000;

/** The timer a claim opened with, in whole days (its due date less its opening); null with no timer. */
export function claimTimerDays(openedAt: string, dueAt: string | null): number | null {
    if (dueAt === null) return null;
    const ms = Date.parse(dueAt) - Date.parse(openedAt);
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms / DAY_MS) : null;
}

/** A claim's days left, as 1k draws them: "3 days left", "1 day left", "Settles today". */
export function claimLeftWords(daysLeft: number): string {
    if (daysLeft <= 0) return 'Settles today';
    return daysLeft === 1 ? '1 day left' : `${daysLeft} days left`;
}

/** Setup's line for the org's claim timer (null: none, each claim settled by hand). */
export function claimTimerWords(days: number | null): string {
    if (days === null) return 'Insurance claims are settled by hand.';
    return `Insurance claims take ${days} ${days === 1 ? 'day' : 'days'}.`;
}
