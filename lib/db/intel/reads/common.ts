// What every Intelligence reader shares. STRICT: a read that fails throws (never safeFetch, never a silent []).
// Outside the lib/db.ts barrel: api/query.ts imports the readers directly.
//
// THE GATE IN SQL. A record, an advisory or a bulletin is read in LEGS whose union is exactly what the reader clears
// (lib/intelReader.ts, the rule intel_index_page applies):
//   - bypass (intel:manage): one leg, no gate;
//   - own: the reader's own filings (created_by_id / issued_by = the reader), whatever their level (an imported advisory is
//     nobody's own, whoever synced it);
//   - gated: everyone else's, at or below the reader's level, carrying no marker the reader does not hold (the aliased
//     anti-join, lib/db/markerGate.ts), and not the reader's own (that is the first leg's).
// Each leg is cut and keyset-paged by the database, and the page is merged from the legs, so a cap, a cursor or a meta
// never rests on a row the reader may not see. A blocked source's items (a partner's record, an imported advisory or a
// blocked ally's bulletin copy) are left out of every leg.
//
// People, markers, places and feeds are hydrated by their own org-scoped reads (the catalogue is the platform's) and
// rebuilt into the allowlisted shapes of lib/intelReads.ts: a user row never leaves whole.
import { supabase } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { applyMarkerGate, unheldMarkerEmbed, UNHELD_MARKER_ALIAS, type MarkerGate, type MarkerLinkTable } from '../../markerGate.js';
import { log as baseLog } from '../../../log.js';
import type { IntelReader } from '../../../intelReader.js';
import type { IntelMarkerRef, IntelPerson, IntelPlace } from '../../../intelReads.js';

export const log = baseLog.child({ module: 'db.intel.reads' });

/** A read that could not be completed. Nothing is decided or shown from it. */
export class IntelReadError extends Error {
    constructor(what: string, cause?: unknown) {
        super(`could not read ${what}`, cause === undefined ? undefined : { cause });
        this.name = 'IntelReadError';
    }
}

type Answer = { data: unknown; error: unknown };
type HeadAnswer = { count?: number | null; error: unknown };

/** The rows of a list read, or a throw: an error, or anything that is not a list, is never an empty list. */
export function rowsOf<T>(res: Answer, what: string): T[] {
    if (res.error) throw new IntelReadError(what, res.error);
    if (!Array.isArray(res.data)) throw new IntelReadError(what);
    return res.data as T[];
}

/** The one row of a by-id read (null: there is none), or a throw. */
export function oneOf<T>(res: Answer, what: string): T | null {
    if (res.error) throw new IntelReadError(what, res.error);
    if (res.data === null || res.data === undefined) return null;
    if (Array.isArray(res.data) || typeof res.data !== 'object') throw new IntelReadError(what);
    return res.data as T;
}

/** An exact head count, or a throw. */
export function countOf(res: HeadAnswer, what: string): number {
    if (res.error) throw new IntelReadError(what, res.error);
    if (typeof res.count !== 'number' || !Number.isSafeInteger(res.count) || res.count < 0) throw new IntelReadError(what);
    return res.count;
}

export const requireOrg = (organizationId: string | undefined, fn: string): string => {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return organizationId;
};

// ── The query shape these readers use (the typed client's overloads narrowed to the calls made here) ──────────────────

export interface PgAnswer { data: unknown; error: unknown; count?: number | null }
export interface PgQuery extends PromiseLike<PgAnswer> {
    eq(column: string, value: unknown): PgQuery;
    neq(column: string, value: unknown): PgQuery;
    gt(column: string, value: unknown): PgQuery;
    gte(column: string, value: unknown): PgQuery;
    lt(column: string, value: unknown): PgQuery;
    lte(column: string, value: unknown): PgQuery;
    in(column: string, values: readonly unknown[]): PgQuery;
    is(column: string, value: boolean | null): PgQuery;
    not(column: string, operator: string, value: unknown): PgQuery;
    or(filters: string): PgQuery;
    order(column: string, options?: { ascending?: boolean }): PgQuery;
    limit(count: number): PgQuery;
    maybeSingle(): PromiseLike<PgAnswer>;
}

interface LooseClient {
    from(table: string): { select(columns: string, options?: { count: 'exact'; head: boolean }): PgQuery };
    rpc(fn: string, args: Record<string, unknown>): PromiseLike<PgAnswer>;
}
const loose = (): LooseClient => supabase as unknown as LooseClient;

/** A select on one table (a head count when `head`), as the narrowed query shape. */
export function selectFrom(table: string, columns: string, head = false): PgQuery {
    return head ? loose().from(table).select(columns, { count: 'exact', head: true }) : loose().from(table).select(columns);
}

/** A select on one table that also says, in the same statement, how many rows its filters match (`count`, whatever the limit cut). */
export function selectCounted(table: string, columns: string): PgQuery {
    return loose().from(table).select(columns, { count: 'exact', head: false });
}

/** A database function call (service_role). */
export function callRpc(fn: string, args: Record<string, unknown>): PromiseLike<PgAnswer> {
    return loose().rpc(fn, args);
}

// ── The legs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Which table's rows a leg reads, and the names of its owner and link columns. */
export interface GatedTable {
    readonly table: 'intel_reports' | 'warrants' | 'intel_bulletins';
    readonly owner: 'created_by_id' | 'issued_by';
    readonly link: MarkerLinkTable;
    /**
     * A column set only on an IMPORTED row. Such a row is never anyone's own: a feed import stamps the member who synced it
     * as its issuer, and a partner's classified advisory must not pass that member's own leg.
     */
    readonly imported?: 'source_feed_id';
}
export const RECORDS: GatedTable = Object.freeze({ table: 'intel_reports', owner: 'created_by_id', link: 'intel_report_limiting_markers' });
export const ADVISORIES: GatedTable = Object.freeze({ table: 'warrants', owner: 'issued_by', link: 'warrant_limiting_markers', imported: 'source_feed_id' });
export const BULLETINS: GatedTable = Object.freeze({ table: 'intel_bulletins', owner: 'created_by_id', link: 'intel_bulletin_limiting_markers' });

export type LegKind = 'all' | 'own' | 'gated';

/** The legs whose union is what the reader clears. */
export function clearedLegs(reader: IntelReader): LegKind[] {
    if (reader.bypass) return ['all'];
    return reader.id !== null ? ['own', 'gated'] : ['gated'];
}

/** The logic trees a query must satisfy, all of them (PostgREST ANDs one `or` param: `or=`). */
export function applyTrees(query: PgQuery, trees: readonly string[]): PgQuery {
    if (trees.length === 0) return query;
    if (trees.length === 1) {
        const t = trees[0];
        return t.startsWith('or(') && t.endsWith(')') ? query.or(t.slice(3, -1)) : query.or(t);
    }
    return query.or(`and(${trees.join(',')})`);
}

/** "Not the reader's own": the owner is someone else or nobody (a NULL owner is never the reader's), or the row was imported. */
export const notOwnTree = (owner: string, readerId: number, imported?: string): string =>
    imported ? `or(${owner}.is.null,${owner}.neq.${readerId},${imported}.not.is.null)` : `or(${owner}.is.null,${owner}.neq.${readerId})`;

/** The select for a leg: the anti-join embed is carried exactly when the gate applies (PostgREST refuses it otherwise). */
export function legSelect(cols: string, leg: LegKind, t: GatedTable, extra?: 'unheld'): string {
    return leg === 'gated' || extra === 'unheld' ? `${cols}, ${unheldMarkerEmbed(t.link)}` : cols;
}

/** The marker gate a gated leg applies. */
export const gateOf = (reader: IntelReader): MarkerGate => ({ bypass: false, held: [...reader.held] });

/**
 * Narrow a query to one leg: the owner's own rows, or everyone else's within the reader's level and markers. `trees` are
 * the caller's other logic trees (a blocked source, a state), ANDed with the leg's own.
 */
export function narrowToLeg(query: PgQuery, leg: LegKind, t: GatedTable, reader: IntelReader, trees: readonly string[] = []): PgQuery {
    if (leg === 'all') return applyTrees(query, trees);
    if (leg === 'own') {
        if (reader.id === null) throw new Error('narrowToLeg: an own leg needs the reader');
        const own = query.eq(t.owner, reader.id);
        return applyTrees(t.imported ? own.is(t.imported, null) : own, trees);
    }
    const all = reader.id === null ? [...trees] : [...trees, notOwnTree(t.owner, reader.id, t.imported)];
    return applyMarkerGate(applyTrees(query.lte('classification_level', reader.level), all), gateOf(reader));
}

/** The legs whose union is what the reader does NOT clear (never their own; nothing for intel:manage). */
export type WithheldLeg = 'above' | 'caveat';
export function withheldLegs(reader: IntelReader): WithheldLeg[] {
    return reader.bypass ? [] : ['above', 'caveat'];
}

/** Narrow a query (whose select carries the unheld embed) to one withheld leg. */
export function narrowToWithheld(query: PgQuery, leg: WithheldLeg, t: GatedTable, reader: IntelReader, trees: readonly string[] = []): PgQuery {
    const all = reader.id === null ? [...trees] : [...trees, notOwnTree(t.owner, reader.id, t.imported)];
    if (leg === 'above') return applyTrees(query.gt('classification_level', reader.level), all);
    const scoped = reader.held.length > 0 ? query.not(`${UNHELD_MARKER_ALIAS}.marker_id`, 'in', `(${reader.held.join(',')})`) : query;
    return applyTrees(scoped.lte('classification_level', reader.level).not(UNHELD_MARKER_ALIAS, 'is', null), all);
}

/** Merge keyset-ordered legs newest first by (at, id) and keep the first `take`. */
export function mergeNewestFirst<T>(legs: ReadonlyArray<readonly T[]>, at: (r: T) => string, id: (r: T) => string, take: number): T[] {
    const all = legs.flat();
    const seen = new Set<string>();
    const out: T[] = [];
    for (const r of [...all].sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : id(a) < id(b) ? 1 : id(a) > id(b) ? -1 : 0))) {
        if (seen.has(id(r))) continue;
        seen.add(id(r));
        out.push(r);
        if (out.length >= take) break;
    }
    return out;
}

/** Merge legs oldest first by (at, id) (the review queue). */
export function mergeOldestFirst<T>(legs: ReadonlyArray<readonly T[]>, at: (r: T) => string, id: (r: T) => string, take: number): T[] {
    const all = legs.flat();
    const seen = new Set<string>();
    const out: T[] = [];
    for (const r of [...all].sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0))) {
        if (seen.has(id(r))) continue;
        seen.add(id(r));
        out.push(r);
        if (out.length >= take) break;
    }
    return out;
}

/** A keyset filter "before (at, id)" newest first, as one logic tree (the instant quoted, so its colons are never syntax). */
export function beforeTree(atCol: string, k: { at: string; id: string }): string {
    const at = quotedInstant(k.at);
    return `or(${atCol}.lt.${at},and(${atCol}.eq.${at},id.lt.${k.id}))`;
}

/** A keyset filter "after (at, id)" oldest first. */
export function afterTree(atCol: string, k: { at: string; id: string }): string {
    const at = quotedInstant(k.at);
    return `or(${atCol}.gt.${at},and(${atCol}.eq.${at},id.gt.${k.id}))`;
}

/** An instant as a filter value inside a logic tree: quoted, so its colons and dots are never syntax. */
export const quotedInstant = (iso: string): string => {
    if (!/^[0-9T:.+\-Z ]+$/.test(iso)) throw new Error('quotedInstant: not an instant');
    return `"${iso}"`;
};

// ── Blocked sources ────────────────────────────────────────────────────────────────────────────────────────

export interface BlockedSources {
    /** Feeds blocked themselves, and our feeds whose partner org is blocked. */
    readonly feedIds: readonly string[];
    readonly orgIds: readonly string[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The sources this org blocked (strict: a failed read never reads as "none blocked"). */
export async function readBlockedSources(organizationId: string): Promise<BlockedSources> {
    requireOrg(organizationId, 'readBlockedSources');
    const tiers = rowsOf<{ partner_organization_id: string | null; feed_id: string | null }>(await supabase.from('intel_source_tiers')
        .select('partner_organization_id, feed_id')
        .eq('organization_id', organizationId)
        .eq('tier', 'blocked')
        .order('id', { ascending: true })
        .limit(1000), 'the blocked sources');
    if (tiers.length >= 1000) throw new IntelReadError('the blocked sources (more than the read can hold)');
    const orgIds = [...new Set(tiers.map((t) => t.partner_organization_id).filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))];
    const feedIds = new Set(tiers.map((t) => t.feed_id).filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)));
    for (const chunk of chunksOf(orgIds)) {
        const feeds = rowsOf<{ id: string }>(await supabase.from('trusted_intel_feeds')
            .select('id')
            .eq('organization_id', organizationId)
            .in('partner_organization_id', chunk)
            .order('id', { ascending: true })
            .limit(1000), 'the feeds of blocked partners');
        if (feeds.length >= 1000) throw new IntelReadError('the feeds of blocked partners (more than the read can hold)');
        for (const f of feeds) if (UUID_RE.test(f.id)) feedIds.add(f.id);
    }
    return { feedIds: [...feedIds].sort(), orgIds: orgIds.sort() };
}

/** Tier rows per set read of several orgs' blocked sources: a full answer is never taken as whole. */
export const BLOCKED_SET_READ_CAP = 1000;

/**
 * readBlockedSources for several orgs from one read of their tiers (and, only when one blocked a partner org, one read of
 * those orgs' feeds naming such a partner per chunk of partners): the scheduled pull's chunk of orgs. Each org's answer is
 * exactly what readBlockedSources(org) answers. STRICT and whole or nothing: a failed read, or a full one, THROWS, and the
 * caller reads each org on its own (the read above), never a partial set.
 */
export async function readBlockedSourcesFor(organizationIds: readonly string[]): Promise<Map<string, BlockedSources>> {
    const orgs = [...new Set(organizationIds.map((o) => requireOrg(o, 'readBlockedSourcesFor')))];
    const out = new Map<string, BlockedSources>();
    if (orgs.length === 0) return out;
    if (orgs.length > 100) throw new IntelReadError('the blocked sources (more orgs than one read is given)');
    const tiers = rowsOf<{ organization_id: string; partner_organization_id: string | null; feed_id: string | null }>(await supabase.from('intel_source_tiers')
        .select('organization_id, partner_organization_id, feed_id')
        .in('organization_id', orgs)
        .eq('tier', 'blocked')
        .order('id', { ascending: true })
        .limit(BLOCKED_SET_READ_CAP), 'the blocked sources');
    if (tiers.length >= BLOCKED_SET_READ_CAP) throw new IntelReadError('the blocked sources (more than the read can hold)');
    const partnersOf = new Map<string, Set<string>>();
    const feedsOf = new Map<string, Set<string>>();
    for (const o of orgs) { partnersOf.set(o, new Set()); feedsOf.set(o, new Set()); }
    for (const t of tiers) {
        const partners = partnersOf.get(t.organization_id);
        const feeds = feedsOf.get(t.organization_id);
        if (!partners || !feeds) continue; // never another org's row
        if (typeof t.partner_organization_id === 'string' && UUID_RE.test(t.partner_organization_id)) partners.add(t.partner_organization_id);
        if (typeof t.feed_id === 'string' && UUID_RE.test(t.feed_id)) feeds.add(t.feed_id);
    }
    const blocking = orgs.filter((o) => (partnersOf.get(o)?.size ?? 0) > 0);
    const partnerIds = [...new Set(blocking.flatMap((o) => [...(partnersOf.get(o) ?? [])]))];
    for (const chunk of chunksOf(partnerIds)) {
        const feeds = rowsOf<{ id: string; organization_id: string; partner_organization_id: string | null }>(await supabase.from('trusted_intel_feeds')
            .select('id, organization_id, partner_organization_id')
            .in('organization_id', blocking)
            .in('partner_organization_id', chunk)
            .order('id', { ascending: true })
            .limit(BLOCKED_SET_READ_CAP), 'the feeds of blocked partners');
        if (feeds.length >= BLOCKED_SET_READ_CAP) throw new IntelReadError('the feeds of blocked partners (more than the read can hold)');
        // A feed counts for its own org only, and only when THAT org blocked the partner it names.
        for (const f of feeds) {
            if (!UUID_RE.test(f.id) || typeof f.partner_organization_id !== 'string') continue;
            if (partnersOf.get(f.organization_id)?.has(f.partner_organization_id)) feedsOf.get(f.organization_id)?.add(f.id);
        }
    }
    for (const o of orgs) out.set(o, { feedIds: [...(feedsOf.get(o) ?? [])].sort(), orgIds: [...(partnersOf.get(o) ?? [])].sort() });
    return out;
}

const inList = (ids: readonly string[]): string => `(${ids.join(',')})`;
const notInOrNull = (col: string, ids: readonly string[]): string => `or(${col}.is.null,${col}.not.in.${inList(ids)})`;

/**
 * A record is hidden when it is a partner's from a blocked feed or org; our own records never are. Null: nothing blocked. A
 * partner's is `origin = 'ext'`, or v15's own rule for an import (from a feed AND authorless: what 024 stamped ext), so a
 * row an import wrote as local is still a partner's (the import now writes ext). Our own report a content match linked to
 * that feed has an author, and stays.
 */
export function recordsBlockedTree(b: BlockedSources): string | null {
    const parts: string[] = [];
    if (b.feedIds.length > 0) parts.push(notInOrNull('source_feed_id', b.feedIds));
    if (b.orgIds.length > 0) parts.push(notInOrNull('source_organization_id', b.orgIds));
    if (parts.length === 0) return null;
    return `or(and(origin.neq.ext,created_by_id.not.is.null),and(${parts.join(',')}))`;
}

/** An advisory imported from a blocked feed (or a blocked partner's feed) is hidden. */
export function advisoriesBlockedTree(b: BlockedSources): string | null {
    return b.feedIds.length > 0 ? notInOrNull('source_feed_id', b.feedIds) : null;
}

/** A value inside a logic tree's `in.(…)` list: double-quoted, a quote or a backslash escaped (PostgREST's quoting). */
const treeQuoted = (v: string): string => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * A bulletin is hidden when it is a copy from a blocked ally (its source org), or a feed's import from a blocked feed or a
 * blocked partner's feed. An import names its feed in `source_feed_id` (026: written by the import, and filled for every
 * older import whose label named exactly one feed of its org); the import cannot name the partner org (that column is a key
 * onto organizations, and a feed keeps naming a partner that has left the platform). Only an import 026 could NOT give a
 * feed (no feed column, no source org, no author, a label: two feeds shared its label, or none carried it any more) is
 * judged on its feed's label (`source_organization_name`), and there two feeds that share a label hide each other's
 * imports when either is blocked (fail closed). `feedLabels` are the labels of `b.feedIds` (readBlockedFeedLabels). Null:
 * nothing blocked.
 */
export function bulletinsBlockedTree(b: BlockedSources, feedLabels: readonly string[]): string | null {
    const parts: string[] = [];
    if (b.orgIds.length > 0) parts.push(notInOrNull('source_organization_id', b.orgIds));
    if (b.feedIds.length > 0) parts.push(notInOrNull('source_feed_id', b.feedIds));
    if (feedLabels.length > 0) {
        const labels = [...new Set(feedLabels)].sort().map(treeQuoted).join(',');
        parts.push(`or(source_feed_id.not.is.null,source_organization_id.not.is.null,created_by_id.not.is.null,source_organization_name.is.null,source_organization_name.not.in.(${labels}))`);
    }
    if (parts.length === 0) return null;
    return parts.length === 1 ? parts[0] : `and(${parts.join(',')})`;
}

/**
 * bulletinsBlockedTree's rule for one row a caller already holds (the nightly's flag, which reads many orgs at once): true
 * exactly when that tree hides the row. Keep the two together.
 */
export function bulletinFromBlockedSource(
    b: BlockedSources, feedLabels: readonly string[],
    r: { source_organization_id: string | null; source_feed_id: string | null; created_by_id: number | null; source_organization_name: string | null },
): boolean {
    if (r.source_organization_id !== null && b.orgIds.includes(r.source_organization_id)) return true;
    if (r.source_feed_id !== null && b.feedIds.includes(r.source_feed_id)) return true;
    return r.source_feed_id === null && r.source_organization_id === null && r.created_by_id === null
        && r.source_organization_name !== null && feedLabels.includes(r.source_organization_name);
}

/** The labels of the blocked feeds (strict: a failed read throws, never "none"). */
export async function readBlockedFeedLabels(organizationId: string, b: BlockedSources): Promise<string[]> {
    requireOrg(organizationId, 'readBlockedFeedLabels');
    if (b.feedIds.length === 0) return [];
    return [...(await readFeedLabels(organizationId, b.feedIds)).values()];
}

// ── Hydration (org-scoped; the catalogue is the platform's) ──────────────────────────────────────────────────────────

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const uniqueIds = (ids: readonly unknown[]): number[] => [...new Set(ids.filter(isId))].sort((a, b) => a - b);

/** The members these ids name, IN THIS ORG (a departed member keeps their row). */
export async function readPeople(organizationId: string, ids: readonly unknown[]): Promise<Map<number, IntelPerson>> {
    requireOrg(organizationId, 'readPeople');
    const out = new Map<number, IntelPerson>();
    for (const chunk of chunksOf(uniqueIds(ids))) {
        const rows = rowsOf<{ id: number; name: string | null; avatar_url: string | null }>(await supabase.from('users')
            .select('id, name, avatar_url')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the members named');
        for (const r of rows) out.set(r.id, { id: r.id, name: r.name ?? '', avatarUrl: r.avatar_url ?? null });
    }
    return out;
}

/** The org's markers these ids name. */
export async function readMarkers(organizationId: string, ids: readonly unknown[]): Promise<Map<number, IntelMarkerRef>> {
    requireOrg(organizationId, 'readMarkers');
    const out = new Map<number, IntelMarkerRef>();
    for (const chunk of chunksOf(uniqueIds(ids))) {
        const rows = rowsOf<{ id: number; name: string | null; code: string | null }>(await supabase.from('security_limiting_markers')
            .select('id, name, code')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the markers named');
        for (const r of rows) out.set(r.id, { id: r.id, name: r.name ?? '', code: r.code ?? null });
    }
    return out;
}

/** The catalogue places these keys name (platform_locations is the platform's catalogue, read by key). */
export async function readPlaces(ids: readonly unknown[]): Promise<Map<number, { name: string; path: string | null }>> {
    const out = new Map<number, { name: string; path: string | null }>();
    for (const chunk of chunksOf(uniqueIds(ids))) {
        const rows = rowsOf<{ id: number; name: string | null; path: string | null }>(await supabase.from('platform_locations')
            .select('id, name, path')
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the places named');
        for (const r of rows) out.set(r.id, { name: r.name ?? '', path: r.path ?? null });
    }
    return out;
}

/** This org's feeds by id, labelled. */
export async function readFeedLabels(organizationId: string, ids: readonly unknown[]): Promise<Map<string, string>> {
    requireOrg(organizationId, 'readFeedLabels');
    const out = new Map<string, string>();
    const list = [...new Set(ids.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))].sort();
    for (const chunk of chunksOf(list)) {
        const rows = rowsOf<{ id: string; label: string | null }>(await supabase.from('trusted_intel_feeds')
            .select('id, label')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the feeds named');
        for (const r of rows) out.set(r.id, r.label ?? '');
    }
    return out;
}

export const placeOf = (key: number | null, text: string | null, places: Map<number, { name: string; path: string | null }>): IntelPlace | null => {
    if (key === null && !text) return null;
    const p = key === null ? undefined : places.get(key);
    return { key, name: p?.name ?? null, path: p?.path ?? null, text: text ?? null };
};

/** A record's or advisory's markers from its link embed rows (`<link>(marker_id)`), named. */
export const markerIdsOf = (links: unknown): number[] =>
    Array.isArray(links) ? links.map((l) => (l as { marker_id?: unknown })?.marker_id).filter(isId) : [];

export const markersNamed = (ids: readonly number[], named: Map<number, IntelMarkerRef>): IntelMarkerRef[] =>
    ids.map((id) => named.get(id) ?? { id, name: '', code: null });
