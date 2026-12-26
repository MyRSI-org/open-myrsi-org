// =============================================================================
// By place. Per catalogue place (platform_locations), the records the reader clears filed there, whatever their review state
// (the Index's place filter matches exactly these, so a count and the list its button opens agree), how many of them were
// seen in the last INTEL_PLACE_RECENT_DAYS days, and how many subjects they name: `here` at the place itself, `within`
// rolled up the catalogue's parent_id tree.
//
// The Index's gates, in SQL (common.ts's legs): the reader's own filings and everyone else's they clear by level and
// marker; a blocked source's records in no leg; decision records never (they are the board's, and no board reader's count
// may differ from what the list behind it shows to anyone else; a decision record carries no place, so the Index's filter
// never matches one either). A record names a subject or is not counted (a place count opens the Index, which lists
// subjects). Nothing the reader does not clear moves a count, so the answer with and without the withheld rows is the
// same (tests/intelPlaces.test.ts, no oracle).
//
// STRICT and exact: every leg pages to its end (a read that does not end refuses), the catalogue walk too; a failed read
// throws (the subset's 500), so the screen says the places could not be counted, never 0.
// =============================================================================

import { INTEL_PLACE_RECENT_DAYS, intelPlaceKindOf, type IntelPlaceCounts, type IntelPlaceRow } from '../../../intelReads.js';
import type { IntelReader } from '../../../intelReader.js';
import { chunksOf } from '../../exactReads.js';
import {
    clearedLegs, IntelReadError, legSelect, narrowToLeg, readBlockedSources, recordsBlockedTree, RECORDS, requireOrg, rowsOf, selectFrom,
} from './common.js';

/** Rows one page of a leg holds (PostgREST's ceiling); a leg pages to an empty or short page. */
const PAGE = 1000;
/** A leg that has not ended by then refuses rather than count part of it. */
const PAGES_MAX = 20;
/** The catalogue is a shallow tree (system, planet, moon, station, ...): a walk deeper than this is refused, never cut. */
const DEPTH_MAX = 12;

type RecordLite = { id: string; subject_id: string | null; platform_location_id: number | null; occurred_at: string | null; created_at: string };
type PlaceLite = { id: number; name: string | null; path: string | null; parent_id: number | null; kind: string | null };

const isKey = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Every placed record on a subject this reader clears (any review state, the Index's set), each once. Strict; each leg pages by id to its end. */
async function clearedPlacedRecords(org: string, reader: IntelReader): Promise<RecordLite[]> {
    const blocked = recordsBlockedTree(await readBlockedSources(org));
    const byId = new Map<string, RecordLite>();
    await Promise.all(clearedLegs(reader).map(async (leg) => {
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= PAGES_MAX) throw new IntelReadError('the records by place (more than the read can hold)');
            let q = selectFrom('intel_reports', legSelect('id, subject_id, platform_location_id, occurred_at, created_at', leg, RECORDS))
                .eq('organization_id', org).neq('record_kind', 'decision')
                .not('platform_location_id', 'is', null).not('subject_id', 'is', null);
            if (cursor !== null) q = q.gt('id', cursor);
            const rows = rowsOf<RecordLite>(
                await narrowToLeg(q, leg, RECORDS, reader, blocked ? [blocked] : []).order('id', { ascending: true }).limit(PAGE),
                'the records by place');
            for (const r of rows) if (isKey(r.platform_location_id) && typeof r.subject_id === 'string') byId.set(r.id, r);
            if (rows.length < PAGE) break;
            cursor = rows[rows.length - 1].id;
        }
    }));
    return [...byId.values()];
}

/** These places and every place above them in the catalogue. Strict; a walk that does not end refuses. */
async function placesAndAncestors(keys: readonly number[]): Promise<Map<number, PlaceLite>> {
    const out = new Map<number, PlaceLite>();
    let wanted = [...new Set(keys)].sort((a, b) => a - b);
    for (let depth = 0; wanted.length > 0; depth++) {
        if (depth >= DEPTH_MAX) throw new IntelReadError('the places (the catalogue did not end)');
        const parents = new Set<number>();
        for (const chunk of chunksOf(wanted)) {
            const rows = rowsOf<PlaceLite>(await selectFrom('platform_locations', 'id, name, path, parent_id, kind')
                .in('id', chunk).order('id', { ascending: true }).limit(chunk.length), 'the places');
            for (const r of rows) {
                if (!isKey(r.id)) continue;
                out.set(r.id, r);
                if (isKey(r.parent_id) && !out.has(r.parent_id)) parents.add(r.parent_id);
            }
        }
        wanted = [...parents].filter((k) => !out.has(k)).sort((a, b) => a - b);
    }
    return out;
}

/** A place and the places above it, nearest first, each once (a loop in the catalogue stops where it closes). */
function chainOf(key: number, places: Map<number, PlaceLite>): number[] {
    const out: number[] = [];
    const seen = new Set<number>();
    let at: number | null = key;
    while (at !== null && !seen.has(at)) {
        seen.add(at);
        out.push(at);
        const p = places.get(at);
        at = p && isKey(p.parent_id) ? p.parent_id : null;
    }
    return out;
}

interface Tally { records: number; recent: number; subjects: Set<string> }
const tally = (): Tally => ({ records: 0, recent: 0, subjects: new Set<string>() });
const countsOf = (t: Tally | undefined): IntelPlaceCounts => ({ records: t?.records ?? 0, recent: t?.recent ?? 0, subjects: t?.subjects.size ?? 0 });

/**
 * `intel_places`: the catalogue places this reader's records are filed at, and every place above them, each with its
 * counts here and within; most records within first, then the name. Strict (a failed read throws).
 */
export async function readPlaceCounts(organizationId: string, reader: IntelReader, now: string): Promise<IntelPlaceRow[]> {
    const org = requireOrg(organizationId, 'readPlaceCounts');
    const nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) throw new Error('readPlaceCounts: now is an instant');
    const since = nowMs - INTEL_PLACE_RECENT_DAYS * 86_400_000;

    const records = await clearedPlacedRecords(org, reader);
    if (records.length === 0) return [];
    const places = await placesAndAncestors(records.map((r) => r.platform_location_id as number));

    const here = new Map<number, Tally>();
    const within = new Map<number, Tally>();
    for (const r of records) {
        const key = r.platform_location_id as number;
        const seen = Date.parse(r.occurred_at ?? r.created_at);
        const recent = Number.isFinite(seen) && seen >= since && seen <= nowMs;
        const add = (m: Map<number, Tally>, k: number) => {
            const t = m.get(k) ?? tally();
            t.records += 1;
            if (recent) t.recent += 1;
            t.subjects.add(r.subject_id as string);
            m.set(k, t);
        };
        add(here, key);
        for (const k of chainOf(key, places)) add(within, k);
    }

    const rows: IntelPlaceRow[] = [...within.keys()].map((key) => {
        const p = places.get(key);
        const parent = p && isKey(p.parent_id) && within.has(p.parent_id) ? p.parent_id : null;
        return { key, name: p?.name ?? null, path: p?.path ?? null, kind: intelPlaceKindOf(p?.kind), parentKey: parent, here: countsOf(here.get(key)), within: countsOf(within.get(key)) };
    });
    const nameOf = (r: IntelPlaceRow) => (r.name ?? '').toLowerCase();
    return rows.sort((a, b) => b.within.records - a.within.records || (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0) || a.key - b.key);
}
