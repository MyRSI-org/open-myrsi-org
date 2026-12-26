// The 12-month clearance lapse at every clearance read (lib/clearanceLapse.ts holds the rule).
//
//   - lapseClearanceRows   rows carrying the `clearance_level` embed and `clearance_reviewed_at` (lib/db/users.ts, the wiki
//                          author, the operation eligibility list);
//   - effectiveClearanceLevels  numeric levels with their stamps (the actor's clearance, the Intelligence notice audience,
//                          the structure page's holder counts, the grant clamp);
//   - lapseUserClearance   a User object (lib/db/officeGrants.ts resolveActingUser: the acting member, once).
// tests/clearanceLapseEveryRead.test.ts inventories every reader of users.clearance_level_id and fails on a new one.
// Reads are paid only when something may have lapsed: before a year after the earliest possible floor, never.
// Fail closed: an unreadable floor is the earliest floor (the strictest), an unreadable ladder below 4 is no clearance.
import { supabase } from './common.js';
import {
    CLEARANCE_FLOOR_EARLIEST_MS, CLEARANCE_FLOOR_RELEASE_LINE, CLEARANCE_REVIEWED_LEVEL, isClearanceLapsed, mayHaveLapsed,
} from '../clearanceLapse.js';
import type { SecurityClearance } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.clearanceLapse' });

/**
 * `strict` (the voice re-check): a read that fails THROWS instead of folding into the strictest answer. Right for a
 * grant, a false cut for a re-check: "could not read" is never "lapsed".
 */
export interface LapseReadOptions { strict?: boolean }

/** Recorded floors only: a release notice is frozen at its first write, so an org's earliest one never moves. */
const floors = new Map<string, number>();

/** Test seam: forget the recorded floors. */
export function resetClearanceFloors(): void {
    floors.clear();
}

/**
 * The org's floor: when the uplift ran for it (its earliest release notice on the 16.0 line), never earlier than the
 * earliest floor. No notice yet (the uplift has not run, or the org came after it) or a failed read is the earliest floor.
 */
export async function clearanceFloorMs(organizationId: string, opts: LapseReadOptions = {}): Promise<number> {
    if (!organizationId) throw new Error('clearanceFloorMs: organizationId is required');
    const known = floors.get(organizationId);
    if (known !== undefined) return known;
    const { data, error } = await supabase.from('release_notices')
        .select('created_at')
        .eq('organization_id', organizationId)
        .eq('version', CLEARANCE_FLOOR_RELEASE_LINE)
        .order('created_at', { ascending: true })
        .limit(1);
    if (error) {
        if (opts.strict) throw new Error('The clearance floor could not be read.');
        log.warn('the clearance floor could not be read: the earliest floor applies', { organizationId, code: error.code });
        return CLEARANCE_FLOOR_EARLIEST_MS;
    }
    const at = Date.parse(String(((data ?? []) as Array<{ created_at?: unknown }>)[0]?.created_at ?? ''));
    if (!Number.isFinite(at)) return CLEARANCE_FLOOR_EARLIEST_MS;
    const floor = Math.max(at, CLEARANCE_FLOOR_EARLIEST_MS);
    floors.set(organizationId, floor);
    return floor;
}

/** The org's highest clearance below level 4, or null when it has none (or the ladder cannot be read: logged). */
export async function readLapseFallback(organizationId: string, opts: LapseReadOptions = {}): Promise<SecurityClearance | null> {
    if (!organizationId) throw new Error('readLapseFallback: organizationId is required');
    const { data, error } = await supabase.from('security_clearances')
        .select('id, level, name, description')
        .eq('organization_id', organizationId)
        .lt('level', CLEARANCE_REVIEWED_LEVEL)
        .order('level', { ascending: false })
        .limit(1);
    if (error) {
        if (opts.strict) throw new Error('The clearance ladder could not be read.');
        log.warn('the clearance ladder could not be read: a lapsed clearance reads as none', { organizationId, code: error.code });
        return null;
    }
    const r = ((data ?? []) as Array<{ id: number; level: number; name: string | null; description: string | null }>)[0];
    if (!r) return null;
    return { id: r.id, level: r.level, name: r.name ?? '', ...(r.description ? { description: r.description } : {}) };
}

const levelOf = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));

/**
 * Each item's level as it reads at `nowMs` (0 for none), in order. One floor and one ladder read, only when needed.
 * `strict`: a failed read throws instead of folding.
 */
export async function effectiveClearanceLevels(
    organizationId: string,
    items: ReadonlyArray<{ level: number | null | undefined; reviewedAt: string | null | undefined }>,
    nowMs: number = Date.now(),
    opts: LapseReadOptions = {},
): Promise<number[]> {
    const base = items.map((i) => levelOf(i.level));
    if (!items.some((i) => mayHaveLapsed(i.level, i.reviewedAt, nowMs))) return base;
    if (!organizationId) throw new Error('effectiveClearanceLevels: organizationId is required');
    const floor = await clearanceFloorMs(organizationId, opts);
    const lapsed = items.map((i) => isClearanceLapsed(i.level, i.reviewedAt, floor, nowMs));
    if (!lapsed.some(Boolean)) return base;
    const fallback = await readLapseFallback(organizationId, opts);
    return base.map((b, n) => (lapsed[n] ? (fallback ? levelOf(fallback.level) : 0) : b));
}

/** A row carrying the clearance embed (any shape with a `level`) and its stamp. */
export interface ClearanceRowShape {
    organization_id?: string | null;
    clearance_level?: { level?: number | null } | null;
    clearance_reviewed_at?: string | null;
}

/**
 * Rows as they read at `nowMs`: a lapsed row's `clearance_level` becomes its org's fallback (or null). Unchanged rows are
 * returned as they were; a changed row is a copy. A row that may have lapsed with no org reads as none (logged).
 */
export async function lapseClearanceRows<R extends ClearanceRowShape>(rows: readonly R[], nowMs: number = Date.now(), opts: LapseReadOptions = {}): Promise<R[]> {
    const out = [...rows];
    const byOrg = new Map<string, number[]>();
    out.forEach((r, n) => {
        if (!r || !mayHaveLapsed(r.clearance_level?.level, r.clearance_reviewed_at, nowMs)) return;
        const org = typeof r.organization_id === 'string' ? r.organization_id : '';
        byOrg.set(org, [...(byOrg.get(org) ?? []), n]);
    });
    for (const [org, idx] of byOrg) {
        if (!org) {
            log.warn('a clearance read carried no org: a clearance that may have lapsed reads as none', { rows: idx.length });
            for (const n of idx) out[n] = { ...out[n], clearance_level: null };
            continue;
        }
        const floor = await clearanceFloorMs(org, opts);
        const lapsed = idx.filter((n) => isClearanceLapsed(out[n].clearance_level?.level, out[n].clearance_reviewed_at, floor, nowMs));
        if (lapsed.length === 0) continue;
        const fallback = await readLapseFallback(org, opts);
        for (const n of lapsed) out[n] = { ...out[n], clearance_level: fallback ? { ...fallback } : null };
    }
    return out;
}

/** A User as it reads at `nowMs` (the acting member: lib/db/officeGrants.ts resolveActingUser). */
export async function lapseUserClearance<T extends { organizationId?: string | null; clearanceLevel?: SecurityClearance | null; clearanceReviewedAt?: string | null }>(
    user: T,
    nowMs: number = Date.now(),
    opts: LapseReadOptions = {},
): Promise<T> {
    if (!user || !mayHaveLapsed(user.clearanceLevel?.level, user.clearanceReviewedAt, nowMs)) return user;
    const [row] = await lapseClearanceRows([{
        organization_id: user.organizationId ?? null, clearance_level: user.clearanceLevel ?? null, clearance_reviewed_at: user.clearanceReviewedAt ?? null,
    }], nowMs, opts);
    const next = row.clearance_level as SecurityClearance | null;
    return { ...user, clearanceLevel: next ?? undefined };
}
