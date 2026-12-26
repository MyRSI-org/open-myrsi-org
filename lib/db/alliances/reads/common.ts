// =============================================================================
// The Alliances reads' shared pieces: the party rule and the ONE 404, the pairs, the faces with their roster counts, our
// readings, our member lines, what flows (terms in force each way, both agreements' states) and our last contact. Every
// helper takes the reader's org and is strict: a missing org throws, a failed read throws, never a confident empty. No
// embed: each table by its own keyed query, joined in code.
// =============================================================================

import { supabase, handleSupabaseError, moduleSwitchOf } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { crossOrgImageUrl } from '../../../crossOrgImage.js';
import { quoteFilterValue, requireUuid } from '../../../pgrest.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import type { IntelReaderSource } from '../../../intelReader.js';
import { requestExpired, type AllianceReading, type AllianceStanding, type SharingState, type TermKind, type TermState } from '../../../alliances.js';
import type { OrgAllianceRow } from '../../../alliances/types.js';
import { allianceRefusal } from '../requests.js';
import { termKept } from '../terms.js';
import { facesOf, type Face } from './partners.js';
import type { NamedOrg } from './intelSight.js';

/** The member a read is for: their permissions, clearance and caveats (Intelligence's reader) and their role. */
export interface AllianceViewer extends IntelReaderSource { roleId?: number | null }

/** The ONE 404 (a SecurityDenial in words, RECORD_GONE): a stranger, another org's record, a malformed id, none at all. */
export const gone = (orgId: string, fields: Record<string, string | number> = {}) => allianceRefusal(orgId, 'RECORD_GONE', fields);

/** The reader's org: required, a uuid. */
export function requireOrgId(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return requireUuid(organizationId, 'organizationId').toLowerCase();
}

/** An id from the wire: a uuid, lowercased, else the ONE 404. */
export function uuidFromWire(orgId: string, raw: unknown): string {
    if (typeof raw !== 'string' || raw === '') throw gone(orgId);
    try { return requireUuid(raw, 'id').toLowerCase(); } catch { throw gone(orgId); }
}

/** A partner org from the wire: a uuid other than ours, else the ONE 404. */
export function partnerFromWire(orgId: string, raw: unknown): string {
    const partner = uuidFromWire(orgId, raw);
    if (partner === orgId) throw gone(orgId);
    return partner;
}

const fail = (error: unknown, message: string): void => handleSupabaseError({ error: error as never, message });

// ── The pairs ────────────────────────────────────────────────────────────────

export type LivePair = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status' | 'initiated_by' | 'created_at' | 'expires_at' | 'nudged_at'>;
const LIVE_PAIR_COLS = 'id, org_a_id, org_b_id, type, status, initiated_by, created_at, expires_at, nudged_at';
const PAIR_PAGE = 500;
/** Past this many live pairs a read refuses rather than cut. */
const PAIR_PAGES_MAX = 4;

export const otherOf = (pair: Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id'>, orgId: string): string =>
    (pair.org_a_id === orgId ? pair.org_b_id : pair.org_a_id);

/** Every live pair (Pending or Active) the org is a party to, ascending by id, paged to an empty page. */
export async function livePairsOf(organizationId: string): Promise<LivePair[]> {
    const org = requireOrgId(organizationId, 'livePairsOf');
    const out: LivePair[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= PAIR_PAGES_MAX) throw new Error('livePairsOf: the relationships did not end');
        let q = supabase.from('org_alliances').select(LIVE_PAIR_COLS)
            .or(`org_a_id.eq.${org},org_b_id.eq.${org}`).in('status', ['Pending', 'Active']);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAIR_PAGE);
        fail(error, 'Failed to read the relationships');
        const rows = (data ?? []) as LivePair[];
        if (rows.length === 0) return out;
        for (const p of rows) if (p.org_a_id === org || p.org_b_id === org) out.push(p);
        cursor = rows[rows.length - 1].id;
    }
}

export type PartnerPair = Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id' | 'type' | 'status' | 'initiated_by' | 'created_at' | 'expires_at' | 'closed_reason' | 'closed_at'>;
const PARTNER_PAIR_COLS = 'id, org_a_id, org_b_id, type, status, initiated_by, created_at, expires_at, closed_reason, closed_at';

/**
 * A pair still live: Active, or Pending and not past its expiry (a request the hourly clock has not closed yet is over
 * once it is past). How much of the other org's face reaches us while it is live is `faceSightOf`; an ended alliance, a
 * declined or expired request and an org gone leave its name and code beside our own records.
 */
export function pairIsLive(pair: { status: string; expires_at?: string | null }, now: Date): boolean {
    if (pair.status === 'Active') return true;
    if (pair.status !== 'Pending') return false;
    const t = pair.expires_at ? Date.parse(pair.expires_at) : Number.NaN;
    return !Number.isFinite(t) || !requestExpired(new Date(t), now);
}

type SightPair = Pick<OrgAllianceRow, 'org_a_id' | 'org_b_id' | 'status' | 'initiated_by' | 'expires_at'>;

/**
 * How much of the other org's face (its profile and its live roster count) reaches us on this pair:
 * - 'full': Active, or a request still waiting that THEY sent (the requester chose to show itself, 25h);
 * - 'listed': our own request still waiting, which reaches only what the directory shows (their card while it is listed,
 *   its roster count with it): an unlisted card's audience is Active partners alone, and a requester is not one.
 * - 'none': the pair is over (an end, a decline, an expiry, past its expiry).
 */
export type FaceSight = 'full' | 'listed' | 'none';
export function faceSightOf(pair: SightPair, organizationId: string, now: Date): FaceSight {
    if (!pairIsLive(pair, now)) return 'none';
    return pair.status === 'Active' || pair.initiated_by === otherOf(pair, organizationId) ? 'full' : 'listed';
}

/** Their roster count as far as the pair's sight reaches ('listed': only while their card is listed, one keyed read). */
export async function memberCountInSight(pair: SightPair, organizationId: string, face: CountedFace, now: Date): Promise<number | null> {
    const sight = faceSightOf(pair, organizationId, now);
    if (sight === 'none') return null;
    if (sight === 'full') return face.memberCount;
    const { data, error } = await supabase.from('org_directory_profiles').select('organization_id')
        .eq('organization_id', face.orgId).eq('is_listed', true).maybeSingle();
    fail(error, 'Failed to read their face');
    return data ? face.memberCount : null;
}

/**
 * Our relationship with one org: the live one (Pending or Active; Active first), else the newest closed one. Null: we
 * were never a party with them (the ONE 404 for every record about them). Both reads run whatever the first finds, so a
 * live pair, a closed one and none cost the same reads.
 */
export async function pairWith(organizationId: string, partnerOrgId: string): Promise<PartnerPair | null> {
    const org = requireOrgId(organizationId, 'pairWith');
    const [a, b] = org < partnerOrgId ? [org, partnerOrgId] : [partnerOrgId, org];
    const live = await supabase.from('org_alliances').select(PARTNER_PAIR_COLS)
        .eq('org_a_id', a).eq('org_b_id', b).in('status', ['Pending', 'Active']).order('id', { ascending: true }).limit(2);
    fail(live.error, 'Failed to read the relationship');
    const liveRows = (live.data ?? []) as PartnerPair[];
    const found = liveRows.find((p) => p.status === 'Active') ?? liveRows[0];
    const closed = await supabase.from('org_alliances').select(PARTNER_PAIR_COLS)
        .eq('org_a_id', a).eq('org_b_id', b).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1);
    fail(closed.error, 'Failed to read the relationship');
    return found ?? ((closed.data ?? []) as PartnerPair[])[0] ?? null;
}

// ── Faces ────────────────────────────────────────────────────────────────────

export interface CountedFace extends Face { orgId: string; memberCount: number | null }

/** Each org's name, code and roster count (organizations.member_count, never the typed count). An org gone is absent. */
export async function countedFacesOf(orgIds: readonly string[]): Promise<Map<string, CountedFace>> {
    const ids = [...new Set(orgIds)];
    const out = new Map<string, CountedFace>();
    if (ids.length === 0) return out;
    const faces = await facesOf(ids);
    const counts = new Map<string, number | null>();
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('organizations').select('id, member_count').in('id', chunk).limit(chunk.length);
        fail(error, 'Failed to read the partners');
        for (const o of (data ?? []) as Array<{ id: string; member_count: number | null }>) {
            counts.set(o.id, typeof o.member_count === 'number' && Number.isSafeInteger(o.member_count) && o.member_count >= 0 ? o.member_count : null);
        }
    }
    for (const [id, face] of faces) out.set(id, { orgId: id, ...face, memberCount: counts.get(id) ?? null });
    return out;
}

export const namedOrgsOf = (faces: Map<string, CountedFace>): NamedOrg[] =>
    [...faces.values()].map((f) => ({ orgId: f.orgId, name: f.name, code: f.code }));

/** A partner's logo and banner: the two images its directory card serves, and nothing else of the profile. */
export interface PartnerImages { logoUrl: string | null; bannerUrl: string | null }
const PARTNER_IMAGE_COLS = 'organization_id, logo_url, banner_url';

/**
 * Each org's logo and banner from its one profile (Relations draws partners' logos), sanitised again as the directory's
 * card is (an unsafe or empty address is null, so the screen draws the house fallback). Called for our Active partners
 * shown to the reader only: an unlisted card's audience is Active partners, a hatched one is never asked. An org with no
 * profile row is absent. A failed read throws.
 */
export async function partnerImagesOf(orgIds: readonly string[]): Promise<Map<string, PartnerImages>> {
    const ids = [...new Set(orgIds)];
    const out = new Map<string, PartnerImages>();
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('org_directory_profiles').select(PARTNER_IMAGE_COLS).in('organization_id', chunk).limit(chunk.length);
        fail(error, 'Failed to read the partners');
        for (const p of (data ?? []) as Array<{ organization_id: string; logo_url: string | null; banner_url: string | null }>) {
            // A partner's own storage objects only: another host is the house fallback.
            out.set(p.organization_id, { logoUrl: crossOrgImageUrl(p.organization_id, p.logo_url), bannerUrl: crossOrgImageUrl(p.organization_id, p.banner_url) });
        }
    }
    return out;
}

// ── Ours about them ──────────────────────────────────────────────────────────

export interface ReadingRow { target_org_id: string; reading: AllianceReading | null; review_at: string | null; set_by_user_id: number | null; updated_at: string }

/** Our reading of each org (ours only). */
export async function readingsOf(organizationId: string, partnerIds: readonly string[]): Promise<Map<string, ReadingRow>> {
    const org = requireOrgId(organizationId, 'readingsOf');
    const out = new Map<string, ReadingRow>();
    for (const chunk of chunksOf([...new Set(partnerIds)])) {
        const { data, error } = await supabase.from('diplomatic_health_ratings').select('target_org_id, reading, review_at, set_by_user_id, updated_at')
            .eq('organization_id', org).in('target_org_id', chunk).limit(chunk.length);
        fail(error, 'Failed to read our readings');
        for (const r of (data ?? []) as ReadingRow[]) out.set(r.target_org_id, r);
    }
    return out;
}

/** Our member line for each org (the one sentence a signer wrote for our members). */
export async function memberLinesOf(organizationId: string, partnerIds: readonly string[]): Promise<Map<string, string>> {
    const org = requireOrgId(organizationId, 'memberLinesOf');
    const out = new Map<string, string>();
    for (const chunk of chunksOf([...new Set(partnerIds)])) {
        const { data, error } = await supabase.from('alliance_member_lines').select('partner_org_id, line')
            .eq('organization_id', org).in('partner_org_id', chunk).limit(chunk.length);
        fail(error, 'Failed to read the member lines');
        for (const r of (data ?? []) as Array<{ partner_org_id: string; line: string | null }>) {
            const line = (r.line ?? '').trim();
            if (line !== '') out.set(r.partner_org_id, line);
        }
    }
    return out;
}

// ── What flows ───────────────────────────────────────────────────────────────

export interface PairFlows { ours: SharingState | null; theirs: SharingState | null; granted: TermKind[]; received: TermKind[] }

/** The terms read a page at a time, to an empty page; past the guard the read refuses rather than cut. */
const TERM_PAGE = 1000;
const TERM_PAGES_MAX = 20;

/** For each pair: both agreements' states and the terms in force each way (kinds the app keeps, each once). */
export async function flowsOf(organizationId: string, pairs: ReadonlyArray<Pick<OrgAllianceRow, 'id' | 'org_a_id' | 'org_b_id'>>): Promise<Map<string, PairFlows>> {
    const org = requireOrgId(organizationId, 'flowsOf');
    const out = new Map<string, PairFlows>();
    for (const p of pairs) out.set(p.id, { ours: null, theirs: null, granted: [], received: [] });
    for (const chunk of chunksOf(pairs.map((p) => p.id))) {
        const sharing = await supabase.from('alliance_sharing').select('organization_id, alliance_id, state')
            .in('alliance_id', chunk).order('alliance_id', { ascending: true }).limit(chunk.length * 2);
        fail(sharing.error, 'Failed to read the sharing agreements');
        for (const r of (sharing.data ?? []) as Array<{ organization_id: string; alliance_id: string; state: SharingState }>) {
            const f = out.get(r.alliance_id);
            if (!f) continue;
            if (r.organization_id === org) f.ours = r.state; else f.theirs = r.state;
        }
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= TERM_PAGES_MAX) throw new Error('flowsOf: the terms did not end');
            let q = supabase.from('alliance_terms').select('id, organization_id, alliance_id, kind').in('alliance_id', chunk).eq('state', 'in_force');
            if (cursor !== null) q = q.gt('id', cursor);
            const terms = await q.order('id', { ascending: true }).limit(TERM_PAGE);
            fail(terms.error, 'Failed to read the terms');
            const termRows = (terms.data ?? []) as Array<{ id: string; organization_id: string; alliance_id: string; kind: TermKind }>;
            if (termRows.length === 0) break;
            for (const r of termRows) {
                const f = out.get(r.alliance_id);
                if (!f || !termKept(r.kind)) continue;
                const side = r.organization_id === org ? f.granted : f.received;
                if (!side.includes(r.kind)) side.push(r.kind);
            }
            cursor = termRows[termRows.length - 1].id;
        }
    }
    return out;
}

/** Concurrent reads per batch of the one-row-per-partner reads. */
const PER_PARTNER_BATCH = 10;

async function perPartner<T>(ids: readonly string[], read: (id: string) => Promise<T>): Promise<Map<string, T>> {
    const out = new Map<string, T>();
    for (let i = 0; i < ids.length; i += PER_PARTNER_BATCH) {
        const batch = ids.slice(i, i + PER_PARTNER_BATCH);
        const got = await Promise.all(batch.map(read));
        batch.forEach((id, k) => out.set(id, got[k]));
    }
    return out;
}

/** Our last message either way with each org (our copy), or null when there has been none. */
export async function lastContactOf(organizationId: string, partnerIds: readonly string[]): Promise<Map<string, string | null>> {
    const org = requireOrgId(organizationId, 'lastContactOf');
    return perPartner([...new Set(partnerIds)], async (partner) => {
        const { data, error } = await supabase.from('diplomatic_messages').select('created_at')
            .eq('organization_id', org).eq('partner_org_id', partner).order('created_at', { ascending: false }).limit(1);
        fail(error, 'Failed to read the last contact');
        return ((data ?? []) as Array<{ created_at: string }>)[0]?.created_at ?? null;
    });
}

/** Whether any of our members wrote to each org at or after the instant given (our copy, our org's sends). */
export async function repliedSince(organizationId: string, since: ReadonlyMap<string, string | null>): Promise<Map<string, boolean>> {
    const org = requireOrgId(organizationId, 'repliedSince');
    return perPartner([...since.keys()], async (partner) => {
        let q = supabase.from('diplomatic_messages').select('id')
            .eq('organization_id', org).eq('partner_org_id', partner).eq('sender_org_id', org);
        const at = since.get(partner);
        if (at) q = q.gte('created_at', at);
        const { data, error } = await q.order('id', { ascending: true }).limit(1);
        fail(error, 'Failed to read the replies');
        return ((data ?? []) as unknown[]).length > 0;
    });
}

// ── The viewer ───────────────────────────────────────────────────────────────

/** Intelligence is this viewer's to read here: intel:view (the resolved set) with the Intelligence switch on. A switch
 *  that cannot be read throws (never a guess either way). */
export async function readsIntelligence(organizationId: string, viewer: AllianceViewer | null | undefined): Promise<boolean> {
    const org = requireOrgId(organizationId, 'readsIntelligence');
    if (!permissionSatisfied(viewer?.permissions ?? [], 'intel:view')) return false;
    const on = await moduleSwitchOf(org, 'intel');
    if (on === null) throw new Error('readsIntelligence: the Intelligence switch could not be read');
    return on;
}

// ── Keyset cursors ───────────────────────────────────────────────────────────

/** A page's cursor: the last row's instant and id, opaque on the wire. */
export interface Keyset { at: string; id: string }

/** The words a stale or malformed cursor answers (a 400, never read as the first page). */
export const CURSOR_WORDS = 'That page is out of date. Start again from the top.';

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function encodeKeyset(k: Keyset): string {
    return Buffer.from(JSON.stringify([k.at, k.id]), 'utf8').toString('base64url');
}

/** Null for none, 'bad' for anything that is not one of ours. */
export function decodeKeyset(raw: unknown): Keyset | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > 300 || !/^[A-Za-z0-9_-]+$/.test(raw)) return 'bad';
    let v: unknown;
    try { v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { return 'bad'; }
    if (!Array.isArray(v) || v.length !== 2) return 'bad';
    const [a, i] = v as unknown[];
    if (typeof a !== 'string' || !ISO_RE.test(a) || typeof i !== 'string' || !ID_RE.test(i)) return 'bad';
    return { at: a, id: i };
}

/** Rows strictly before the cursor, newest first by (at column, id). Both values quoted inside the tree. */
export const beforeKeyset = (atCol: string, k: Keyset): string =>
    `${atCol}.lt.${quoteFilterValue(k.at)},and(${atCol}.eq.${quoteFilterValue(k.at)},id.lt.${quoteFilterValue(k.id)})`;

/** The standing order the board and the strip draw: allies, then neutrals, then rivals. */
export const STANDING_ORDER: Readonly<Record<AllianceStanding, number>> = Object.freeze({ Alliance: 0, Neutral: 1, Rivalry: 2 });

/** A term state that is still open (the agreement band). */
export const OPEN_STATES: readonly TermState[] = ['proposed', 'in_force'];
