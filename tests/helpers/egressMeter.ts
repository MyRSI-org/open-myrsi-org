// The egress meter: the bytes the database would send back for what a test's reader asked of fakePostgrest.
//
// Supabase bills egress on what PostgREST sends our one server. A reader's bytes are its responses' bodies: the rows each
// call answered, as JSON. `meterOf(fake)` walks `fake.calls` and adds, per call that answered rows (a read, or a write with
// `.select(...)` after it), `Buffer.byteLength(JSON.stringify(rows))` as body bytes (one object, not an array, for a
// `.single()` answer) and the gzip of that same text as gzip bytes (each response compressed alone, as on the wire when the
// client asks for gzip). A write with no `.select()` after it, a `{ head: true }` count and a failed call add 0 body bytes
// (their bodies are empty or a short error). Every call is one response, so `headers` is calls x HEADER_BYTES_PER_CALL,
// reported apart and never folded into the body: whether the Usage page counts headers, and whether it counts gzip or plain
// bytes, is not known from here.
//
// Measure with `fake.project = true` and `fake.projectEmbeds = true`, so every answer (embeds and returned writes included)
// holds only the columns its select names, as the real server's does. The figure is an estimate of the JSON body: the real
// server prints a jsonb value with a space after each `:` and `,`, and json_agg puts `, ` and a line break between rows, so
// the real body runs a few per cent larger than JSON.stringify's. The same shortfall sits on both sides of a before/after.
//
// Use: `const mark = fake.calls.length; await reader(); const m = meterOf(fake, { from: mark });` then
// `m.total.body`, `m.tables.users.gzip`, `m.headers`.

import { gzipSync } from 'node:zlib';
import type { FakeCall } from './fakePostgrest';

/** What one response's headers are taken to weigh (PostgREST and the gateway's, about 0.7 KB). */
export const HEADER_BYTES_PER_CALL = 700;

export interface EgressFigure {
    /** Responses (every call, whatever it answered). */
    calls: number;
    /** JSON body bytes. */
    body: number;
    /** The same bodies gzipped, one response at a time. */
    gzip: number;
}

export interface EgressMeter {
    total: EgressFigure;
    tables: Record<string, EgressFigure>;
    /** calls x HEADER_BYTES_PER_CALL, apart from the body. */
    headers: number;
}

/** The JSON body one call answered, or null when it answered none (a write without `.select()`, a head count, a failure). */
export function bodyOf(call: Pick<FakeCall, 'rows' | 'object'>): string | null {
    if (!call.rows) return null;
    if (call.object) return call.rows.length === 1 ? JSON.stringify(call.rows[0]) : null;
    return JSON.stringify(call.rows);
}

const zero = (): EgressFigure => ({ calls: 0, body: 0, gzip: 0 });

/** The bytes `fake.calls` (from index `from` on) answered, per table and in total. */
export function meterOf(fake: { calls: readonly FakeCall[] }, opts: { from?: number } = {}): EgressMeter {
    const total = zero();
    const tables: Record<string, EgressFigure> = {};
    for (const call of fake.calls.slice(opts.from ?? 0)) {
        const t = (tables[call.table] ||= zero());
        const body = bodyOf(call);
        const bytes = body === null ? 0 : Buffer.byteLength(body);
        const gz = body === null ? 0 : gzipSync(body).length;
        for (const f of [t, total]) {
            f.calls += 1;
            f.body += bytes;
            f.gzip += gz;
        }
    }
    return { total, tables, headers: total.calls * HEADER_BYTES_PER_CALL };
}
