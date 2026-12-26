// Server-side client for an org's external Star Comms shard (the Owner API).
//
// SECURITY CONTRACT (mirrors lib/radio.ts discipline):
//   - The privileged scok_ Owner key NEVER leaves the server. It is read per-org
//     (readCarrierConfig for the status reads, getOrgSecrets for the control plane;
//     both decrypt at rest) and sent only in the outbound Authorization header —
//     never logged, never returned to a client.
//   - Every outbound request goes through safeShardFetch (lib/ssrfGuard), which
//     re-validates the org-supplied shard URL, pins to a vetted PUBLIC IP
//     (anti-DNS-rebinding), refuses redirects, and bounds time/size.
//   - Responses are projected to client-SAFE shapes here: the roster's Discord
//     `userId` is dropped.
//
// NOTE ON FIELD NAMES: these mappers are written against Star Comms' DOCUMENTED
// endpoints (star-comms.org/api-docs.html) and the response types of its published
// client (github.com/30k-inc/starcomm-client, src/types/status.ts); none has been tried
// on a live shard. They are intentionally tolerant of field-name variants and never
// trust the payload into anything security-sensitive — worst case a field is missing
// and renders empty.

import { getOrgSecrets } from './secrets.js';
import { assertPublicShardUrl, safeShardFetch } from './ssrfGuard.js';
import { supabase } from './db/common.js';
import { chunksOf, IN_LIST_CHUNK } from './db/exactReads.js';
import { SecurityDenial, WroteThenFailed } from './errors.js';
import { log as baseLog } from './log.js';
import { feedJsonWithinBounds } from './intelFeedImport.js';
import {
    readCarrierConfig, readKeysetPages, noteCarrierState, redactCarrierError, carrierFailureOfTransport, type CarrierReads,
    type KeysetPage,
} from './carrierConfig.js';
import {
    STARCOMMS_ACARS_MAX_CHARS, STARCOMMS_DEFAULT_ALERT_TYPE, STARCOMMS_UNCONFIRMED, isStarCommsAlertType,
    type StarCommsAlertType, type StarCommsOldNet,
} from './starCommsAlerts.js';
import type {
    CarrierFailure, StarCommsNet, StarCommsOperator, StarCommsRosterRead, StarCommsStatusRead,
} from '../types.js';

const log = baseLog.child({ module: 'lib.starcomms' });

interface ShardCreds { apiKey: string; baseUrl: string }

/** The control plane's credentials (operation, ACARS, assign). The status readers use readCarrierConfig. */
async function loadShard(organizationId?: string): Promise<ShardCreds | null> {
    if (!organizationId) throw new Error('loadShard: organizationId is required');
    const { STARCOMMS_API_KEY: apiKey, STARCOMMS_BASE_URL: baseUrl } = await getOrgSecrets(organizationId, ['STARCOMMS_API_KEY', 'STARCOMMS_BASE_URL']);
    if (!apiKey || !baseUrl) return null;
    return { apiKey, baseUrl };
}

/** Build the Owner-API URL for an endpoint. Uses ONLY the validated base URL's
 * ORIGIN (Star Comms exposes the Owner API at <origin>/api/v1), so any path,
 * query or fragment the owner happened to include can't double-path or smuggle
 * into the request. baseUrl is already an SSRF-validated public https FQDN. */
function shardUrl(baseUrl: string, endpoint: string): string {
    return `${new URL(baseUrl).origin}/api/v1/${endpoint}`;
}

/**
 * A shard's answer is bounded before it is parsed: at most STARCOMMS_READ_MAX_BYTES on the wire, then at most
 * STARCOMMS_JSON_ELEMENTS_MAX containers and separators nested at most STARCOMMS_JSON_DEPTH_MAX deep
 * (`feedJsonWithinBounds`), so an answer built to swell in the heap (half a megabyte of empty objects) is refused unparsed.
 * A full roster (MAX_ROSTER_OPERATORS operators, a handful of fields each) sits well inside both.
 */
export const STARCOMMS_READ_MAX_BYTES = 512_000;
export const STARCOMMS_JSON_ELEMENTS_MAX = 25_000;
export const STARCOMMS_JSON_DEPTH_MAX = 16;

/** The shard's JSON, or undefined when it is past the bounds or is not JSON. */
function parseShardJson(body: string): unknown {
    if (!feedJsonWithinBounds(body, STARCOMMS_JSON_ELEMENTS_MAX, STARCOMMS_JSON_DEPTH_MAX)) return undefined;
    try {
        return JSON.parse(body) as unknown;
    } catch {
        return undefined;
    }
}

// --- Status reads ----------------------------------------------------------------
//
// A status or roster read that cannot reach the shard answers `source: 'unavailable'` with a reason
// code and the time it checked. Nothing is remembered between reads.

/** A status or roster read gets this long (the panel polls every 8 s). */
export const STARCOMMS_READ_TIMEOUT_MS = 4_000;
/**
 * Distinct operator ids matched to members in one roster read. More than this and the roster is not read:
 * the answer is `over_limit`, MyRSI's own bound, never reported as Star Comms failing.
 */
export const MAX_ROSTER_OPERATORS = 1_000;
/** A Discord id, as the shard sends it and `users.discord_id` stores it. */
const DISCORD_ID_RE = /^\d{1,25}$/;

type ShardRead =
    | { state: 'unconfigured' }
    | { state: 'failed'; reason: CarrierFailure; detail: Record<string, unknown> }
    | { state: 'answered'; body: unknown; at: string };

/**
 * One read of an org's endpoint at a time: every panel that polls while one is in flight shares its answer, so the reads in
 * flight, and the bounded answers they hold, are at most two per org however many managers watch.
 */
const shardReadsInFlight = new Map<string, Promise<ShardRead>>();

/** One Owner-API GET for a status reader: config, address, transport and body, each as a reason code. */
function readShard(organizationId: string, endpoint: 'status' | 'roster'): Promise<ShardRead> {
    const key = `${organizationId}\u0000${endpoint}`;
    const running = shardReadsInFlight.get(key);
    if (running) return running;
    const read = readShardNow(organizationId, endpoint).finally(() => { shardReadsInFlight.delete(key); });
    shardReadsInFlight.set(key, read);
    return read;
}

async function readShardNow(organizationId: string, endpoint: 'status' | 'roster'): Promise<ShardRead> {
    const config = await readCarrierConfig(organizationId, 'starcomms');
    if (config.state === 'unconfigured') return { state: 'unconfigured' };
    if (config.state === 'unreadable') return { state: 'failed', reason: 'settings_unreadable', detail: { why: config.why } };

    let url: string;
    try {
        url = assertPublicShardUrl(shardUrl(config.url, endpoint));
    } catch (e) {
        return { state: 'failed', reason: 'address_refused', detail: { err: redactCarrierError(e) } };
    }
    let res: { status: number; body: string };
    try {
        res = await safeShardFetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
            timeoutMs: STARCOMMS_READ_TIMEOUT_MS,
            maxBytes: STARCOMMS_READ_MAX_BYTES,
        });
    } catch (e) {
        return { state: 'failed', reason: carrierFailureOfTransport(e), detail: { err: redactCarrierError(e) } };
    }
    if (res.status < 200 || res.status >= 300) {
        const reason: CarrierFailure = res.status === 401 || res.status === 403 ? 'refused' : 'unreadable';
        return { state: 'failed', reason, detail: { status: res.status } };
    }
    const at = new Date().toISOString();
    if (!feedJsonWithinBounds(res.body, STARCOMMS_JSON_ELEMENTS_MAX, STARCOMMS_JSON_DEPTH_MAX)) {
        return { state: 'failed', reason: 'unreadable', detail: { status: res.status, why: 'too_large' } };
    }
    try {
        return { state: 'answered', body: JSON.parse(res.body) as unknown, at };
    } catch {
        return { state: 'failed', reason: 'unreadable', detail: { status: res.status } };
    }
}

function shardUnavailable(
    organizationId: string, read: CarrierReads['starcomms'], reason: CarrierFailure, detail?: Record<string, unknown>,
): { configured: true; source: 'unavailable'; checkedAt: string; reason: CarrierFailure } {
    noteCarrierState('starcomms', read, organizationId, reason, detail);
    return { configured: true, source: 'unavailable', checkedAt: new Date().toISOString(), reason };
}

/** Thrown when the member match behind the roster cannot be read. A fixed message. */
class RosterMatchUnavailable extends Error {
    constructor() {
        super('MyRSI could not match the Star Comms operators to members. Try again.');
        this.name = 'RosterMatchUnavailable';
    }
}

/** Resolve Star Comms (Discord) ids → in-org MyRSI user ids, org-scoped, in `.in()` chunks read to the
 * end (readKeysetPages). The Discord id is used only as the lookup key and never returned. Throws
 * RosterMatchUnavailable on any read failure: an operator must never read as "not a member" because
 * the lookup failed. */
async function resolveDiscordToUserIds(organizationId: string, discordIds: string[]): Promise<Map<string, number>> {
    if (!organizationId) throw new Error('resolveDiscordToUserIds: organizationId is required');
    const map = new Map<string, number>();
    const ids = [...new Set(discordIds)].filter(id => DISCORD_ID_RE.test(id));
    for (const chunk of chunksOf(ids, IN_LIST_CHUNK)) {
        const rows = await readKeysetPages<{ id: number; discord_id: string | null }>((last) => {
            let q = supabase.from('users').select('id, discord_id', { count: 'exact' })
                .eq('organization_id', organizationId)
                .is('deleted_at', null)
                .in('discord_id', chunk);
            if (last) q = q.gt('id', last.id);
            return q.order('id').limit(chunk.length) as unknown as PromiseLike<KeysetPage<{ id: number; discord_id: string | null }>>;
        }, chunk.length + 1);
        if (!rows) throw new RosterMatchUnavailable();
        for (const row of rows) {
            if (row.discord_id) map.set(row.discord_id, row.id);
        }
    }
    return map;
}

// --- Defensive accessors (tolerant of documented field-name variants) ---------

function asRecord(v: unknown): Record<string, unknown> {
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}
function asArray(v: unknown): unknown[] {
    return Array.isArray(v) ? v : [];
}
function asString(v: unknown): string {
    return typeof v === 'string' ? v : v == null ? '' : String(v);
}
/**
 * A head count the shard stated: a whole number ≥ 0 (or its digits). Anything else, including a
 * missing field, is null — "the shard did not say", never 0.
 */
function asCount(v: unknown): number | null {
    const n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function asBool(v: unknown): boolean {
    return v === true;
}

/** A net's slot number, or null. Only a NUMBER is a slot: the string "3" is a uid, and never slot 3. */
function asSlot(v: unknown): number | null {
    return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}

function mapNet(raw: unknown): StarCommsNet {
    const n = asRecord(raw);
    return {
        uid: asString(n.netUid ?? n.uid ?? n.id ?? n.netId),
        slot: asSlot(n.id) ?? asSlot(n.netId),
        name: asString(n.name ?? n.label ?? n.netName),
        occupancy: asCount(n.occupancy ?? n.count ?? n.participantCount ?? n.users),
    };
}

function mapOperator(raw: unknown, idResolver?: (discordId: string) => number | undefined): StarCommsOperator {
    const o = asRecord(raw);
    // The Star Comms operator id (a Discord id) is read here ONLY as the resolver
    // lookup key — it is NEVER placed on the returned object. We build a fresh
    // object with the allowlisted display fields + the resolved MyRSI user id; the
    // raw payload is never spread, so no Discord id / email / transport leaks.
    const discordId = asString(o.userId ?? o.discordId);
    // The roster names a person's nets by SLOT NUMBER while a net is keyed by its uid, so the two are kept apart: a number
    // is a slot, a string a uid, and the panel matches each to the net's own.
    const refs = asArray(o.nets ?? o.netUids ?? o.assignedNets);
    // A service connection is a bot, never a person: it is said so and never matched to a member.
    const service = asBool(o.service);
    return {
        name: asString(o.displayName ?? o.name ?? o.callsign) || 'Operator',
        nets: refs.filter((n): n is string => typeof n === 'string' && n !== ''),
        slots: refs.map(asSlot).filter((n): n is number => n !== null),
        transmitting: asBool(o.transmitting ?? o.transmit ?? o.isTransmitting ?? o.ptt),
        service,
        userId: discordId && !service ? idResolver?.(discordId) : undefined,
    };
}

// --- Pure projections (exported for unit testing; never trust payload through) -

/** Project a raw shard /status body to the client-safe shape (no ids). */
export function projectStatus(data: unknown): { operationOpen: boolean; nets: StarCommsNet[] } {
    const d = asRecord(data);
    const operation = asRecord(d.operation);
    return {
        operationOpen: asBool(d.operationOpen ?? operation.open ?? d.open),
        nets: asArray(d.nets ?? d.channels).map(mapNet),
    };
}

/** Project a raw shard /roster body to client-safe operators — display name +
 * resolved MyRSI user id ONLY, never the Discord userId. `idResolver` maps a
 * Discord id → in-org MyRSI user id. Tolerates array | {operators} | {roster}. */
export function projectRoster(data: unknown, idResolver?: (discordId: string) => number | undefined): StarCommsOperator[] {
    const list = Array.isArray(data) ? data : asArray(asRecord(data).operators ?? asRecord(data).roster);
    return list.map(raw => mapOperator(raw, idResolver));
}

/** Extract the raw Star Comms (Discord) operator ids from a /roster body — used
 * internally to build the resolver; never returned to a client. */
function extractDiscordIds(data: unknown): string[] {
    const list = Array.isArray(data) ? data : asArray(asRecord(data).operators ?? asRecord(data).roster);
    return list.map(o => asString(asRecord(o).userId ?? asRecord(o).discordId)).filter(Boolean);
}

// --- Public read API ----------------------------------------------------------

/** A /status body we can read: an object carrying a net list. */
function isStatusBody(data: unknown): boolean {
    const d = asRecord(data);
    return data === d && (Array.isArray(d.nets) || Array.isArray(d.channels));
}

/** A /roster body we can read: a list, or an object carrying one. */
function isRosterBody(data: unknown): boolean {
    const d = asRecord(data);
    return Array.isArray(data) || (data === d && (Array.isArray(d.operators) || Array.isArray(d.roster)));
}

/** starcomms:status — nets, occupancy and the operation state, as `StarCommsStatusRead`:
 *  `{ configured: false }` only when Star Comms is not set up; `unavailable` + a reason code when the
 *  settings, the address, the shard or its answer cannot be read (a net without an id is `unreadable`);
 *  `live` + `asOf` otherwise. A net whose count the shard did not state carries `occupancy: null`. */
export async function getStarCommsStatus(organizationId?: string): Promise<StarCommsStatusRead> {
    if (!organizationId) throw new Error('getStarCommsStatus: organizationId is required');
    const read = await readShard(organizationId, 'status');
    if (read.state === 'unconfigured') {
        noteCarrierState('starcomms', 'status', organizationId, 'unconfigured');
        return { configured: false };
    }
    if (read.state === 'failed') return shardUnavailable(organizationId, 'status', read.reason, read.detail);
    if (!isStatusBody(read.body)) return shardUnavailable(organizationId, 'status', 'unreadable');
    const { operationOpen, nets } = projectStatus(read.body);
    // A net with no id the mapper recognises cannot be keyed, moved to or matched to its operators, and
    // the page refuses a live answer carrying one. It is an answer we could not read, said as such here.
    if (nets.some(n => n.uid === '')) return shardUnavailable(organizationId, 'status', 'unreadable', { why: 'net_without_uid' });
    noteCarrierState('starcomms', 'status', organizationId, 'live');
    return { configured: true, source: 'live', asOf: read.at, operationOpen, nets };
}

/** starcomms:roster — the connected operators, as `StarCommsRosterRead` (the same three answers; more
 *  distinct operators than MAX_ROSTER_OPERATORS is `over_limit`). Each operator carries a display name +
 *  (for org members) a resolved MyRSI user id, NEVER a Discord id.
 *  Throws RosterMatchUnavailable (a fixed message) when the member match itself cannot be read. */
export async function getStarCommsRoster(organizationId?: string): Promise<StarCommsRosterRead> {
    if (!organizationId) throw new Error('getStarCommsRoster: organizationId is required');
    const read = await readShard(organizationId, 'roster');
    if (read.state === 'unconfigured') {
        noteCarrierState('starcomms', 'roster', organizationId, 'unconfigured');
        return { configured: false };
    }
    if (read.state === 'failed') return shardUnavailable(organizationId, 'roster', read.reason, read.detail);
    if (!isRosterBody(read.body)) return shardUnavailable(organizationId, 'roster', 'unreadable');
    const discordIds = extractDiscordIds(read.body);
    const distinct = new Set(discordIds).size;
    if (distinct > MAX_ROSTER_OPERATORS) {
        return shardUnavailable(organizationId, 'roster', 'over_limit', { operators: distinct, cap: MAX_ROSTER_OPERATORS });
    }
    let idMap: Map<string, number>;
    try {
        idMap = await resolveDiscordToUserIds(organizationId, discordIds);
    } catch (e) {
        log.error('star comms roster member match failed', { organizationId, err: redactCarrierError(e) });
        throw new RosterMatchUnavailable();
    }
    noteCarrierState('starcomms', 'roster', organizationId, 'live');
    return { configured: true, source: 'live', asOf: read.at, operators: projectRoster(read.body, did => idMap.get(did)) };
}

// --- Control plane (Phase 2 / Model 2) — comms:manage gated, audited, rate-limited
// at the dispatcher. Each writes to the org's own shard with the scok_ key.

type CommandEndpoint = 'operation' | 'acars' | 'assignments';

/**
 * A command that got no answer we can trust: a timeout, a connection dropped or cut short, a 5xx. The shard may have carried
 * it out, so the caller is told exactly that (never "it failed") and the action still files who gave it. A WroteThenFailed, so
 * its `code` reaches the screen.
 */
export class StarCommsUnconfirmed extends WroteThenFailed {
    constructor(message: string) {
        super(message, STARCOMMS_UNCONFIRMED);
        this.name = 'StarCommsUnconfirmed';
    }
}

/** A certificate refused in the handshake. Not ERR_SSL_*: Node raises those while reading the answer too, the command delivered. */
const CERT_REFUSAL_RE = /^(ERR_TLS_CERT_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/;

/** True when no connection ever stood, so the shard cannot have acted. Anything unknown is false: it may have. */
function neverSent(e: unknown): boolean {
    if (!(e instanceof Error)) return false;
    // Every address of the host tried and none connected.
    if (e instanceof AggregateError || e.message.startsWith('SSRF: ')) return true;
    const { code, syscall } = e as NodeJS.ErrnoException;
    return syscall === 'connect' || syscall === 'getaddrinfo' || (typeof code === 'string' && CERT_REFUSAL_RE.test(code));
}

function unconfirmedWords(endpoint: CommandEndpoint): string {
    return endpoint === 'acars'
        // Nothing on the board shows a sent alert, so only a person on the shard can say.
        ? 'Star Comms did not confirm this, so the alert may already be out. Check with someone on the shard before you send it again.'
        : 'Star Comms did not confirm this, so it may have gone through. Refresh to check before you try again.';
}

function refusedWords(endpoint: CommandEndpoint, status: number): string {
    if (status === 401 || status === 403) {
        return `Star Comms refused this. An admin can check in the Admin console, under Connections that the Owner API Key still works and has the write:${endpoint} scope.`;
    }
    if (status === 429) return 'Star Comms is limiting how often this can be done. Wait a moment, then try again.';
    if (status === 404 && endpoint === 'assignments') return 'Star Comms no longer has that net or operator. Refresh, then try again.';
    return 'Star Comms did not accept this, so nothing was changed. Refresh, then try again.';
}

/**
 * One command to the org's shard. It resolves when the shard took it: ANY 2xx, whatever its body, unless that body says
 * `ok: false` outright. Else it throws our own words, never the shard's: StarCommsUnconfirmed when it may have landed, a plain
 * Error when it cannot have. The log carries the status or a shape, never the key and never the body (it may echo the key).
 */
async function commandShard(creds: ShardCreds, organizationId: string, endpoint: CommandEndpoint, body: Record<string, unknown>): Promise<void> {
    let res: { status: number; body: string } | null = null;
    let failure: unknown;
    try {
        res = await safeShardFetch(shardUrl(creds.baseUrl, endpoint), {
            method: 'POST',
            headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            timeoutMs: 8000,
            maxBytes: STARCOMMS_READ_MAX_BYTES,
        });
    } catch (e) {
        failure = e;
    }
    if (!res) {
        // Thrown out here with no `cause`: the dispatcher logs what it catches, and upstream text belongs in no log.
        const addressRefused = carrierFailureOfTransport(failure) === 'address_refused';
        const mayHaveLanded = !addressRefused && !neverSent(failure);
        log.warn('star comms command got no answer', { organizationId, endpoint, mayHaveLanded, err: redactCarrierError(failure) });
        if (mayHaveLanded) throw new StarCommsUnconfirmed(unconfirmedWords(endpoint));
        throw new Error(addressRefused
            ? "MyRSI can't use the saved Star Comms Shard Base URL. An admin can change it in the Admin console, under Connections."
            : 'MyRSI could not reach Star Comms, so nothing was sent. Try again shortly.');
    }
    if (res.status >= 200 && res.status < 300) {
        if (asRecord(parseShardJson(res.body)).ok !== false) return;
        log.warn('star comms command not accepted', { organizationId, endpoint, status: res.status });
        throw new Error(refusedWords(endpoint, res.status));
    }
    log.warn('star comms command failed', { organizationId, endpoint, status: res.status });
    if (res.status >= 500) throw new StarCommsUnconfirmed(unconfirmedWords(endpoint));
    throw new Error(refusedWords(endpoint, res.status));
}

/** Open or close the org's Star Comms operation. */
export async function setStarCommsOperation(organizationId: string | undefined, open: boolean): Promise<void> {
    const creds = await loadShard(organizationId);
    if (!creds) throw new Error('Star Comms is not configured for this organization.');
    await commandShard(creds, organizationId!, 'operation', { open: !!open });
}

/**
 * The type an alert is sent as. The picker always names one; a tab opened before the picker sends none, and is sent as the
 * picker's own start (left out, the shard would make it an emergency). A type we do not know is refused, never guessed.
 */
export function starCommsAlertTypeOf(v: unknown): StarCommsAlertType {
    if (v === undefined) return STARCOMMS_DEFAULT_ALERT_TYPE;
    if (!isStarCommsAlertType(v)) throw new Error('Choose an alert type.');
    return v;
}

/** Broadcast an ACARS alert. `senderName` is FORCED by the caller (server-side) —
 * the client never supplies it. Text is bounded; the shard rate-limits too. */
export async function sendStarCommsAcars(
    organizationId: string | undefined, text: string, senderName: string, alertType: StarCommsAlertType,
): Promise<void> {
    const creds = await loadShard(organizationId);
    if (!creds) throw new Error('Star Comms is not configured for this organization.');
    const msg = String(text ?? '').trim();
    if (!msg) throw new Error('ACARS message is empty.');
    if (msg.length > STARCOMMS_ACARS_MAX_CHARS) throw new Error(`ACARS message is too long (max ${STARCOMMS_ACARS_MAX_CHARS}).`);
    await commandShard(creds, organizationId!, 'acars', { text: msg, senderName: String(senderName || 'Dispatch').slice(0, 80), alertType });
}

/** The Discord id of a member of the CALLER's org, for the shard alone: the browser names a MyRSI id and never sees this one.
 * BOLA: the service role bypasses RLS, so this org-scoped read is the boundary. */
async function operatorDiscordId(organizationId: string, targetUserId: number): Promise<string> {
    if (!organizationId) throw new Error('operatorDiscordId: organizationId is required');
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw new Error('Invalid target operator.');
    const { data: row } = await supabase.from('users').select('id, discord_id')
        .eq('id', targetUserId)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .maybeSingle();
    if (!row || !row.discord_id) {
        throw new SecurityDenial('Target operator is not a member of your organization.', {
            auditEvent: 'authz.starcomms.assign.denied',
            fields: { organizationId, targetUserId, reason: row ? 'no_discord_id' : 'not_in_org' },
        });
    }
    return row.discord_id;
}

function netUidOf(v: unknown): string {
    const uid = typeof v === 'string' ? v.trim() : '';
    if (!uid) throw new Error('Invalid net.');
    return uid;
}

/** Put a member (by MyRSI user id) on a net, or take them off it. */
export async function assignStarCommsOperator(
    organizationId: string | undefined,
    targetUserId: number,
    netUid: string,
    action: 'assign' | 'unassign',
): Promise<void> {
    const creds = await loadShard(organizationId);
    if (!creds) throw new Error('Star Comms is not configured for this organization.');
    const uid = netUidOf(netUid);
    if (action !== 'assign' && action !== 'unassign') throw new Error('Invalid assignment action.');
    const userId = await operatorDiscordId(organizationId!, targetUserId);
    await commandShard(creds, organizationId!, 'assignments', { userId, netUid: uid, action });
}

/**
 * Move a member from one net to another. On the shard nets are a LIST and "assign" only adds to it, so a move is two commands:
 * on to the new net first, then off the old one, so nobody is ever left on neither. The first failing (or unconfirmed) throws
 * and the old net is not touched. The second failing does not undo the first: the answer says what became of the old net, and
 * the screen says they are on both. Two single commands and not the bulk one, whose answer per item is not documented.
 */
export async function moveStarCommsOperator(
    organizationId: string | undefined, targetUserId: number, netUid: string, fromNetUid: string,
): Promise<StarCommsOldNet> {
    const creds = await loadShard(organizationId);
    if (!creds) throw new Error('Star Comms is not configured for this organization.');
    const to = netUidOf(netUid);
    const from = netUidOf(fromNetUid);
    if (to === from) throw new Error('That operator is already on that net.');
    const userId = await operatorDiscordId(organizationId!, targetUserId);
    await commandShard(creds, organizationId!, 'assignments', { userId, netUid: to, action: 'assign' });
    try {
        await commandShard(creds, organizationId!, 'assignments', { userId, netUid: from, action: 'unassign' });
        return 'left';
    } catch (e) {
        return e instanceof StarCommsUnconfirmed ? 'unconfirmed' : 'refused';
    }
}
