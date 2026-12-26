// The Index, read through intel_index_page. The SQL holds every rule (the reader's clearance and caveats on records and
// advisories, their own filings, decision records for the board alone, a blocked source hidden, a subject listed only on
// something readable that is not a decision record, the one word read from the subject's one row with CLEAR and TRUSTED
// off the board read UNKNOWN, the confidence and the next step only to a reader who clears the row, the counts, the five
// figures and the subjects above the reader's clearance as a count). This side passes the reader and the checked filters,
// and lands the answer field by field: it adds nothing up.
//
// The clock is the database's (p_now is left NULL: intel_index_page refuses a p_now more than two minutes from its own
// now(), so no caller can ask the path ahead of time). The cursor's `last` is handed back EXACTLY as the SQL wrote it:
// a JavaScript Date would drop its microseconds and lose ties.
import { listMetaOf } from '../../../listMeta.js';
import { INTEL_WORDS, INTEL_CONFIDENCE, INTEL_SUBJECT_KINDS, type IntelConfidence, type IntelSubjectKind, type IntelWord } from '../../../intelVocab.js';
import {
    decodeIndexCursor, encodeIndexCursor, INTEL_PAGE_SIZES, isIntelUuid, isPgInstant,
    type IntelIndexFigures, type IntelIndexFilters, type IntelIndexPage, type IntelIndexRow,
} from '../../../intelReads.js';
import type { IntelReader } from '../../../intelReader.js';
import { startRead } from '../../../startRead.js';
import { callRpc, IntelReadError, readBlockedSources, readPlaces, requireOrg } from './common.js';
import { countClearedRecords } from './records.js';

export interface IntelIndexQuery {
    filters: IntelIndexFilters;
    limit: number;
    /** The opaque cursor the last page handed out (lib/intelReads.ts encodeIndexCursor), or null for page 1. */
    after: string | null;
}

/** The RPC's arguments for this reader and query (exported for the gate tests: what the SQL is asked is the gate). */
export function indexArgs(organizationId: string, reader: IntelReader, q: IntelIndexQuery): Record<string, unknown> {
    requireOrg(organizationId, 'indexArgs');
    if (!(INTEL_PAGE_SIZES as readonly number[]).includes(q.limit)) throw new Error('indexArgs: a page holds 25, 50 or 100');
    const cursor = decodeIndexCursor(q.after);
    if (cursor === 'bad') throw new Error('indexArgs: not a cursor of ours');
    const f = q.filters;
    const args: Record<string, unknown> = {
        p_org: organizationId,
        p_viewer: reader.id,
        p_level: reader.level,
        p_markers: [...reader.held],
        p_bypass: reader.bypass,
        p_board: reader.board,
        p_limit: q.limit,
    };
    if (f.q !== null) args.p_q = f.q;
    // CLEAR and TRUSTED are the board's words: a reader off the board never asks for them (the parser refuses it too).
    if (f.words !== null) args.p_words = f.words.filter((w) => reader.board || (w !== 'clear' && w !== 'trusted'));
    if (f.kind !== null) args.p_kind = f.kind;
    if (f.tag !== null) args.p_tag = f.tag;
    if (f.advisory !== null) args.p_advisory = f.advisory;
    if (f.decaying !== null) args.p_decaying = f.decaying;
    if (f.source !== null) args.p_source = f.source;
    if (f.place !== null) args.p_place = f.place;
    if (cursor) {
        args.p_after_rank = cursor.rank;
        if (cursor.last !== null) args.p_after_last = cursor.last;
        args.p_after_id = cursor.id;
    }
    return args;
}

const isWord = (v: unknown): v is IntelWord => typeof v === 'string' && (INTEL_WORDS as readonly string[]).includes(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const instantOrNull = (v: unknown, what: string): string | null => {
    if (v === null || v === undefined) return null;
    if (!isPgInstant(v)) throw new IntelReadError(what);
    return v;
};

function landRow(raw: unknown, board: boolean): IntelIndexRow {
    if (!raw || typeof raw !== 'object') throw new IntelReadError('an Index row');
    const r = raw as Record<string, unknown>;
    if (!isIntelUuid(r.id) || typeof r.handle !== 'string' || !(INTEL_SUBJECT_KINDS as readonly string[]).includes(r.kind as string)) throw new IntelReadError('an Index row');
    if (!(r.word === null || isWord(r.word))) throw new IntelReadError('an Index row word');
    // The SQL maps CLEAR and TRUSTED for the board; a row that says otherwise to a reader off the board is not trusted.
    if (!board && (r.word === 'clear' || r.word === 'trusted')) throw new IntelReadError('an Index row word');
    if (!(r.confidence === null || r.confidence === undefined || (INTEL_CONFIDENCE as readonly string[]).includes(r.confidence as string))) throw new IntelReadError('an Index row confidence');
    if (typeof r.clearsAll !== 'boolean' || !isCount(r.records) || typeof r.openAdvisory !== 'boolean') throw new IntelReadError('an Index row');
    const clearsAll = r.clearsAll;
    return {
        id: r.id.toLowerCase(),
        kind: r.kind as IntelSubjectKind,
        handle: r.handle,
        word: r.word as IntelWord | null,
        // Belt over the SQL: never a confidence or a next step for a reader who does not clear the row.
        confidence: clearsAll ? ((r.confidence ?? null) as IntelConfidence | null) : null,
        clearsAll,
        records: r.records,
        lastAt: instantOrNull(r.lastAt, 'an Index row date'),
        openAdvisory: r.openAdvisory,
        nextStepAt: clearsAll ? instantOrNull(r.nextStepAt, 'an Index row step') : null,
    };
}

function landFigures(raw: unknown): IntelIndexFigures {
    if (!raw || typeof raw !== 'object') throw new IntelReadError('the Index figures');
    const f = raw as Record<string, unknown>;
    const keys = ['hostile', 'underWatch', 'goingStale', 'total', 'awaiting', 'filedWeek', 'filedWeekMembers', 'filedWeekSources'] as const;
    for (const k of keys) if (!isCount(f[k])) throw new IntelReadError(`the Index figure ${k}`);
    return {
        records: null,
        hostile: f.hostile as number,
        underWatch: f.underWatch as number,
        goingStale: f.goingStale as number,
        total: f.total as number,
        awaiting: f.awaiting as number,
        oldestAwaitingAt: instantOrNull(f.oldestAwaitingAt, 'the Index figures'),
        filedWeek: f.filedWeek as number,
        filedWeekMembers: f.filedWeekMembers as number,
        filedWeekSources: f.filedWeekSources as number,
    };
}

function landCounts(raw: unknown, board: boolean): IntelIndexPage['intelIndexCounts'] {
    if (!raw || typeof raw !== 'object') throw new IntelReadError('the Index counts');
    const out: IntelIndexPage['intelIndexCounts'] = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (!(isWord(k) || k === 'not_checked') || !isCount(v)) throw new IntelReadError('the Index counts');
        if (!board && (k === 'clear' || k === 'trusted')) continue;
        out[k as IntelWord | 'not_checked'] = v;
    }
    return out;
}

/** The page's answer object and its rows, landed (shared by the Index and the search's rows-only read). */
async function readIndexAnswer(
    organizationId: string, reader: IntelReader, q: IntelIndexQuery, args = indexArgs(organizationId, reader, q),
): Promise<{ d: Record<string, unknown>; rows: IntelIndexRow[] }> {
    const { data, error } = await callRpc('intel_index_page', args);
    if (error) throw new IntelReadError('the Index', error);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new IntelReadError('the Index');
    const d = data as Record<string, unknown>;
    if (!Array.isArray(d.rows)) throw new IntelReadError('the Index rows');
    if (d.rows.length > q.limit) throw new IntelReadError('the Index rows (more than a page)');
    return { d, rows: d.rows.map((r) => landRow(r, reader.board)) };
}

/**
 * The Index's rows alone, for `search:global`: the same SQL, the same gate and match, and nothing of the figures, the
 * counts or the subjects above the reader's clearance is landed or read (`intelIndexAbove` is never read here, and no
 * cleared-records count is asked). `more`: the SQL handed a next page, so a further readable subject matched.
 */
export async function readIntelIndexRows(organizationId: string, reader: IntelReader, q: IntelIndexQuery): Promise<{ rows: IntelIndexRow[]; more: boolean }> {
    const { d, rows } = await readIndexAnswer(organizationId, reader, q);
    return { rows, more: d.next !== null && d.next !== undefined };
}

/**
 * One page of the Index for this reader. Strict: a failed or malformed answer throws (the subset's 500).
 *
 * Page 1's cleared-records count (its blocked sources, then its legs) and, under a place filter, the place are started
 * beside the Index's own call and judged after it, in the order they were read before: the same statements and the same
 * failure on every path, a round trip or two fewer. When the call or its answer fails, what they sent is spent.
 */
export async function readIntelIndex(organizationId: string, reader: IntelReader, q: IntelIndexQuery): Promise<IntelIndexPage> {
    // The query is checked before anything is sent (indexArgs throws on a page size, an org or a cursor not ours).
    const args = indexArgs(organizationId, reader, q);
    const placeKey = q.filters.place;
    const recordsRead = q.after === null
        ? startRead(async () => countClearedRecords(organizationId, reader, await readBlockedSources(organizationId), {}))
        : null;
    const placeRead = placeKey === null ? null : startRead(() => readPlaces([placeKey]));
    const { d, rows } = await readIndexAnswer(organizationId, reader, q, args);
    let next: string | null = null;
    if (d.next !== null && d.next !== undefined) {
        const n = d.next as Record<string, unknown>;
        if (typeof n !== 'object' || typeof n.rank !== 'number' || !isIntelUuid(n.id) || !(n.last === null || isPgInstant(n.last))) throw new IntelReadError('the Index cursor');
        // `last` VERBATIM: the next page asks for exactly the instant the SQL compared.
        next = encodeIndexCursor({ rank: n.rank, last: n.last as string | null, id: n.id as string });
    }
    if (!isCount(d.above)) throw new IntelReadError('the subjects above your clearance');
    const figures = landFigures(d.figures);
    // Page 1 says how many records this reader clears (the legs, exact; never a count of what they do not clear).
    if (recordsRead !== null) figures.records = await recordsRead;
    // Under a place filter, the place asked for (the platform's catalogue, by key), so the bar names it after a reload.
    const place = placeKey === null || placeRead === null ? null : (await placeRead).get(placeKey) ?? null;
    return {
        intelIndex: rows,
        intelIndexMeta: listMetaOf(rows, q.limit),
        intelIndexNext: next,
        intelIndexCounts: landCounts(d.counts, reader.board),
        intelIndexFigures: figures,
        intelIndexAbove: d.above,
        ...(placeKey === null ? {} : { intelIndexPlace: { key: placeKey, name: place?.name ?? null, path: place?.path ?? null } }),
    };
}
