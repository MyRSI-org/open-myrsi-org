// What the two voice status readers share: lib/radio.ts (LiveKit, radio:status) and
// lib/starcomms.ts (Star Comms, starcomms:status / starcomms:roster).
//
// When a carrier cannot be read, the answer says so, with a reason code and the time it checked. Nothing
// here keeps a last-good reading: the only per-org state in this module is each read's last STATE (for
// one log line per change), never a count, a room or a name.
//
// Three things live here:
//   - Token minting and the Star Comms control plane still use getOrgSecret. Its judging half is
//     carrierConfigOfRow, which the comms minute pass (lib/commsCut.ts runNetChecks) also runs on
//     each org's row as its one listing read it, so the listed row and the read row are judged by
//     the same lines (tests/carrierConfigOfRow.test.ts).
//   - carrierFailureOfTransport: our own SSRF guard's refusals (lib/ssrfGuard.ts) mapped to a reason code.
//   - readKeysetPages: the in-org lookups behind the room filter and the roster, paged so a PostgREST
//     max-rows set below the chunk size cannot drop a row without anyone noticing.

import { supabase } from './db/common.js';
import { decryptConfigSecrets } from './crypto.js';
import { log as baseLog } from './log.js';
import { carrierIsHere, carrierRow } from './installation.js';
import type { CarrierFailure } from '../types.js';

const log = baseLog.child({ module: 'lib.carrierConfig' });

export type Carrier = 'livekit' | 'starcomms';

export interface LiveKitCredentials { url: string; apiKey: string; apiSecret: string }
export interface StarCommsCredentials { url: string; apiKey: string }

/** Why a settings read is `unreadable` — a fixed code, safe to log. */
export type ConfigUnreadable = 'read_failed' | 'malformed' | 'decrypt_failed';

export type CarrierConfigRead<C> =
    | ({ state: 'configured' } & C)
    | { state: 'unconfigured' }
    | { state: 'unreadable'; why: ConfigUnreadable };

/** Each carrier's settings key: its own read and the comms minute pass's listing (lib/commsCut.ts) read the same one. */
export const CARRIER_SETTINGS_KEY = { livekit: 'radioConfig', starcomms: 'starCommsConfig' } as const;
const SETTINGS_KEY = CARRIER_SETTINGS_KEY;

/** The settings fields each carrier needs, in the order they are read. */
const FIELDS = {
    livekit: ['url', 'apiKey', 'apiSecret'],
    starcomms: ['baseUrl', 'apiKey'],
} as const;

/**
 * Every reason code, keyed by the type: a code added to CarrierFailure and left out here fails tsc.
 * `over_limit` is MyRSI's own bound (more rooms or operators than one read checks), not a carrier fault.
 */
const CARRIER_FAILURES: Readonly<Record<CarrierFailure, true>> = {
    unreachable: true,
    refused: true,
    unreadable: true,
    address_refused: true,
    settings_unreadable: true,
    over_limit: true,
};

export function isCarrierFailure(v: unknown): v is CarrierFailure {
    return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CARRIER_FAILURES, v);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A settings field: not set, a usable string, or a value no writer puts there. */
function fieldOf(v: unknown): 'absent' | 'present' | 'corrupt' {
    if (v === undefined || v === null || v === '') return 'absent';
    if (typeof v === 'string') return v.trim() ? 'present' : 'absent';
    return 'corrupt';
}

/**
 * An org's carrier settings row as a listing of every org's rows read it (lib/commsCut.ts, the comms minute pass): the row exactly
 * as PostgREST answered (`{ organization_id, value }`, the value still ENCRYPTED), and the org the listing matched it to in code. It
 * stands in for that org's own settings read for one pass: readLiveKitRooms judges it with carrierConfigOfRow, decrypting at the
 * org's turn, and uses it only when `organizationId` is the org being read (any other org reads its own row).
 */
export interface ListedCarrierRow { readonly organizationId: string; readonly row: unknown }

/**
 * The judging half of readCarrierConfig, with no read: one settings row as PostgREST answered it (null or undefined: no row) to
 * `configured` (with the decrypted credentials), `unconfigured` or `unreadable`. readCarrierConfig runs it on the row it read, the
 * comms minute pass on the row its listing read (ListedCarrierRow), so the two can never judge one row differently. Only the
 * row's `value` is read; the other columns are whatever the read selected.
 */
export function carrierConfigOfRow(carrier: 'livekit', row: unknown): CarrierConfigRead<LiveKitCredentials>;
export function carrierConfigOfRow(carrier: 'starcomms', row: unknown): CarrierConfigRead<StarCommsCredentials>;
export function carrierConfigOfRow(
    carrier: Carrier,
    row: unknown,
): CarrierConfigRead<LiveKitCredentials> | CarrierConfigRead<StarCommsCredentials>;
export function carrierConfigOfRow(
    carrier: Carrier,
    saved: unknown,
): CarrierConfigRead<LiveKitCredentials> | CarrierConfigRead<StarCommsCredentials> {
    const row = carrierRow(SETTINGS_KEY[carrier], saved);
    if (row === null || row === undefined) return { state: 'unconfigured' };
    if (!isPlainObject(row)) return { state: 'unreadable', why: 'malformed' };
    const value = row.value;
    if (value === null || value === undefined) return { state: 'unconfigured' };
    if (!isPlainObject(value)) return { state: 'unreadable', why: 'malformed' };

    const kinds = FIELDS[carrier].map(f => fieldOf(value[f]));
    if (kinds.includes('corrupt')) return { state: 'unreadable', why: 'malformed' };
    if (kinds.includes('absent')) return { state: 'unconfigured' };

    let plain: unknown;
    try {
        plain = decryptConfigSecrets(SETTINGS_KEY[carrier], value);
    } catch {
        return { state: 'unreadable', why: 'decrypt_failed' };
    }
    if (!isPlainObject(plain)) return { state: 'unreadable', why: 'decrypt_failed' };
    const out: string[] = [];
    for (const f of FIELDS[carrier]) {
        const v = plain[f];
        if (typeof v !== 'string' || !v.trim()) return { state: 'unreadable', why: 'decrypt_failed' };
        out.push(v);
    }
    if (carrier === 'livekit') {
        return { state: 'configured', url: out[0], apiKey: out[1], apiSecret: out[2] };
    }
    return { state: 'configured', url: out[0], apiKey: out[1] };
}

/**
 * The carrier's settings for one org: `configured` (with the decrypted credentials), `unconfigured`
 * (no row, or a field left empty — nothing to dial), or `unreadable` (the read failed, the row is not
 * the shape any writer produces, or a secret would not decrypt). `unreadable` is never reported as
 * `unconfigured`: "nobody set this up" and "we could not read what was set up" are different facts.
 * The read is this function's; the judging is carrierConfigOfRow's.
 */
export async function readCarrierConfig(organizationId: string, carrier: 'livekit'): Promise<CarrierConfigRead<LiveKitCredentials>>;
export async function readCarrierConfig(organizationId: string, carrier: 'starcomms'): Promise<CarrierConfigRead<StarCommsCredentials>>;
export async function readCarrierConfig(
    organizationId: string,
    carrier: Carrier,
): Promise<CarrierConfigRead<LiveKitCredentials> | CarrierConfigRead<StarCommsCredentials>> {
    if (!organizationId) throw new Error('readCarrierConfig: organizationId is required');
    if (carrierIsHere(SETTINGS_KEY[carrier])) return carrierConfigOfRow(carrier, null);
    const { data, error } = await supabase
        .from('settings')
        .select('key, value')
        .eq('organization_id', organizationId)
        .eq('key', SETTINGS_KEY[carrier])
        .maybeSingle();
    if (error) return { state: 'unreadable', why: 'read_failed' };
    return carrierConfigOfRow(carrier, data);
}

/**
 * Our own SSRF guard's refusals (lib/ssrfGuard.ts), as a reason code. These are OUR messages, never
 * upstream text, but they are still infrastructure detail, so only the code crosses the wire.
 *   - the stored address fails the public-host rules, resolves to private space, or answers with a
 *     redirect we will not follow → `address_refused` (an admin fixes the address);
 *   - the answer was larger than the byte cap → `unreadable`;
 *   - anything else (timeout, refused connection, DNS, TLS) → `unreachable`.
 */
export function carrierFailureOfTransport(e: unknown): CarrierFailure {
    const message = e instanceof Error ? e.message : '';
    if (message.startsWith('Shard URL ')) return 'address_refused';
    if (message.startsWith('SSRF: host resolves to a private/reserved address')) return 'address_refused';
    if (message.startsWith('Shard returned a redirect')) return 'address_refused';
    if (message.startsWith('Shard response exceeded size limit')) return 'unreadable';
    return 'unreachable';
}

/** What may be logged about a failure: a shape and a status. Never a message, a body or a header. */
export function redactCarrierError(e: unknown): { kind: string; status?: number } {
    const status = typeof (e as { status?: unknown } | null)?.status === 'number'
        ? (e as { status: number }).status
        : undefined;
    const kind = e instanceof Error ? (e.constructor?.name ?? e.name) : typeof e;
    return status === undefined ? { kind } : { kind, status };
}

export type CarrierState = 'live' | 'unconfigured' | CarrierFailure;

/** The reads each carrier answers: LiveKit one (`radio:status`, its rooms), Star Comms two (`starcomms:status`, `starcomms:roster`). */
export interface CarrierReads { livekit: 'rooms'; starcomms: 'status' | 'roster' }

/** Org reads whose last state is remembered for the log. Bounded: forgetting one costs one extra line. */
const MAX_TRACKED_STATES = 4096;
const lastStates = new Map<string, CarrierState>();

/**
 * One log line per change of an org's state ON ONE READ, not one per poll (Dispatch polls every 5 s
 * per open board). Each read keeps its own state: Star Comms' status and roster are polled side by
 * side, and when one answers and the other does not (a net without an id beside a readable roster),
 * a shared state would flip on every poll and log a warning and a recovery each time. A failure logs
 * as a warning; the first good read after one logs once more. `detail` carries codes and
 * `redactCarrierError` shapes only.
 */
export function noteCarrierState<C extends Carrier>(
    carrier: C,
    read: CarrierReads[C],
    organizationId: string,
    state: CarrierState,
    detail?: Record<string, unknown>,
): void {
    const k = `${carrier}:${read}:${organizationId}`;
    const prev = lastStates.get(k);
    if (prev === state) return;
    lastStates.delete(k);
    lastStates.set(k, state);
    if (lastStates.size > MAX_TRACKED_STATES) {
        const oldest = lastStates.keys().next().value;
        if (oldest !== undefined) lastStates.delete(oldest);
    }
    if (state === 'live' || state === 'unconfigured') {
        if (prev !== undefined && prev !== 'live' && prev !== 'unconfigured') {
            log.info('voice carrier readable again', { carrier, read, organizationId, was: prev, now: state });
        }
        return;
    }
    log.warn('voice carrier unavailable', { ...detail, carrier, read, organizationId, reason: state });
}

/** One page of a keyset read, as supabase-js resolves it (a `count: 'exact'` select). */
export interface KeysetPage<R> { data: R[] | null; error: unknown; count: number | null }

/**
 * Every row of a keyset-ordered read, paged. `page(last)` builds the read after `last` (null for the
 * first page) with `{ count: 'exact' }`, so each page's count is the rows still to come. It never takes
 * a short page as the end: PostgREST cuts a response at its max-rows, which an operator can set below
 * any `.limit()` we ask for (lib/db/permissionHolders.ts). It stops when a page holds every remaining
 * row or comes back empty. `null` when a page errors, a count is missing, or `maxPages` runs out —
 * the caller fails closed; it never works from part of the rows.
 */
export async function readKeysetPages<R>(
    page: (last: R | null) => PromiseLike<KeysetPage<R>>,
    maxPages: number,
): Promise<R[] | null> {
    const rows: R[] = [];
    let last: R | null = null;
    for (let i = 0; i < maxPages; i++) {
        const res = await page(last);
        if (res.error || res.count === null) return null;
        const got = res.data ?? [];
        rows.push(...got);
        if (got.length === 0 || got.length >= res.count) return rows;
        last = got[got.length - 1];
    }
    return null;
}
