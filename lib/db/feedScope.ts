// =============================================================================
// The feed's scope
// =============================================================================
// Called inside serveFeed (lib/db/feedGate.ts), so the HTTP handler and the same-platform sync share ONE scope:
//   - resolveFeedScope: is the key an ALLIANCE key (api_keys.alliance_id set, OR named by an org_alliances credential
//     column), and if so, its org's agreement with that partner. None, unsigned or withdrawn, a pair that is not an Active
//     Alliance or any inconsistency between the key and its pair is `refused`: 403 "No sharing agreement.", nothing served.
//     resolveFeedScopeOfKey is the same verdict for the row verifyApiKey accepted on this serve (both doors hand it in), so
//     the key is not read twice; the pairs, the agreement and our reading are read on every serve all the same.
//   - decideRecord (pure): one record's outcome under the scope: sent (places_stripped when a place was cut), or withheld
//     with ONE reason. A report whose subject is our live member or Client is never served on ANY key, a manual one
//     included; manual keys keep the org's ceiling (intelSharingConfig) and nothing else of an agreement.
//   - reportsNamingOurPeople / subjectWordsOf: the reads the rules need, each org-scoped and STRICT (a failed or cut read
//     throws: the pull fails closed, never an over-share).
//   - FeedGateFacts: the scheduled pull may hand in the agreement and our reading as it read them for a chunk of feeds at most 60 s earlier
//     (lib/db/sweeps/federationFacts.ts). A fact it does not hold is read here as on every serve. Either way the row goes through the SAME
//     checks and pure deciders (pairsVerdict, partnerOfPair, agreementVerdict, scopeVerdict), so the HTTP door and the scheduled pull cannot
//     judge one row two ways (tests/feedGateTwoDoorParity.test.ts). The pairs naming the key are read on every serve on both doors: the key
//     is known only once verifyApiKey has run.
// The client is injected (the callers' suites mock different layers, as feedGate's own comment says), so nothing here
// imports the service client.

import { INTEL_WORDS, type IntelWord } from '../intelVocab.js';
import { wordAt } from '../intelStanding.js';
import { escapeLikePattern, quoteFilterValue } from '../pgrest.js';
import type { ShareOutcome, ShareReason, ShareRecordKind } from '../alliances.js';

/** The slice of a PostgREST builder the feed path uses (rows untyped at this edge; each read narrows them by hand). */
export interface FeedQuery extends PromiseLike<{ data: unknown; error: unknown }> {
    eq(column: string, value: string | number | boolean): FeedQuery;
    in(column: string, values: readonly (string | number)[]): FeedQuery;
    is(column: string, value: null): FeedQuery;
    or(filters: string): FeedQuery;
    order(column: string, options?: { ascending?: boolean }): FeedQuery;
    limit(count: number): FeedQuery;
    maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
}
export interface FeedTable {
    select(columns: string): FeedQuery;
    upsert(rows: readonly Record<string, unknown>[], options: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<{ error: unknown }>;
}
export interface FeedClient {
    from(table: string): FeedTable;
}

/** What an agreement sends (alliance_sharing), as the feed applies it. */
export interface FeedAgreement {
    readonly sendAdvisories: boolean;
    readonly sendReports: boolean;
    readonly sendBulletins: boolean;
    readonly sendPlaces: boolean;
    readonly reportWords: readonly IntelWord[];
    readonly ceiling: number;
}

export type FeedScope =
    | { readonly kind: 'manual' }
    | {
        readonly kind: 'alliance'; readonly keyId: string; readonly allianceId: string; readonly partnerOrgId: string; readonly agreement: FeedAgreement;
        /** Our reading of the partner is Avoid: no caveated record is sent (decideRecord). */
        readonly avoid?: boolean;
    };
export type FeedScopeVerdict = FeedScope | { readonly kind: 'refused' };

export const MANUAL_FEED_SCOPE: FeedScope = Object.freeze({ kind: 'manual' });
const REFUSED: FeedScopeVerdict = Object.freeze({ kind: 'refused' });

/** The wire's words when an alliance key has no live agreement. */
export const NO_SHARING_AGREEMENT_WORDS = 'No sharing agreement.';

/** A read the scope cannot do without: opaque to the partner, the cause logged by the caller. */
export class FeedScopeUnavailable extends Error {
    constructor(what: string) { super(`Feed scope unavailable: ${what}`); this.name = 'FeedScopeUnavailable'; }
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

function rowsOf(res: { data: unknown; error: unknown }, what: string): Row[] {
    if (res.error) throw new FeedScopeUnavailable(what);
    if (res.data === null || res.data === undefined) return [];
    if (!Array.isArray(res.data)) throw new FeedScopeUnavailable(what);
    return res.data as Row[];
}
function oneOf(res: { data: unknown; error: unknown }, what: string): Row | null {
    if (res.error) throw new FeedScopeUnavailable(what);
    if (res.data === null || res.data === undefined) return null;
    if (typeof res.data !== 'object' || Array.isArray(res.data)) throw new FeedScopeUnavailable(what);
    return res.data as Row;
}

const PAIR_COLS = 'id, org_a_id, org_b_id, status, type, org_a_api_key_id, org_b_api_key_id';
/** An agreement as the feed reads it (the serve's own read and the scheduled pull's set read name the same columns). */
export const AGREEMENT_COLS = 'partner_org_id, state, send_advisories, send_reports, send_bulletins, send_places, report_words, ceiling';
/** Our reading of a partner as the feed reads it. */
export const READING_COLS = 'reading';

/** One fact as a read answered it (a row, or null for none). */
export interface FeedFact { readonly data: unknown; readonly error: null }

/**
 * Facts the scheduled pull read for a chunk of feeds: each answers the row the serve's own read would (`{ data: null }`:
 * none), or `undefined` when it does not hold it (not covered, older than 60 s, a set read that failed or came back full,
 * or two rows where the read allows one): then the serve reads it itself, as the HTTP door always does. The key and the
 * pairs naming it are never facts: they are read per serve.
 */
export interface FeedGateFacts {
    /** The source org's row (`subscription_status, suspended_at, features`). */
    org(organizationId: string): Promise<FeedFact | undefined>;
    /** `organizationId`'s agreement on `allianceId` (AGREEMENT_COLS). */
    agreement(organizationId: string, allianceId: string): Promise<FeedFact | undefined>;
    /** `organizationId`'s reading of `partnerOrgId` (READING_COLS). */
    reading(organizationId: string, partnerOrgId: string): Promise<FeedFact | undefined>;
}

const isWord = (v: unknown): v is IntelWord => typeof v === 'string' && (INTEL_WORDS as readonly string[]).includes(v);

/** An agreement row as the feed applies it; anything malformed is null (refused, never a guessed scope). */
function agreementOf(row: Row): FeedAgreement | null {
    const bools = [row.send_advisories, row.send_reports, row.send_bulletins, row.send_places];
    if (!bools.every((b) => typeof b === 'boolean')) return null;
    if (!Array.isArray(row.report_words) || !row.report_words.every(isWord)) return null;
    const ceiling = row.ceiling;
    if (typeof ceiling !== 'number' || !Number.isSafeInteger(ceiling) || ceiling < 0) return null;
    return {
        sendAdvisories: row.send_advisories as boolean,
        sendReports: row.send_reports as boolean,
        sendBulletins: row.send_bulletins as boolean,
        sendPlaces: row.send_places as boolean,
        reportWords: Object.freeze([...(row.report_words as IntelWord[])]),
        ceiling,
    };
}

/**
 * The key's scope. A manual key (no alliance on it and none naming it) is `manual`. An alliance key reads ITS org's
 * agreement for that alliance; it serves only while the pair is an Active Alliance with this org as a party, the key is
 * this org's side of it, and the agreement is `live` for that partner. Everything else is `refused`. A failed read throws
 * (FeedScopeUnavailable): the caller answers "unavailable", never a manual scope.
 */
export async function resolveFeedScope(client: FeedClient, keyId: string, organizationId: string | undefined, facts?: FeedGateFacts): Promise<FeedScopeVerdict> {
    if (!organizationId) throw new Error('resolveFeedScope: organizationId is required');
    if (!str(keyId)) return REFUSED;
    const key = oneOf(await client.from('api_keys').select('id, organization_id, alliance_id')
        .eq('id', keyId).eq('organization_id', organizationId).maybeSingle(), 'the key');
    if (!key) return REFUSED;
    return scopeOfKeyRow(client, keyId, str(key.alliance_id), organizationId, facts);
}

/** A partner key as verifyApiKey accepted it on this serve (revocation, expiry and scopes read then): its id, org and stamp. */
export interface VerifiedFeedKey { readonly id: string; readonly organization_id: string; readonly alliance_id: string | null }

/**
 * resolveFeedScope for a key the caller verified on this serve (`verifyApiKey`, which reads the row with its alliance stamp):
 * the same verdict, without reading the key a second time. A key of another org is `refused`. A row that does not say
 * whether it is stamped (no `alliance_id` on it at all) is read as resolveFeedScope reads it, never taken as unstamped.
 */
export async function resolveFeedScopeOfKey(client: FeedClient, key: VerifiedFeedKey, organizationId: string | undefined, facts?: FeedGateFacts): Promise<FeedScopeVerdict> {
    if (!organizationId) throw new Error('resolveFeedScopeOfKey: organizationId is required');
    const keyId = str(key.id);
    if (!keyId || key.organization_id !== organizationId) return REFUSED;
    const stamp: unknown = (key as { alliance_id?: unknown }).alliance_id;
    if (stamp !== null && typeof stamp !== 'string') return resolveFeedScope(client, keyId, organizationId, facts);
    return scopeOfKeyRow(client, keyId, str(stamp), organizationId, facts);
}

// ── The pure deciders: every scope is judged by these from the rows, whichever door read them ─────────

/**
 * The key's alliance from its stamp and the pairs naming it: `manual` (none), `refused` (a credential column naming our
 * key on the PARTNER's side, or two alliances), else the one alliance it belongs to.
 */
export function pairsVerdict(keyId: string, stamped: string | null, organizationId: string, named: readonly Row[]): FeedScopeVerdict | { readonly kind: 'pair'; readonly allianceId: string } {
    // A credential column naming our key must be OUR side's column.
    for (const p of named) {
        if ((p.org_a_api_key_id === keyId && p.org_a_id !== organizationId) || (p.org_b_api_key_id === keyId && p.org_b_id !== organizationId)) return REFUSED;
    }
    const ids = new Set<string>();
    if (stamped) ids.add(stamped);
    for (const p of named) { const id = str(p.id); if (id) ids.add(id); }
    if (ids.size === 0) return MANUAL_FEED_SCOPE;
    if (ids.size > 1) return REFUSED;
    return { kind: 'pair', allianceId: [...ids][0] };
}

/** The partner on a pair `organizationId` is a party to, while it is an Active Alliance; null (refused) otherwise. */
export function partnerOfPair(pair: Row | null, organizationId: string): string | null {
    if (!pair) return null;
    const partnerOrgId = pair.org_a_id === organizationId ? str(pair.org_b_id) : pair.org_b_id === organizationId ? str(pair.org_a_id) : null;
    if (!partnerOrgId) return null;
    if (pair.status !== 'Active' || pair.type !== 'Alliance') return null;
    return partnerOrgId;
}

/** The agreement it serves under: live, for that partner, well formed; null (refused) otherwise. */
export function agreementVerdict(row: Row | null, partnerOrgId: string): FeedAgreement | null {
    if (!row || row.state !== 'live' || row.partner_org_id !== partnerOrgId) return null;
    return agreementOf(row);
}

/** The alliance scope, Avoid when our reading of the partner says so. */
export function scopeVerdict(keyId: string, allianceId: string, partnerOrgId: string, agreement: FeedAgreement, reading: Row | null): FeedScope {
    const avoid = reading?.reading === 'avoid';
    return avoid ? { kind: 'alliance', keyId, allianceId, partnerOrgId, agreement, avoid } : { kind: 'alliance', keyId, allianceId, partnerOrgId, agreement };
}

/** A fact the scheduled pull holds, else the serve's own read: one row either way, through the same check (`oneOf`). */
async function factOr(fact: (() => Promise<FeedFact | undefined>) | undefined, read: () => PromiseLike<{ data: unknown; error: unknown }>, what: string): Promise<Row | null> {
    const held = fact ? await fact() : undefined;
    return oneOf(held ?? await read(), what);
}

/** The scope of an accepted key of `organizationId`, from its alliance stamp (null: none) and the pairs naming it. */
async function scopeOfKeyRow(client: FeedClient, keyId: string, stamped: string | null, organizationId: string, facts?: FeedGateFacts): Promise<FeedScopeVerdict> {
    const named = rowsOf(await client.from('org_alliances').select(PAIR_COLS)
        .or(`org_a_api_key_id.eq.${quoteFilterValue(keyId)},org_b_api_key_id.eq.${quoteFilterValue(keyId)}`)
        .order('id', { ascending: true }).limit(2), 'the pairs naming the key');
    const pre = pairsVerdict(keyId, stamped, organizationId, named);
    if (pre.kind !== 'pair') return pre;
    const allianceId = pre.allianceId;

    const pair = named.find((p) => p.id === allianceId)
        ?? oneOf(await client.from('org_alliances').select(PAIR_COLS).eq('id', allianceId).maybeSingle(), 'the alliance');
    const partnerOrgId = partnerOfPair(pair, organizationId);
    if (!partnerOrgId) return REFUSED;

    const row = await factOr(facts && (() => facts.agreement(organizationId, allianceId)), () => client.from('alliance_sharing').select(AGREEMENT_COLS)
        .eq('organization_id', organizationId).eq('alliance_id', allianceId).maybeSingle(), 'the agreement');
    const agreement = agreementVerdict(row, partnerOrgId);
    if (!agreement) return REFUSED;
    // Our reading of them, read on every pull (a failed read throws: nothing is served); the scheduled pull's at most 60 s old.
    const reading = await factOr(facts && (() => facts.reading(organizationId, partnerOrgId)), () => client.from('diplomatic_health_ratings').select(READING_COLS)
        .eq('organization_id', organizationId).eq('target_org_id', partnerOrgId).maybeSingle(), 'our reading');
    return scopeVerdict(keyId, allianceId, partnerOrgId, agreement, reading);
}

/**
 * Our LIVE agreement with `partnerOrgId` on `allianceId` (shareBulletinWithAllies' per-partner read): null when there is
 * none, it is not live, it names another partner, or it is malformed (each withheld `unsigned` by the caller, never a
 * guessed scope). A failed read throws (FeedScopeUnavailable): the caller sends nothing to that partner.
 */
export async function readLiveAgreement(client: FeedClient, organizationId: string, allianceId: string, partnerOrgId: string): Promise<FeedAgreement | null> {
    if (!organizationId) throw new Error('readLiveAgreement: organizationId is required');
    if (!str(allianceId) || !str(partnerOrgId)) return null;
    const row = oneOf(await client.from('alliance_sharing').select(AGREEMENT_COLS)
        .eq('organization_id', organizationId).eq('alliance_id', allianceId).maybeSingle(), 'the agreement');
    if (!row || row.state !== 'live' || row.partner_org_id !== partnerOrgId) return null;
    return agreementOf(row);
}

/** The level a scope sends at: a manual key the org's ceiling; an alliance key its agreement's, never above the org's. */
export function ceilingOf(scope: FeedScope, orgCeiling: number): number {
    return scope.kind === 'alliance' ? Math.min(scope.agreement.ceiling, orgCeiling) : orgCeiling;
}

/** Does an agreement send reports on every word (then a report's word, or its absence, never withholds it)? */
export const sendsEveryWord = (words: readonly IntelWord[]): boolean => INTEL_WORDS.every((w) => words.includes(w));

/** What decideRecord needs to know about one record. */
export interface RecordFacts {
    readonly kind: ShareRecordKind;
    readonly level: number;
    /** A sync-restricted caveat (a report's or bulletin's) or any caveat on an advisory. */
    readonly caveat: boolean;
    /** Any caveat at all, sync-restricted or not: an Avoid partner receives none. */
    readonly caveated?: boolean;
    /** A record about our live member or Client: a report's subject, an advisory's target, a bulletin's subject. */
    readonly ourPerson?: 'member' | 'client' | null;
    /** A report's subject word; null when its subject has no readable assessment (not checked). */
    readonly word?: IntelWord | null;
    /** A bulletin carrying a place. */
    readonly hasPlace?: boolean;
}
export interface RecordDecision { readonly outcome: ShareOutcome; readonly reason: ShareReason | null }

const SENT: RecordDecision = Object.freeze({ outcome: 'sent', reason: null });
const withheld = (reason: ShareReason): RecordDecision => ({ outcome: 'withheld', reason });

/**
 * One record's outcome. The first rule that holds is its ONE reason: our member or Client (every key), then a kind the
 * agreement does not send, then the caveat, then the ceiling, then a report word it does not send. A record sent with its
 * place cut says places_stripped.
 */
export function decideRecord(facts: RecordFacts, scope: FeedScope, orgCeiling: number): RecordDecision {
    if (facts.ourPerson) return withheld(facts.ourPerson);
    const agreement = scope.kind === 'alliance' ? scope.agreement : null;
    if (agreement) {
        const on = facts.kind === 'report' ? agreement.sendReports : facts.kind === 'advisory' ? agreement.sendAdvisories : agreement.sendBulletins;
        if (!on) return withheld('kind_off');
    }
    if (facts.caveat) return withheld('caveat');
    // Nothing widens what an Avoid partner receives, so no caveat travels to them, whatever its setting (a caveat's
    // sync_restricted turned off afterwards would otherwise send what it held back).
    if (scope.kind === 'alliance' && scope.avoid && facts.caveated) return withheld('caveat');
    if (!Number.isFinite(facts.level) || facts.level > ceilingOf(scope, orgCeiling)) return withheld('ceiling');
    if (agreement && facts.kind === 'report' && !sendsEveryWord(agreement.reportWords)) {
        if (!facts.word || !agreement.reportWords.includes(facts.word)) return withheld('word_off');
    }
    if (agreement && facts.kind === 'bulletin' && facts.hasPlace && !agreement.sendPlaces) return { outcome: 'sent', reason: 'places_stripped' };
    return SENT;
}

// ── The reads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Ids per `.in()` (the URL limit getPublicFeedData's own chunking respects). */
const ID_CHUNK = 100;
/** Handles per ILIKE tree on users. */
const HANDLE_CHUNK = 50;

const chunks = (xs: readonly string[], n: number): string[][] => {
    const out: string[][] = [];
    for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
    return out;
};
const sameHandle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A record as the never-member rule reads it: a report; an advisory as a Person record on its target handle; a bulletin by
 *  its subject (and, a person's, its handle). */
export interface ReportPerson { readonly id: string; readonly subject_id?: string | null; readonly target_id?: string | null; readonly subject_type?: string | null }

/** An advisory as the never-member rule reads it: a Person record on its target handle. */
export const advisoryPerson = (w: { id: string; target_rsi_handle?: string | null }): ReportPerson =>
    ({ id: w.id, subject_type: 'Person', target_id: w.target_rsi_handle ?? null });

/** A bulletin as the never-member rule reads it: its subject, and a person subject's handle. */
export const bulletinPerson = (b: { id: string; subject_id?: string | null; subject_kind?: string | null; subject_handle?: string | null }): ReportPerson =>
    b.subject_kind === 'person'
        ? { id: b.id, subject_id: b.subject_id ?? null, subject_type: 'Person', target_id: b.subject_handle ?? null }
        : { id: b.id, subject_id: b.subject_id ?? null };

/** A report's subject as it stands now: its kind and handle. */
export interface SubjectNow { readonly kind: string; readonly handle: string }

/**
 * The subjects these reports are on now, by id. A report's `target_id` is the handle as filed, which a move to the right
 * subject keeps (intelRecords.ts moveReport), so the feed sends, and the never-member rule judges, the subject's own. A
 * failed read throws.
 */
export async function subjectsNow(client: FeedClient, organizationId: string, subjectIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, SubjectNow>> {
    if (!organizationId) throw new Error('subjectsNow: organizationId is required');
    const out = new Map<string, SubjectNow>();
    for (const batch of chunks([...new Set(subjectIds.map((x) => str(x)).filter((x): x is string => x !== null))], ID_CHUNK)) {
        for (const s of rowsOf(await client.from('intel_subjects').select('id, kind, handle')
            .eq('organization_id', organizationId).in('id', batch), 'the reports\' subjects')) {
            if (typeof s.kind === 'string' && typeof s.handle === 'string' && s.handle.trim() !== '') out.set(String(s.id), { kind: s.kind, handle: s.handle });
        }
    }
    return out;
}

/**
 * The records whose subject is our live member (`member`) or on our system Client ROLE (`client`), whatever key asks: reports, advisories and bulletins (getPublicFeedData; a bulletin's copy,
 * shareBulletinWithAllies). A report names a person by its subject (an `intel_subjects` person) and by the handle the wire carries (`target_id`, a Person report); either matching a live user's RSI handle
 * (deleted_at and departed_at unset; ILIKE on the escaped handle, the database's match) withholds it. A row the database matched that no handle claims, or a cut answer, withholds every report of that batch
 * (fail closed). A Client role that cannot be placed reads `member` (withheld all the same). Any failed read throws.
 */
export async function reportsNamingOurPeople(
    client: FeedClient,
    organizationId: string,
    reports: readonly ReportPerson[],
    clientRoleId: () => Promise<number | null>,
): Promise<Map<string, 'member' | 'client'>> {
    if (!organizationId) throw new Error('reportsNamingOurPeople: organizationId is required');
    const out = new Map<string, 'member' | 'client'>();
    if (reports.length === 0) return out;

    const subjects = await subjectsNow(client, organizationId, reports.map((r) => r.subject_id));
    const handlesOf = (r: ReportPerson): string[] => {
        const hs: string[] = [];
        const on = r.subject_id ? subjects.get(r.subject_id) : undefined;
        if (on?.kind === 'person') hs.push(on.handle);
        if (r.subject_type === 'Person' && typeof r.target_id === 'string' && r.target_id.trim() !== '') hs.push(r.target_id);
        return hs;
    };
    const wanted: string[] = [];
    const seen = new Set<string>();
    for (const r of reports) for (const h of handlesOf(r)) {
        const k = h.trim().toLowerCase();
        if (!seen.has(k)) { seen.add(k); wanted.push(h.trim()); }
    }
    if (wanted.length === 0) return out;

    const roleOfHandle = new Map<string, number[]>();
    const unattributed = new Set<string>();
    for (const batch of chunks(wanted, HANDLE_CHUNK)) {
        const cap = batch.length * 4;
        const tree = batch.map((h) => `rsi_handle.ilike.${quoteFilterValue(escapeLikePattern(h))}`).join(',');
        const users = rowsOf(await client.from('users').select('id, role_id, rsi_handle')
            .eq('organization_id', organizationId).is('deleted_at', null).is('departed_at', null)
            .or(tree).order('id', { ascending: true }).limit(cap), 'our members\' handles');
        const cut = users.length >= cap;
        for (const u of users) {
            const h = typeof u.rsi_handle === 'string' ? u.rsi_handle : '';
            const hits = batch.filter((w) => sameHandle(w, h));
            if (hits.length === 0) { for (const w of batch) unattributed.add(w.toLowerCase()); continue; }
            for (const w of hits) {
                const k = w.toLowerCase();
                roleOfHandle.set(k, [...(roleOfHandle.get(k) ?? []), typeof u.role_id === 'number' ? u.role_id : -1]);
            }
        }
        if (cut) for (const w of batch) unattributed.add(w.toLowerCase());
    }
    if (roleOfHandle.size === 0 && unattributed.size === 0) return out;

    let clientRole: number | null = null;
    try { clientRole = await clientRoleId(); } catch { clientRole = null; }
    for (const r of reports) {
        let verdict: 'member' | 'client' | null = null;
        for (const h of handlesOf(r)) {
            const k = h.trim().toLowerCase();
            if (unattributed.has(k)) { verdict = verdict ?? 'member'; continue; }
            const roles = roleOfHandle.get(k);
            if (!roles) continue;
            if (clientRole !== null && roles.every((id) => id === clientRole)) verdict = verdict ?? 'client';
            else verdict = 'member';
        }
        if (verdict) out.set(r.id, verdict);
    }
    return out;
}

/**
 * Each subject's word now (the override, else its path at `now`, the org's one assessment), for an agreement that sends
 * reports on some words only. A subject with no row, or a damaged one, is absent (not checked). A failed read throws.
 */
export async function subjectWordsOf(client: FeedClient, organizationId: string, subjectIds: readonly string[], now: string): Promise<Map<string, IntelWord>> {
    if (!organizationId) throw new Error('subjectWordsOf: organizationId is required');
    const out = new Map<string, IntelWord>();
    const ids = [...new Set(subjectIds.filter((x) => typeof x === 'string' && x !== ''))];
    for (const batch of chunks(ids, ID_CHUNK)) {
        for (const s of rowsOf(await client.from('intel_standings').select('subject_id, override_word, decay_words, decay_at')
            .eq('organization_id', organizationId).in('subject_id', batch), 'the subjects\' assessments')) {
            const id = str(s.subject_id);
            if (!id) continue;
            if (isWord(s.override_word)) { out.set(id, s.override_word); continue; }
            const words = s.decay_words;
            const at = s.decay_at;
            if (!Array.isArray(words) || !Array.isArray(at) || words.length === 0 || words.length !== at.length) continue;
            if (!words.every(isWord) || !at.every((t) => typeof t === 'string' && Number.isFinite(Date.parse(t)))) continue;
            out.set(id, wordAt({ decayWords: words as IntelWord[], decayAt: at as string[] }, now));
        }
    }
    return out;
}
