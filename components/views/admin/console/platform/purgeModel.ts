/**
 * Data & maintenance's purge, client side. Pure: the preview's shape, the window words and the phrase arithmetic
 * the page draws. The SERVER counts, re-counts and refuses; nothing here decides what is deleted — the button
 * arms only on the exact phrase for the count the server just gave.
 */
import type { AdminDataSubset, PurgePreview } from '../../../../../types';
import {
    PURGE_TARGET_IDS, PURGE_WINDOWS_DAYS, isPurgeTargetId, phraseConfirms, type PurgeTargetId, type PurgeWindowDays,
} from '../../../../../lib/console/purgeTargets';

export const WINDOW_WORDS: Readonly<Record<PurgeWindowDays, string>> = {
    30: '30 days', 90: '3 months', 180: '6 months', 365: '12 months', 730: '2 years',
};
export const DEFAULT_WINDOW: PurgeWindowDays = 365;
export const DEFAULT_TARGET: PurgeTargetId = PURGE_TARGET_IDS[0];
export const WINDOWS: readonly PurgeWindowDays[] = PURGE_WINDOWS_DAYS;

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** admin:data_purge_preview's answer in its shape, or null (the page then says it could not count). */
export function landPurgePreview(raw: unknown): PurgePreview | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isPurgeTargetId(r.target) || !isCount(r.olderThanDays) || typeof r.cutoff !== 'string' || !isCount(r.count)) return null;
    if (typeof r.phrase !== 'string' || r.phrase === '' || typeof r.overLimit !== 'boolean') return null;
    if (!Array.isArray(r.cascade) || !r.cascade.every((c) => !!c && typeof (c as { words?: unknown }).words === 'string'
        && ((c as { count?: unknown }).count === null || isCount((c as { count?: unknown }).count)))) return null;
    if (!isStrings(r.alsoGoes) || !isStrings(r.survives)) return null;
    if (r.members !== undefined && r.members !== null && !isCount(r.members)) return null;
    return raw as PurgePreview;
}

export function charactersLeft(typed: string, phrase: string): number | null {
    const t = typed.trimStart();
    if (t.length === 0) return phrase.length;
    if (!phrase.startsWith(t)) return null;
    return phrase.length - t.length;
}

/** Armed only on the exact phrase for THIS count (the server's own check, lib/console/purgeTargets.ts). */
export const purgeArmed = (p: PurgePreview | null, typed: string): boolean =>
    p !== null && p.count > 0 && !p.overLimit && phraseConfirms(typed, p.target, p.count);

/** "14 Sep 2026" — the cut-off a window means, in the page's words. */
export function cutoffWords(iso: string, timeZone?: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    try {
        return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(d);
    } catch {
        return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
    }
}

const isBlockOf = (b: unknown, data: (d: unknown) => boolean): boolean => {
    if (!b || typeof b !== 'object') return false;
    const st = (b as { state?: unknown }).state;
    return st === 'unavailable' || (st === 'ok' && data((b as { data?: unknown }).data));
};

/** `admin_data` in its shape, or null: the page then says it could not load. */
export function landAdminData(raw: unknown): AdminDataSubset | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!isBlockOf(r.lastExportedAt, (d) => d === null || (typeof d === 'string' && Number.isFinite(Date.parse(d))))) return null;
    if (r.wiki !== undefined && !isBlockOf(r.wiki, (d) => !!d && isCount((d as { pages?: unknown }).pages))) return null;
    return raw as AdminDataSubset;
}
