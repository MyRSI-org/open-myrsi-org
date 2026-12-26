// What a partner's feed may put in OUR rows. A feed is another server's JSON: every field is whatever that server says, so each
// is read into the shape a local writer would have stored, or is nothing. Pure: no store. lib/db/intel.ts syncOneFeed is the
// only caller; a bulletin's window and expiry are lib/intelVocab.ts's.

import { INTEL_ADVISORY_REASON_MAX, INTEL_HANDLE_MAX, SEVERITY_OF_WARRANT_ACTION, BULLETIN_SEVERITIES } from './intelVocab.js';
import { stripHtml, stripHtmlSingleLine } from './textSanitize.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const oneOf = <T extends string>(all: readonly T[], raw: unknown): T | null => (typeof raw === 'string' && (all as readonly string[]).includes(raw) ? raw as T : null);

const WARRANT_STATUSES = ['Active', 'Claimed', 'Cancelled', 'Standing'] as const;
const WARRANT_ACTIONS = Object.keys(SEVERITY_OF_WARRANT_ACTION) as (keyof typeof SEVERITY_OF_WARRANT_ACTION)[];
const SUBJECT_TYPES = ['Person', 'Organization'] as const;
const THREAT_LEVELS = ['None', 'Low', 'Medium', 'High', 'Critical'] as const;

/** The oldest instant a feed may date a record: before the game, so anything older is a broken clock. */
const OLDEST_MS = Date.UTC(2010, 0, 1);
/** The most a partner's reward may read (the column is a bigint; the screen is not). */
const REWARD_MAX = 1_000_000_000_000;
const FEED_TAG_MAX = 50;
const FEED_TAGS_MAX = 25;
const FEED_ID_MAX = 100;

/** When the partner says it was written: a real instant, never in the future; anything else is now. */
export function feedInstantOf(raw: unknown, nowMs: number): string {
    const t = typeof raw === 'string' && raw.length <= 64 ? Date.parse(raw) : NaN;
    return new Date(Number.isFinite(t) && t >= OLDEST_MS ? Math.min(t, nowMs) : nowMs).toISOString();
}

/** The partner's own id for a record (a text column): one short line, or nothing. */
export function feedExternalIdOf(raw: unknown): string | null {
    const id = stripHtmlSingleLine(typeof raw === 'number' ? String(raw) : raw, FEED_ID_MAX + 1);
    return id !== '' && id.length <= FEED_ID_MAX ? id : null;
}

/**
 * A record's level: none sent is 0 (v15 partners send none), a whole number of 0 or more is itself (the feed's ceiling decides it),
 * and anything else is null: a level nobody can read is never written as one everybody may.
 */
export function feedLevelOf(raw: unknown): number | null {
    if (raw === undefined || raw === null) return 0;
    const n = typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : raw;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function feedTagsOf(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const tags = new Set<string>();
    for (const t of raw.slice(0, FEED_TAGS_MAX * 4)) {
        const tag = stripHtmlSingleLine(t, FEED_TAG_MAX);
        if (tag !== '') tags.add(tag);
        if (tags.size === FEED_TAGS_MAX) break;
    }
    return [...tags];
}

/** Person or Organization; null for anything else, and the record is refused: a guess would file it on the wrong subject. */
export const feedSubjectTypeOf = (raw: unknown): (typeof SUBJECT_TYPES)[number] | null => oneOf(SUBJECT_TYPES, raw);

/** A partner's threat level, as theirs; an unknown word is None. */
export const feedThreatLevelOf = (raw: unknown): (typeof THREAT_LEVELS)[number] => oneOf(THREAT_LEVELS, raw) ?? 'None';

/** A bulletin's severity (a free-text column): v15's five or v16's three; an unknown word is Medium, v15's default. */
export const feedBulletinThreatOf = (raw: unknown): string => oneOf([...THREAT_LEVELS, ...BULLETIN_SEVERITIES], raw) ?? 'Medium';

export interface FeedAdvisory {
    target_rsi_handle: string;
    reason: string;
    action: (typeof WARRANT_ACTIONS)[number];
    uec_reward: number;
    status: (typeof WARRANT_STATUSES)[number];
    created_at: string;
    external_id: string | null;
}

/** A partner's advisory as our columns (level and caveats are never taken: it lands at level 0), or null with no subject or no reason. */
export function feedAdvisoryOf(raw: unknown, nowMs: number): FeedAdvisory | null {
    if (!raw || typeof raw !== 'object') return null;
    const w = raw as Record<string, unknown>;
    const handle = stripHtmlSingleLine(w.target_rsi_handle, INTEL_HANDLE_MAX);
    const reason = stripHtml(w.reason, INTEL_ADVISORY_REASON_MAX);
    if (handle === '' || reason === '') return null;
    const reward = typeof w.uec_reward === 'number' && Number.isFinite(w.uec_reward) ? Math.min(Math.max(Math.trunc(w.uec_reward), 0), REWARD_MAX) : 0;
    return {
        target_rsi_handle: handle,
        reason,
        // An unknown action or status reads as the least of each: caution, open.
        action: oneOf(WARRANT_ACTIONS, w.action) ?? 'Caution',
        uec_reward: reward,
        status: oneOf(WARRANT_STATUSES, w.status) ?? 'Active',
        created_at: feedInstantOf(w.created_at || w.issued_at, nowMs),
        external_id: typeof w.id === 'string' && UUID_RE.test(w.id) ? w.id.toLowerCase() : null,
    };
}

/** The same record by its words: the partner's, cleaned, against a stored one from before it was. */
export function sameFeedReason(stored: unknown, reason: string): boolean {
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    return typeof stored === 'string' && norm(stripHtml(stored, INTEL_ADVISORY_REASON_MAX)) === norm(reason);
}

/** The most records of one list (reports, advisories, bulletins) one pull takes. */
export const FEED_IMPORT_LIST_CAP = 1000;

/** When a partner's record was written, as an instant (ms), or NaN when it cannot be read (the advisory's own fallback too). */
function feedRecordTimeOf(raw: unknown): number {
    if (!raw || typeof raw !== 'object') return Number.NaN;
    const r = raw as Record<string, unknown>;
    const v = r.created_at || r.issued_at;
    const t = typeof v === 'string' && v.length <= 64 ? Date.parse(v) : Number.NaN;
    return Number.isFinite(t) && t >= OLDEST_MS ? t : Number.NaN;
}

export interface FeedListsCut<R, W, B> {
    reports: R[];
    warrants: W[];
    bulletins: B[];
    /** A list was over FEED_IMPORT_LIST_CAP: this pull takes part, and says so. */
    capped: boolean;
    /** The instant the pull took every list up to: the cursor the next pull carries on from. Null: not cut, or no instant to cut at. */
    cutAt: string | null;
}

/**
 * No list of one pull holds more than FEED_IMPORT_LIST_CAP records. When one is longer, the pull takes every list's records
 * written up to ONE instant (`cutAt`): the oldest of the long list's records up to the cap, never parting the records of one
 * instant (an instant that alone fills the cap is taken whole), and the same instant for the other lists, so the cursor set to it
 * skips nothing and the partner offers nothing taken again (the source sends what was written after it). A record whose time
 * cannot be read waits for a pull that is not cut. A long list with no readable time cannot be cut: its first records up to the
 * cap are taken and the cursor stays (`cutAt` null).
 */
export function cutFeedLists<R, W, B>(lists: { reports: R[]; warrants: W[]; bulletins: B[] }, cap: number = FEED_IMPORT_LIST_CAP): FeedListsCut<R, W, B> {
    const all = [lists.reports, lists.warrants, lists.bulletins] as unknown[][];
    if (all.every((l) => l.length <= cap)) return { ...lists, capped: false, cutAt: null };
    let cut = Number.POSITIVE_INFINITY;
    for (const list of all) {
        if (list.length <= cap) continue;
        const times = list.map(feedRecordTimeOf).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
        if (times.length === 0) continue;
        let last = Math.min(cap, times.length) - 1;
        if (last + 1 < times.length && times[last + 1] === times[last]) {
            let before = last;
            while (before >= 0 && times[before] === times[last]) before--;
            if (before >= 0) last = before;
        }
        cut = Math.min(cut, times[last]);
    }
    if (!Number.isFinite(cut)) {
        return { reports: lists.reports.slice(0, cap), warrants: lists.warrants.slice(0, cap), bulletins: lists.bulletins.slice(0, cap), capped: true, cutAt: null };
    }
    const upTo = <T>(list: T[]): T[] => list.filter((r) => feedRecordTimeOf(r) <= cut);
    return { reports: upTo(lists.reports), warrants: upTo(lists.warrants), bulletins: upTo(lists.bulletins), capped: true, cutAt: new Date(cut).toISOString() };
}

/** The most partner feeds one org holds: an add past it is refused, and a sync reads no more (the scheduled pull's cap). */
export const TRUSTED_FEEDS_PER_ORG_MAX = 200;
/** An add past TRUSTED_FEEDS_PER_ORG_MAX. */
export const FEED_LIMIT_WORDS = `An organization holds at most ${TRUSTED_FEEDS_PER_ORG_MAX} partner feeds. Delete one you no longer use, then add this one.`;

/**
 * The most a feed's answer may hold before it is parsed: its containers and separators (`{`, `[` and `,` outside a string), and
 * how deep it nests. A pull takes at most FEED_IMPORT_LIST_CAP records of each of three lists, each a few dozen of these, so the
 * bound is many times a full pull; an answer of empty objects, which grows in the heap twenty times its size, is far past it.
 */
export const FEED_JSON_ELEMENTS_MAX = 200_000;
export const FEED_JSON_DEPTH_MAX = 32;

/**
 * Whether a feed's answer is inside FEED_JSON_ELEMENTS_MAX and FEED_JSON_DEPTH_MAX, read in one pass over its characters before
 * JSON.parse builds anything (a string's own characters, escapes included, are never counted). It does not check the JSON:
 * JSON.parse does, after.
 */
export function feedJsonWithinBounds(body: string, maxElements: number = FEED_JSON_ELEMENTS_MAX, maxDepth: number = FEED_JSON_DEPTH_MAX): boolean {
    let elements = 0;
    let depth = 0;
    let inString = false;
    for (let i = 0; i < body.length; i++) {
        const c = body.charCodeAt(i);
        if (inString) {
            if (c === 0x5c) i += 1;            // \ escapes the next character
            else if (c === 0x22) inString = false;
            continue;
        }
        if (c === 0x22) { inString = true; continue; }
        if (c === 0x7b || c === 0x5b) {       // { [
            depth += 1;
            if (depth > maxDepth) return false;
            elements += 1;
        } else if (c === 0x7d || c === 0x5d) { // } ]
            depth -= 1;
        } else if (c === 0x2c) {               // ,
            elements += 1;
        } else continue;
        if (elements > maxElements) return false;
    }
    return true;
}

/**
 * What an outside feed's failed fetch tells the officer: one of these fixed lines, never the error's own message. A Node, DNS
 * or TLS message is another service's words (a host the platform's resolver knows, an address and port, the far end's
 * certificate names), so the server would be a probe of its own view of the network. A name that does not resolve and one
 * that resolves to a private address read alike, as do a refused connection, a reset and a failed handshake.
 */
export const FEED_FETCH_FAILURE_WORDS = {
    address: 'Feed fetch failed: the feed address is not allowed. Use a public https address.',
    redirect: 'Feed fetch failed: the partner answered with a redirect, which is never followed. Use the feed\'s own address.',
    tooLarge: 'Feed fetch failed: the partner\'s answer was larger than one pull may take.',
    timedOut: 'Feed fetch failed: the partner did not answer in time.',
    unreachable: 'Feed fetch failed: the partner could not be reached.',
} as const;

/** The fixed line for a fetch that threw (safeShardFetch): sorted on our own guard's messages alone, anything else unreachable. */
export function feedFetchFailureWords(e: unknown): string {
    const message = e instanceof Error ? e.message : '';
    if (message.startsWith('Shard URL ')) return FEED_FETCH_FAILURE_WORDS.address;
    if (message.startsWith('Shard returned a redirect')) return FEED_FETCH_FAILURE_WORDS.redirect;
    if (message.startsWith('Shard response exceeded size limit')) return FEED_FETCH_FAILURE_WORDS.tooLarge;
    if (message.startsWith('Shard request timed out')) return FEED_FETCH_FAILURE_WORDS.timedOut;
    return FEED_FETCH_FAILURE_WORDS.unreachable;
}
