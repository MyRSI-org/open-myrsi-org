// Which of a partner's records we have, by the partner's own numbers. An answer is measured against this before anything is stored:
// what is here already is passed over, what somebody deleted here stays deleted, and what the partner lists and we never had is asked for.
import { FEED_IMPORT_SEALED_LEVEL, caveatsAllMatched, feedCaveatsWhole, feedMarkerCodes } from '../db/intel.js';
import { feedExternalIdOf, feedLevelOf } from '../intelFeedImport.js';
import { ORG, handleSupabaseError, supabase } from './store.js';
import { bulletinIdFor, isNumber } from '../bulletinIds.js';
import { currentIds } from './numbers.js';
import type { LinkChannels } from './types.js';

export const KINDS = ['reports', 'warrants', 'bulletins'] as const;
export type Kind = (typeof KINDS)[number];
export type Lists = Record<Kind, unknown[]>;
type Row = { id: string } & Record<string, unknown>;
interface Pages extends PromiseLike<{ data: unknown; error: unknown }> { in(column: string, values: readonly string[]): Pages; gt(column: string, value: unknown): Pages; order(column: string, o: { ascending: boolean }): Pages; limit(n: number): Pages }

const ROWS_MAX = 20_000;
const PAGE = 1000;
const CHUNK = 100;
export const some = <T>(xs: readonly T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

const stopOn = (error: unknown): void => handleSupabaseError({ error: error as Parameters<typeof handleSupabaseError>[0]['error'], message: 'What a partner sent could not be read' });
/** Every row of a query, a thousand at a time by its number, up to `most`. */
export async function everyRow(query: () => unknown, by = 'id', most = ROWS_MAX): Promise<Row[]> {
    const out: Row[] = [];
    while (out.length < most) {
        const last = out[out.length - 1]?.[by];
        const { data, error } = await (last === undefined ? query() as Pages : (query() as Pages).gt(by, last)).order(by, { ascending: true }).limit(PAGE);
        stopOn(error);
        const rows = (data ?? []) as Row[];
        out.push(...rows);
        if (rows.length < PAGE) break;
    }
    return out;
}

/** The copies of one kind that are really in: one still sealed is not. An advisory has no level. */
const copies = (kind: Kind, partnerId: string): unknown => {
    if (kind === 'warrants') return supabase.from('warrants').select('id, external_id').eq('organization_id', ORG).eq('source_feed_id', partnerId).not('external_id', 'is', null);
    if (kind === 'reports') return supabase.from('intel_reports').select('id, external_id').eq('organization_id', ORG).eq('source_feed_id', partnerId).not('external_id', 'is', null).neq('classification_level', FEED_IMPORT_SEALED_LEVEL);
    return supabase.from('intel_bulletins').select('id').eq('organization_id', ORG).eq('source_feed_id', partnerId).neq('classification_level', FEED_IMPORT_SEALED_LEVEL);
};
const keyOf = (kind: Kind, row: Row): string => `${kind}:${String(kind === 'bulletins' ? row.id : row.external_id).toLowerCase()}`;
/** A record of an answer as it is known here, or null when it has no number to know it by. */
export function numberOf(kind: Kind, partnerId: string, theirs: unknown): string | null {
    const id = kind === 'bulletins' ? bulletinIdFor(partnerId, theirs) : kind === 'warrants' && !isNumber(theirs) ? null : feedExternalIdOf(theirs);
    return id ? `${kind}:${id.toLowerCase()}` : null;
}

export interface Held { keys: Set<string>; /** Those kinds of which every copy was read. */ whole: Set<Kind> }
export async function heldFrom(partnerId: string, want: LinkChannels): Promise<Held> {
    const held: Held = { keys: new Set(), whole: new Set() };
    for (const kind of KINDS.filter((k) => want[k] === true)) {
        const rows = await everyRow(() => copies(kind, partnerId));
        for (const r of rows) held.keys.add(keyOf(kind, r));
        if (rows.length < ROWS_MAX) held.whole.add(kind);
    }
    return held;
}
/** Those of these that are in now. */
export async function heldAmong(partnerId: string, keys: readonly string[]): Promise<Set<string>> {
    const held = new Set<string>();
    for (const kind of KINDS) {
        for (const part of some(keys.filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1)))) {
            const { data, error } = await (copies(kind, partnerId) as Pages).in(kind === 'bulletins' ? 'id' : 'external_id', part).limit(PAGE);
            stopOn(error);
            for (const r of (data ?? []) as Row[]) held.add(keyOf(kind, r));
        }
    }
    return held;
}

/** The partner's records that were deleted here. The database notes each one as it goes (db/sql/extras.sql). */
export async function deletedHere(partnerId: string): Promise<Set<string>> {
    const rows = await everyRow(() => supabase.from('alliance_records_deleted').select('record').eq('organization_id', ORG).eq('partner_id', partnerId), 'record', Infinity);
    return new Set(rows.map((r) => String(r.record)));
}

// ── What was offered and not taken ─────────────────────────────────────────────────────────────────────────────────────

/** `here`: already ours under other words. `failed`: did not come in, and is offered once more. `passed`: not taken, and not asked for again. */
interface Known { how: string; here: Set<string>; failed: Set<string>; passed: Set<string> }
const known = new Map<string, Known>();
const PASSED_MAX = 30_000;
/** Under these switches, this ceiling and these markers of ours. Others may let in what was refused, so it starts over. */
export function knownOf(partnerId: string, how: string): Known {
    let k = known.get(partnerId);
    if (!k || k.how !== how || k.passed.size + k.failed.size > PASSED_MAX) known.set(partnerId, k = { how, here: new Set(), failed: new Set(), passed: new Set() });
    return k;
}
/** For tests: as a server that has just started. */
export function forgetHeld(): void { known.clear(); }

/**
 * What of an answer is worth storing. `refused` are above our ceiling. `marked` carry a marker that is not one of ours, and `codes` are
 * those: they are told about, not tried, because trying costs four queries each and an answer full of them would never be done in time.
 */
export function sift(partnerId: string, lists: Lists, skip: ReadonlyArray<ReadonlySet<string>>, inbound: number, ours: ReadonlyArray<{ code: string }>): { take: Lists; tried: string[]; refused: string[]; marked: string[]; codes: string[] } {
    const out = { take: { reports: [], warrants: [], bulletins: [] } as Lists, tried: [] as string[], refused: [] as string[], marked: [] as string[], codes: [] as string[] };
    for (const kind of KINDS) {
        for (const r of lists[kind] as Array<Record<string, unknown>>) {
            const key = numberOf(kind, partnerId, r.id);
            if (key === null) { out.take[kind].push(r); continue; }
            if (skip.some((s) => s.has(key))) continue;
            const level = feedLevelOf(r.classification_level);
            if (kind !== 'warrants' && (level === null || level > inbound)) { out.refused.push(key); continue; }
            const missing = kind === 'warrants' ? [] : feedMarkerCodes(r.limiting_markers).filter((c) => !caveatsAllMatched([c], ours));
            if (missing.length > 0 || (kind !== 'warrants' && !feedCaveatsWhole(r.limiting_markers))) { out.marked.push(key); out.codes.push(...missing); continue; }
            out.tried.push(key);
            out.take[kind].push(r);
        }
    }
    return out;
}

/** What the partner lists as standing, of the kinds we take, that is not here, was not deleted here and was never offered to us. */
export function lacking(partnerId: string, want: LinkChannels, raw: unknown, held: Held, skip: ReadonlyArray<ReadonlySet<string>>): string[] {
    const said = (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    return KINDS.filter((k) => want[k] === true && held.whole.has(k)).flatMap((kind) => [...currentIds(said[kind]) ?? []]
        .map((id) => numberOf(kind, partnerId, id)).filter((k): k is string => k !== null && !held.keys.has(k) && !skip.some((s) => s.has(k))));
}
