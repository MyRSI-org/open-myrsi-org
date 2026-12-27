// =============================================================================
// The Alliances reads' shared pieces: the party rule and the ONE 404, the pairs, the faces with their roster counts, our
// readings, our member lines, what flows (terms in force each way, both agreements' states) and our last contact. Every
// helper takes the reader's org and is strict: a missing org throws, a failed read throws, never a confident empty. No
// embed: each table by its own keyed query, joined in code.
// =============================================================================

import { supabase, handleSupabaseError } from '../../common.js';
import { chunksOf } from '../../exactReads.js';
import { requireUuid } from '../../../pgrest.js';
import { type TermState } from '../../../alliances.js';
import type { OrgAllianceRow } from '../../../alliances/types.js';
import { allianceRefusal } from '../requests.js';
import { facesOf, type Face } from './partners.js';

/** The ONE 404 (a SecurityDenial in words, RECORD_GONE): a stranger, another org's record, a malformed id, none at all. */
export const gone = (orgId: string, fields: Record<string, string | number> = {}) => allianceRefusal(orgId, 'RECORD_GONE', fields);

/** The reader's org: required, a uuid. */
export function requireOrgId(organizationId: string | undefined, fn: string): string {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    return requireUuid(organizationId, 'organizationId').toLowerCase();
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

// ── Faces ────────────────────────────────────────────────────────────────────

export interface CountedFace extends Face { orgId: string; memberCount: number | null }

/** Each org's name, code and roster count (organizations.member_count, never the typed count). An org gone is absent. */
export async function countedFacesOf(organizationId: string, orgIds: readonly string[]): Promise<Map<string, CountedFace>> {
    requireOrgId(organizationId, 'countedFacesOf');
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

// ── Keyset cursors ───────────────────────────────────────────────────────────

/** A page's cursor: the last row's instant and id, opaque on the wire. */
export interface Keyset { at: string; id: string }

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

/** A term state that is still open (the agreement band). */
export const OPEN_STATES: readonly TermState[] = ['proposed', 'in_force'];
