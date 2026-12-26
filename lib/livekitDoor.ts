// What the LiveKit door (api/livekitWebhook.ts) knows about each org's LiveKit, held in memory, and the ceiling on the signed joins
// it judges.
//
// The door used to read the org's settings before it checked a delivery's signature: one statement for every POST, forged or not,
// and a 404 for an org with no LiveKit that told anyone which orgs use voice. Now every answer comes from memory:
//   - The listing: every org's LiveKit settings row as the comms minute pass reads them each minute (lib/commsCut.ts runNetChecks
//     hands its listing here, so in steady state the door reads nothing). Past LISTING_TTL_MS with no listing (the pass is late, or
//     runs in another process), the next delivery reads the listing itself, once for every delivery waiting, at most once each
//     LISTING_RETRY_MS while reads fail; the last listing answers for up to LISTING_STALE_MS meanwhile, then the door is 503.
//   - An org whose LiveKit settings were written here (forgetLiveKitDoor, from updateRadioConfig: the admin page, the portal's
//     org:update_setting and its setup) is read alone at its next delivery, and that read answers for it until a listing read that
//     started after the write lands. A listing or a read that started before a write never answers for that org again. A read that
//     fails answers 503 for LISTING_RETRY_MS, then is tried again, so a failing read costs at most one statement each 5 s.
//   - The forget reaches only this process. Another process answers with the settings it last listed (the minute pass's listing, or
//     its own, at most LISTING_TTL_MS old) until its next listing lands: for up to 90 s (up to LISTING_STALE_MS while its listing
//     reads fail) a delivery signed with the newly saved key is refused 401 there (LiveKit retries a 401) and one signed with the old
//     key is judged with the old settings, while the minute pass judges the room as before.
// An org with no LiveKit and an org that does not exist answer from the same memory, as configured orgs do, so neither the answer
// nor a count of reads tells them apart. The rows are held as the listing read them, secrets ENCRYPTED; each org's row is judged
// (carrierConfigOfRow, which decrypts) at its first delivery and memoised with its listing, so from an org's first delivery until
// the next listing lands its DECRYPTED LiveKit key and secret are held in this process's memory (as the judged config the join is
// judged with). Nothing here is logged or returned.
//
// The ceiling: a signed `participant_joined` costs a judgment (up to about 10 statements). A delivery is signed with the org's own
// LiveKit key and secret, which the org's owner chooses, so it is capped per org at JOINS_PER_MINUTE: past it the door answers 429
// (LiveKit retries) and judges nobody, and the minute pass judges the room as it always has.
import { carrierConfigOfRow, readCarrierConfig, type CarrierConfigRead, type ListedCarrierRow, type LiveKitCredentials } from './carrierConfig.js';
import { createRateLimiter } from './authRateLimit.js';

export type DoorConfig = CarrierConfigRead<LiveKitCredentials>;

/** The minute pass lands a listing each minute: under this age the door reads nothing. */
export const LISTING_TTL_MS = 90_000;
/** A listing read that failed: the last listing answers for up to this age, then the door is 503 alike for every org. */
export const LISTING_STALE_MS = 5 * 60_000;
/** The soonest a failed listing read is tried again, whatever the traffic. */
export const LISTING_RETRY_MS = 5_000;
/** Signed joins judged per org a minute; past it 429. */
export const JOINS_PER_MINUTE = 600;

const UNREADABLE: DoorConfig = { state: 'unreadable', why: 'read_failed' };
const UNCONFIGURED: DoorConfig = { state: 'unconfigured' };

/** Listed twice (the key is unique per org, so never): that org reads its own row. */
const LISTED_TWICE = Symbol('listed twice');

interface Listing {
    /** When its read started, on the same count as the forgets (a later number saw every write a forget announced before it). */
    seq: number;
    at: number;
    rows: Map<string, unknown>;
    judged: Map<string, DoorConfig>;
}

let count = 0;
let listing: Listing | null = null;
let listingLoad: Promise<void> | null = null;
let listingTriedAt = Number.NEGATIVE_INFINITY;
/** Per org, the count at its last forget, while no listing that started after it has landed. */
const forgotAt = new Map<string, number>();
/** Per org, its own read after a forget: answers until a listing that started after it lands. */
const own = new Map<string, { seq: number; config: DoorConfig; until: number }>();
const ownLoads = new Map<string, Promise<DoorConfig>>();
const joinCeiling = createRateLimiter({ windowMs: 60_000, max: JOINS_PER_MINUTE, maxBuckets: 50_000 });

const keyOf = (organizationId: string) => organizationId.toLowerCase();

/** A listing read starts: its number, to hand back with what it read (holdLiveKitListing). */
export function beginLiveKitListing(): number {
    return ++count;
}

/** A listing read landed (the minute pass's, or the door's own). One that started before the listing held is dropped. */
export function holdLiveKitListing(started: number, listed: readonly ListedCarrierRow[], nowMs: number = Date.now()): void {
    if (listing !== null && listing.seq > started) return;
    const rows = new Map<string, unknown>();
    for (const { organizationId, row } of listed) {
        const key = keyOf(organizationId);
        rows.set(key, rows.has(key) ? LISTED_TWICE : row);
    }
    listing = { seq: started, at: nowMs, rows, judged: new Map() };
    for (const [org, at] of forgotAt) if (at < started) forgotAt.delete(org);
    for (const [org, read] of own) if (read.seq < started) own.delete(org);
}

/** The org's LiveKit settings were written: its next delivery reads them alone. Never throws. */
export function forgetLiveKitDoor(organizationId: string | null | undefined): void {
    if (!organizationId) return;
    const key = keyOf(organizationId);
    forgotAt.set(key, ++count);
    own.delete(key);
    ownLoads.delete(key);
}

async function loadListing(readListing: () => Promise<readonly ListedCarrierRow[] | null>, nowMs: number): Promise<void> {
    if (listingLoad) return listingLoad;
    listingTriedAt = nowMs;
    const started = beginLiveKitListing();
    const load = (async () => {
        try {
            const listed = await readListing();
            if (listed !== null) holdLiveKitListing(started, listed, nowMs);
        } catch {
            // The last listing answers while it may; the route's 503 past that.
        }
    })();
    listingLoad = load;
    try {
        await load;
    } finally {
        if (listingLoad === load) listingLoad = null;
    }
}

function ownRead(key: string, nowMs: number): Promise<DoorConfig> {
    const out = ownLoads.get(key);
    if (out) return out;
    const started = ++count;
    const load = readCarrierConfig(key, 'livekit').catch(() => UNREADABLE).then((config) => {
        const forgot = forgotAt.get(key) ?? 0;
        // A failed read answers for LISTING_RETRY_MS, as a failed listing read does: then the org is read again.
        const until = config.state === 'unreadable' ? nowMs + LISTING_RETRY_MS : Number.POSITIVE_INFINITY;
        if (forgot < started && (listing === null || listing.seq < started)) own.set(key, { seq: started, config, until });
        if (ownLoads.get(key) === load) ownLoads.delete(key);
        return config;
    });
    ownLoads.set(key, load);
    return load;
}

/**
 * The org's LiveKit settings as the door judges a delivery with: from memory, a listing read when the one held is too old, or the
 * org's own read after a write. `unreadable` only when nothing young enough could be read (the route's 503).
 */
export async function liveKitDoorConfig(
    organizationId: string, readListing: () => Promise<readonly ListedCarrierRow[] | null>, nowMs: number = Date.now(),
): Promise<DoorConfig> {
    const key = keyOf(organizationId);
    const mine = own.get(key);
    if (mine && (listing === null || mine.seq > listing.seq) && nowMs < mine.until) return mine.config;
    if (listing === null || nowMs - listing.at >= LISTING_TTL_MS) {
        if (listingLoad !== null || nowMs - listingTriedAt >= LISTING_RETRY_MS) await loadListing(readListing, nowMs);
    }
    const held = listing;
    if (held === null || nowMs - held.at >= LISTING_STALE_MS) return UNREADABLE;
    if ((forgotAt.get(key) ?? 0) > held.seq) return ownRead(key, nowMs);
    const row = held.rows.get(key);
    if (row === LISTED_TWICE) return ownRead(key, nowMs);
    if (row === undefined) return UNCONFIGURED;
    let config = held.judged.get(key);
    if (config === undefined) {
        config = carrierConfigOfRow('livekit', row);
        held.judged.set(key, config);
    }
    return config;
}

/** A signed join for the org: within its minute's ceiling, or the seconds until it opens. */
export function joinWithinCeiling(organizationId: string, nowMs: number = Date.now()): { ok: boolean; retryAfter: number } {
    return joinCeiling.check(keyOf(organizationId), nowMs);
}

/** Test-only: a fresh process. */
export function _resetLiveKitDoor(): void {
    count = 0;
    listing = null;
    listingLoad = null;
    listingTriedAt = Number.NEGATIVE_INFINITY;
    forgotAt.clear();
    own.clear();
    ownLoads.clear();
    joinCeiling._reset();
}
