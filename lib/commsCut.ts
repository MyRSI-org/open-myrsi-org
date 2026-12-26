// =============================================================================
// Cut a member off a voice net at once.
// =============================================================================
// Removing someone removes their ears. A change that takes a net away reaches here through lib/db/commsCutSignal.ts; a
// renewal the floor refuses and the minute pass reach here too. Three questions, one answer each:
//
//   cutOffNets(org, userId, reason)     this member: every lease row they hold, judged; the lost ones go.
//   checkRoom(org, room, reason)        this room: everyone on it, by lease and by LiveKit's own list.
//   checkOrgNets(org, reason, {judge})  this org: `all` after a change that could touch anyone; `unleased` each minute.
//   endEveryVoice(endedAt)              the platform: every join on every LiveKit, and every lease holder (force sign-out, Close).
//
// "Lost" is lib/radio.ts judgeRoom, the minter's own floor with every read strict: a member keeps every net they still hold,
// a read that failed cuts nobody, and an org whose Client role cannot be placed cuts nobody at all.
//
// WHO MAY BE JUDGED. A LiveKit project can be shared between orgs, channel ids repeat across them (every org is seeded a
// `dispatch` channel), and MyRSI does not mint everything a project holds. So: an identity is read back through
// userIdOfOpNetIdentity on an operation's room (a guest is judged in THEIR org), or it is a numeric id in users.id's range with
// a row in THIS org. An identity it cannot name is left alone and counted: never remove what MyRSI did not mint. A room whose row is not
// this org's is skipped, unless a deletion named it (checkRoom), and no standing net ever gets a DeleteRoom.
//
// LIVEKIT DOWN never fails anything, and is no failure of ours. The lease row goes first, so rosters and all-stations are right at once; a normal dock gets `lost` at its next renewal and
// leaves by itself; a failed removal writes one audit line (`comms.cut.unreached`), and the minute pass retries from LiveKit's own list, so there is no queue to lose in a redeploy. LiveKit
// has no revocation and hands every joiner a fresh token as it enters, so a client built to keep re-entering is removed a minute at a time (each a `comms.cut.removed` line), not locked out;
// only a new API key on that LiveKit stops it.
//
// Every function here never throws, and no notice goes out: the dock's one line is the whole telling.
// =============================================================================
import { securityAudit } from './audit.js';
import {
    carrierConfigOfRow, readCarrierConfig, noteCarrierState, redactCarrierError, CARRIER_SETTINGS_KEY, type ListedCarrierRow,
    type CarrierConfigRead, type LiveKitCredentials,
} from './carrierConfig.js';
import { parseRoomRef, roomForOperation, type RoomRef } from './commsNets.js';
import { VOICE_LEASE_TTL_MS } from './commsVoice.js';
import { OperationStatus, type CarrierFailure } from '../types.js';
import { supabase } from './db/common.js';
import type { CommsCutReason } from './db/commsCutSignal.js';
import { readLinkedInDiscordVoice } from './db/commsDiscord.js';
import * as voiceDb from './db/commsVoice.js';
import { logComms } from './db/commsLog.js';
import { lastKnownForceLogout } from './db/platform.js';
import { chunksOf } from './db/exactReads.js';
import { firstPageWhole } from './db/keysetRead.js';
import { OP_NET_IDENTITY_PREFIX, readOrgsOf, userIdOfOpNetIdentity } from './db/opGuests.js';
import { setVoiceChannel } from './db/users.js';
import * as livekitRooms from './livekitRooms.js';
import { beginLiveKitListing, holdLiveKitListing } from './livekitDoor.js';
import { appRoomOf } from './livekitRoomName.js';
import { log as baseLog } from './log.js';
import { carrierIsHere, THE_ORG_ID } from './installation.js';
import { memberIdOfIdentity } from './memberIdentity.js';
import {
    judgeMemo, judgeRoom, liveKitIdentitiesOf, readLiveKitRooms, roomsOfOrg, MAX_PARTICIPANT_READS, RADIO_STATUS_TIMEOUT_MS,
    type JudgeMemo, type RawActiveRoom,
} from './radio.js';
import { assertPublicLiveKitUrl } from './ssrfGuard.js';
import type { SweepOutcome } from './sweeps.js';

const log = baseLog.child({ module: 'lib.commsCut' });

/** Occupants judged, and members cut, at once by one check. */
const CHECK_CONCURRENCY = 4;
/** The minute pass: orgs read to a page, orgs worked on at once, and when it stops starting work (the job holds 50 s). */
export const NET_CHECK_PAGE = 500;
export const NET_CHECK_CONCURRENCY = 4;
export const NET_CHECK_BUDGET_MS = 30_000;
/**
 * The platform-wide end (endEveryVoice): each org's time, and the most orgs either half walks. Orgs at once: NET_CHECK_CONCURRENCY. An
 * org starts no removal past its time in either half, so one that runs late goes on only with what it had already started (the
 * removals it asked, its row phase and room reads under way), each bounded by LiveKit's own 4 s, while the next org takes its slot.
 */
export const PLATFORM_END_ORG_BUDGET_MS = 20_000;
export const PLATFORM_END_ORGS_MAX = 5_000;

// The member id a numeric identity names, in an import-free module the operation nets' and EAM's readers share.
export { memberIdOfIdentity };

/** What one cut did, by room. `unreached`: the row went, and LiveKit could not be told (the minute pass retries). */
export interface CutResult {
    cut: string[];
    unreached: string[];
    unreadable: string[];
}

/** What one check did, in counts. `unnamed`: identities it could not name, left alone. */
export interface CheckResult {
    removed: number;
    unreached: number;
    unreadable: number;
    unnamed: number;
    /** Occupants of rooms LiveKit's list did not reach this pass, by room. */
    deferred: number;
    /** A part of OUR check could not run: a database read, settings we could not read, MyRSI's own bound on a read. */
    failed: boolean;
    /** The org's LiveKit would not answer this check's read or removal: theirs, not ours, and the next pass asks again. */
    carrierDown: boolean;
    /** The minute pass's budget ran out before this check judged every room it read: the next pass starts at this org (runNetChecks). */
    starved: boolean;
}
const emptyCheck = (): CheckResult => ({ removed: 0, unreached: 0, unreadable: 0, unnamed: 0, deferred: 0, failed: false, carrierDown: false, starved: false });

/**
 * Whether a LiveKit read that failed is the customer's carrier rather than us: off, refusing a stale key, answering badly, or
 * at an address we will not dial. Keyed by the type, so a code added to CarrierFailure and left out here fails tsc.
 * `settings_unreadable` is our own read or our own key, `over_limit` our own bound (lib/carrierConfig.ts).
 */
const THEIR_LIVEKIT: Readonly<Record<CarrierFailure, boolean>> = {
    unreachable: true, refused: true, unreadable: true, address_refused: true,
    settings_unreadable: false, over_limit: false,
};

const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** Each of `items` through `run`, `limit` at a time. */
async function inTurn<T>(items: readonly T[], limit: number, run: (item: T) => Promise<unknown>): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) await run(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

type Carrier =
    | { state: 'none' }
    | { state: 'unreadable' }
    | { state: 'live'; url: string; apiKey: string; apiSecret: string; hostOrgId: string };

/**
 * One pass's reads: the floor's, and each org's LiveKit and each operation's host, once. Dropped with the pass. `listed`: the
 * checked org's settings row as the minute pass's listing read it (runNetChecks), used in place of that org's own read.
 */
interface Walk {
    judge: JudgeMemo;
    carriers: Map<string, Promise<Carrier>>;
    hosts: Map<string, Promise<string | null>>;
    listed?: ListedCarrierRow;
}
const newWalk = (listed?: ListedCarrierRow): Walk => ({ judge: judgeMemo(), carriers: new Map(), hosts: new Map(), listed });

/** One org's LiveKit settings as the cut uses them; a config whose URL is not a public LiveKit host is unreadable (said once). */
function carrierFrom(organizationId: string, config: () => CarrierConfigRead<LiveKitCredentials> | Promise<CarrierConfigRead<LiveKitCredentials>>): Promise<Carrier> {
    return (async (): Promise<Carrier> => {
        const read = await config();
        if (read.state === 'unconfigured') return { state: 'none' };
        if (read.state !== 'configured') return { state: 'unreadable' };
        return { state: 'live', url: assertPublicLiveKitUrl(read.url), apiKey: read.apiKey, apiSecret: read.apiSecret, hostOrgId: organizationId };
    })().catch((e: unknown): Carrier => {
        log.warn('comms cut: the LiveKit settings could not be used', { organizationId, kind: kindOf(e) });
        return { state: 'unreadable' };
    });
}

function carrierOf(walk: Walk, organizationId: string): Promise<Carrier> {
    let read = walk.carriers.get(organizationId);
    if (!read) {
        const listed = walk.listed !== undefined && walk.listed.organizationId === organizationId ? walk.listed : undefined;
        // The minute pass's listed row is judged by readCarrierConfig's own lines (carrierConfigOfRow), decrypted here.
        read = carrierFrom(organizationId, () => (listed !== undefined
            ? carrierConfigOfRow('livekit', listed.row)
            : readCarrierConfig(organizationId, 'livekit')));
        walk.carriers.set(organizationId, read);
    }
    return read;
}

/** Which org's LiveKit a room lives on: the host's for an operation's net, read without the gate. Null when it cannot be read. */
function hostOfRoom(walk: Walk, organizationId: string, ref: RoomRef): Promise<string | null> {
    if (ref.kind !== 'operation') return Promise.resolve(organizationId);
    const operationId = String(ref.id);
    let read = walk.hosts.get(operationId);
    if (!read) {
        read = (async () => {
            const { data, error } = await supabase.from('operations').select('organization_id').eq('id', operationId).maybeSingle();
            if (error) return null;
            // The operation is gone: its room closed with it, on this org's LiveKit if it was this org's.
            return (data as { organization_id?: string } | null)?.organization_id ?? organizationId;
        })().catch(() => null);
        walk.hosts.set(operationId, read);
    }
    return read;
}

/**
 * The one point every LiveKit cut passes (the rows went; LiveKit told or not): a `cut_off` line per room. Lane C's Discord arm runs
 * from cutOffNets itself (`discordArm`), because a member in a Discord net holds no lease row and so never reaches this point;
 * cutOffNets writes its lines. Never throws (logComms never does).
 */
async function afterCut(organizationId: string, userId: number, rooms: readonly string[], reason: CommsCutReason): Promise<void> {
    log.info('comms cut: a member was taken off their nets', { organizationId, userId, rooms: rooms.length, reason });
    await logComms(organizationId, rooms.map((room) => ({ kind: 'cut_off' as const, room, subjectId: userId })));
}

// The member is the actor on both lines: security_events keeps one row per event, actor and IP a minute
// (persistSecurityEvent), and with no actor every org's cuts would share that one row.
function auditRemoved(organizationId: string, userId: number, room: string, reason: CommsCutReason): void {
    securityAudit({ event: 'comms.cut.removed', outcome: 'removed', organizationId, actorUserId: userId, targetUserId: userId, room, reason });
}

function auditUnreached(organizationId: string, userId: number, room: string, reason: CommsCutReason): void {
    securityAudit({ event: 'comms.cut.unreached', outcome: 'unreached', organizationId, actorUserId: userId, targetUserId: userId, room, reason });
}

/** The talk net went: the rollback's write-through goes with it. Best-effort, and a removed member has no row to write. */
async function clearWriteThrough(organizationId: string, userId: number): Promise<void> {
    try {
        await setVoiceChannel(organizationId, userId, null);
    } catch (e) {
        log.warn('comms cut: the voice channel write-through was not cleared', { organizationId, userId, kind: kindOf(e) });
    }
}

/** The member's rows on these rooms go, the write-through with a talk net. A failure leaves rows that lapse by themselves. */
async function dropLeases(organizationId: string, userId: number, rooms: readonly string[]): Promise<void> {
    try {
        const gone = await voiceDb.endLeasesOn(organizationId, userId, rooms);
        if (gone.some((row) => row.listen === 'talk')) await clearWriteThrough(organizationId, userId);
    } catch (e) {
        log.warn('comms cut: the lease rows could not be ended', { organizationId, userId, kind: kindOf(e) });
    }
}

/** One join on one LiveKit, as the platform sign-out spares it: the org whose LiveKit, the room, the identity. */
const joinKey = (host: string, room: string, identity: string): string => `${host}|${room}|${identity}`;

/**
 * Take this member out of this room on the room's own LiveKit, by the identity they were minted under. `removed`: LiveKit took them
 * out. An identity whose join is in `spared` (joinKey: LiveKit timed it after the platform sign-out's watermark) is never asked for.
 */
async function removeMember(
    walk: Walk, organizationId: string, userId: number, room: string, reason: CommsCutReason, spared?: ReadonlySet<string>,
): Promise<'removed' | 'gone' | 'unreached'> {
    const ref = parseRoomRef(room);
    if (ref === null) return 'gone';
    try {
        const host = await hostOfRoom(walk, organizationId, ref);
        const carrier = host === null ? ({ state: 'unreadable' } as const) : await carrierOf(walk, host);
        // No LiveKit set up: nobody is connected to one.
        if (carrier.state === 'none') return 'gone';
        if (carrier.state === 'unreadable' || host === null) {
            auditUnreached(organizationId, userId, room, reason);
            return 'unreached';
        }
        const { identity, other } = await liveKitIdentitiesOf(organizationId, userId, ref, host);
        const remove = async (who: string): Promise<'removed' | 'absent'> => (spared?.has(joinKey(host, room, who))
            ? 'absent'
            : livekitRooms.removeParticipant(carrier.url, carrier.apiKey, carrier.apiSecret, room, who, { hostOrgId: carrier.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS }));
        let outcome = await remove(identity);
        if (outcome === 'absent' && other !== null) outcome = await remove(other);
        if (outcome !== 'removed') return 'gone';
        auditRemoved(organizationId, userId, room, reason);
        return 'removed';
    } catch (e) {
        log.warn('comms cut: LiveKit did not take the member out', { organizationId, userId, err: redactCarrierError(e) });
        auditUnreached(organizationId, userId, room, reason);
        return 'unreached';
    }
}

/** The lost rooms of one member: their rows go first, then LiveKit is told. Returns what landed and what did not. */
async function cutRooms(walk: Walk, organizationId: string, userId: number, rooms: readonly string[], reason: CommsCutReason): Promise<Pick<CutResult, 'cut' | 'unreached'>> {
    const out: Pick<CutResult, 'cut' | 'unreached'> = { cut: [], unreached: [] };
    if (rooms.length === 0) return out;
    await dropLeases(organizationId, userId, rooms);
    for (const room of rooms) {
        const landed = await removeMember(walk, organizationId, userId, room, reason);
        (landed === 'unreached' ? out.unreached : out.cut).push(room);
    }
    await afterCut(organizationId, userId, rooms, reason);
    return out;
}

/**
 * Cut this member off every net they no longer hold, and only those: their lease rows, lapsed ones too, each judged. Never
 * throws. A member with no lease row is not looked for in LiveKit here (the minute pass is).
 */
export async function cutOffNets(organizationId: string, userId: number, reason: CommsCutReason): Promise<CutResult> {
    const out: CutResult = { cut: [], unreached: [], unreadable: [] };
    try {
        if (!organizationId || !Number.isSafeInteger(userId) || userId <= 0) return out;
        const rows = await voiceDb.readLeaseRowsOf(organizationId, userId);
        const walk = newWalk();
        const lost: string[] = [];
        for (const { room } of rows) {
            const verdict = await judgeRoom(organizationId, userId, room, walk.judge);
            if (verdict === 'lost') lost.push(room);
            else if (verdict === 'unreadable') out.unreadable.push(room);
        }
        const landed = await cutRooms(walk, organizationId, userId, lost, reason);
        out.cut.push(...landed.cut);
        out.unreached.push(...landed.unreached);
        const discord = await discordArm(organizationId, userId, reason);
        out.cut.push(...discord.cut);
        out.unreached.push(...discord.unreached);
        // Reading 10's line: a member Discord disconnected from a net they lost.
        if (discord.cut.length > 0) await logComms(organizationId, discord.cut.map((room) => ({ kind: 'cut_off' as const, room, subjectId: userId })));
    } catch (e) {
        log.warn('comms cut: a member could not be cut', { organizationId: organizationId || null, userId, kind: kindOf(e) });
    }
    return out;
}

/**
 * A member the worker sees in a standing Discord net they no longer hear is disconnected there. Loaded on use (it reaches
 * lib/discord.ts). Never throws.
 */
async function discordArm(organizationId: string, userId: number, reason: CommsCutReason): Promise<{ cut: string[]; unreached: string[] }> {
    try {
        return await (await import('./commsBot/moves.js')).cutOffDiscord(organizationId, userId, reason);
    } catch (e) {
        log.warn('comms cut: the Discord arm did not run', { organizationId, userId, kind: kindOf(e) });
        return { cut: [], unreached: [] };
    }
}

/** cutOffNets for everyone one change named, four at a time (lib/db/commsCutSignal.ts signalCutOff). Never throws. */
export async function cutOffMembers(organizationId: string, userIds: readonly number[], reason: CommsCutReason): Promise<void> {
    await inTurn(userIds, CHECK_CONCURRENCY, (userId) => cutOffNets(organizationId, userId, reason));
}

/**
 * The member's sessions ended (their sign-out, which ends every session, or a manager's revoke), so their ears go too, whatever
 * their right to the nets. Nothing is judged: every lease row ends, lapsed included, then they are taken out of every room those
 * rows name (the room's own LiveKit, by the identity they were minted under), of every room of this org LiveKit lists them in, and
 * of every Active joint operation's net this org is an accepted ally on, listed on the HOST's LiveKit (a join no row names: a
 * client that kept its token, or never leased). Read after the rows' removals, so a room is told once, and shared by the org's
 * sign-outs (listedForSessions). A room the read did not reach this time, or a removal LiveKit refused, is retried by the minute
 * pass from the member's session end. Never throws.
 */
export async function endSessionVoice(organizationId: string, userId: number, reason: CommsCutReason): Promise<CutResult> {
    return (await endSessions(organizationId, [userId], reason))[0] ?? { cut: [], unreached: [], unreadable: [] };
}

/**
 * The platform sign-out's watermark (endEveryVoice): when the sessions ended; the joins it has left on because LiveKit timed them
 * after it (joinKey), which this cut honours and adds to; and the members it has left on, for its count. `deadline`: this org's time
 * in the walk: no removal is started past it, and `late` says one was left unstarted.
 */
interface SessionWatermark {
    endedAtMs: number;
    sparedJoins: Set<string>;
    sparedMembers: Set<number>;
    deadline?: number;
    late?: boolean;
}

/**
 * endSessionVoice for everyone one change named, four at a time, one LiveKit read for them all (signalSessionEnded). With the platform
 * sign-out's `watermark` (review MEDIUM 1), a member holding a row written or renewed after it (only a session signed in since can
 * write one) keeps their rows and loses only a join LiveKit times at or before it; the others are taken out where LiveKit lists them
 * joined at or before it, or gives no time, and by their rows' rooms where this org's own list did not reach (endSessions). Never
 * throws.
 */
export async function endSessionsVoice(organizationId: string, userIds: readonly number[], watermark?: SessionWatermark): Promise<void> {
    await endSessions(organizationId, userIds, 'session_ended', watermark);
}

/**
 * The session-ended cut for these members of one org: each one's rows, then the shared reads of LiveKit for them all, in two parts
 * (listedForSessions): this org's own rooms, and the joint operations' nets. Each part's findings are removed as soon as that part
 * answers, so a host's LiveKit that answers slowly never holds back the removal from this org's own rooms. Without a watermark every
 * row's room is told blind first, then the lists. With one, a member holding a row that expires later than endedAtMs +
 * VOICE_LEASE_TTL_MS signed in again: their rows are kept and nothing is told blind for them (their rows are the new session's), and
 * of the joins a list shows, only one LiveKit times at or before endedAtMs is taken out, an untimed one kept (review MEDIUM 1). The
 * others' rows end, and they are taken out where a list shows them, a join LiveKit times after endedAtMs left on (a member who signed
 * in again whose dock has not leased yet), as is a join the carriers' half left on (`sparedJoins`). A row's room is told blind only
 * where this org's own list did not reach it: the join time is unknown there, so the platform sign-out's rule applies (out), a spared
 * join excepted. No removal is started past the watermark's `deadline`. A room nothing reached is left to the minute pass
 * (endedSessionJoins). Never throws.
 */
async function endSessions(organizationId: string, userIds: readonly number[], reason: CommsCutReason, watermark?: SessionWatermark): Promise<CutResult[]> {
    const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
    const results = ids.map((): CutResult => ({ cut: [], unreached: [], unreadable: [] }));
    if (!organizationId || ids.length === 0) return results;
    // The comms log's line goes only where LiveKit took them out or could not be told: a sign-out from a page that already left is
    // no cut.
    const told = ids.map(() => new Set<string>());
    // Under a watermark: a member who holds a row written since it (signed in again), each member's rows' rooms (told blind only where
    // this org's list did not reach), and the rooms a list showed them in (taken out there, or left on).
    const fresh = ids.map(() => false);
    const rowsOf = ids.map((): string[] => []);
    const shown = ids.map(() => new Set<string>());
    // The org's time is up: no removal is started, and the walk hears it was left.
    const pastDeadline = (): boolean => {
        if (watermark?.deadline === undefined || Date.now() <= watermark.deadline) return false;
        watermark.late = true;
        return true;
    };
    const walk = newWalk();
    const everyone = ids.map((_, at) => at);
    try {
        await inTurn(everyone, CHECK_CONCURRENCY, async (at) => {
            const userId = ids[at];
            const out = results[at];
            try {
                let held: Array<{ room: string; expires_at: string }> = [];
                try {
                    held = await voiceDb.readLeaseRowsOf(organizationId, userId);
                } catch (e) {
                    log.warn('comms cut: a member\'s lease rows could not be read', { organizationId, userId, kind: kindOf(e) });
                }
                if (watermark && held.some((row) => Date.parse(row.expires_at) > watermark.endedAtMs + VOICE_LEASE_TTL_MS)) {
                    // Signed in again: the rows are the new session's. Their old session's joins are looked for in the lists below.
                    fresh[at] = true;
                    watermark.sparedMembers.add(userId);
                    return;
                }
                const rows = held.map((row) => row.room);
                if (rows.length > 0) await dropLeases(organizationId, userId, rows);
                if (watermark) {
                    rowsOf[at] = rows;
                    return;
                }
                for (const room of rows) {
                    const landed = await removeMember(walk, organizationId, userId, room, reason);
                    (landed === 'unreached' ? out.unreached : out.cut).push(room);
                    if (landed !== 'gone') told[at].add(room);
                }
            } catch (e) {
                log.warn('comms cut: a member\'s seats could not be ended', { organizationId, userId, kind: kindOf(e) });
            }
        });
        // Both parts start here, after every member's rows went, and neither waits for the other.
        const { own, joint } = listedForSessions(organizationId, ids);
        const removeListed = (listed: ReadonlyMap<number, Listed[]>): Promise<void> => inTurn(everyone, CHECK_CONCURRENCY, async (at) => {
            const userId = ids[at];
            const out = results[at];
            try {
                for (const { room, identity, host, joinedAtMs } of listed.get(userId) ?? []) {
                    if (watermark) {
                        shown[at].add(room);
                        const join = joinKey(host, room, identity);
                        // After the watermark, or left on by the carriers' half: signed in again. No time given: out, unless the
                        // member holds a row written since, when it may be the new session's join (review MEDIUM 1).
                        const later = joinedAtMs !== null ? joinedAtMs > watermark.endedAtMs : fresh[at];
                        if (watermark.sparedJoins.has(join) || later) {
                            watermark.sparedJoins.add(join);
                            watermark.sparedMembers.add(userId);
                            continue;
                        }
                        if (pastDeadline()) return;
                    }
                    const carrier = await carrierOf(walk, host);
                    if (carrier.state !== 'live') continue;
                    try {
                        const outcome = await livekitRooms.removeParticipant(
                            carrier.url, carrier.apiKey, carrier.apiSecret, room, identity, { hostOrgId: carrier.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS },
                        );
                        if (outcome === 'removed') {
                            auditRemoved(organizationId, userId, room, reason);
                            told[at].add(room);
                        }
                        if (!out.cut.includes(room)) out.cut.push(room);
                    } catch (e) {
                        log.warn('comms cut: LiveKit did not take the member out', { organizationId, userId, err: redactCarrierError(e) });
                        auditUnreached(organizationId, userId, room, reason);
                        told[at].add(room);
                        if (!out.unreached.includes(room)) out.unreached.push(room);
                    }
                }
            } catch (e) {
                log.warn('comms cut: a member\'s voice could not be ended', { organizationId, userId, kind: kindOf(e) });
            }
        });
        // Under a watermark, a row's room of this org that its own list did not reach (no list shows them there) is told blind, as
        // without one; a join either half left on is never asked for (removeMember's `spared`). Another org's operation net is the
        // joint part's and its host's walk's. A member who signed in again has no old rows left to name a room.
        const removeUnreached = (unlisted: ReadonlySet<string> | 'all', mark: SessionWatermark): Promise<void> => inTurn(everyone, CHECK_CONCURRENCY, async (at) => {
            const userId = ids[at];
            const out = results[at];
            if (fresh[at]) return;
            try {
                for (const room of rowsOf[at]) {
                    if (shown[at].has(room) || (unlisted !== 'all' && !unlisted.has(room))) continue;
                    const ref = parseRoomRef(room);
                    if (ref === null) continue;
                    if (ref.kind === 'operation') {
                        const host = await hostOfRoom(walk, organizationId, ref);
                        if (host !== null && host !== organizationId) continue;
                    }
                    if (pastDeadline()) return;
                    const landed = await removeMember(walk, organizationId, userId, room, reason, mark.sparedJoins);
                    const into = landed === 'unreached' ? out.unreached : out.cut;
                    if (!into.includes(room)) into.push(room);
                    if (landed !== 'gone') told[at].add(room);
                }
            } catch (e) {
                log.warn('comms cut: a member\'s voice could not be ended', { organizationId, userId, kind: kindOf(e) });
            }
        });
        const ownRead = await own;
        await removeListed(ownRead.listed);
        if (watermark && (ownRead.unlisted === 'all' || ownRead.unlisted.size > 0)) await removeUnreached(ownRead.unlisted, watermark);
        await removeListed(await joint);
        await inTurn(everyone, CHECK_CONCURRENCY, async (at) => {
            if (told[at].size > 0) await afterCut(organizationId, ids[at], [...told[at]], reason);
        });
    } catch (e) {
        log.warn('comms cut: the members\' voice could not be ended', { organizationId: organizationId || null, kind: kindOf(e) });
    }
    return results;
}

/**
 * A room LiveKit lists a member in, the identity it holds them under, the org whose LiveKit it is on, and when LiveKit says that
 * identity joined (null when it gave no time).
 */
interface Listed { room: string; identity: string; host: string; joinedAtMs: number | null }

/** The two parts of a session-ended read: this org's rooms on its own LiveKit, and the joint operations' nets on their hosts'. */
type SessionPart = 'own' | 'joint';

/**
 * The own part's answer: where it lists the members, and the rooms of this org LiveKit has open whose list it could not read (`all`:
 * the room list itself failed, ran over MAX_STATUS_ROOMS, or the settings could not be used). A room LiveKit does not list is closed.
 */
interface OwnRead { listed: Map<number, Listed[]>; unlisted: ReadonlySet<string> | 'all' }

/** One part's session-ended read of one org: who it is for, and its answer (an OwnRead for `own`, the listed members for `joint`). */
interface SessionRead { members: Set<number>; answer: Promise<unknown>; start: () => void }

/**
 * Per part and org (`own:<org>`, `joint:<org>`), while that read runs: the read the members who arrived meanwhile wait for, or null.
 * No entry: no read running. One read in flight per part and org, so a burst of sign-outs (or one member scripting sign-in and
 * sign-out) lists the org's rooms at most twice over, never once per sign-out, and the two parts wait on each other for nothing, so
 * a slow host's LiveKit holds back only the joint part. In process: a restart forgets it.
 */
const sessionReads = new Map<string, { waiting: SessionRead | null }>();

/**
 * Where LiveKit lists these members, by member, in two parts that answer apart: `own`, this org's rooms on its own LiveKit
 * (listedInOwnRooms), and `joint`, the joint operations' nets on their hosts' (listedOnJointNets). Neither rejects.
 */
function listedForSessions(organizationId: string, members: readonly number[]): { own: Promise<OwnRead>; joint: Promise<Map<number, Listed[]>> } {
    return {
        own: sharedRead('own', organizationId, members, listedInOwnRooms),
        joint: sharedRead('joint', organizationId, members, listedOnJointNets),
    };
}

/**
 * One part of the session-ended read for these members, by that part's reader (one reader per part, so a slot's answer is always
 * that reader's). Joins the read about to start when one runs for this part and org (that one may already have read past a room), so
 * every member is matched by a read that started after their rows went. Never rejects.
 */
function sharedRead<T>(
    part: SessionPart, organizationId: string, members: readonly number[],
    read: (organizationId: string, members: ReadonlySet<number>) => Promise<T>,
): Promise<T> {
    const key = `${part}:${organizationId}`;
    const run = (who: ReadonlySet<number>): Promise<T> => read(organizationId, who).finally(() => {
        const slot = sessionReads.get(key);
        const next = slot?.waiting ?? null;
        if (!slot || next === null) {
            sessionReads.delete(key);
            return;
        }
        slot.waiting = null;
        next.start();
    });
    const slot = sessionReads.get(key);
    if (!slot) {
        sessionReads.set(key, { waiting: null });
        return run(new Set(members));
    }
    if (slot.waiting === null) {
        const who = new Set<number>();
        let start: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { start = resolve; });
        slot.waiting = { members: who, answer: gate.then(() => run(who)), start };
    }
    for (const id of members) slot.waiting.members.add(id);
    return slot.waiting.answer as Promise<T>;
}

/** The member of `members` an identity in this room names: their user id, or on an operation's room the shared identity. */
function memberNamed(ref: RoomRef, identity: string, members: ReadonlySet<number>, numeric: boolean): number | null {
    const who = (numeric ? memberIdOfIdentity(identity) : null)
        ?? (ref.kind === 'operation' ? userIdOfOpNetIdentity(String(ref.id), identity) : null);
    return who !== null && members.has(who) ? who : null;
}

/** Add one place LiveKit lists a member in. */
function addListed(out: Map<number, Listed[]>, userId: number, entry: Listed): void {
    out.set(userId, [...(out.get(userId) ?? []), entry]);
}

/**
 * Where LiveKit lists any of these members of this org in its own rooms, by member: their user id, or on an operation's room the
 * shared identity that reads back to them (user ids are unique across orgs, so either is them). Every room is listed whatever its
 * count, MAX_PARTICIPANT_READS a read (readLiveKitRooms answers over_limit past MAX_STATUS_ROOMS). A read that fails adds nothing
 * and is logged, and says what it did not reach (OwnRead `unlisted`: no LiveKit set up reaches nobody's join, so nothing). Never
 * rejects.
 */
async function listedInOwnRooms(organizationId: string, members: ReadonlySet<number>): Promise<OwnRead> {
    const listed = new Map<number, Listed[]>();
    const unlisted = new Set<string>();
    try {
        const carrier = await carrierOf(newWalk(), organizationId);
        if (carrier.state === 'none') return { listed, unlisted };
        if (carrier.state !== 'live') return { listed, unlisted: 'all' };
        const read = await readLiveKitRooms(organizationId);
        if (!read.configured) return { listed, unlisted };
        if (read.source !== 'live') return { listed, unlisted: 'all' };
        const ours = await roomsOfOrg(organizationId, read.rooms);
        for (let at = 0; at < ours.length; at += MAX_PARTICIPANT_READS) {
            for (const room of await read.rawOccupancy(ours.slice(at, at + MAX_PARTICIPANT_READS))) {
                const ref = parseRoomRef(room.roomName);
                if (ref === null) continue;
                if (!room.participantsComplete) {
                    unlisted.add(room.roomName);
                    continue;
                }
                const joinedAt = joinTimesOf(room);
                for (const identity of new Set(room.participants)) {
                    const who = memberNamed(ref, identity, members, true);
                    if (who !== null) addListed(listed, who, { room: room.roomName, identity, host: organizationId, joinedAtMs: joinedAt.get(identity) ?? null });
                }
            }
        }
    } catch (e) {
        log.warn('comms cut: LiveKit\'s rooms could not be read for the members', { organizationId, kind: kindOf(e) });
        return { listed, unlisted: 'all' };
    }
    return { listed, unlisted };
}

/**
 * Joint nets listed at once, at most so many of them on one host's LiveKit, how long their lists may run from the links' answer, and
 * the least left to start one (withParticipants' bounds).
 */
const JOINT_READ_CONCURRENCY = 6;
const JOINT_READS_PER_HOST = 2;
const JOINT_READ_BUDGET_MS = 4_000;
const MIN_JOINT_READ_MS = 250;

/**
 * Where these members of this org sit on the net of an Active joint operation this org is an accepted ally on (alliedNetsOf), on the
 * HOST's LiveKit, by the shared identity alone (the only one a guest is minted under), whether or not this org has a LiveKit.
 * JOINT_READ_CONCURRENCY lists at once, in alliedNetsOf's order (each host's first net, then each host's second), at most
 * JOINT_READS_PER_HOST of them on one host, none started once JOINT_READ_BUDGET_MS has run, and none more on a host once one of its
 * lists failed or ran out of time: hosts whose LiveKit answers slowly or never hold this part that long at most, and never take the
 * slots another host's nets are listed in. A net not listed in time, or one its host would not list, names nobody, and is logged.
 * Never rejects.
 */
async function listedOnJointNets(organizationId: string, members: ReadonlySet<number>): Promise<Map<number, Listed[]>> {
    const out = new Map<number, Listed[]>();
    try {
        const nets = await alliedNetsOf(organizationId);
        const walk = newWalk();
        const deadline = Date.now() + JOINT_READ_BUDGET_MS;
        const started = nets.map(() => false);
        const busy = new Map<string, number>();
        const stopped = new Set<string>();
        let late = 0;
        let waiting: Array<() => void> = [];
        const open = (at: number): boolean => !started[at] && !stopped.has(nets[at].host);
        // A list of one net: false when the host's LiveKit failed it or it ran out of time, so the host's other nets wait for the next read.
        const listOne = async (operationId: string, host: string): Promise<boolean> => {
            const carrier = await carrierOf(walk, host);
            if (carrier.state !== 'live') return true;
            const room = roomForOperation(operationId);
            const ref = parseRoomRef(room);
            if (ref === null) return true;
            const left = deadline - Date.now();
            if (left < MIN_JOINT_READ_MS) {
                late++;
                return true;
            }
            let people: livekitRooms.LiveKitParticipant[];
            try {
                people = await livekitRooms.listParticipants(
                    carrier.url, carrier.apiKey, carrier.apiSecret, room, { hostOrgId: carrier.hostOrgId, timeoutMs: Math.min(RADIO_STATUS_TIMEOUT_MS, left) },
                );
            } catch (e) {
                // A 404 is a net nobody is on. Anything else: the host's LiveKit would not say, so nobody is named there.
                if ((e as { status?: unknown } | null)?.status === 404) return true;
                log.warn('comms cut: a joint operation\'s net could not be read for the members', { organizationId, err: redactCarrierError(e) });
                return false;
            }
            const joinedAt = new Map(people.map((p) => [p.identity, p.joinedAtMs ?? null]));
            for (const identity of new Set(people.map((p) => p.identity))) {
                const who = memberNamed(ref, identity, members, false);
                if (who !== null) addListed(out, who, { room, identity, host, joinedAtMs: joinedAt.get(identity) ?? null });
            }
            return true;
        };
        const worker = async (): Promise<void> => {
            for (;;) {
                if (deadline - Date.now() < MIN_JOINT_READ_MS) return;
                const at = nets.findIndex((net, i) => open(i) && (busy.get(net.host) ?? 0) < JOINT_READS_PER_HOST);
                if (at === -1) {
                    // Every net left is on a host already listing its share: wait for one of those lists to end.
                    if (!nets.some((_, i) => open(i))) return;
                    await new Promise<void>((resolve) => { waiting.push(resolve); });
                    continue;
                }
                started[at] = true;
                const { operationId, host } = nets[at];
                busy.set(host, (busy.get(host) ?? 0) + 1);
                try {
                    if (!(await listOne(operationId, host))) stopped.add(host);
                } finally {
                    busy.set(host, (busy.get(host) ?? 1) - 1);
                    const wake = waiting;
                    waiting = [];
                    for (const resolve of wake) resolve();
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(JOINT_READ_CONCURRENCY, nets.length) }, worker));
        late += started.filter((s) => !s).length;
        if (late > 0) log.warn('comms cut: joint operations\' nets were left unread at the read\'s deadline', { organizationId, late, nets: nets.length });
    } catch (e) {
        log.warn('comms cut: the joint operations\' nets could not be read for the members', { organizationId, kind: kindOf(e) });
    }
    return out;
}

/** The org's accepted links are read newest first, this many a page, at most ALLIED_LINK_PAGES pages. */
const ALLIED_LINKS_PAGE = 200;
const ALLIED_LINK_PAGES = 10;
/** The joint operations' nets one session-ended read lists on their hosts' LiveKit at most. */
const ALLIED_NETS_MAX = MAX_PARTICIPANT_READS;

/**
 * Another org's Active operations this org is an accepted ally on, and their host: the nets this org's members join as guests on
 * the host's LiveKit (lib/radio.ts authorizeOpRoom: an accepted link and Active). The accepted links are paged by id, newest first,
 * to an empty page, at most ALLIED_LINK_PAGES pages, and a read that stops at that bound says so in counts; of the Active
 * operations they name, at most ALLIED_NETS_MAX, interleaved by host (interleavedByHost), so a host with many joint operations
 * never crowds out another's. Throws on a failed read.
 */
async function alliedNetsOf(organizationId: string): Promise<Array<{ operationId: string; host: string }>> {
    if (!organizationId) throw new Error('alliedNetsOf: organizationId is required');
    const hosts = new Map<string, string>();
    let before: number | null = null;
    let links = 0;
    for (let page = 0; ; page++) {
        if (page === ALLIED_LINK_PAGES) {
            log.warn('comms cut: the accepted links read stopped at its bound; any older were not read', { organizationId, links });
            break;
        }
        let read = supabase.from('operation_allied_orgs').select('id, operation_id')
            .eq('organization_id', organizationId)
            .eq('accepted', true);
        if (before !== null) read = read.lt('id', before);
        const { data, error } = await read.order('id', { ascending: false }).limit(ALLIED_LINKS_PAGE);
        if (error) throw new Error('alliedNetsOf: the links could not be read');
        const rows = (data ?? []) as Array<{ id: number; operation_id: string }>;
        if (rows.length === 0) break;
        links += rows.length;
        const ids = [...new Set(rows.map((r) => String(r.operation_id).toLowerCase()))];
        for (const chunk of chunksOf(ids)) {
            const { data: ops, error: opsError } = await supabase.from('operations').select('id, organization_id')
                .in('id', chunk)
                .eq('status', OperationStatus.Active)
                .neq('organization_id', organizationId)
                .order('id', { ascending: true })
                .limit(chunk.length);
            if (opsError) throw new Error('alliedNetsOf: the operations could not be read');
            for (const op of (ops ?? []) as Array<{ id: string; organization_id: string | null }>) {
                if (op.organization_id) hosts.set(String(op.id).toLowerCase(), op.organization_id);
            }
        }
        const last = rows[rows.length - 1].id;
        // A page that did not move on would read the same page again.
        if (before !== null && last >= before) break;
        before = last;
    }
    const out = interleavedByHost([...hosts].map(([operationId, host]) => ({ operationId, host }))
        .sort((a, b) => (a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0)));
    if (out.length > ALLIED_NETS_MAX) {
        log.warn('comms cut: more joint operations than one read lists; the first are read', { organizationId, count: out.length, read: ALLIED_NETS_MAX });
    }
    return out.slice(0, ALLIED_NETS_MAX);
}

/** Nets in host turns: each host's first net (hosts in the order their first net comes), then each host's second, and so on. */
function interleavedByHost<T extends { host: string }>(nets: readonly T[]): T[] {
    const byHost = new Map<string, T[]>();
    for (const net of nets) byHost.set(net.host, [...(byHost.get(net.host) ?? []), net]);
    const out: T[] = [];
    for (let turn = 0; out.length < nets.length; turn++) {
        for (const list of byHost.values()) if (turn < list.length) out.push(list[turn]);
    }
    return out;
}

/** An occupant the check may judge: who they are, in which org. */
interface Occupant { identity: string; userId: number; org: string }

/** Who may be judged (the file comment): the occupants it can name, and how many it cannot. Throws on a failed read. */
async function nameOccupants(hostOrg: string, ref: RoomRef, identities: readonly string[]): Promise<{ named: Occupant[]; unnamed: number }> {
    const numeric: Array<{ identity: string; userId: number }> = [];
    for (const identity of identities) {
        const userId = memberIdOfIdentity(identity);
        if (userId !== null) numeric.push({ identity, userId });
    }
    const guests = new Map<string, number>();
    let unnamed = identities.length - numeric.length;
    if (ref.kind === 'operation') {
        for (const identity of identities) {
            if (!identity.startsWith(OP_NET_IDENTITY_PREFIX)) continue;
            const id = userIdOfOpNetIdentity(String(ref.id), identity);
            if (id !== null) {
                guests.set(identity, id);
                unnamed--;
            }
        }
    }
    const inOrg = await voiceDb.membersOfOrg(hostOrg, numeric.map((n) => n.userId));
    const guestOrgs = await readOrgsOf([...guests.values()]);
    const named: Occupant[] = [];
    for (const { identity, userId } of numeric) {
        if (inOrg.has(userId)) named.push({ identity, userId, org: hostOrg });
        else unnamed++;
    }
    for (const [identity, userId] of guests) {
        const org = guestOrgs.get(userId);
        if (org) named.push({ identity, userId, org });
        else unnamed++;
    }
    return { named, unnamed };
}

/** Each participant's LiveKit join time in one room as the cut read it (rawOccupancy), by identity: null where it gave none. */
function joinTimesOf(room: RawActiveRoom): Map<string, number | null> {
    const out = new Map<string, number | null>();
    room.participants.forEach((identity, at) => out.set(identity, room.joinedAtMs?.[at] ?? null));
    return out;
}

/**
 * Of these occupants, the identities whose join LiveKit timed at or before their sessions ended; the member's own
 * (`users.tokens_valid_from`, read in their org; a sign-out, a revoke, a removal, a ban) or the platform's force sign-out as this
 * process last knew it. Such a join is an ended session's, whatever the member's right to the net, so the minute pass takes it out:
 * the retry of a session-ended removal that failed, or of a room the sign-out's read did not reach. A join LiveKit gave no time for
 * is never one (it may be the new session's). A read that fails names nobody. Never throws.
 */
async function endedSessionJoins(occupants: readonly Occupant[], joinedAt: ReadonlyMap<string, number | null>): Promise<Set<string>> {
    const out = new Set<string>();
    const timed = occupants.filter((o) => (joinedAt.get(o.identity) ?? null) !== null);
    if (timed.length === 0) return out;
    const forced = Date.parse(lastKnownForceLogout() ?? '');
    for (const org of new Set(timed.map((o) => o.org))) {
        const ofOrg = timed.filter((o) => o.org === org);
        let ends = new Map<number, number>();
        try {
            ends = await voiceDb.sessionEndsOf(org, ofOrg.map((o) => o.userId));
        } catch (e) {
            log.warn('comms cut: the members\' session ends could not be read; the floor alone judges them', { organizationId: org, kind: kindOf(e) });
        }
        for (const o of ofOrg) {
            const end = Math.max(ends.get(o.userId) ?? Number.NEGATIVE_INFINITY, Number.isFinite(forced) ? forced : Number.NEGATIVE_INFINITY);
            const joined = joinedAt.get(o.identity) as number;
            if (Number.isFinite(end) && joined <= end) out.add(o.identity);
        }
    }
    return out;
}

/**
 * Everyone in one room LiveKit named: who may be judged, judged, and the lost taken out by the identity LiveKit holds. In the minute
 * pass (`unleased`) an occupant with a live lease on this room is skipped (judged at their last renewal), and every other occupant
 * is judged by the floor: none is taken out for holding no lease, however long they have been silent. With LiveKit's join times
 * (`joinedAt`, the minute pass), an unleased join timed at or before its member's sessions ended is taken out with no verdict.
 */
async function judgeOccupants(
    walk: Walk, hostOrg: string, room: string, identities: readonly string[],
    mode: 'all' | 'unleased', reason: CommsCutReason, nowMs: number, out: CheckResult, joinedAt?: ReadonlyMap<string, number | null>,
): Promise<void> {
    const ref = parseRoomRef(room);
    if (ref === null || identities.length === 0) return;
    const { named, unnamed } = await nameOccupants(hostOrg, ref, identities);
    out.unnamed += unnamed;
    let judged = named;
    if (mode === 'unleased') {
        // An occupant with a live lease on this room was judged at their last renewal. Read in THEIR org: a guest's sits in theirs.
        const leased = new Set<string>();
        for (const org of new Set(named.map((o) => o.org))) {
            for (const key of await voiceDb.liveLeaseKeysOf(org, named.filter((o) => o.org === org).map((o) => o.userId), nowMs)) leased.add(`${org}:${key}`);
        }
        judged = named.filter((o) => !leased.has(`${o.org}:${o.userId}:${room}`));
    }
    // Nobody left to judge (none named, or every one leased) reads nothing more: no session ends, no LiveKit settings.
    if (judged.length === 0) return;
    const ended = mode === 'unleased' && joinedAt ? await endedSessionJoins(judged, joinedAt) : new Set<string>();
    const carrier = await carrierOf(walk, hostOrg);
    await inTurn(judged, CHECK_CONCURRENCY, async (occupant) => {
        // An ended session's join goes whatever the floor says; the line says why.
        const why: CommsCutReason = ended.has(occupant.identity) ? 'session_ended' : reason;
        if (why !== 'session_ended') {
            const verdict = await judgeRoom(occupant.org, occupant.userId, room, walk.judge);
            if (verdict === 'holds') return;
            if (verdict === 'unreadable') {
                out.unreadable++;
                return;
            }
        }
        await dropLeases(occupant.org, occupant.userId, [room]);
        if (carrier.state === 'none') return;
        if (carrier.state === 'unreadable') {
            out.unreached++;
            out.failed = true;
            auditUnreached(occupant.org, occupant.userId, room, why);
            return;
        }
        try {
            const outcome = await livekitRooms.removeParticipant(
                carrier.url, carrier.apiKey, carrier.apiSecret, room, occupant.identity, { hostOrgId: carrier.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS },
            );
            if (outcome === 'removed') {
                out.removed++;
                auditRemoved(occupant.org, occupant.userId, room, why);
                afterCut(occupant.org, occupant.userId, [room], why);
            }
        } catch (e) {
            log.warn('comms cut: LiveKit did not take an occupant out', { organizationId: occupant.org, err: redactCarrierError(e) });
            out.unreached++;
            out.carrierDown = true;
            auditUnreached(occupant.org, occupant.userId, room, why);
        }
    });
}

/**
 * judgeOccupants for one room, whose throw (a read naming its occupants that failed) stays with that room: the check counts as
 * `failed`, nobody the read could not name is removed, and the caller goes on to the next room, as after an `unreadable`
 * verdict. Never throws.
 */
async function judgeRoomOccupants(
    walk: Walk, hostOrg: string, room: string, identities: readonly string[],
    mode: 'all' | 'unleased', reason: CommsCutReason, nowMs: number, out: CheckResult, joinedAt?: ReadonlyMap<string, number | null>,
): Promise<void> {
    try {
        await judgeOccupants(walk, hostOrg, room, identities, mode, reason, nowMs, out, joinedAt);
    } catch (e) {
        out.failed = true;
        log.warn('comms cut: a room\'s occupants could not be judged', { organizationId: hostOrg, room, kind: kindOf(e) });
    }
}

/**
 * Whoever is on this room may have lost it. Named by this org's own writer after its write matched, so the room is judged
 * even when its row just went (a net deleted, a unit deleted); on a shared LiveKit project another org's people on a room of
 * the same name still cannot be named, so they stay. This org's lease rows first, then LiveKit's list. No DeleteRoom. Never throws.
 */
export async function checkRoom(organizationId: string, room: string, reason: CommsCutReason): Promise<CheckResult> {
    const out = emptyCheck();
    try {
        const ref = parseRoomRef(room);
        if (!organizationId || ref === null) return out;
        const walk = newWalk();
        await inTurn(await voiceDb.leaseHoldersIn(organizationId, room), CHECK_CONCURRENCY, async (userId) => {
            const verdict = await judgeRoom(organizationId, userId, room, walk.judge);
            if (verdict === 'unreadable') out.unreadable++;
            if (verdict !== 'lost') return;
            const landed = await cutRooms(walk, organizationId, userId, [room], reason);
            out.removed += landed.cut.length;
            out.unreached += landed.unreached.length;
        });
        const host = await hostOfRoom(walk, organizationId, ref);
        if (host === null) {
            out.failed = true;
            return out;
        }
        const carrier = await carrierOf(walk, host);
        if (carrier.state === 'none') return out;
        if (carrier.state === 'unreadable') {
            out.failed = true;
            return out;
        }
        let people: livekitRooms.LiveKitParticipant[];
        try {
            people = await livekitRooms.listParticipants(carrier.url, carrier.apiKey, carrier.apiSecret, room, { hostOrgId: carrier.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS });
        } catch (e) {
            // A room that closed has nobody in it. Anything else is for the minute pass, from LiveKit's own list.
            if ((e as { status?: unknown } | null)?.status !== 404) out.carrierDown = true;
            return out;
        }
        await judgeRoomOccupants(walk, host, room, people.map((p) => p.identity), 'all', reason, Date.now(), out);
    } catch (e) {
        out.failed = true;
        log.warn('comms cut: a room could not be checked', { organizationId: organizationId || null, kind: kindOf(e) });
    }
    return out;
}

/**
 * One join, judged the moment the org's own LiveKit says it happened (`participant_joined`, api/livekitWebhook.ts, whose signature is
 * the org's own API key and secret). LiveKit has no revocation: a client that keeps its refreshed token walks back in after a removal,
 * so the join itself is judged as the minute pass judges an unleased occupant: a member who has lost the net (the floor's verdict), or
 * a join timed at or before their sessions ended, is taken out within a second, never a minute. A lease holder was judged at their
 * renewal. The room is named on LiveKit (the org's tag): a name that is not this org's room is not judged. Never throws.
 */
export async function judgeJoin(
    organizationId: string, liveKitName: unknown, identity: unknown, joinedAtMs: number | null, config?: CarrierConfigRead<LiveKitCredentials>,
): Promise<CheckResult> {
    const out = emptyCheck();
    try {
        if (!organizationId || typeof liveKitName !== 'string' || typeof identity !== 'string' || identity === '') return out;
        const room = appRoomOf(organizationId, liveKitName);
        if (room === null || parseRoomRef(room) === null) return out;
        const walk = newWalk();
        // The route's own read of this org's LiveKit settings (it checked the signature with them) seeds the walk, so the join
        // reads them once. The room is this org's, so this org's LiveKit is the one a removal goes to.
        if (config !== undefined) walk.carriers.set(organizationId, carrierFrom(organizationId, () => config));
        await judgeRoomOccupants(walk, organizationId, room, [identity], 'unleased', 'join', Date.now(), out, new Map([[identity, joinedAtMs]]));
    } catch (e) {
        out.failed = true;
        log.warn('comms cut: a join could not be judged', { organizationId: organizationId || null, kind: kindOf(e) });
    }
    return out;
}

/** LiveKit's room names in code-unit order: the order the place (`roomCursors`) is compared in. */
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Per org, the name of the last room a check of its nets read. The next check reads the MAX_PARTICIPANT_READS rooms named after
 * it, round to the first, so where a check reads depends only on names, never on how many rooms there are now: opening or shutting
 * rooms cannot move another room out of every read. In process: a restart starts each org from its first room.
 */
const roomCursors = new Map<string, string>();
/**
 * The org the next minute pass starts at: the first org the last pass did not reach in time, or the org after it when that one is
 * gone. Null: from the first org. In process.
 */
let orgCursor: string | null = null;

/** The minute pass's places, for the tests: where each org's rooms and the orgs stand, and a restart (every place forgotten). */
export const netCheckPlaces = {
    roomOf: (organizationId: string): string | null => roomCursors.get(organizationId) ?? null,
    org: (): string | null => orgCursor,
    reset: (): void => {
        roomCursors.clear();
        orgCursor = null;
    },
};

/**
 * The rooms in name order from the first named after `cursor` (the last room a check read), round to the start; from the first
 * with no cursor or none named after it. A check reads the first MAX_PARTICIPANT_READS of them. Every name a turn round the list
 * passes is read once, whatever opens or shuts meanwhile: a room is read within ceil(U / MAX_PARTICIPANT_READS) full checks, U
 * the names open at some time during them (N when nothing changes), and a room shut mid-turn only shortens it.
 */
export function roomsAfter<T extends { name: string }>(sorted: readonly T[], cursor: string | null): T[] {
    const start = cursor === null ? 0 : sorted.findIndex((room) => room.name > cursor);
    if (start <= 0) return [...sorted];
    return [...sorted.slice(start), ...sorted.slice(0, start)];
}

/**
 * Anyone in this org may have lost a net. `all`: after a change that could touch anyone (a suspension, a role's permissions through
 * the operator, Operations off, the office policy): every member with a lease row or the worker sees in a bound Discord channel,
 * then everyone LiveKit lists. `unleased`: the minute pass, only those LiveKit lists with no live lease on that room, so the floor
 * runs for exactly the tampered client, the walker-back and the removal that failed. Rooms that are not this org's are skipped, and
 * that includes a deleted net's or unit's room: no row names it as this org's any more (on a shared project it may be another
 * org's), so a walker-back there is out only through the deletion's own checkRoom, never this pass. Never throws.
 */
export async function checkOrgNets(
    organizationId: string, reason: CommsCutReason, opts: { judge: 'all' | 'unleased'; stopAtMs?: number; listed?: ListedCarrierRow },
    nowMs: number = Date.now(),
): Promise<CheckResult> {
    const out = emptyCheck();
    // The place moves to the last room of the unbroken run this check read and judged from its start, never past a room it did
    // not: a slow LiveKit, a list that failed or the budget leave the rest for the next check, which starts there. Written
    // whatever happens after (the finally), so nothing can leave the place behind a room this check already passed.
    let readTo: string | null = null;
    try {
        if (!organizationId) return out;
        // `listed` (the minute pass): this org's settings row from the pass's one listing, so neither the room read below nor a
        // removal's carrier reads it again. A row listed for another org is never used (readLiveKitRooms, carrierOf).
        const walk = newWalk(opts.listed);
        if (opts.judge === 'all') {
            const who = new Set<number>();
            try {
                for (const userId of await voiceDb.leaseHoldersIn(organizationId)) who.add(userId);
            } catch (e) {
                out.failed = true;
                log.warn('comms cut: the org\'s lease rows could not be read', { organizationId, kind: kindOf(e) });
            }
            // A member in a Discord net holds no lease row. The worker's reading names them, for cutOffNets' Discord arm.
            try {
                for (const userId of await readLinkedInDiscordVoice(organizationId)) who.add(userId);
            } catch (e) {
                out.failed = true;
                log.warn('comms cut: the org\'s Discord voice rows could not be read', { organizationId, kind: kindOf(e) });
            }
            await inTurn([...who], CHECK_CONCURRENCY, async (userId) => {
                const cut = await cutOffNets(organizationId, userId, reason);
                out.removed += cut.cut.length;
                out.unreached += cut.unreached.length;
                out.unreadable += cut.unreadable.length;
            });
        }
        const read = await readLiveKitRooms(organizationId, opts.listed);
        if (!read.configured) return out;
        if (read.source === 'unavailable') {
            if (THEIR_LIVEKIT[read.reason]) out.carrierDown = true;
            else out.failed = true;
            return out;
        }
        const ours = (await roomsOfOrg(organizationId, read.rooms)).sort(byName);
        const occupied = await read.rawOccupancy(roomsAfter(ours, roomCursors.get(organizationId) ?? null));
        noteCarrierState('livekit', 'rooms', organizationId, 'live');
        let unbroken = true;
        for (const room of occupied) {
            // The minute pass's budget holds between rooms too, so one org's rooms never run past it: the rest wait,
            // `deferred`, and the next check starts at the first of them.
            const pastBudget = opts.stopAtMs !== undefined && Date.now() > opts.stopAtMs;
            if (!room.participantsComplete || pastBudget) {
                out.deferred++;
                // The budget left a room unjudged, whether it judged none or some: the next pass starts at this org, where its
                // check goes on from the last room it judged.
                if (pastBudget) out.starved = true;
                // A list LiveKit would not give for the very first room is passed over once, so one room it will not list never
                // holds the place and starves the rest (it is read again on the next turn round). The budget passes over nothing.
                if (unbroken && readTo === null && !pastBudget) readTo = room.roomName;
                unbroken = false;
                continue;
            }
            // A room whose judging failed is passed like one whose verdict was unreadable: `failed`, nobody removed there.
            await judgeRoomOccupants(walk, organizationId, room.roomName, room.participants, opts.judge, reason, nowMs, out, joinTimesOf(room));
            if (unbroken) readTo = room.roomName;
        }
    } catch (e) {
        out.failed = true;
        log.warn('comms cut: an org\'s nets could not be checked', { organizationId: organizationId || null, kind: kindOf(e) });
    } finally {
        if (organizationId && readTo !== null) roomCursors.set(organizationId, readTo);
    }
    return out;
}

/**
 * One page of the orgs with a LiveKit set up, after `after`, in id order, NET_CHECK_PAGE a read: each org's settings row with
 * `withValue` (the minute pass), the org id alone without it (the platform-wide end, which reads each org's settings at its turn).
 * WITH the value, every listed org's LiveKit credentials travel in this one response, still ENCRYPTED (lib/crypto.ts
 * radioConfig apiKey and apiSecret): each is decrypted only at its own org's turn (carrierConfigOfRow, through readLiveKitRooms
 * and carrierOf). The pass's listing is then held by the LiveKit door (lib/livekitDoor.ts) as read, still encrypted; each org's
 * row is decrypted at its first delivery and that decrypted config is kept with the listing until the next one lands. Nothing is
 * logged or returned. Rows are matched to orgs by their own `organization_id`. Throws
 * on a failed read.
 */
async function liveKitRowsAfter(after: string | null, withValue: boolean, withCount = false): Promise<{ listed: ListedCarrierRow[]; answered: number; count: number | null }> {
    let read = supabase.from('settings').select(withValue ? 'organization_id, value' : 'organization_id', withCount ? { count: 'exact' } : {})
        .eq('key', CARRIER_SETTINGS_KEY.livekit);
    if (after !== null) read = read.gt('organization_id', after);
    const { data, error, count } = await read.order('organization_id', { ascending: true }).limit(NET_CHECK_PAGE);
    if (error) {
        log.warn('comms cut: the orgs with a LiveKit could not be read', { code: error.code });
        throw new Error('the orgs with a LiveKit could not be read');
    }
    const rows = (data ?? []) as unknown as Array<{ organization_id: string | null }>;
    const listed = rows.flatMap((row) => (
        typeof row.organization_id === 'string' && row.organization_id !== '' ? [{ organizationId: row.organization_id, row }] : []
    ));
    // Keys in the server's settings need no saved row, and the voice checks go by the rows: this organisation is then listed itself.
    if (after === null && listed.length === 0 && carrierIsHere(CARRIER_SETTINGS_KEY.livekit)) {
        return { listed: [{ organizationId: THE_ORG_ID, row: { organization_id: THE_ORG_ID, value: {} } }], answered: 1, count: 1 };
    }
    return { listed, answered: rows.length, count: typeof count === 'number' ? count : null };
}

/** The platform-wide end's paging: the org ids alone, never the settings' value. */
async function liveKitOrgsAfter(after: string | null): Promise<string[]> {
    return (await liveKitRowsAfter(after, false)).listed.map((listed) => listed.organizationId);
}

/**
 * The orgs with a LiveKit set up and each one's settings row, keyset-paged to an empty page (liveKitRowsAfter), or a first page
 * holding as many rows as its exact count (firstPageWhole): a pass's whole settings cost is these reads (one page under
 * NET_CHECK_PAGE orgs), whatever the org count. Null on a failed read, so the pass fails rather than working from part of the orgs.
 * The LiveKit door reads it too, when the pass's last listing is too old (lib/livekitDoor.ts).
 */
export async function orgsWithLiveKit(): Promise<ListedCarrierRow[] | null> {
    const out: ListedCarrierRow[] = [];
    let last: string | null = null;
    for (let n = 0; ; n++) {
        let page: { listed: ListedCarrierRow[]; answered: number; count: number | null };
        try {
            page = await liveKitRowsAfter(last, true, n === 0);
        } catch {
            return null;
        }
        if (page.listed.length === 0) return out;
        const end = page.listed[page.listed.length - 1].organizationId;
        if (last !== null && end <= last) return out;
        out.push(...page.listed);
        if (n === 0 && firstPageWhole(page.answered, page.count)) return out;
        last = end;
    }
}

/** One sweep-log line of the minute pass, a count, never a name. */
export interface NetCheckLine { organizationId: string; outcome: Extract<SweepOutcome, 'pruned' | 'failed' | 'deferred'>; count: number }

export interface NetChecksResult {
    removed: number;
    lines: NetCheckLine[];
    failed: boolean;
}

/**
 * The minute pass (lib/db/sweeps/comms.ts, the third half of comms_lapse): every org with a LiveKit, in `unleased` mode, four at a
 * time, and no work started after NET_CHECK_BUDGET_MS of the job's 50 s hold: the orgs left over are `deferred`. An org is reached
 * when its check ended before the budget did (every room it read judged, no rooms, its LiveKit down, a failed read); it is missed
 * when it was deferred, or the budget left any of its rooms unjudged (`starved`). Each pass starts at the first org the pass before
 * missed (by org id, round to the first), so with C orgs reached in a row from the start of each pass, every one of O orgs is
 * reached within ceil(O / C) passes, and an org cut part-way goes on from its place at the next pass's start. Each org is judged from
 * its row as the pass's listing read it (orgsWithLiveKit), so an idle pass costs the listing's reads and no settings read per org; a
 * config edited mid-pass is used as listed until the next pass. Never throws.
 */
export async function runNetChecks(nowMs: number = Date.now()): Promise<NetChecksResult> {
    const out: NetChecksResult = { removed: 0, lines: [], failed: false };
    try {
        const startedAt = Date.now();
        const listingStarted = beginLiveKitListing();
        const listing = await orgsWithLiveKit();
        if (listing === null) return { ...out, failed: true };
        // The LiveKit door answers each delivery from this listing: no settings read per delivery.
        holdLiveKitListing(listingStarted, listing);
        // Each org's row by its own organization_id. An org listed twice (the settings key is unique per org, so never) uses no
        // listed row: its check reads its own, as before the listing carried the value.
        const rowOf = new Map<string, ListedCarrierRow | null>();
        for (const listed of listing) rowOf.set(listed.organizationId, rowOf.has(listed.organizationId) ? null : listed);
        const orgs = [...rowOf.keys()].sort();
        // An org whose LiveKit went keeps no place.
        const live = new Set(orgs);
        for (const org of [...roomCursors.keys()]) if (!live.has(org)) roomCursors.delete(org);
        if (orgs.length === 0) return out;
        const from = orgCursor;
        const start = from === null ? 0 : Math.max(0, orgs.findIndex((id) => id >= from));
        const rotated = [...orgs.slice(start), ...orgs.slice(0, start)];
        const missed = new Set<string>();
        await inTurn(rotated, NET_CHECK_CONCURRENCY, async (organizationId) => {
            if (Date.now() - startedAt > NET_CHECK_BUDGET_MS) {
                missed.add(organizationId);
                out.lines.push({ organizationId, outcome: 'deferred', count: 1 });
                return;
            }
            const listed = rowOf.get(organizationId) ?? undefined;
            const check = await checkOrgNets(organizationId, 'minute_pass', { judge: 'unleased', stopAtMs: startedAt + NET_CHECK_BUDGET_MS, listed }, nowMs);
            if (check.starved) missed.add(organizationId);
            out.removed += check.removed;
            if (check.removed > 0) out.lines.push({ organizationId, outcome: 'pruned', count: check.removed });
            // `failed` is ours alone, a database read or a floor that could not run. A customer's LiveKit that is off or holds a
            // stale key is theirs, for as long as they leave it: noteCarrierState has it, a removal it refused has its audit line,
            // and the next pass asks again. A line a minute would keep the operator's strip red and bury a real failure.
            if (check.failed || check.unreadable > 0) {
                out.failed = true;
                out.lines.push({ organizationId, outcome: 'failed', count: Math.max(check.unreadable, 1) });
            }
            if (check.deferred > 0) out.lines.push({ organizationId, outcome: 'deferred', count: check.deferred });
            if (check.unnamed > 0) log.debug('comms cut: identities left alone', { organizationId, count: check.unnamed });
        });
        // The pass's first org starts as early as any check can: if even it reached its rooms past the budget, starting there again
        // would hold every pass at it, so the next pass starts at the first org missed after it. None missed: the same start.
        const firstMissed = rotated.findIndex((org, at) => at > 0 && missed.has(org));
        orgCursor = firstMissed === -1 ? rotated[0] : rotated[firstMissed];
    } catch (e) {
        out.failed = true;
        log.warn('comms cut: the minute pass threw', { kind: kindOf(e) });
    }
    return out;
}

// ── The platform-wide end (force sign-out and Close) ──────────────────────────

/** What one platform-wide end reached. Nothing is claimed past it: `complete` only when every org was read and finished. */
export interface PlatformVoiceEnd {
    /** The orgs with a LiveKit whose rooms the walk went into, in id order. */
    carrierOrgs: string[];
    /** The orgs holding a lease row whose holders went to the session cut, in id order. */
    leaseOrgs: string[];
    /** Occupants LiveKit took out of the carriers' rooms. */
    removed: number;
    /** Members left on because LiveKit says a join of theirs came after the sign-out, or a row of theirs was written after it (signed in again). */
    spared: number;
    /** Every page of orgs was read, and every org's rooms and holders read and finished within its time. */
    complete: boolean;
}

/** One platform-wide end's running count: its watermark (the joins and members it has left on) and the occupants the carriers took out. */
type PlatformTally = Pick<SessionWatermark, 'endedAtMs' | 'sparedJoins' | 'sparedMembers'> & { removed: number };

/** A read, asked once more when it fails (MEDIUM: one blip never ends an org's part, nor the walk). Throws when both fail. */
async function twice<T>(read: () => Promise<T>): Promise<T> {
    try {
        return await read();
    } catch {
        return await read();
    }
}

/** `work`'s answer, or 'late' once `ms` has run. The work goes on behind, to its own bounds (each LiveKit call's 4 s). */
async function withinTime<T>(work: Promise<T>, ms: number): Promise<T | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), ms);
        (timer as { unref?: () => void }).unref?.();
    });
    try {
        return await Promise.race([work, late]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

/**
 * Every org a page reader names, NET_CHECK_CONCURRENCY at a time, each page's orgs ended before the next page is read, so an org
 * ends as its id is read (MEDIUM). A page read that fails is asked once more; failing again, the walk stops there and says how far
 * it got (keyset paging names no page after one it could not read). At most `maxOrgs`, a line when that bound stops it (LOW 2).
 * Each org runs under `budgetMs` (LOW 1): one whose LiveKit hangs holds its slot that long at most, and is counted unfinished.
 * `endOrg` answers whether that org finished; it never throws. Never throws.
 */
async function walkOrgs(
    half: 'carriers' | 'leases', readPage: (after: string | null) => Promise<string[]>,
    endOrg: (organizationId: string, deadline: number) => Promise<boolean>, budgetMs: number, maxOrgs: number,
): Promise<{ orgs: string[]; complete: boolean }> {
    const orgs: string[] = [];
    let complete = true;
    let after: string | null = null;
    for (;;) {
        const from: string | null = after;
        let page: string[];
        try {
            page = await twice(() => readPage(from));
        } catch (e) {
            log.warn('comms cut: the platform sign-out stopped at a page of orgs it could not read', { half, reached: orgs.length, after, kind: kindOf(e) });
            return { orgs, complete: false };
        }
        const fresh: string[] = [...new Set(page)].filter((id) => id !== '' && (from === null || id > from)).sort();
        if (fresh.length === 0) return { orgs, complete };
        const take: string[] = fresh.slice(0, Math.max(0, maxOrgs - orgs.length));
        await inTurn(take, NET_CHECK_CONCURRENCY, async (organizationId) => {
            const finished = await withinTime(endOrg(organizationId, Date.now() + budgetMs), budgetMs);
            if (finished === true) return;
            complete = false;
            if (finished === 'late') log.warn('comms cut: an org was still ending at the end of its time at the platform sign-out', { half, organizationId });
        });
        orgs.push(...take);
        if (take.length < fresh.length) {
            log.warn('comms cut: the platform sign-out stopped at its bound; the orgs after it were not walked', { half, reached: orgs.length, bound: maxOrgs });
            return { orgs, complete: false };
        }
        after = take[take.length - 1];
    }
}

/**
 * The carriers' half for one org: every room of this org on its LiveKit, every list read (one that failed asked once more), and
 * every occupant nameOccupants names there (a member of this org, or a guest by the op-net identity) taken out with no verdict:
 * every member is signed out. One LiveKit says joined after the watermark is spared (LOW 3: a member who signed in again; a join
 * time it did not give is not after), carried as that join, never as the member. No work is started past `deadline`. True when
 * every room was read and every occupant reached. Never throws.
 */
async function endOrgJoins(organizationId: string, deadline: number, tally: PlatformTally): Promise<boolean> {
    let whole = true;
    try {
        let read = await readLiveKitRooms(organizationId);
        if (read.configured && read.source === 'unavailable' && read.reason !== 'over_limit') read = await readLiveKitRooms(organizationId);
        if (!read.configured) return true;
        if (read.source === 'unavailable') {
            log.warn('comms cut: an org\'s LiveKit rooms could not be read for the platform sign-out', { organizationId, reason: read.reason });
            return false;
        }
        const live = read;
        const carrier = await carrierOf(newWalk(), organizationId);
        if (carrier.state !== 'live') {
            log.warn('comms cut: an org\'s LiveKit settings could not be used for the platform sign-out', { organizationId });
            return false;
        }
        const ours = (await twice(() => roomsOfOrg(organizationId, live.rooms))).sort(byName);
        const told = new Map<string, { org: string; userId: number; rooms: string[] }>();
        const tell = (occupant: Occupant, room: string): void => {
            const key = `${occupant.org}:${occupant.userId}`;
            const entry = told.get(key) ?? { org: occupant.org, userId: occupant.userId, rooms: [] };
            entry.rooms.push(room);
            told.set(key, entry);
        };
        for (let at = 0; at < ours.length; at += MAX_PARTICIPANT_READS) {
            if (Date.now() > deadline) {
                whole = false;
                break;
            }
            const chunk = ours.slice(at, at + MAX_PARTICIPANT_READS);
            let listed = await live.rawOccupancy(chunk);
            const unread = new Set(listed.filter((r) => !r.participantsComplete).map((r) => r.roomName));
            if (unread.size > 0) {
                // Asked once more; a room the second read does not answer for (a 404) has closed.
                const again = new Map((await live.rawOccupancy(chunk.filter((r) => unread.has(r.name)))).map((r) => [r.roomName, r]));
                listed = listed.flatMap((r) => (r.participantsComplete ? [r] : again.has(r.roomName) ? [again.get(r.roomName) as RawActiveRoom] : []));
            }
            for (const room of listed) {
                const ref = parseRoomRef(room.roomName);
                if (!room.participantsComplete) {
                    whole = false;
                    log.warn('comms cut: a room could not be listed for the platform sign-out', { organizationId, room: room.roomName });
                    continue;
                }
                if (ref === null || room.participants.length === 0) continue;
                let named: Occupant[];
                try {
                    named = (await twice(() => nameOccupants(organizationId, ref, room.participants))).named;
                } catch (e) {
                    whole = false;
                    log.warn('comms cut: a room\'s occupants could not be named for the platform sign-out', { organizationId, room: room.roomName, kind: kindOf(e) });
                    continue;
                }
                const joinedAt = joinTimesOf(room);
                await inTurn(named, CHECK_CONCURRENCY, async (occupant) => {
                    const joined = joinedAt.get(occupant.identity) ?? null;
                    if (joined !== null && joined > tally.endedAtMs) {
                        tally.sparedJoins.add(joinKey(organizationId, room.roomName, occupant.identity));
                        tally.sparedMembers.add(occupant.userId);
                        return;
                    }
                    if (Date.now() > deadline) {
                        whole = false;
                        return;
                    }
                    try {
                        const outcome = await livekitRooms.removeParticipant(
                            carrier.url, carrier.apiKey, carrier.apiSecret, room.roomName, occupant.identity, { hostOrgId: carrier.hostOrgId, timeoutMs: RADIO_STATUS_TIMEOUT_MS },
                        );
                        if (outcome === 'removed') {
                            tally.removed++;
                            auditRemoved(occupant.org, occupant.userId, room.roomName, 'session_ended');
                            tell(occupant, room.roomName);
                        }
                    } catch (e) {
                        whole = false;
                        log.warn('comms cut: LiveKit did not take an occupant out', { organizationId: occupant.org, err: redactCarrierError(e) });
                        auditUnreached(occupant.org, occupant.userId, room.roomName, 'session_ended');
                        tell(occupant, room.roomName);
                    }
                });
            }
        }
        for (const { org, userId, rooms } of told.values()) await afterCut(org, userId, rooms, 'session_ended');
    } catch (e) {
        whole = false;
        log.warn('comms cut: an org\'s rooms could not be walked for the platform sign-out', { organizationId, kind: kindOf(e) });
    }
    return whole;
}

/**
 * The leases' half for one org: every holder of a lease row (asked once more when the read fails) to the session cut under the watermark
 * (endSessionsVoice). The org's rooms and the joint operations' nets are read for every holder, a join LiveKit times after the watermark
 * spared (review MEDIUM 1: this half reaches an org after every carrier org, long enough for a member to sign in again), as is a join the
 * carriers' half spared: only that join is kept, never the member, so their old session's join in a room that half could not list ends here
 * while their lease rows last, whether or not their new dock has leased since. The others' rows end, and where the org's own list does not
 * reach they are taken out by their rows' rooms. No removal is started past `deadline`. True only when the holders were read whole and
 * nothing was left at the deadline. Never throws.
 */
async function endOrgLeases(organizationId: string, deadline: number, tally: PlatformTally): Promise<boolean> {
    let holders: number[];
    try {
        holders = await twice(() => voiceDb.leaseHoldersIn(organizationId));
    } catch (e) {
        log.warn('comms cut: an org\'s voice seats could not be read for the platform sign-out', { organizationId, kind: kindOf(e) });
        return false;
    }
    const mark: SessionWatermark = { endedAtMs: tally.endedAtMs, sparedJoins: tally.sparedJoins, sparedMembers: tally.sparedMembers, deadline };
    if (holders.length > 0) await endSessionsVoice(organizationId, holders, mark);
    if (mark.late) log.warn('comms cut: an org\'s holders were not all reached at the end of its time at the platform sign-out', { organizationId });
    return holders.length < voiceDb.LEASE_HOLDERS_MAX && mark.late !== true;
}

/**
 * Every voice join on the platform ends (the operator's platform:force_logout_all and the maintenance close, through
 * lib/db/commsCutSignal.ts signalEverySessionEnded): first every org with a LiveKit (the minute pass's org paging), each one's rooms
 * emptied of everyone MyRSI can name, leased or not, a guest included; then every org holding a lease row, each holder to the session
 * cut (the rows, and the joint nets read as a sign-out reads them). `endedAtMs`: the sign-out's time; a join LiveKit times after it
 * is a member who signed in again, left on in both halves as that join, and a holder with a lease row written after it keeps their
 * rows and an untimed join. `opts` narrows the bounds for the tests. Never throws.
 */
export async function endEveryVoice(endedAtMs: number, opts: { orgBudgetMs?: number; maxOrgs?: number } = {}): Promise<PlatformVoiceEnd> {
    const out: PlatformVoiceEnd = { carrierOrgs: [], leaseOrgs: [], removed: 0, spared: 0, complete: false };
    try {
        const budgetMs = opts.orgBudgetMs ?? PLATFORM_END_ORG_BUDGET_MS;
        const maxOrgs = opts.maxOrgs ?? PLATFORM_END_ORGS_MAX;
        const tally: PlatformTally = { endedAtMs, sparedJoins: new Set(), sparedMembers: new Set(), removed: 0 };
        const carriers = await walkOrgs('carriers', liveKitOrgsAfter, (org, deadline) => endOrgJoins(org, deadline, tally), budgetMs, maxOrgs);
        const leases = await walkOrgs('leases', (after) => voiceDb.leaseOrgsAfter(after), (org, deadline) => endOrgLeases(org, deadline, tally), budgetMs, maxOrgs);
        out.carrierOrgs = carriers.orgs;
        out.leaseOrgs = leases.orgs;
        out.removed = tally.removed;
        out.spared = tally.sparedMembers.size;
        out.complete = carriers.complete && leases.complete;
    } catch (e) {
        log.warn('comms cut: the platform sign-out\'s walk threw', { kind: kindOf(e) });
    }
    const counts = { carrierOrgs: out.carrierOrgs.length, leaseOrgs: out.leaseOrgs.length, removed: out.removed, spared: out.spared };
    if (out.complete) log.info('comms cut: the platform sign-out walked every org\'s voice', counts);
    else log.warn('comms cut: the platform sign-out did not reach every voice join', counts);
    return out;
}
