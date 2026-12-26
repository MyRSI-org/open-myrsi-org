// =============================================================================
// =============================================================================
// The record's operations and requests page back to their end through the `personnel_history_page`
// subset, under the record's own gates (lib/db/memberRecord.ts). A page is keyset: every row strictly
// older than the cursor, by (at desc, id desc), where `at` is an operation's run date
// (012's operation_ran_at) or a request's close time.
//
// The cursor is the ONE place a client-supplied value reaches a PostgREST filter here, so its shape
// check lives in this pure module and BOTH the HTTP edge (a 400) and the reader (a throw) call it:
// the boundary cannot drift between them. `before` is CURSOR_TIMESTAMP_RE (the one timestamp-cursor
// shape, lib/requestStates.ts) plus Date.parse as a rejection gate, and it travels VERBATIM: a Date
// round-trip drops the microseconds PostgREST emits and would skip a row that ties at the boundary.
// `beforeId` is the section's id shape (lib/addressable.ts). Neither alphabet admits a comma, a paren
// or a quote. The cursor is a comparison only, never a lookup of "its" row.
//
// The client lands a page through pickHistoryPage: a field-by-field rebuild, where anything
// malformed (or `{ state: 'unavailable' }`) is null, a FAILURE, never "the list is complete".
//
// Pure: no React, no database. Imported by api/, lib/db/ and the record's client code.

import { OperationStatus, ServiceRequestStatus } from '../types.js';
import type { RecordCursor, RecordHistoryPage, RecordHistorySection, RecordOperationRow, RecordRequestRow } from '../types.js';
import { CURSOR_TIMESTAMP_RE } from './requestStates.js';
import { ENTITY_ID, UUID_ID } from './addressable.js';
import type { EntityIdShape } from './addressable.js';

/** The two lists the record pages: every other history kind arrives whole with the record. */
export const RECORD_HISTORY_SECTIONS: readonly RecordHistorySection[] = Object.freeze(['operations', 'requests'] as const);

export function isRecordHistorySection(v: unknown): v is RecordHistorySection {
    return typeof v === 'string' && (RECORD_HISTORY_SECTIONS as readonly string[]).includes(v);
}

/** A row's id shape, per section: an operation is a uuid, a request an `SR-` id. */
const ID_SHAPE: Readonly<Record<RecordHistorySection, EntityIdShape>> = Object.freeze({
    operations: UUID_ID,
    requests: ENTITY_ID.request,
});

/** A time a cursor may carry and a row may be dated by: the one cursor shape, and a real date. */
function isCursorTime(v: unknown): v is string {
    return typeof v === 'string' && CURSOR_TIMESTAMP_RE.test(v) && !Number.isNaN(Date.parse(v));
}

function isSectionId(section: RecordHistorySection, v: unknown): v is string {
    return typeof v === 'string' && ID_SHAPE[section].re.test(v);
}

/**
 * Why a cursor is refused, or null. `before`: CURSOR_TIMESTAMP_RE and Date.parse, and it travels
 * VERBATIM. `beforeId`: a uuid (operations) or an SR- request id (requests). Both reach a PostgREST
 * filter. The handler (400) and the reader (throw) both call it.
 */
export function recordCursorProblem(section: RecordHistorySection, before: unknown, beforeId: unknown): string | null {
    if (!isRecordHistorySection(section)) return 'section';
    if (!isCursorTime(before)) return 'before';
    if (!isSectionId(section, beforeId)) return 'beforeId';
    return null;
}

/**
 * The id as the filter compares it: a uuid lower-case, a request id upper-case (each is stored that
 * way, and compared as text, so an id in the other case would sort past every real one). Call it
 * only after recordCursorProblem returned null.
 */
export function normaliseCursorId(section: RecordHistorySection, id: string): string {
    return ID_SHAPE[section].normalise(id);
}

const OPERATION_STATUSES: readonly string[] = Object.values(OperationStatus);
const REQUEST_STATUSES: readonly string[] = Object.values(ServiceRequestStatus);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function pickCursor(section: RecordHistorySection, v: unknown): RecordCursor | null | undefined {
    if (v === null) return null;
    if (!isRecord(v)) return undefined;
    if (recordCursorProblem(section, v.before, v.beforeId) !== null) return undefined;
    return { before: v.before as string, beforeId: v.beforeId as string };
}

function pickOperationRow(v: unknown): RecordOperationRow | null {
    if (!isRecord(v)) return null;
    const { id, name, status, at, role, classified } = v;
    if (!isSectionId('operations', id) || typeof name !== 'string' || typeof status !== 'string'
        || !OPERATION_STATUSES.includes(status) || !isCursorTime(at) || (role !== null && typeof role !== 'string')) {
        return null;
    }
    return { id, name, status: status as OperationStatus, at, role, ...(classified === true ? { classified: true as const } : {}) };
}

function pickRequestRow(v: unknown): RecordRequestRow | null {
    if (!isRecord(v)) return null;
    const { id, serviceType, status, at } = v;
    if (!isSectionId('requests', id) || typeof serviceType !== 'string' || typeof status !== 'string'
        || !REQUEST_STATUSES.includes(status) || !isCursorTime(at)) {
        return null;
    }
    return { id, serviceType, status: status as ServiceRequestStatus, at };
}

/**
 * The client's landing guard for one `personnel_history_page` answer (`RecordRead<RecordHistoryPage>`):
 * rebuilds the page field by field. Anything malformed, or `{ state: 'unavailable' }`, is null (a
 * failure, never "complete"): a missing `next` key, a row that is not its section's shape, a row whose
 * `at` fails the cursor check (it may become the next cursor), a `next` that is not a cursor or null.
 */
export function pickHistoryPage(body: unknown, section: 'operations'): RecordHistoryPage<RecordOperationRow> | null;
export function pickHistoryPage(body: unknown, section: 'requests'): RecordHistoryPage<RecordRequestRow> | null;
export function pickHistoryPage(body: unknown, section: RecordHistorySection): RecordHistoryPage<RecordOperationRow> | RecordHistoryPage<RecordRequestRow> | null {
    if (!isRecordHistorySection(section)) return null;
    if (!isRecord(body) || body.state !== 'ok' || !isRecord(body.data)) return null;
    const { rows, next } = body.data;
    if (!Array.isArray(rows)) return null;
    // A missing `next` key reads as undefined, which pickCursor refuses: absent is never "complete".
    const cursor = pickCursor(section, next);
    if (cursor === undefined) return null;
    if (section === 'operations') {
        const out: RecordOperationRow[] = [];
        for (const r of rows) {
            const row = pickOperationRow(r);
            if (!row) return null;
            out.push(row);
        }
        return { rows: out, next: cursor };
    }
    const out: RecordRequestRow[] = [];
    for (const r of rows) {
        const row = pickRequestRow(r);
        if (!row) return null;
        out.push(row);
    }
    return { rows: out, next: cursor };
}

/**
 * Two cursors name the same place: both absent or null, or `before` byte-equal (it travels
 * verbatim) and `beforeId` equal ignoring case (both id shapes are case-insensitive). A page whose
 * `next` is the cursor it was asked with cannot advance: the client treats that as a failure.
 */
export function sameCursor(a: RecordCursor | null | undefined, b: RecordCursor | null | undefined): boolean {
    if (a == null || b == null) return a == null && b == null;
    return a.before === b.before && a.beforeId.toLowerCase() === b.beforeId.toLowerCase();
}
