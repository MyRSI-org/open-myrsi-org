// What every Government reader shares. STRICT: a read that fails throws (never safeFetch, never a silent []),
// and a section that can fail on its own is a block (`ok | unavailable`, lib/governmentReads.ts). Outside the
// lib/db.ts barrel: api/query.ts imports the readers directly.
//
// People and offices are hydrated by their own org-scoped reads (never an embed, which resolves by key alone), and
// rebuilt into the allowlisted shapes GovPerson / GovOfficeRef: a user row never leaves whole.
import { supabase } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { log as baseLog } from '../../../log.js';
import type { GovBlock, GovOfficeRef, GovPerson, GovStatusCounts } from '../../../governmentReads.js';

export const log = baseLog.child({ module: 'db.government.reads' });

/** Who is reading: the authenticated member's id and resolved permissions (never a payload field). */
export interface GovViewer {
    id: number;
    permissions: readonly string[];
    /** The viewer's ROLE id, read only by the delegation rule (a hand seating's grants go by role). */
    roleId?: number | null;
}

/** A read that could not be completed. Nothing is decided or shown from it. */
export class GovReadError extends Error {
    constructor(what: string, cause?: unknown) {
        super(`could not read ${what}`, cause === undefined ? undefined : { cause });
        this.name = 'GovReadError';
    }
}

type Answer = { data: unknown; error: unknown };
type HeadAnswer = { count: number | null; error: unknown };

/** The rows of a list read, or a throw: an error, or anything that is not a list, is never an empty list. */
export function rowsOf<T>(res: Answer, what: string): T[] {
    if (res.error) throw new GovReadError(what, res.error);
    if (!Array.isArray(res.data)) throw new GovReadError(what);
    return res.data as T[];
}

/** The one row of a by-id read (null: there is none), or a throw. */
export function oneOf<T>(res: Answer, what: string): T | null {
    if (res.error) throw new GovReadError(what, res.error);
    if (res.data === null || res.data === undefined) return null;
    if (Array.isArray(res.data) || typeof res.data !== 'object') throw new GovReadError(what);
    return res.data as T;
}

/** An exact head count, or a throw. */
export function countOf(res: HeadAnswer, what: string): number {
    if (res.error) throw new GovReadError(what, res.error);
    if (typeof res.count !== 'number' || !Number.isSafeInteger(res.count) || res.count < 0) throw new GovReadError(what);
    return res.count;
}

export const ok = <T>(data: T): GovBlock<T> => ({ state: 'ok', data });
export const UNAVAILABLE: GovBlock<never> = Object.freeze({ state: 'unavailable' as const });

/** One block: what it read, or `unavailable` (logged, never shown as empty). */
export async function block<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<GovBlock<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn('government read unavailable', { organizationId, what, err });
        return UNAVAILABLE;
    }
}

/** One exact head count, or null when it could not be read (logged; Unavailable, never 0). */
export async function headCountOrNull(what: string, organizationId: string, read: () => PromiseLike<HeadAnswer>): Promise<number | null> {
    const b = await block(what, organizationId, async () => countOf(await read(), what));
    return b.state === 'ok' ? b.data : null;
}

/**
 * A list's quick-row counts, in parallel: `head(null)` the list's own total, `head(status)` each status, every one an exact
 * head count the caller builds on the list's own filter. One that fails is null alone.
 */
export async function statusCountsOf(
    what: string,
    organizationId: string,
    statuses: readonly string[],
    head: (status: string | null) => PromiseLike<HeadAnswer>,
): Promise<GovStatusCounts> {
    const [all, ...each] = await Promise.all([
        headCountOrNull(what, organizationId, () => head(null)),
        ...statuses.map((s) => headCountOrNull(`${what} (${s})`, organizationId, () => head(s))),
    ]);
    const byStatus: Record<string, number | null> = {};
    statuses.forEach((s, i) => { byStatus[s] = each[i] ?? null; });
    return { all, byStatus };
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const uniqueIds = (ids: readonly unknown[]): number[] => [...new Set(ids.filter(isId))].sort((a, b) => a - b);

interface PersonRow { id: number; name: string | null; avatar_url: string | null; rsi_handle?: string | null }

/** A person as Government names them, rebuilt literally from the row. */
export const toGovPerson = (row: PersonRow | undefined): GovPerson | null =>
    row ? { id: row.id, name: row.name ?? '', avatarUrl: row.avatar_url ?? null } : null;

/**
 * The members these ids name, IN THIS ORG (a departed member keeps their row, so history still names them). Strict.
 * `withHandle` adds the RSI handle (the legacy order rows carry it); GovPerson never does.
 */
export async function readPeople(organizationId: string, ids: readonly unknown[], withHandle = false): Promise<Map<number, PersonRow>> {
    if (!organizationId) throw new Error('readPeople: organizationId is required');
    const out = new Map<number, PersonRow>();
    for (const chunk of chunksOf(uniqueIds(ids))) {
        const rows = rowsOf<PersonRow>(await supabase.from('users')
            .select(withHandle ? 'id, name, avatar_url, rsi_handle' : 'id, name, avatar_url')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the members named');
        for (const r of rows) out.set(r.id, r);
    }
    return out;
}

interface OfficeRow { id: number; name: string | null; icon?: string | null; archived_at: string | null }

/** The offices these ids name, IN THIS ORG, with whether each was abolished. Strict. */
export async function readOfficeRefs(organizationId: string, ids: readonly unknown[]): Promise<Map<number, OfficeRow>> {
    if (!organizationId) throw new Error('readOfficeRefs: organizationId is required');
    const out = new Map<number, OfficeRow>();
    for (const chunk of chunksOf(uniqueIds(ids))) {
        const rows = rowsOf<OfficeRow>(await supabase.from('government_positions')
            .select('id, name, icon, archived_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the offices named');
        for (const r of rows) out.set(r.id, r);
    }
    return out;
}

export const toOfficeRef = (row: OfficeRow | undefined): GovOfficeRef | null =>
    row ? { id: row.id, name: row.name ?? '', abolished: row.archived_at != null } : null;

/** An instant as a filter value inside a logic tree: quoted, so its colons and dots are never syntax. */
export const quotedInstant = (iso: string): string => {
    if (!/^[0-9T:.+\-Z ]+$/.test(iso)) throw new Error('quotedInstant: not an instant');
    return `"${iso}"`;
};
