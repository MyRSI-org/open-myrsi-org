// The orders reader. ONE reader for the `gov_orders` list, the `gov_order` record, the office record's orders in
// force and the citizen strip.
//
// Every scope is filtered IN SQL, before the cap (the v15 list cut at 200 and dropped other members' drafts after it,
// so a viewer's own drafts could vanish behind the cut): `in_force` (active and not past its expiry, read-time),
// `all` (every order but another member's draft), `mine` (the viewer's drafts). A draft is its author's alone: on a
// list, and as ONE 404 on the record. An order that applies to named units lists for every gov:view holder with its
// "Applies to" units; applying it is a matter of who must follow it, never of who may read it.
import { supabase } from '../../common.js';
import { listMetaOf } from '../../../listMeta.js';
import { orderStatusAt } from '../../../governmentReadTime.js';
import type { GovOrderCounts, GovOrderCursor, GovOrderRecord, GovOrderRow, GovOrderScope, GovPage } from '../../../governmentReads.js';
import {
    headCountOrNull, oneOf, readOfficeRefs, readPeople, rowsOf, toGovPerson, toOfficeRef, quotedInstant,
    type GovViewer,
} from './common.js';
import { chunksOf } from '../../exactReads.js';
import { containsForOr } from '../../../pgrest.js';
import { matchWords, rowsOrThrow } from '../../search/text.js';

/** The list's columns (no body: the record carries it). The preamble (the row's summary) and a revoke's reason. */
const ORDER_LIST_COLS = 'id, number, title, status, effective_at, expires_at, issued_at, revoked_at, created_at, issuer_user_id, issuer_position_id, applies_to_all, preamble, revoked_reason';
/** The record's columns. */
const ORDER_FULL_COLS = `${ORDER_LIST_COLS}, body, rationale, revoked_by_user_id, revoked_by_position_id, related_bill_id`;

export interface OrderBaseRow {
    id: string;
    number: string | null;
    title: string;
    status: string;
    effective_at: string | null;
    expires_at: string | null;
    issued_at: string | null;
    revoked_at: string | null;
    created_at: string;
    issuer_user_id: number;
    issuer_position_id: number | null;
    applies_to_all: boolean;
    preamble?: string | null;
    body?: string;
    rationale?: string | null;
    revoked_reason?: string | null;
    revoked_by_user_id?: number | null;
    revoked_by_position_id?: number | null;
    related_bill_id?: number | null;
}

interface ScopeRow { order_id: string; unit_id: number | null; unit_label: string }

/** A hard ceiling on one list page (the kit's 25 / 50 / 100, and the legacy list's 200). */
export const ORDER_PAGE_MAX = 200;

/** The viewer's id, checked: it reaches a logic tree. */
function viewerIdOf(viewer: GovViewer): number {
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('government orders: the viewer is required');
    return viewer.id;
}

interface ScopeFilterable<Q> {
    eq(column: string, value: unknown): Q;
    or(filters: string): Q;
}

/** The scope, as SQL. `nowIso` is the instant the read judges expiry at. */
export function applyOrderScope<Q extends ScopeFilterable<Q>>(query: Q, scope: GovOrderScope, viewerId: number, nowIso: string): Q {
    switch (scope) {
        case 'in_force':
            return query.eq('status', 'active').or(`expires_at.is.null,expires_at.gt.${quotedInstant(nowIso)}`);
        case 'mine':
            return query.eq('status', 'draft').eq('issuer_user_id', viewerId);
        case 'all':
            // Every order but another member's draft.
            return query.or(`status.neq.draft,issuer_user_id.eq.${viewerId}`);
    }
}

/** Every row strictly after the cursor in the list's order (created_at, then id, both descending). */
function keysetAfter(cursor: GovOrderCursor): string {
    const t = quotedInstant(cursor.before);
    if (!/^[0-9a-f-]{36}$/.test(cursor.beforeId)) throw new Error('government orders: invalid cursor');
    return `created_at.lt.${t},and(created_at.eq.${t},id.lt.${cursor.beforeId})`;
}

/** What a page of orders reads with it: who issued, from which office, and which units it applies to. */
interface OrderContext {
    people: Map<number, { id: number; name: string | null; avatar_url: string | null; rsi_handle?: string | null }>;
    offices: Map<number, { id: number; name: string | null; icon?: string | null; archived_at: string | null }>;
    scopes: Map<string, ScopeRow[]>;
}

export async function readOrderContext(organizationId: string, rows: readonly OrderBaseRow[], withHandle: boolean): Promise<OrderContext> {
    const people = await readPeople(organizationId, rows.flatMap((r) => [r.issuer_user_id, r.revoked_by_user_id]), withHandle);
    const offices = await readOfficeRefs(organizationId, rows.flatMap((r) => [r.issuer_position_id, r.revoked_by_position_id]));
    const scopes = new Map<string, ScopeRow[]>();
    const scoped = rows.filter((r) => r.applies_to_all !== true).map((r) => r.id);
    for (const ids of chunksOf(scoped)) {
        // An order names a handful of units; the page's orders together stay far under the read's limit.
        const found = rowsOf<ScopeRow>(await supabase.from('government_order_scopes')
            .select('order_id, unit_id, unit_label')
            .eq('organization_id', organizationId)
            .in('order_id', ids)
            .order('id', { ascending: true })
            .limit(1000), 'the orders\' units');
        if (found.length >= 1000) throw new Error('government orders: too many unit rows to read whole');
        for (const s of found) scopes.set(s.order_id, [...(scopes.get(s.order_id) ?? []), s]);
    }
    return { people, offices, scopes };
}

/** The new list row: an allowlist rebuild, the status as read now. */
export function toOrderRow(r: OrderBaseRow, ctx: OrderContext, nowMs: number): GovOrderRow {
    const appliesToAll = r.applies_to_all === true;
    return {
        id: r.id,
        number: r.number ?? null,
        title: r.title,
        status: orderStatusAt(r, nowMs),
        effectiveAt: r.effective_at ?? null,
        expiresAt: r.expires_at ?? null,
        issuedAt: r.issued_at ?? null,
        revokedAt: r.revoked_at ?? null,
        createdAt: r.created_at,
        issuer: toGovPerson(ctx.people.get(r.issuer_user_id)),
        issuerOffice: r.issuer_position_id == null ? null : toOfficeRef(ctx.offices.get(r.issuer_position_id)),
        appliesToAll,
        appliesTo: appliesToAll ? [] : (ctx.scopes.get(r.id) ?? []).map((s) => ({ unitId: s.unit_id ?? null, label: s.unit_label })),
        preamble: r.preamble ?? null,
        revokedReason: r.revoked_reason ?? null,
    };
}
export interface OrderPageQuery {
    scope: GovOrderScope;
    limit: number;
    cursor: GovOrderCursor | null;
    /** Only orders issued from this office (the office record's orders in force). */
    officeId?: number;
    /** The title matches this, IN SQL before the cap (gov_orders `q`). */
    search?: string | null;
}

/** One page of base rows, newest first, the scope in SQL; `next` only when the page was full and more follow. */
export async function readOrderBaseRows(organizationId: string, viewer: GovViewer, q: OrderPageQuery, full: boolean, nowIso: string = new Date().toISOString()): Promise<{ rows: OrderBaseRow[]; next: GovOrderCursor | null }> {
    if (!organizationId) throw new Error('readOrderBaseRows: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const limit = Math.min(Math.max(Math.trunc(q.limit) || 1, 1), ORDER_PAGE_MAX);
    let query = supabase.from('government_orders')
        .select(full ? ORDER_FULL_COLS : ORDER_LIST_COLS)
        .eq('organization_id', organizationId);
    query = applyOrderScope(query, q.scope, viewerId, nowIso);
    if (q.officeId !== undefined) query = query.eq('issuer_position_id', q.officeId);
    // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
    if (q.search) query = query.or(`title.imatch.${containsForOr(q.search)}`);
    if (q.cursor) query = query.or(keysetAfter(q.cursor));
    const rows = rowsOf<OrderBaseRow>(await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit + 1), 'the orders');
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { rows: page, next: rows.length > limit && last ? { before: last.created_at, beforeId: last.id } : null };
}

/** `gov_orders`: one page of the scope's orders, with its meta and the next cursor. */
export async function readOrdersPage(organizationId: string, viewer: GovViewer, q: OrderPageQuery): Promise<GovPage<GovOrderRow, GovOrderCursor>> {
    const nowMs = Date.now();
    const { rows, next } = await readOrderBaseRows(organizationId, viewer, q, false, new Date(nowMs).toISOString());
    const ctx = await readOrderContext(organizationId, rows, false);
    const out = rows.map((r) => toOrderRow(r, ctx, nowMs));
    return { rows: out, meta: listMetaOf(out, q.limit, (r) => r.createdAt), next };
}

/** 1 January of `nowIso`'s year, UTC: where "revoked this year" starts. */
export function startOfYearUtc(nowIso: string): string {
    const now = new Date(nowIso);
    if (!Number.isFinite(now.getTime())) throw new Error('government orders: invalid instant');
    return new Date(Date.UTC(now.getUTCFullYear(), 0, 1)).toISOString();
}

/**
 * `govOrdersCounts`: each page tab's exact head count under the search, as its list reads it (applyOrderScope: `mine`
 * the viewer's own drafts, `all` every order but another member's draft), and the header's two totals over every order
 * whatever the search, "7 in force · 3 revoked this year". Each count stands alone: one that could not be read is null
 * (Unavailable, never 0). Never a safeFetch, never a row read.
 */
export async function readOrderCounts(organizationId: string, viewer: GovViewer, search: string | null | undefined, nowIso: string = new Date().toISOString()): Promise<GovOrderCounts> {
    if (!organizationId) throw new Error('readOrderCounts: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const head = () => supabase.from('government_orders').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    const scoped = (scope: GovOrderScope, withSearch: boolean) => {
        const query = applyOrderScope(head(), scope, viewerId, nowIso);
        // Escaped as a regex literal and quoted (lib/pgrest.ts containsForOr): nothing typed can change the filter.
        return withSearch && search ? query.or(`title.imatch.${containsForOr(search)}`) : query;
    };
    const [inForceTab, allTab, mineTab, inForceAll, revokedThisYear] = await Promise.all([
        headCountOrNull('the orders in force (count)', organizationId, () => scoped('in_force', true)),
        headCountOrNull('every order (count)', organizationId, () => scoped('all', true)),
        headCountOrNull('your draft orders (count)', organizationId, () => scoped('mine', true)),
        // With no search the header's in-force total IS the tab's; it is read once.
        search ? headCountOrNull('the orders in force (total)', organizationId, () => scoped('in_force', false)) : Promise.resolve(undefined),
        headCountOrNull('the orders revoked this year', organizationId, () => head().eq('status', 'revoked').gte('revoked_at', startOfYearUtc(nowIso))),
    ]);
    return {
        scopes: { in_force: inForceTab, all: allTab, mine: mineTab },
        inForce: inForceAll === undefined ? inForceTab : inForceAll,
        revokedThisYear,
    };
}

/** One order as its base row, or null: missing, another org's, or another member's draft (ONE 404). */
async function readOrderBase(organizationId: string, viewer: GovViewer, orderId: string): Promise<OrderBaseRow | null> {
    if (!organizationId) throw new Error('readOrderBase: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) return null;
    const row = oneOf<OrderBaseRow>(await supabase.from('government_orders')
        .select(ORDER_FULL_COLS)
        .eq('id', orderId.toLowerCase())
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the order');
    if (!row) return null;
    if (row.status === 'draft' && row.issuer_user_id !== viewerId) return null;
    return row;
}

/** `gov_order`: the record, or null (ONE 404). */
export async function readOrderRecord(organizationId: string, viewer: GovViewer, orderId: string): Promise<GovOrderRecord | null> {
    const row = await readOrderBase(organizationId, viewer, orderId);
    if (!row) return null;
    const nowMs = Date.now();
    const ctx = await readOrderContext(organizationId, [row], false);
    let relatedBill: { id: number; title: string } | null = null;
    if (typeof row.related_bill_id === 'number') {
        // In-org, and never a Draft (a draft bill is its author's alone).
        const bill = oneOf<{ id: number; title: string; status: string; author_id: number }>(await supabase.from('government_legislation')
            .select('id, title, status, author_id')
            .eq('id', row.related_bill_id)
            .eq('organization_id', organizationId)
            .maybeSingle(), 'the order\'s bill');
        if (bill && (bill.status !== 'Draft' || bill.author_id === viewer.id)) relatedBill = { id: bill.id, title: bill.title };
    }
    const base = toOrderRow(row, ctx, nowMs);
    return {
        order: {
            ...base,
            preamble: row.preamble ?? null,
            body: row.body ?? '',
            rationale: row.rationale ?? null,
            revokedReason: row.revoked_reason ?? null,
            revokedBy: row.revoked_by_user_id == null ? null : toGovPerson(ctx.people.get(row.revoked_by_user_id)),
            revokedByOffice: row.revoked_by_position_id == null ? null : toOfficeRef(ctx.offices.get(row.revoked_by_position_id)),
            relatedBill,
        },
    };
}

// ── The search's leg (lib/db/search/kinds/order.ts) ─────────────────────────────────────────────────────────

/** What a search matches on an order: the two things its row shows, its number and its title. */
export const ORDER_SEARCH_COLUMNS: readonly string[] = Object.freeze(['number', 'title']);

/**
 * `search:global`'s orders: the list's scope in SQL (`in_force` by default; `all` on "Show ended orders too", which is every
 * order but another member's draft), every word in the number or the title in SQL, newest first, cut at `take`; then the
 * list's own context and row. The same select as the list (ORDER_LIST_COLS). Throws with a code alone (the term never in
 * an error): lib/db/search/text.ts rowsOrThrow.
 */
export async function searchOrderRows(organizationId: string, viewer: GovViewer, q: { words: readonly string[]; ended: boolean; take: number; issuerId?: number | null }, nowMs: number = Date.now()): Promise<GovOrderRow[]> {
    if (!organizationId) throw new Error('searchOrderRows: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const take = Math.min(Math.max(Math.trunc(q.take) || 1, 1), ORDER_PAGE_MAX);
    const issuerId = q.issuerId ?? null;
    if (issuerId !== null && !(Number.isSafeInteger(issuerId) && issuerId > 0)) throw new Error('searchOrderRows: issuerId must be a member id');
    let query = supabase.from('government_orders')
        .select(ORDER_LIST_COLS)
        .eq('organization_id', organizationId);
    query = applyOrderScope(query, q.ended ? 'all' : 'in_force', viewerId, new Date(nowMs).toISOString());
    query = matchWords(query, ORDER_SEARCH_COLUMNS, q.words);
    // The orders that member issued (the issuer every row names), in SQL before the cut.
    if (issuerId !== null) query = query.eq('issuer_user_id', issuerId);
    const rows = rowsOrThrow<OrderBaseRow>(await query
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(take), 'the orders searched');
    const ctx = await readOrderContext(organizationId, rows, false);
    return rows.map((r) => toOrderRow(r, ctx, nowMs));
}

/** The recents' re-check: these orders as the list rows them, each one the record would open (another member's draft never). */
export async function readOrderRowsById(organizationId: string, viewer: GovViewer, ids: readonly string[], nowMs: number = Date.now()): Promise<GovOrderRow[]> {
    if (!organizationId) throw new Error('readOrderRowsById: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    const wanted = ids.filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
    if (wanted.length === 0) return [];
    let query = supabase.from('government_orders')
        .select(ORDER_LIST_COLS)
        .eq('organization_id', organizationId)
        .in('id', wanted);
    query = applyOrderScope(query, 'all', viewerId, new Date(nowMs).toISOString());
    const rows = rowsOrThrow<OrderBaseRow>(await query
        .order('id', { ascending: true })
        .limit(wanted.length), 'the orders re-checked');
    const ctx = await readOrderContext(organizationId, rows, false);
    return rows.map((r) => toOrderRow(r, ctx, nowMs));
}
