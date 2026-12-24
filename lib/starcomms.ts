// Star Comms: the org's external voice network, read and driven through its shard's Owner API.
//
// Optional and OFF by default (Admin -> Optional Features). Voice itself runs in the Star Comms
// desktop client; this gives radio managers the nets, who is on them, and a few controls.
// The API: https://star-comms.org/api-docs.html. Response shapes follow that page and the public
// MIT-licensed client (github.com/30k-inc/starcomm-client).
//
// Rules this module holds:
//   - The Owner key goes out in one place only, the Authorization header of a request to the address
//     it was saved with (lib/db/starcomms.ts). It is never logged, returned or put in an error.
//   - Every request goes through ssrfSafeFetch: resolved and pinned to a public address, no redirects.
//   - A shard's answer is untrusted. It is bounded before it is parsed, and rebuilt field by field.
//     Star Comms user ids ARE Discord ids: they are used here to find the matching member, and never
//     leave the server. The shard's own error text does not leave it either.

import { ssrfSafeFetch } from './ssrf.js';
import { readStarCommsConfig, findUserIdsByDiscordIds, findDiscordIdForUser } from './db/starcomms.js';
import { log as baseLog } from './log.js';
import type { StarCommsAlertType, StarCommsFailure, StarCommsNet, StarCommsOperator, StarCommsStatus } from '../types.js';

const log = baseLog.child({ module: 'lib.starcomms' });

const TIMEOUT_MS = 8_000;
/** A full shard (50 nets, a few hundred operators) is well under this. Anything larger is not parsed. */
export const MAX_SHARD_BODY_CHARS = 1_000_000;
export const MAX_NETS = 200;
export const MAX_OPERATORS = 1_000;
/** The longest ACARS alert the Owner API accepts. */
export const MAX_ACARS_CHARS = 280;
const NET_UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ALERT_TYPES: readonly StarCommsAlertType[] = ['critical', 'emergency', 'non-emergency'];

/** A shard request that failed, as a code. Carries no upstream text. */
class ShardError extends Error {
    /** `detail` is for our log only: an HTTP status, or a Node error code such as ENOTFOUND. */
    constructor(readonly reason: StarCommsFailure, readonly detail?: number | string) {
        super(`Star Comms request failed: ${reason}`);
        this.name = 'ShardError';
    }

    /** The shard, or a proxy in front of it, may have acted before this failed. A 4xx is a definite no. */
    get mayHaveLanded(): boolean {
        return this.reason === 'unreachable' || (typeof this.detail === 'number' && this.detail >= 500);
    }
}

/** Our own SSRF guard's refusals (lib/ssrf.ts), told apart from an ordinary network failure. */
function transportFailure(e: unknown): ShardError {
    const err = e as { message?: unknown; name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const message = typeof err?.message === 'string' ? err.message : '';
    if (/private\/reserved address|responded with a redirect|Invalid peer URL/.test(message)) return new ShardError('address_refused');
    if (/exceeds \d+ bytes|invalid HTTP status/.test(message)) return new ShardError('unreadable');
    const code = err?.cause?.code ?? err?.code;
    return new ShardError('unreachable', typeof code === 'string' ? code : typeof err?.name === 'string' ? err.name : undefined);
}

interface Shard { baseUrl: string; apiKey: string }

/** One Owner API call. Returns the parsed body, or throws ShardError. */
async function callShard(shard: Shard, endpoint: 'status' | 'roster' | 'operation' | 'acars' | 'assignments', body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { Authorization: `Bearer ${shard.apiKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
        res = await ssrfSafeFetch(`${shard.baseUrl}/api/v1/${endpoint}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch (e) {
        throw transportFailure(e);
    }
    if (res.status === 401 || res.status === 403) throw new ShardError('refused', res.status);
    if (!res.ok) throw new ShardError('unreadable', res.status);
    // A command is answered by its status. Its body says nothing we use, so an odd one is not a failure.
    if (body !== undefined) return undefined;

    const text = await res.text();
    if (text.length > MAX_SHARD_BODY_CHARS) throw new ShardError('unreadable', res.status);
    try {
        return JSON.parse(text) as unknown;
    } catch {
        throw new ShardError('unreadable', res.status);
    }
}

// --- Reading -------------------------------------------------------------------------------------

function asRecord(v: unknown): Record<string, unknown> {
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

/**
 * One line of plain text: control characters and line breaks become spaces. Deliberately NOT the HTML
 * stripper (lib/textSanitize.ts). Nothing here is stored or rendered as HTML, and stripping would turn
 * the order "Hold at <5km, shields >50%" into "Hold at 50%". It is also slow on a long run of "<",
 * which a hostile shard could send as a name.
 */
function plainLine(raw: unknown): string {
    return typeof raw === 'string' ? raw.replace(/[\p{Cc}\s]+/gu, ' ').trim() : '';
}
const plainName = (raw: unknown): string => plainLine(raw).slice(0, 80);

/** A net's slot number or its uid as a lookup key. Slots are marked, so slot 3 is never the net whose uid is "3". */
function netRef(v: unknown): string | null {
    if (typeof v === 'number' && Number.isSafeInteger(v)) return `#${v}`;
    return typeof v === 'string' && v ? v : null;
}

interface ParsedStatus {
    operationOpen: boolean | null;
    acarsEnabled: boolean;
    nets: StarCommsNet[];
    /** Slot number or uid, to the net's uid. */
    uidByRef: Map<string, string>;
}

/** The /status body, or a throw when it is not the documented shape. Exported for tests. */
export function parseStatus(data: unknown): ParsedStatus {
    const d = asRecord(data);
    if (!Array.isArray(d.nets) || d.nets.length > MAX_NETS) throw new ShardError('unreadable');
    const uidByRef = new Map<string, string>();
    const nets = d.nets.map((raw): StarCommsNet => {
        const n = asRecord(raw);
        const uid = typeof n.netUid === 'string' && n.netUid ? n.netUid : n.uid;
        // A net without a usable uid cannot be shown, matched to its operators or assigned to. Saying the
        // answer was unreadable is honest; quietly dropping the net is not.
        if (typeof uid !== 'string' || !NET_UID_RE.test(uid)) throw new ShardError('unreadable');
        uidByRef.set(uid, uid);
        const slot = netRef(n.id);
        if (slot) uidByRef.set(slot, uid);
        const occupancy = typeof n.occupancy === 'number' && Number.isSafeInteger(n.occupancy) && n.occupancy >= 0 ? n.occupancy : null;
        return { uid, name: plainName(n.name) || uid, occupancy };
    });
    return {
        operationOpen: typeof d.operationOpen === 'boolean' ? d.operationOpen : null,
        acarsEnabled: asRecord(d.features).acarsEnabled !== false,
        nets,
        uidByRef,
    };
}

interface ParsedOperator { discordId: string; operator: StarCommsOperator }

/**
 * The /roster body. An operator lists nets by SLOT NUMBER while a net is keyed by its uid, so each is
 * matched through `uidByRef`; one the status answer does not list is recorded as `onUnlistedNet`. Someone
 * connected twice is one operator. The Discord id stays beside the operator, never on it. Exported for tests.
 */
export function parseRoster(data: unknown, uidByRef: ReadonlyMap<string, string>): ParsedOperator[] {
    const list = asRecord(data).operators;
    if (!Array.isArray(list) || list.length > MAX_OPERATORS) throw new ShardError('unreadable');
    const people = new Map<string, StarCommsOperator>();
    const out: ParsedOperator[] = [];
    for (const raw of list) {
        const o = asRecord(raw);
        const discordId = typeof o.userId === 'string' ? o.userId : '';
        const service = o.service === true;
        let operator = service ? undefined : people.get(discordId);
        if (!operator) {
            operator = { name: plainName(o.displayName) || 'Operator', netUids: [], onUnlistedNet: false, transmitting: false, service };
            out.push({ discordId, operator });
            if (discordId && !service) people.set(discordId, operator);
        }
        for (const n of Array.isArray(o.nets) ? o.nets : []) {
            const ref = netRef(n);
            if (ref === null) continue;
            const uid = uidByRef.get(ref);
            if (!uid) operator.onUnlistedNet = true;
            else if (!operator.netUids.includes(uid)) operator.netUids.push(uid);
        }
        if (o.transmitting === true) operator.transmitting = true;
    }
    return out;
}

/** One log line per change of state, not one per poll. */
let lastState = 'live';
function noteState(state: string, detail?: number | string): void {
    if (state === lastState) return;
    if (state === 'live') log.info('star comms readable again', { was: lastState });
    else log.warn('star comms not fully readable', { state, detail });
    lastState = state;
}

function failed(part: 'status' | 'roster', e: unknown): StarCommsFailure {
    const err = e instanceof ShardError ? e : new ShardError('unreadable', 'unexpected');
    noteState(`${part}:${err.reason}`, err.detail);
    return err.reason;
}

async function readShard(shard: Shard): Promise<StarCommsStatus> {
    const [statusRead, rosterRead] = await Promise.allSettled([callShard(shard, 'status'), callShard(shard, 'roster')]);

    let status: ParsedStatus;
    try {
        if (statusRead.status === 'rejected') throw statusRead.reason;
        status = parseStatus(statusRead.value);
    } catch (e) {
        return { state: 'unavailable', reason: failed('status', e) };
    }
    const live = {
        state: 'live' as const,
        asOf: new Date().toISOString(),
        operationOpen: status.operationOpen,
        acarsEnabled: status.acarsEnabled,
        nets: status.nets,
    };

    // A key with read:status but not read:roster is a sensible least-privilege key, so a roster that
    // cannot be read costs the names and not the board.
    let roster: ParsedOperator[];
    try {
        if (rosterRead.status === 'rejected') throw rosterRead.reason;
        roster = parseRoster(rosterRead.value, status.uidByRef);
    } catch (e) {
        return { ...live, operators: null, rosterReason: failed('roster', e), membersMatched: false };
    }
    noteState('live');

    let userIds = new Map<string, number>();
    let membersMatched = true;
    try {
        userIds = await findUserIdsByDiscordIds(roster.filter(r => !r.operator.service).map(r => r.discordId));
    } catch (e) {
        log.error('star comms member match failed', { err: e });
        membersMatched = false;
    }
    const operators = roster.map(({ discordId, operator }): StarCommsOperator => {
        const userId = operator.service ? undefined : userIds.get(discordId);
        return userId === undefined ? operator : { ...operator, userId };
    });
    return { ...live, operators, membersMatched };
}

/** Several boards poll at once: they share one read of the shard. Keyed on the settings it was made with. */
let inFlight: { shard: Shard; read: Promise<StarCommsStatus> } | null = null;

/** Nets, occupancy and operators. Never throws for a shard that cannot be read: it says why instead. */
export async function getStarCommsStatus(): Promise<StarCommsStatus> {
    const config = await readStarCommsConfig();
    if (config.state === 'unconfigured') return { state: 'unconfigured' };
    if (config.state === 'unreadable') {
        noteState('settings_unreadable', config.problem);
        return { state: 'unavailable', reason: 'settings_unreadable' };
    }

    const { baseUrl, apiKey } = config;
    if (inFlight?.shard.baseUrl !== baseUrl || inFlight.shard.apiKey !== apiKey) {
        const mine = { shard: { baseUrl, apiKey }, read: readShard({ baseUrl, apiKey }) };
        inFlight = mine;
        void mine.read.finally(() => { if (inFlight === mine) inFlight = null; });
    }
    return inFlight.read;
}

// --- Controls (radio:manage, checked by the dispatcher) ------------------------------------------

const SETTINGS_UNREADABLE = 'The Star Comms settings can\'t be read. An Admin can check them in Admin → Optional Features.';

/** What to tell the person whose command failed. Our own words: the shard's are never relayed. */
function failureCopy(e: ShardError, scope: string): string {
    if (e.mayHaveLanded) {
        // The board shows nets and the operation, so a refresh settles those. It cannot show a sent alert.
        return scope === 'write:acars'
            ? 'Star Comms didn\'t confirm this, so the alert may or may not have been shown. Ask someone on the shard before sending it again.'
            : 'Star Comms didn\'t confirm this, so it may not have gone through. Refresh to check before trying again.';
    }
    if (e.detail === 429) return 'Star Comms is limiting how often this can be done. Wait a moment, then try again.';
    if (e.detail === 404) return 'Star Comms no longer has that net or operator. Refresh and try again.';
    switch (e.reason) {
        case 'refused': return `Star Comms refused this. Check that the Owner key hasn't expired, has the ${scope} permission, and that the shard subscription is active.`;
        case 'address_refused': return 'The Star Comms shard address isn\'t a public one, or it redirects. An Admin can correct it in Admin → Optional Features.';
        default: return 'Star Comms couldn\'t do that. Refresh, then try again.';
    }
}

/** One command to the shard. `scope` is the key permission it needs, named when the shard refuses. */
async function command(endpoint: 'operation' | 'acars' | 'assignments', scope: string, body: Record<string, unknown>): Promise<void> {
    const config = await readStarCommsConfig();
    if (config.state === 'unconfigured') throw new Error('Star Comms has no shard key yet. An Admin can add one in Admin → Optional Features.');
    if (config.state === 'unreadable') throw new Error(SETTINGS_UNREADABLE);
    try {
        await callShard({ baseUrl: config.baseUrl, apiKey: config.apiKey }, endpoint, body);
    } catch (e) {
        const err = e instanceof ShardError ? e : new ShardError('unreadable', 'unexpected');
        log.warn('star comms command failed', { endpoint, reason: err.reason, detail: err.detail });
        throw new Error(failureCopy(err, scope), { cause: e });
    } finally {
        // A read already under way began before this command, so the next poll must not be handed it.
        inFlight = null;
    }
}

/** Did a failed command possibly take effect anyway? Callers must still record those. */
export function mayHaveLanded(e: unknown): boolean {
    return e instanceof Error && e.cause instanceof ShardError && e.cause.mayHaveLanded;
}

/** Open or close the operation: whether operators may connect. */
export async function setStarCommsOperation(open: unknown): Promise<void> {
    if (typeof open !== 'boolean') throw new Error('Choose whether to open or close the operation.');
    await command('operation', 'write:operation', { open });
}

/** Send an ACARS alert to every operator's overlay. `senderName` comes from the session, never the client. */
export async function sendStarCommsAlert(text: unknown, alertType: unknown, senderName: string): Promise<void> {
    const message = plainLine(text);
    if (!message) throw new Error('Write a message first.');
    if (message.length > MAX_ACARS_CHARS) throw new Error(`Keep the message to ${MAX_ACARS_CHARS} characters.`);
    // The shard treats an alert with no type as an emergency, so the type is never left out.
    if (!ALERT_TYPES.includes(alertType as StarCommsAlertType)) throw new Error('Choose an alert type.');
    await command('acars', 'write:acars', { text: message, senderName: plainName(senderName) || 'Dispatch', alertType });
}

/** Put a member on a net, or take them off it. The browser names a member id; the Discord id is looked up here. */
export async function assignStarCommsOperator(targetUserId: unknown, netUid: unknown, mode: unknown): Promise<void> {
    if (mode !== 'assign' && mode !== 'unassign') throw new Error('Choose whether to add or remove the operator.');
    if (typeof targetUserId !== 'number' || !Number.isSafeInteger(targetUserId) || targetUserId <= 0) throw new Error('Choose an operator.');
    if (typeof netUid !== 'string' || !NET_UID_RE.test(netUid)) throw new Error('Choose a net.');
    const discordId = await findDiscordIdForUser(targetUserId);
    if (!discordId) throw new Error('That operator is not a member here, so they can\'t be managed from here.');
    await command('assignments', 'write:assignments', { userId: discordId, netUid, action: mode });
}

/** Test seam: module state. */
export function __resetStarCommsForTest(): void {
    inFlight = null;
    lastState = 'live';
}
