/**
 * Intelligence: the reads' contract. Pure, type-only imports beside the parsers: the server's readers
 * (lib/db/intel/reads/**) build these shapes and the client lands them.
 *
 * The rules every read keeps.
 *   - STRICT. A failed read throws (the subset answers 500); never [], 0 or a confident empty, never safeFetch.
 *   - ORG-SCOPED at every query; people, places, feeds and markers hydrated by their own scoped reads into the
 *     allowlisted shapes below (never an embed of another module's rows).
 *   - CLEARANCE IN SQL: a record, an advisory, a bulletin or a task reaches a reader only when they clear it
 *     (lib/intelReader.ts: intel:manage, their own, or level and every marker), filtered in the query before the cap,
 *     so a page, a cursor or a meta never rests on a row the reader may not see.
 *   - What is withheld is said only on the dossier (a hatched row with its kind, level, date, a reason word and a generic
 *     grantor, and "N records above your clearance") and on the Index ("N subjects above your clearance", a count, never
 *     a list). Search, the request rail, recent records and the cached AI read drop withheld rows with NO count. Never on
 *     the bell, push, Discord, exports or the federation feed.
 *   - The assessment is lib/intelAssessment.ts's per-reader projection of the subject's ONE row.
 */
import type { ListMeta, PlatformLocationKind, WikiBacklink } from '../types.js';
import type { IntelAssessment } from './intelAssessment.js';
import type {
    IntelAdvisorySeverity, IntelConfidence, IntelRecordKind, IntelRecordOrigin, IntelReviewState, IntelSourceTier,
    IntelSubjectKind, IntelSureness, IntelTaskCloseReason, IntelTaskPriority, IntelWord,
} from './intelVocab.js';
import { INTEL_HANDLE_MAX } from './intelVocab.js';

// ── The ONE 404 per thing (missing, another org's, or nothing in it the reader may see) ─────────────────────────────

export type IntelGoneKind = 'subject' | 'record' | 'advisory';

export const INTEL_GONE_WORDS: Readonly<Record<IntelGoneKind, string>> = Object.freeze({
    subject: 'That file is not available.',
    record: 'That record is not available.',
    advisory: 'That advisory is not available.',
});

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A person as Intelligence names them: an allowlist rebuild, never a user row. */
export interface IntelPerson { id: number; name: string; avatarUrl: string | null }

/** A subject as every read names it. Never its handle key or anything the store keeps. */
export interface IntelSubjectRef { id: string; kind: IntelSubjectKind; handle: string }

/** A limiting marker the reader holds (or, for intel:manage, any), named. */
export interface IntelMarkerRef { id: number; name: string; code: string | null }

/** A catalogue place (platform_locations), or the text a filer typed when they picked none. */
export interface IntelPlace { key: number | null; name: string | null; path: string | null; text: string | null }

/** One Index row, exactly as intel_index_page answers it (the SQL's fields only; no arithmetic on this side). */
export interface IntelIndexRow {
    id: string;
    kind: IntelSubjectKind;
    handle: string;
    /** The word this reader is shown; null: not checked. */
    word: IntelWord | null;
    /** Only to a reader who clears every line the row draws on; null otherwise. */
    confidence: IntelConfidence | null;
    clearsAll: boolean;
    /** Records this reader clears (decision records only for a board reader). */
    records: number;
    lastAt: string | null;
    openAdvisory: boolean;
    /** When the word this reader sees next changes; only to a reader who clears the row, never under an override. */
    nextStepAt: string | null;
}

export interface IntelIndexFigures {
    /** Records this reader clears across the org (decision records for a board reader): page 1 only, else null. */
    records: number | null;
    hostile: number;
    underWatch: number;
    goingStale: number;
    total: number;
    awaiting: number;
    oldestAwaitingAt: string | null;
    filedWeek: number;
    filedWeekMembers: number;
    filedWeekSources: number;
}

export interface IntelIndexPage {
    intelIndex: IntelIndexRow[];
    intelIndexMeta: ListMeta;
    /** The next page's cursor, opaque (hand it back exactly); null on the last page. */
    intelIndexNext: string | null;
    /** Exact counts per word under every filter but the word (the quick row); CLEAR and TRUSTED only for a board reader. */
    intelIndexCounts: Partial<Record<IntelWord | 'not_checked', number>>;
    intelIndexFigures: IntelIndexFigures;
    /** Subjects above this reader's clearance: a count, never a list; no search or filter moves it. */
    intelIndexAbove: number;
    /** Only under a place filter: the catalogue place asked for (its name null when the catalogue no longer holds it). */
    intelIndexPlace?: { key: number; name: string | null; path: string | null };
}

/** A record this reader clears, as the dossier and the record page show it. */
export interface IntelRecordRow {
    id: string;
    subjectId: string | null;
    kind: IntelRecordKind;
    origin: IntelRecordOrigin;
    state: IntelReviewState;
    sureness: IntelSureness | null;
    level: number;
    markers: IntelMarkerRef[];
    summary: string;
    tags: string[];
    evidenceUrls: string[];
    place: IntelPlace | null;
    occurredAt: string | null;
    createdAt: string;
    /** Our member who filed it (null: a partner's, or a member since deleted). */
    filer: IntelPerson | null;
    /** The partner feed it came from, by its label. */
    sourceLabel: string | null;
    /** Was it the reader's own filing? */
    own: boolean;
    acceptedAt: string | null;
    acceptedBy: IntelPerson | null;
    /** Accepted by the member who filed it (the record says so). */
    acceptedByFiler: boolean;
    rejectedAt: string | null;
    rejectedReason: string | null;
    withdrawnAt: string | null;
    weightless: boolean;
    /** A v15 report's threat, frozen when 024 was pasted. */
    carriedThreat: string | null;
    /** The organisation the record puts its subject in (filed with it, edited onto it or Set affiliation), as typed; null or absent: none. */
    affiliatedOrg?: string | null;
    taskId: string | null;
    /** A request the record names: the request board's alone (null to anyone else). */
    requestId: string | null;
    bulletinId: string | null;
    endsAt: string | null;
}

/** Why a record is withheld from this reader: above their level, or under a caveat they do not hold. */
export type IntelWithheldReason = 'clearance' | 'caveat';

/**
 * A record (or advisory) the reader does not clear, on the dossier only: its kind, level, date, the reason word and a
 * generic grantor. NOTHING else: no id, no handle, no text, no author.
 */
export interface IntelWithheldRow {
    kind: IntelRecordKind | 'advisory';
    level: number;
    at: string;
    reason: IntelWithheldReason;
    grantor: 'intel_officer';
}

export interface IntelAdvisoryRow {
    id: string;
    subject: IntelSubjectRef | null;
    /** The handle as the advisory names it (v15 notes predate subjects). */
    handle: string;
    severity: IntelAdvisorySeverity;
    instruction: string | null;
    reason: string;
    /** v15's single notes field (the carried note), when there is one. */
    note: string | null;
    open: boolean;
    level: number;
    markers: IntelMarkerRef[];
    /** Ours (an officer issued it) or a partner's (credited to its feed, never to the member who synced it). */
    foreign: boolean;
    issuedBy: IntelPerson | null;
    sourceLabel: string | null;
    createdAt: string;
    reviewDueAt: string | null;
    closedAt: string | null;
    closedReason: string | null;
    closedBy: IntelPerson | null;
    own: boolean;
}

export interface IntelAdvisoryNote { id: number; content: string; createdAt: string; author: IntelPerson | null }

/** A reviewer's question on a record (`intel_record`): read by its filer and by verifiers; `answer` is null while it waits. */
export interface IntelRecordQuestion { id: number; question: string; askedAt: string; askedBy: IntelPerson | null; answer: string | null; answeredAt: string | null }

/** A question still waiting on one of the reader's own unverified reports (`intel_my_questions`, the filer's page). */
export interface IntelMyQuestion extends IntelRecordQuestion { report: { id: string; summary: string | null; filedAt: string } }

/** `intel_my_questions` answers at most this many waiting questions, oldest first; past it `cut` is true. */
export const INTEL_MY_QUESTIONS_MAX = 50;

/**
 * One of the reader's OWN filed reports or sightings (`intel_my_reports`, the filer's page) and what came of it, and nothing
 * else. Never its text (an officer may have edited it since), the subject it sits on now, its level or caveats, or who
 * decided it.
 */
export interface IntelMyReport {
    id: string;
    kind: 'report' | 'encounter';
    filedAt: string;
    state: IntelReviewState;
    /** The handle as it was filed (kept on the record; a move to another subject never changes it). */
    handle: string;
    /** Why it was rejected, on a rejected one alone: the officer writes it for the filer, who always reads it. */
    reason: string | null;
}

export interface IntelAdvisoryNotes {
    /** v15's single notes field, shown first as the carried note (read from the column, never copied). */
    carriedNote: string | null;
    notes: IntelAdvisoryNote[];
    notesMeta: ListMeta;
}

export type IntelBulletinSeverity = 'hostile' | 'caution' | 'watch';

export interface IntelBulletinRow {
    id: string;
    title: string;
    body: string;
    severity: IntelBulletinSeverity;
    /** v15's stored threat word. */
    threatLevel: string;
    location: string | null;
    level: number;
    markers: IntelMarkerRef[];
    durationMinutes: number;
    expiresAt: string;
    filedAt: string | null;
    live: boolean;
    renewals: number;
    /** Renewals since the last sighting: at BULLETIN_UNSIGHTED_RENEWALS only an officer (intel:verify) may renew. */
    renewalsUnsighted: number;
    lastRenewedAt: string | null;
    subject: IntelSubjectRef | null;
    author: IntelPerson | null;
    own: boolean;
    sharedWithAllies: boolean;
    fromAlly: { orgName: string | null } | null;
    createdAt: string;
}

export interface IntelTaskRow {
    id: string;
    question: string;
    detail: string | null;
    subject: IntelSubjectRef | null;
    place: IntelPlace | null;
    priority: IntelTaskPriority;
    windowStartsAt: string;
    windowEndsAt: string | null;
    level: number;
    postedBy: IntelPerson | null;
    postedAt: string;
    closedAt: string | null;
    closedReason: IntelTaskCloseReason | null;
    takers: number;
    takenByMe: boolean;
    /** Who took it (the Collection page's MemberChips): the first TAKERS_NAMED by when they took it; `takers` is the count. */
    takenBy: IntelPerson[];
    /**
     * The reports filed against it that this reader clears: in (waiting or accepted) and rejected (1l's "1 report in ·
     * 1 rejected"). Null when they could not be counted (the card says nothing, never a short count).
     */
    answers: { in: number; rejected: number } | null;
}

/** How many takers a task names (the count is `takers`). */
export const TAKERS_NAMED = 6;

/**
 * An open ask for eyes: only to a verifier (intel:verify), and only on a subject they can read (the ask names it, so
 * its readers are the subject's: `subjectReadableBy`). Never a count of the ones they cannot.
 */
export interface IntelEyesRow {
    id: string;
    subject: IntelSubjectRef;
    note: string;
    askedBy: IntelPerson | null;
    askedAt: string;
}

/** The open asks a verifier's Collection page reads, newest first. */
export const EYES_READ_MAX = 25;

export interface IntelSourceRow {
    id: string;
    tier: IntelSourceTier;
    /** A partner org (by id; its name when it is still on the platform), or one of our feeds. */
    partnerOrganizationId: string | null;
    partnerName: string | null;
    feed: { id: string; label: string } | null;
    setBy: IntelPerson | null;
    setAt: string;
    driftReason: string | null;
    driftedAt: string | null;
    agreementRate: number | null;
    agreementOverlap: number | null;
    agreementAt: string | null;
}

export interface IntelFeedRow {
    id: string;
    label: string;
    url: string;
    syncReports: boolean;
    syncWarrants: boolean;
    syncBulletins: boolean;
    inboundMaxClearance: number;
    lastSyncedAt: string | null;
    partnerOrganizationId: string | null;
    createdAt: string;
    /** The alliance whose agreement feeds it (the partner by name; null once that org left), or null for a manual feed. */
    alliance?: CredentialAlliance | null;
    /**
     * When the scheduled pull last recorded this feed (null; never), and how it ended (035's words; null with a time is an
     * outcome not known, never a good one). A held pull is recorded as `failed`.
     */
    lastPullAt?: string | null;
    lastPullOutcome?: 'ok' | 'failed' | 'refused' | null;
}

/** Which alliance a key or a feed belongs to, as Connections › Feeds and keys draws it. */
export interface CredentialAlliance { allianceId: string; partnerName: string | null }

/**
 * The wiki pages that link the subject, as THIS reader may read them: at most 10, the most recently updated first, a page they
 * may not read dropped in the server with no count. The meta is over the readable pages alone. Null when the reader does not
 * read the Wiki (no wiki:view, the Wiki off, a Client).
 */
export interface IntelCitedBy { pages: WikiBacklink[]; meta: ListMeta }

/** A subject's dossier head: everything but the chronology (its own paged read). */
export interface IntelSubjectFile {
    subject: IntelSubjectRef & { createdAt: string };
    assessment: IntelAssessment;
    /** The override's signer, when this reader is shown the override. */
    overrideBy: IntelPerson | null;
    /** Records (and advisories) this reader clears. */
    records: number;
    /** How many are above this reader's clearance. */
    above: number;
    /** The newest of those, hatched (kind, level, date, reason, grantor). */
    withheld: IntelWithheldRow[];
    withheldMeta: ListMeta;
    advisories: IntelAdvisoryRow[];
    advisoriesMeta: ListMeta;
    /** The newest bulletins on the subject (live or filed); the meta says when the read was cut. */
    bulletins: IntelBulletinRow[];
    bulletinsMeta: ListMeta;
    /** The open collection tasks on the subject; the meta says when the read was cut. */
    tasks: IntelTaskRow[];
    tasksMeta: ListMeta;
    watching: boolean;
    /**
     * The word's history as this reader may see it (a change whose cause they do not clear is left out), newest first and at
     * most INTEL_CHANGES_SHOWN, the log paged until that many or its end (at most INTEL_CHANGES_WALK_MAX rows): whole only when its
     * oldest is the first assessment (`from` null), else nothing older than its oldest change is known.
     */
    changes: Array<{ from: IntelWord | null; to: IntelWord; cause: string; at: string }>;
    /**
     * No move was sent beside a word this reader is shown, so the screen says earlier moves are not shown rather than
     * drawing the word as if it never moved. Decided from what the reader is shown alone, never from rows they may not see
     * (the file is the same with or without them); off the board a path that reads UNKNOWN throughout says nothing, and a
     * subject not checked says nothing. Absent reads as false.
     */
    changesCut?: boolean;
    /** The cached AI read, only when this reader clears everything it used. */
    aiRead: { summary: string; model: string; generatedAt: string } | null;
    /** Cited by: read only once the subject opens for this reader; null when they do not read the Wiki. */
    citedBy: IntelCitedBy | null;
}

/** The most changes of the word the subject file sends (`IntelSubjectFile.changes`); the screen says when the list is not whole. */
export const INTEL_CHANGES_SHOWN = 20;
/** The most rows of the change log one subject file walks for those moves (pages of 50) before it stops and says so. */
export const INTEL_CHANGES_WALK_MAX = 500;

export interface IntelPeek {
    subject: IntelSubjectRef;
    word: IntelWord | null;
    confidence: IntelConfidence | null;
    records: number;
    lastAt: string | null;
    /** The strongest open advisory this reader clears: what they are meant to do. */
    advisory: { severity: IntelAdvisorySeverity; instruction: string | null } | null;
    /**
     * The newest records this reader clears, each with its review state and who it is from, as the dossier's own rows say
     * them to this reader (`by`: our member who filed it, else the partner feed's label; null when neither is known).
     */
    latest: Array<{ id: string; kind: IntelRecordKind; summary: string; at: string; state: IntelReviewState; by: string | null }>;
}

export interface IntelWatchBoard {
    /** A page of the reader's pins (newest first, at most 25 read) they can still see something about; no meta (rows are left off after the read). */
    watching: IntelIndexRowLite[];
    /** The reader has more pins than this page read: about their own pins, never about what is withheld. */
    pinsCut: boolean;
    /** The oldest pin this page read, as the keyset `before` reads the next page from; null when no older pin is kept. */
    next: string | null;
    /** The officer's column: only for intel:verify (the queue) or warrant:manage (reviews due); null to anyone else. */
    needsYou: { awaiting: number | null; reviewsDue: number | null } | null;
}

export interface IntelIndexRowLite { id: string; kind: IntelSubjectKind; handle: string; word: IntelWord | null }

// ── Paging and filters (every value shape-checked before it reaches a filter) ──────────────────────────────────────

export const INTEL_PAGE_SIZES = [25, 50, 100] as const;
export const INTEL_PAGE_DEFAULT = 25;
/** The review queue pages in fifties (the plan). */
export const INTEL_QUEUE_PAGE = 50;

/** The page size asked for (one of the kit's), the default when none, or null: a 400. */
export function parseIntelPageSize(raw: unknown): number | null {
    if (raw === undefined || raw === null || raw === '') return INTEL_PAGE_DEFAULT;
    if (typeof raw !== 'string' || !/^[0-9]{1,3}$/.test(raw)) return null;
    const n = Number(raw);
    return (INTEL_PAGE_SIZES as readonly number[]).includes(n) ? n : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isIntelUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** A keyset over (instant, uuid): every row before it, newest first. Opaque on the wire (base64url of `at|id`). */
export interface IntelKeyset { at: string; id: string }

const toB64Url = (s: string): string => {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64Url = (s: string): string | null => {
    if (!/^[A-Za-z0-9_-]{1,600}$/.test(s)) return null;
    try {
        const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return null;
    }
};

/** An instant as Postgres writes one (kept VERBATIM: a JavaScript Date would drop its microseconds and lose ties). */
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
export const isPgInstant = (v: unknown): v is string => typeof v === 'string' && INSTANT_RE.test(v) && Number.isFinite(Date.parse(v.replace(' ', 'T')));

export function encodeKeyset(k: IntelKeyset): string {
    return toB64Url(`${k.at}|${k.id}`);
}

/** A cursor back from the client: null when none was sent, 'bad' when it is not one of ours. */
export function decodeKeyset(raw: unknown): IntelKeyset | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') return 'bad';
    const text = fromB64Url(raw);
    if (text === null) return 'bad';
    const bar = text.lastIndexOf('|');
    if (bar < 0) return 'bad';
    const at = text.slice(0, bar);
    const id = text.slice(bar + 1);
    return isPgInstant(at) && isIntelUuid(id) ? { at, id: id.toLowerCase() } : 'bad';
}

/** The Index's cursor (intel_index_page's `next`): its rank, its `last` EXACTLY as the SQL wrote it, and its id. */
export interface IntelIndexCursor { rank: number; last: string | null; id: string }

export function encodeIndexCursor(c: IntelIndexCursor): string {
    return toB64Url(JSON.stringify([c.rank, c.last, c.id]));
}

export function decodeIndexCursor(raw: unknown): IntelIndexCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') return 'bad';
    const text = fromB64Url(raw);
    if (text === null) return 'bad';
    let v: unknown;
    try { v = JSON.parse(text); } catch { return 'bad'; }
    if (!Array.isArray(v) || v.length !== 3) return 'bad';
    const [rank, last, id] = v as unknown[];
    if (typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank < 1 || rank > 7) return 'bad';
    if (!(last === null || isPgInstant(last))) return 'bad';
    if (!isIntelUuid(id)) return 'bad';
    return { rank, last: last as string | null, id: (id as string).toLowerCase() };
}

/**
 * A subject's Associates (v15's Known Members and Affiliations): an org's people and a person's orgs, as our ACCEPTED
 * records the reader clears name them (`affiliated_org` matched to an org subject's handle_key; decision records never). A
 * row is a subject the reader may open (the Index's listing rule), with its one word and how many of those records link the
 * two; one the reader may not open is only counted, never named.
 */
export interface IntelAssociate {
    subject: IntelSubjectRef;
    word: IntelWord | null;
    /** The reader's cleared, accepted records that link the two subjects. */
    records: number;
}

/**
 * An org a person's cleared, accepted records name that is not a row on their Affiliations: only the name those records
 * already show this reader, never whether a file for it exists (an org with no file and one the reader may not open read alike).
 */
export interface IntelNamedOrg { handle: string; records: number }
/** Names one answer carries at most (`more` counts the rest). */
export const INTEL_NAMED_ORGS_MAX = 25;

/**
 * By place: per catalogue place, the records the reader clears, whatever their review state (the Index's place filter matches the same set;
 * never a decision record, a blocked source's or one the reader does not clear), how many of them were seen in the last
 * INTEL_PLACE_RECENT_DAYS days, and how many subjects they name. `here` counts what was filed at the place itself (the Index's place filter
 * matches exactly that), `within` adds every place under it in the catalogue (parent_id). Only places with a record at or under them are
 * listed. Every count is exact or the whole read fails: never a 0 for a count that could not be read.
 */
export const INTEL_PLACE_RECENT_DAYS = 7;
export interface IntelPlaceCounts { records: number; recent: number; subjects: number }
const INTEL_PLACE_KINDS: readonly PlatformLocationKind[] = ['star_system', 'orbit', 'planet', 'moon', 'space_station', 'city', 'outpost', 'poi'];
/** A place's kind as the catalogue names it, or null for anything else (never guessed). */
export const intelPlaceKindOf = (v: unknown): PlatformLocationKind | null =>
    (typeof v === 'string' && (INTEL_PLACE_KINDS as readonly string[]).includes(v) ? v as PlatformLocationKind : null);
export interface IntelPlaceRow {
    key: number;
    /** The catalogue's name and path; null when the catalogue no longer holds the place. */
    name: string | null;
    path: string | null;
    /** The catalogue's kind (platform_locations.kind); null when the catalogue no longer holds the place or names another. */
    kind: PlatformLocationKind | null;
    /** The listed place this one sits under (null: a top of the tree). */
    parentKey: number | null;
    here: IntelPlaceCounts;
    within: IntelPlaceCounts;
}

/**
 * The Associates order's keyset: most records first, then the handle (lower-cased), then the id. The cursor carries all
 * three, the key being the last shown row's own handle lower-cased, so the read positions on the cursor alone and never
 * looks a subject up for it (a lookup by id would answer with a subject the reader may not open: an oracle). A key is at
 * most twice INTEL_HANDLE_MAX code points (lower-casing may lengthen a handle; never more than twice).
 */
export interface IntelAssociatesCursor { records: number; key: string; id: string }
const ASSOCIATES_KEY_MAX = INTEL_HANDLE_MAX * 2;

export function encodeAssociatesCursor(c: IntelAssociatesCursor): string {
    return toB64Url(JSON.stringify([c.records, c.key, c.id]));
}

export function decodeAssociatesCursor(raw: unknown): IntelAssociatesCursor | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') return 'bad';
    const text = fromB64Url(raw);
    if (text === null) return 'bad';
    let v: unknown;
    try { v = JSON.parse(text); } catch { return 'bad'; }
    if (!Array.isArray(v) || v.length !== 3) return 'bad';
    const [records, key, id] = v as unknown[];
    if (typeof records !== 'number' || !Number.isSafeInteger(records) || records < 0) return 'bad';
    if (typeof key !== 'string' || key === '' || [...key].length > ASSOCIATES_KEY_MAX) return 'bad';
    if (!isIntelUuid(id)) return 'bad';
    return { records, key, id: (id as string).toLowerCase() };
}

/** The Index's filters, each checked; a value that is not one of these is a 400 (never silently dropped). */
export interface IntelIndexFilters {
    q: string | null;
    words: Array<IntelWord | 'not_checked'> | null;
    kind: IntelSubjectKind | null;
    tag: string | null;
    advisory: boolean | null;
    decaying: boolean | null;
    source: 'own' | 'foreign' | null;
    place: number | null;
}

export const INTEL_SEARCH_MAX = 80;
export const INTEL_TAG_MAX = 50;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

export const INTEL_FILTER_WORDS = {
    q: 'Search with plain text, 80 characters at most.',
    words: 'Choose assessment words from the list.',
    kind: 'Choose people or organisations.',
    tag: 'A tag is plain text, 50 characters at most.',
    yesNo: 'Choose yes or no.',
    source: 'Choose our own or partners.',
    place: 'Choose a place from the catalogue.',
} as const;

const WORDS_OK: ReadonlySet<string> = new Set(['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted', 'not_checked']);

const yesNo = (raw: string | undefined): boolean | null | 'bad' => (raw === undefined || raw === '' ? null : raw === 'yes' ? true : raw === 'no' ? false : 'bad');

/** Parse the Index's query. `board` limits the words a reader may ask for (CLEAR and TRUSTED are the board's). */
export function parseIndexFilters(get: (name: string) => string | undefined, board: boolean): IntelIndexFilters | { problem: string } {
    const qRaw = get('q');
    let q: string | null = null;
    if (qRaw !== undefined) {
        if (CONTROL_RE.test(qRaw)) return { problem: INTEL_FILTER_WORDS.q };
        const t = qRaw.trim();
        if (Array.from(t).length > INTEL_SEARCH_MAX) return { problem: INTEL_FILTER_WORDS.q };
        q = t === '' ? null : t;
    }
    const wRaw = get('word');
    let words: IntelIndexFilters['words'] = null;
    if (wRaw !== undefined && wRaw !== '') {
        const list = wRaw.split(',');
        if (list.length > 7 || list.some((w) => !WORDS_OK.has(w) || (!board && (w === 'clear' || w === 'trusted')))) return { problem: INTEL_FILTER_WORDS.words };
        words = [...new Set(list)] as IntelIndexFilters['words'];
    }
    const kRaw = get('kind');
    if (kRaw !== undefined && kRaw !== '' && kRaw !== 'person' && kRaw !== 'org') return { problem: INTEL_FILTER_WORDS.kind };
    const tRaw = get('tag');
    let tag: string | null = null;
    if (tRaw !== undefined && tRaw !== '') {
        if (CONTROL_RE.test(tRaw) || Array.from(tRaw).length > INTEL_TAG_MAX) return { problem: INTEL_FILTER_WORDS.tag };
        tag = tRaw;
    }
    const advisory = yesNo(get('advisory'));
    const decaying = yesNo(get('decaying'));
    if (advisory === 'bad' || decaying === 'bad') return { problem: INTEL_FILTER_WORDS.yesNo };
    const sRaw = get('source');
    if (sRaw !== undefined && sRaw !== '' && sRaw !== 'own' && sRaw !== 'foreign') return { problem: INTEL_FILTER_WORDS.source };
    const pRaw = get('place');
    let place: number | null = null;
    if (pRaw !== undefined && pRaw !== '') {
        if (!/^[1-9][0-9]{0,15}$/.test(pRaw) || !Number.isSafeInteger(Number(pRaw))) return { problem: INTEL_FILTER_WORDS.place };
        place = Number(pRaw);
    }
    return {
        q, words,
        kind: kRaw === 'person' || kRaw === 'org' ? kRaw : null,
        tag, advisory, decaying,
        source: sRaw === 'own' || sRaw === 'foreign' ? sRaw : null,
        place,
    };
}

/** The advisory list's states. */
export const INTEL_ADVISORY_STATES = ['open', 'closed', 'all'] as const;
export type IntelAdvisoryState = typeof INTEL_ADVISORY_STATES[number];
export const isIntelAdvisoryState = (v: unknown): v is IntelAdvisoryState => typeof v === 'string' && (INTEL_ADVISORY_STATES as readonly string[]).includes(v);

/** The bulletin list's states: running now, or filed (ended, or run out). */
export const INTEL_BULLETIN_STATES = ['live', 'filed'] as const;
export type IntelBulletinState = typeof INTEL_BULLETIN_STATES[number];
export const isIntelBulletinState = (v: unknown): v is IntelBulletinState => typeof v === 'string' && (INTEL_BULLETIN_STATES as readonly string[]).includes(v);

/** The task list's states. */
export const INTEL_TASK_STATES = ['open', 'closed'] as const;
export type IntelTaskState = typeof INTEL_TASK_STATES[number];
export const isIntelTaskState = (v: unknown): v is IntelTaskState => typeof v === 'string' && (INTEL_TASK_STATES as readonly string[]).includes(v);

// ── The retired reads (a stale tab gets words, never []) ──────────────────────────────────────────────────────────

export const RETIRED_INTEL_SUBSET_WORDS = {
    intel: 'Intelligence was updated. Reload to see it.',
    advisory: 'Caution notes are advisories in Intelligence now. Reload to open them.',
} as const;
