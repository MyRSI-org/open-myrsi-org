// =============================================================================
// Kit on request
// =============================================================================
// An ally that GRANTS kit on request (an alliance_terms row of kind kit_on_request, in force, organization_id the grantor,
// partner_org_id the asker, naming its own stockrooms in alliance_term_stockrooms) lets the ASKING org's alliance:manage
// holders ask for its stock in those stockrooms. The ask is a withdrawal request in the GRANTOR's own Warehouse queue
// (warehouse_requests in the grantor's tenant: no member requester, requester_org_id the asker, requester_label its name,
// alliance_term_id the term), decided there by the grantor's warehouse:manage holders as any withdrawal is, so only the
// grantor's own stock ever moves, and only when the grantor decides. Nothing is written in the asker's tenant but the
// decision's notice (notices.ts tellKitDecided, from api/actions/warehouse.ts).
//   - readPartnerStock (alliance_partner_stock?org=, alliance:manage): the grantor's stock in the term's stockrooms only,
//     each line its item's name and the quantity on offer; nothing else of theirs.
//   - requestKit (alliance:request_kit { partnerOrgId, stockId, quantity, reason }, alliance:manage): only under that term
//     in force; the stock asserted in the GRANTOR's org (a SecurityDenial otherwise) and in one of the term's stockrooms
//     (NOT_IN_SCOPE) before anything is written; at most what the read shows; never a Client (by the system Client ROLE
//     ID, failing closed). The grantor's deciders are owed it from the one writer (lib/db/warehouseOwed.ts oweWithdrawal);
//     the ask's own row and the term are read again after its owed rows are written, so a drop, an end, the asking org
//     gone or a decision that landed first leaves nothing open.
//   - cancelKitRequest (alliance:cancel_kit_request { requestId }, alliance:manage): our own org's ask, still open,
//     withdrawn from the grantor's queue; its owed rows there close (`system:withdrawn`).
//   - readKitAsks (alliance_kit_asks?org=, alliance:manage): our own open asks on that partner's queue, gated on the term in
//     force and the withheld check (not on Warehouse being on there: the grantor switching it off closes no ask, and the
//     ask stays ours to withdraw), so the asker's Withdraw survives a reload.
// The term dropped or ended and the asking org gone close the open asks (warehouseOwed.ts closeOrgAsks).

import { supabase, handleSupabaseError, broadcastToOrg } from '../common.js';
import { SecurityDenial } from '../../errors.js';
import { BadRequest } from '../../../api/actions/badRequest.js';
import { requireUuid } from '../../pgrest.js';
import { chunksOf } from '../exactReads.js';
import { reasonProblem, WITHDRAWAL_REASON_MAX } from '../../logistics/rules.js';
import { REQUESTER_LABEL_MAX } from '../../alliances.js';
import { createWithdrawalRequest } from '../warehouse.js';
import { oweWithdrawal, resolveWithdrawalOwed } from '../warehouseOwed.js';
import { allianceRefusal } from './requests.js';
import { termContextOf, termInForceId, termInForceRow, termOffered, TERM_SCOPE_MAX } from './terms.js';
import { liveNonClientsOf, ALLIANCE_CLOSED, ALLIANCE_WITHDRAWN } from './notices.js';
import { orgsWithheldFrom, orgWithheldFrom } from './reads/partners.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.alliances.kit' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The refusals in words this module adds (the states are ALLIANCE_WORDS': TERM_NOT_IN_FORCE, NOT_IN_SCOPE, RECORD_GONE). */
/**
 * The most kit asks our org may have open (pending or approved) on one partner's queue at once. A soft bound: counted
 * before the ask is filed, so asks pressed at the same instant may each pass the count.
 */
export const KIT_OPEN_ASKS_MAX = 20;
const KIT_OPEN_ASKS_MAX_WORDS = 'twenty';

export const KIT_WORDS = {
    QUANTITY: 'Ask for a whole number, at least 1.',
    TOO_MANY: 'Ask for no more than they offer.',
    CLIENT: "Clients can't ask an ally for kit.",
    STOCK_NOT_THEIRS: "That isn't stock they share with you.",
    OPEN_ASKS: `You have ${KIT_OPEN_ASKS_MAX_WORDS} kit asks waiting on them. Wait for an answer, or withdraw one, before asking again.`,
} as const;

/** One line of a partner's stock as we read it: the item's name and the quantity on offer. Nothing else of theirs. */
export interface PartnerStockLine { stockId: number; name: string; quantity: number }
export interface PartnerStockAnswer { partnerOrgId: string; lines: PartnerStockLine[] }

/** Stock read a page at a time, to an empty page; past the guard the read refuses rather than cut. */
const STOCK_PAGE = 1000;
const STOCK_MAX_PAGES = 20;

type StockFigures = { id: number; catalog_id: number; location_id: number | null; quantity_on_hand: number | null; quantity_reserved: number | null };
const STOCK_COLS = 'id, catalog_id, location_id, quantity_on_hand, quantity_reserved';

/**
 * What a line offers an ally: its net free figure, on hand less what open requests and agreed sales hold (never below 0),
 * as a foreign viewer reads a listing. The grantor still decides each ask in its own queue.
 */
const offered = (s: StockFigures): number =>
    Math.max(0, Number(s.quantity_on_hand ?? 0) - Number(s.quantity_reserved ?? 0));

/** The partner from the wire: a uuid other than ours, else the ONE 404. */
function partnerOf(orgId: string, raw: unknown): string {
    if (typeof raw !== 'string') throw allianceRefusal(orgId, 'RECORD_GONE', {});
    let partner: string;
    try { partner = requireUuid(raw, 'partnerOrgId'); } catch { throw allianceRefusal(orgId, 'RECORD_GONE', {}); }
    if (partner === orgId) throw allianceRefusal(orgId, 'RECORD_GONE', {});
    return partner;
}

/**
 * The kit term row `grantor` holds in force for `asker` (an Active Alliance, the grantor's row `in_force`), whatever is
 * switched on in either org. None is TERM_NOT_IN_FORCE, and so is a grantor `withheld` from the asking member. The pair
 * and the term are read whatever either finds (termInForceRow), so a withheld grantor and a stranger cost the same reads.
 * Strict reads.
 */
async function kitTermInForce(grantor: string, asker: string, withheld: boolean): Promise<{ termId: string }> {
    const term = await termInForceRow(grantor, asker, 'kit_on_request');
    if (!term || withheld) throw allianceRefusal(asker, 'TERM_NOT_IN_FORCE', { partnerOrgId: grantor });
    return term;
}

/**
 * The kit term `grantor` gives `asker` today (kitTermInForce, and Warehouse on in the grantor's org) and the stockrooms it
 * names, all in the grantor's tenant. Warehouse off is TERM_NOT_IN_FORCE: nothing is offered and nothing may be asked.
 */
async function kitTermOf(grantor: string, asker: string, withheld = false): Promise<{ termId: string; rooms: Set<number> }> {
    const term = await kitTermInForce(grantor, asker, withheld);
    const ctx = await termContextOf(grantor);
    if (!termOffered('kit_on_request', ctx, ctx)) throw allianceRefusal(asker, 'TERM_NOT_IN_FORCE', { termId: term.termId });
    const { data, error } = await supabase.from('alliance_term_stockrooms').select('location_id')
        .eq('organization_id', grantor).eq('term_id', term.termId).limit(TERM_SCOPE_MAX);
    handleSupabaseError({ error, message: 'Failed to read the stockrooms' });
    return { termId: term.termId, rooms: new Set(((data ?? []) as Array<{ location_id: number }>).map((r) => Number(r.location_id))) };
}

/** The grantor's live (unarchived) catalogue lines' names, by id. A failed read throws. */
async function liveNamesOf(grantor: string, catalogIds: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (const chunk of chunksOf([...new Set(catalogIds)])) {
        const { data, error } = await supabase.from('warehouse_catalog').select('id, name, archived_at')
            .eq('organization_id', grantor).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the items' });
        for (const c of (data ?? []) as Array<{ id: number; name: string; archived_at: string | null }>) {
            if (!c.archived_at) out.set(Number(c.id), c.name);
        }
    }
    return out;
}

/**
 * `alliance_partner_stock?org=` for `organizationId` (the asker): the partner's stock in the stockrooms of the kit term it
 * grants us, each line its item's name and the quantity on offer, by name; an archived item is not offered. Strict: a
 * failed read throws (never a confident empty); no term in force is TERM_NOT_IN_FORCE. An org withheld from the viewer
 * (partners.ts orgsWithheldFrom), partner or not, is answered as a stranger is: TERM_NOT_IN_FORCE in the same words, after
 * the same pair and term reads (kitTermOf), so its stock, its term and whether we are its partner never reach them, and
 * the answer never tells it from an org that grants us nothing; a viewer who cannot be placed is the narrowest reader.
 */
export async function readPartnerStock(organizationId: string, viewer: IntelReaderSource | null | undefined, partnerOrgId: unknown): Promise<PartnerStockAnswer> {
    if (!organizationId) throw new Error('readPartnerStock: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    const partner = partnerOf(orgId, partnerOrgId);
    const withheld = (await orgsWithheldFrom(orgId, viewer, [partner])).has(partner.toLowerCase());
    const { rooms } = await kitTermOf(partner, orgId, withheld);
    if (rooms.size === 0) return { partnerOrgId: partner, lines: [] };
    const stock: StockFigures[] = [];
    let cursor: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= STOCK_MAX_PAGES) throw new Error('readPartnerStock: the stock listing did not end');
        let q = supabase.from('v_warehouse_stock_with_qty').select(STOCK_COLS)
            .eq('organization_id', partner).in('location_id', [...rooms]);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(STOCK_PAGE);
        handleSupabaseError({ error, message: 'Failed to read the stock' });
        const rows = (data ?? []) as StockFigures[];
        if (rows.length === 0) break;
        stock.push(...rows);
        cursor = Number(rows[rows.length - 1].id);
    }
    const names = await liveNamesOf(partner, stock.map((s) => Number(s.catalog_id)));
    const lines = stock
        .filter((s) => names.has(Number(s.catalog_id)))
        .map((s) => ({ stockId: Number(s.id), name: names.get(Number(s.catalog_id)) as string, quantity: offered(s) }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.stockId - b.stockId);
    return { partnerOrgId: partner, lines };
}

/** One of our open asks on a partner's queue, as we read it back: the item's name (null once its line is gone), the
 *  quantity asked and how it stands. Nothing else of theirs. */
export interface KitAskLine { requestId: string; stockId: number; name: string | null; quantity: number; status: 'pending' | 'approved'; askedAt: string }
export interface KitAsksAnswer { partnerOrgId: string; asks: KitAskLine[] }

/** Past this many open asks the read refuses rather than cut; KIT_OPEN_ASKS_MAX is a soft bound, so this is wider. */
export const KIT_ASKS_READ_MAX = 200;

/** The grantor's names for stock lines we asked for, by stock id, archived items included (we were shown them). */
async function askedNamesOf(grantor: string, stockIds: number[]): Promise<Map<number, string>> {
    const catalogOf = new Map<number, number>();
    for (const chunk of chunksOf([...new Set(stockIds)])) {
        const { data, error } = await supabase.from('warehouse_stock').select('id, catalog_id')
            .eq('organization_id', grantor).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the stock' });
        for (const s of (data ?? []) as Array<{ id: number; catalog_id: number }>) catalogOf.set(Number(s.id), Number(s.catalog_id));
    }
    const names = new Map<number, string>();
    for (const chunk of chunksOf([...new Set(catalogOf.values())])) {
        const { data, error } = await supabase.from('warehouse_catalog').select('id, name')
            .eq('organization_id', grantor).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the items' });
        for (const c of (data ?? []) as Array<{ id: number; name: string }>) names.set(Number(c.id), c.name);
    }
    const out = new Map<number, string>();
    for (const [stockId, catalogId] of catalogOf) {
        const name = names.get(catalogId);
        if (name !== undefined) out.set(stockId, name);
    }
    return out;
}

/**
 * `alliance_kit_asks?org=` for `organizationId` (the asker): our own open asks (pending or approved) on the partner's queue,
 * oldest first, each its id, the item's name, the quantity asked and its status, so Withdraw survives a reload. Gated on the
 * term (kitTermInForce): no kit term in force is TERM_NOT_IN_FORCE, and so is a partner withheld from the viewer, in the
 * same words after the same pair and term reads (a dropped or ended term has already closed our asks). NOT on Warehouse
 * being on in the grantor's org: switching it off closes no ask, still counted towards KIT_OPEN_ASKS_MAX and still ours to
 * withdraw (cancelKitRequest), so while it is off the stock read refuses and this one still answers. Strict: a failed read
 * throws, and more open asks than KIT_ASKS_READ_MAX refuses rather than cut.
 */
export async function readKitAsks(organizationId: string, viewer: IntelReaderSource | null | undefined, partnerOrgId: unknown): Promise<KitAsksAnswer> {
    if (!organizationId) throw new Error('readKitAsks: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    const partner = partnerOf(orgId, partnerOrgId);
    const withheld = (await orgsWithheldFrom(orgId, viewer, [partner])).has(partner.toLowerCase());
    await kitTermInForce(partner, orgId, withheld);
    const { data, error } = await supabase.from('warehouse_requests').select('id, stock_id, requested_quantity, status, created_at')
        .eq('organization_id', partner).eq('requester_org_id', orgId).in('status', ['pending', 'approved'])
        .order('created_at', { ascending: true }).limit(KIT_ASKS_READ_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read our kit asks' });
    const rows = (data ?? []) as Array<{ id: string; stock_id: number | null; requested_quantity: number; status: 'pending' | 'approved'; created_at: string }>;
    if (rows.length > KIT_ASKS_READ_MAX) throw new Error('readKitAsks: more open asks than the read holds');
    const names = await askedNamesOf(partner, rows.flatMap((r) => (isId(Number(r.stock_id)) ? [Number(r.stock_id)] : [])));
    return {
        partnerOrgId: partner,
        asks: rows.map((r) => ({
            requestId: r.id, stockId: Number(r.stock_id), name: names.get(Number(r.stock_id)) ?? null,
            quantity: Number(r.requested_quantity), status: r.status, askedAt: r.created_at,
        })),
    };
}

/** The label the grantor's queue names us by: our directory name, else our org's name, else its address (at most 80). */
export async function labelOf(orgId: string): Promise<string> {
    const [{ data: face, error: faceErr }, { data: org, error: orgErr }] = await Promise.all([
        supabase.from('org_directory_profiles').select('display_name').eq('organization_id', orgId).maybeSingle(),
        supabase.from('organizations').select('name, slug').eq('id', orgId).maybeSingle(),
    ]);
    handleSupabaseError({ error: faceErr, message: 'Failed to read the org' });
    handleSupabaseError({ error: orgErr, message: 'Failed to read the org' });
    const name = String((face as { display_name?: string | null } | null)?.display_name ?? '').trim()
        || String((org as { name?: string | null } | null)?.name ?? '').trim()
        || String((org as { slug?: string | null } | null)?.slug ?? '').trim()
        || 'A partner org';
    return [...name].slice(0, REQUESTER_LABEL_MAX).join('');
}

export interface KitAskResult { requestId: string; partnerOrgId: string; quantity: number }

/**
 * alliance:request_kit { partnerOrgId, stockId, quantity, reason } (alliance:manage): our org asks `partnerOrgId` for
 * `quantity` of one stock line, under the kit term it grants us. Every check passes before anything is written; the ask
 * lands in the PARTNER's queue only. The actor is the session's member and never a Client.
 */
export async function requestKit(
    organizationId: string,
    input: { partnerOrgId: unknown; stockId: unknown; quantity: unknown; reason: unknown },
    actorUserId?: number | null,
    viewer?: IntelReaderSource | null,
): Promise<KitAskResult> {
    if (!organizationId) throw new Error('requestKit: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    if (!isId(actorUserId)) throw new Error('requestKit: a member is required');
    // A Client never asks (by the system Client ROLE ID; a role that cannot be placed, or a failed read, is a refusal).
    if ((await liveNonClientsOf(orgId, [actorUserId])).length === 0) {
        throw new SecurityDenial(KIT_WORDS.CLIENT, { auditEvent: 'authz.client_role.denied', fields: { fn: 'requestKit', organizationId: orgId, userId: actorUserId } });
    }
    const q = input.quantity;
    if (typeof q !== 'number' || !Number.isSafeInteger(q) || q < 1) throw new Error(KIT_WORDS.QUANTITY);
    const problem = reasonProblem(input.reason, WITHDRAWAL_REASON_MAX);
    if (problem) throw new Error(problem === 'Say why.' ? 'Say what the kit is for.' : problem);
    const reason = String(input.reason).trim();
    const partner = partnerOf(orgId, input.partnerOrgId);
    const notTheirs = (): SecurityDenial => new SecurityDenial(KIT_WORDS.STOCK_NOT_THEIRS, {
        auditEvent: 'authz.cross_org.denied', fields: { fn: 'requestKit', organizationId: orgId, partnerOrgId: partner },
    });
    if (!isId(input.stockId)) throw notTheirs();
    const stockId = input.stockId;

    // A grantor withheld from the asking member (partners.ts orgsWithheldFrom; none is the narrowest reader) is
    // answered as one granting us nothing, its sight read whatever the term read finds.
    const term = await kitTermOf(partner, orgId, await orgWithheldFrom(orgId, viewer, partner));
    // The stock in the GRANTOR's org (ours, a third org's or none is a cross-org denial), then in the term's stockrooms.
    const { data: stockRow, error: stockErr } = await supabase.from('v_warehouse_stock_with_qty').select(STOCK_COLS)
        .eq('id', stockId).eq('organization_id', partner).maybeSingle();
    handleSupabaseError({ error: stockErr, message: 'Failed to read the stock' });
    const stock = stockRow as StockFigures | null;
    if (!stock) throw notTheirs();
    if (stock.location_id === null || !term.rooms.has(Number(stock.location_id))) {
        throw allianceRefusal(orgId, 'NOT_IN_SCOPE', { partnerOrgId: partner, stockId });
    }
    if (!(await liveNamesOf(partner, [Number(stock.catalog_id)])).has(Number(stock.catalog_id))) {
        throw allianceRefusal(orgId, 'NOT_IN_SCOPE', { partnerOrgId: partner, stockId });
    }
    if (q > offered(stock)) throw new Error(KIT_WORDS.TOO_MANY);
    // Our open asks on their queue, counted exactly; a count that fails refuses (never an ask past the bound on a guess).
    const { count: open, error: openErr } = await supabase.from('warehouse_requests').select('id', { count: 'exact', head: true })
        .eq('organization_id', partner).eq('requester_org_id', orgId).in('status', ['pending', 'approved']);
    handleSupabaseError({ error: openErr, message: 'Failed to count our kit asks' });
    if (typeof open !== 'number') throw new Error('Failed to count our kit asks');
    if (open >= KIT_OPEN_ASKS_MAX) throw new BadRequest(KIT_WORDS.OPEN_ASKS);

    const request = await createWithdrawalRequest(partner, null, {
        stockId, requestedQuantity: q, reasonCategory: 'other', reasonNotes: reason,
    }, { requesterOrg: { orgId, label: await labelOf(orgId), termId: term.termId } });
    // The owed rows are written FIRST, then the ask's own row and its term are read again. A drop, an end, the asking org
    // gone or a decision that landed before this read resolved no rows (there were none yet): the ask is no longer pending,
    // or its term went, and its rows close here whatever any closer moved. One that lands after this read finds the ask and
    // its rows and closes them itself. A failed read leaves the ask filed (it was asked under a term in force), logged,
    // rather than telling the asker it was not.
    await oweWithdrawal(partner, request.id, null);
    const filed: KitAskResult = { requestId: request.id, partnerOrgId: partner, quantity: q };
    let status: string | null;
    let still: Awaited<ReturnType<typeof termInForceId>>;
    try {
        const [{ data: own, error: ownErr }, termNow] = await Promise.all([
            supabase.from('warehouse_requests').select('status').eq('id', request.id).eq('organization_id', partner).maybeSingle(),
            termInForceId(partner, orgId, 'kit_on_request'),
        ]);
        handleSupabaseError({ error: ownErr, message: 'Failed to read the kit request' });
        status = (own as { status?: string | null } | null)?.status ?? null;
        still = termNow;
    } catch (err) {
        log.warn('a kit ask was filed but it or its term could not be read again', { organizationId: orgId, partnerOrgId: partner, err });
        return filed;
    }
    if (!still || still.termId !== term.termId) {
        if (status === 'pending' || status === 'approved') {
            const { data: moved, error } = await supabase.from('warehouse_requests')
                .update({ status: 'cancelled', updated_at: new Date().toISOString() })
                .eq('id', request.id).eq('organization_id', partner).eq('requester_org_id', orgId).in('status', ['pending', 'approved'])
                .select('id');
            if (error) log.error('a kit ask whose term went was not withdrawn', { organizationId: orgId, partnerOrgId: partner, code: error.code });
            if (((moved ?? []) as unknown[]).length > 0) broadcastToOrg(partner, 'warehouse:request_update', { requestId: request.id });
        }
        await resolveWithdrawalOwed(partner, request.id, ALLIANCE_CLOSED);
        // Decided by the grantor while the term still held: the ask stands as decided, and the asker is told of it.
        if (status === 'denied' || status === 'fulfilled') return filed;
        throw allianceRefusal(orgId, 'TERM_NOT_IN_FORCE', { termId: term.termId });
    }
    if (status !== 'pending') await resolveWithdrawalOwed(partner, request.id, ALLIANCE_CLOSED);
    return filed;
}

/**
 * alliance:cancel_kit_request { requestId } (alliance:manage): our org's own ask, still open (pending or approved),
 * withdrawn from the grantor's queue; its owed rows there close (`system:withdrawn`). Another org's ask, a member's
 * withdrawal, a malformed id or none is the ONE 404; one already decided is RECORD_GONE.
 */
export async function cancelKitRequest(organizationId: string, requestId: unknown, actorUserId?: number | null): Promise<{ applied: true }> {
    if (!organizationId) throw new Error('cancelKitRequest: organizationId is required');
    const orgId = requireUuid(organizationId, 'organizationId');
    if (!isId(actorUserId)) throw new Error('cancelKitRequest: a member is required');
    let id: string;
    try { id = requireUuid(requestId, 'requestId'); } catch { throw allianceRefusal(orgId, 'RECORD_GONE', {}); }
    const { data: ask, error: readErr } = await supabase.from('warehouse_requests').select('id, organization_id, requester_org_id')
        .eq('id', id).eq('requester_org_id', orgId).maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to read the kit request' });
    const row = ask as { id: string; organization_id: string; requester_org_id: string | null } | null;
    if (!row || row.requester_org_id !== orgId || row.organization_id === orgId) throw allianceRefusal(orgId, 'RECORD_GONE', { requestId: id });
    const grantor = row.organization_id;
    const { data: moved, error } = await supabase.from('warehouse_requests')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('id', id).eq('organization_id', grantor).eq('requester_org_id', orgId).in('status', ['pending', 'approved'])
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw the kit request' });
    if (((moved ?? []) as unknown[]).length === 0) throw allianceRefusal(orgId, 'RECORD_GONE', { requestId: id });
    await resolveWithdrawalOwed(grantor, id, ALLIANCE_WITHDRAWN);
    broadcastToOrg(grantor, 'warehouse:request_update', { requestId: id });
    return { applied: true };
}
