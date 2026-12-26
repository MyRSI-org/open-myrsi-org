// A wipe's rebuild list read two ways, each line bought or asked of the members. No money, ever.
//
// A manager of the store asks for a line (`logistics_supply_asks`: one open ask per line, by the two partial uniques). A member says
// what they can bring (`logistics_supply_offers`: one live offer per member per ask). The manager presses Received: claim-first
// (`offered` to `received`, so two presses add once), then the store's own add with the reason `supply`; a failed add takes the claim
// back and says so. Nothing here reads or writes a treasury line.
//
// THE OWED ROW `logistics_supply_offer` (action, work; subject logistics_supply_offer:<offer id>): owed by the store's managers, never
// the member who offered. Every path out of `offered` resolves it: receive, decline and the member's withdraw (below), the ask closed
// (closeSupplyAsk), the era (lib/db/eras.ts, closeSupplyForEra), the line deleted (closeSupplyAsksOfCatalog, ...OfStocks,
// ...OfPlatformItem: before the key's CASCADE takes the row, a failed resolve stopping the delete), the commodity archived (...OfStocks
// again, a failed resolve stopping the archive) and the member gone (lib/db/logisticsGone.ts, closeSupplyOffersOfMember).
// tests/logisticsSupply.test.ts walks each one. Generic words: no item, quantity or reason fans to a group; a decline's reason is read
// behind the link, in the viewer's own list.
//
// A live offer never sits on a closed ask: a close sweeps the offers, claims the ask, sweeps again, and an offer looks at its ask again
// after its insert, so one that lost that race takes itself back.

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { addSupplyToInventory, assertQmCatalogInOrg } from './quartermaster.js';
import { addSupplyToStock } from './warehouse.js';
import { assertPlaceLive } from './places.js';
import {
    toLogisticsSupplyAsk, toLogisticsSupplyOffer, toLogisticsSupplyOwnOffer,
    type LogisticsSupplyAskRowWithEmbeds, type LogisticsSupplyOfferRowWithMember, type LogisticsSupplyOwnOfferRow,
} from './mappers.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { listMetaOf } from '../listMeta.js';
import { readExactly } from './exactReads.js';
import { requireUuid } from '../pgrest.js';
import { DECLINE_REASON_MAX, SUPPLY_ASK_CAP, SUPPLY_OFFER_CAP, SUPPLY_OWN_OFFERS, reasonProblem, supplyQuantityProblem } from '../logistics/rules.js';
import { log as baseLog } from '../log.js';
import type { ResolvedBy } from '../notificationSpine.js';
import type { LogisticsSupplyAsk, LogisticsSupplyList, LogisticsSupplyOffer, LogisticsSupplyStore, ListMeta } from '../../types.js';

const log = baseLog.child({ module: 'db.logisticsSupply' });

export const SUPPLY_NOTICE_SOURCE = 'logistics_supply_offer' as const;
export const SUPPLY_NOTICE_TYPE = 'logistics_supply_offer' as const;
const SUPPLY_TOLD_TYPE = 'logistics_supply_offer_told';
const SUPPLY_ASKED_TYPE = 'logistics_supply_ask';
/** The rows one store's one day can hold: one a recipient (notificationAudience's MAX_RECIPIENTS), with room for a race. Past it nobody is told. */
const SUPPLY_BELL_ROWS_MAX = 5_000;

/** Each store's permissions (literals, held to the catalogue by tests/logisticsSupply.test.ts) and its id-only signal. */
export const SUPPLY_STORES = {
    kit: { namespace: 'qm', manage: 'qm:manage', request: 'qm:request' },
    commodity: { namespace: 'warehouse', manage: 'warehouse:manage', request: 'warehouse:request' },
} as const;

const ASK_FACTS = 'id, store, status, qm_catalog_id, location_id, warehouse_stock_id';
const SUPPLY_ASK_SELECT = `id, store, qm_catalog_id, location_id, warehouse_stock_id, quantity_wanted, created_at,
    catalog:quartermaster_catalog!logistics_supply_asks_catalog_fkey(id, name),
    location:quartermaster_locations!logistics_supply_asks_location_fkey(id, name),
    stock:warehouse_stock!logistics_supply_asks_stock_fkey(id, catalog:warehouse_catalog(id, name, unit), location:quartermaster_locations(id, name))`;
const OFFER_FACTS = 'id, ask_id, member_id, status';
const OFFER_SELECT = 'id, ask_id, member_id, quantity, created_at, member:users!logistics_supply_offers_member_fkey(id, name, avatar_url, rsi_handle)';
const OWN_OFFER_COLS = 'id, ask_id, quantity, status, decline_reason, created_at, updated_at';

/** Each page's ids go in one URL's `in` list: at most IN_LIST_CHUNK (lib/db/exactReads.ts), as SUPPLY_ASK_CAP is. */
const PAGE = 100;
const MAX_PAGES = 100;

interface AskFacts { id: string; store: LogisticsSupplyStore; status: string; qm_catalog_id: number | null; location_id: number | null; warehouse_stock_id: number | null }
interface OfferFacts { id: string; ask_id: string; member_id: number | null; status: string }

const crossOrg = (organizationId: string, fields: Record<string, unknown>): SecurityDenial => new SecurityDenial('That does not belong to this organization.', {
    auditEvent: 'authz.cross_org.denied',
    fields: { organizationId, ...fields },
});

function askClosed(organizationId: string, askId: string): RenderableDenial {
    return new RenderableDenial('The org is no longer asking for this.', {
        auditEvent: 'logistics.supply.ask_closed', clientCode: 'SUPPLY_ASK_CLOSED', httpStatus: 409, outcome: 'refused',
        fields: { organizationId, askId },
    });
}

const idOf = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null);

/** Fan a store's change out: an id-only signal on an event that already exists. */
function signalStore(organizationId: string, store: LogisticsSupplyStore, stockId?: number | null): void {
    if (store === 'kit') broadcastToOrg(organizationId, 'qm:issuance_update', {});
    else broadcastToOrg(organizationId, 'warehouse:stock_update', stockId ? { stockId } : {});
}

// ── The owed row and what members are told ───────────────────────────────────────────────────────────

/** The owed row to the store's managers, less the member who offered. Never rejects: the offer stands (logged). */
async function oweSupplyOffer(organizationId: string, store: LogisticsSupplyStore, offerId: string, memberId: number): Promise<void> {
    await notify({
        organizationId,
        to: { permission: SUPPLY_STORES[store].manage },
        kind: 'action',
        category: 'work',
        source: SUPPLY_NOTICE_SOURCE,
        sourceId: offerId,
        type: SUPPLY_NOTICE_TYPE,
        title: 'A member offered supplies',
        body: 'Open the rebuild list to take it in or decline it.',
        link: 'logistics-short',
        excludeUserIds: [memberId],
        push: { tag: `logistics-supply-${offerId}`, data: { view: 'logistics-short' } },
    }).catch((err) => log.warn('a supply offer could not be owed', { organizationId, offerId, err }));
}

/** Every inbox owed this offer clears at once. Throws on a failed write: each caller says what that means for it. */
export function resolveSupplyOfferOwed(organizationId: string, offerId: string, resolvedBy: ResolvedBy): Promise<number> {
    return resolveNotifications({ organizationId, source: SUPPLY_NOTICE_SOURCE, sourceId: offerId, resolvedBy, scope: 'group' });
}

/** The same, for a path whose move already stands: a failure is logged, never thrown. */
async function resolveQuietly(organizationId: string, offerId: string, resolvedBy: ResolvedBy): Promise<void> {
    await resolveSupplyOfferOwed(organizationId, offerId, resolvedBy)
        .catch((err) => log.warn('a supply offer row was not resolved', { organizationId, offerId, err }));
}

/** The members themselves, bell only and generic: their own list behind the link holds the rest. Never rejects. */
async function tellOfferers(organizationId: string, members: readonly number[], title: string, body: string): Promise<void> {
    const users = [...new Set(members)].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (users.length === 0) return;
    await notify({
        organizationId,
        to: { users },
        kind: 'fyi',
        category: 'about_me',
        type: SUPPLY_TOLD_TYPE,
        title,
        body,
        link: 'logistics',
        push: false,
    }).catch((err) => log.warn('a supply notice could not be written', { organizationId, err }));
}

// ── The one bell a store a day ─────────
// One row per member, per store, per UTC calendar day. No migration: the day's rows ARE the record of who was told, under the subject
// `<store>:<YYYY-MM-DD>`, read back here and excluded from the next notify(). Two asks at once take turns in this process, so the second
// reads what the first wrote; two processes at once may each tell once (no key in the table could hold it).

/** The subject of a store's day: the UTC calendar day, the same line for every member and every zone. */
export const supplyBellSubject = (store: LogisticsSupplyStore, nowMs: number): string => `${store}:${new Date(nowMs).toISOString().slice(0, 10)}`;

const bellTurns = new Map<string, Promise<void>>();

/** Run in turn behind the same key's last run, whatever that one did. The map holds only what is still running. */
function inBellTurn(key: string, run: () => Promise<void>): Promise<void> {
    const mine = (bellTurns.get(key) ?? Promise.resolve()).then(run).catch((err) => { log.warn('a supply bell did not ring', { bell: key, err }); });
    bellTurns.set(key, mine);
    return mine.finally(() => { if (bellTurns.get(key) === mine) bellTurns.delete(key); });
}

/** Who already holds today's row for this store, from the start of the UTC day (created_at's index holds the read to a day). Throws when it cannot say. */
async function readToldToday(organizationId: string, subject: string, nowMs: number): Promise<number[]> {
    const dayStart = `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;
    const rows = await readExactly<{ user_id: number }>('who was told of the supply asks today', SUPPLY_BELL_ROWS_MAX,
        () => supabase.from('notifications').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('source', SUPPLY_ASKED_TYPE).eq('source_id', subject).gte('created_at', dayStart),
        (from, to) => supabase.from('notifications').select('user_id')
            .eq('organization_id', organizationId).eq('source', SUPPLY_ASKED_TYPE).eq('source_id', subject).gte('created_at', dayStart)
            .order('id', { ascending: true }).range(from, to));
    return [...new Set(rows.map((r) => Number(r.user_id)))];
}

/**
 * The fyi to whoever can bring it, less the asker and anyone already told today. A failed read tells NOBODY for this ask (logged): quieter,
 * never louder, as notify()'s own push step is; the ask stands and the panel shows it, and the next ask's read says who is still owed the
 * bell. Never rejects.
 */
function tellSupplyAsked(organizationId: string, store: LogisticsSupplyStore, actorId: number): Promise<void> {
    return inBellTurn(`${organizationId}:${store}`, async () => {
        const nowMs = Date.now();
        const subject = supplyBellSubject(store, nowMs);
        const told = await readToldToday(organizationId, subject, nowMs);
        await notify({
            organizationId,
            to: { permission: SUPPLY_STORES[store].request },
            kind: 'fyi',
            category: 'org_business',
            source: SUPPLY_ASKED_TYPE,
            sourceId: subject,
            type: SUPPLY_ASKED_TYPE,
            title: 'The org is asking members to bring supplies',
            body: 'Open Logistics to see what you could bring.',
            link: 'logistics',
            excludeUserIds: [actorId, ...told],
            push: false,
        });
    });
}

// ── Reads a writer needs ─────────────────────────────────────────────────────────────────────────────

/** The ask, in this org and of this store, or the denial: a by-id read never reaches another org's row, a twin never another store's. */
async function askForStore(organizationId: string, store: LogisticsSupplyStore, rawAskId: unknown): Promise<AskFacts> {
    let askId: string;
    try { askId = requireUuid(rawAskId, 'askId'); } catch { throw new BadRequest('That ask could not be read.'); }
    const { data, error } = await supabase.from('logistics_supply_asks').select(ASK_FACTS)
        .eq('id', askId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the ask' });
    if (!data) throw crossOrg(organizationId, { askId });
    const ask = data as unknown as AskFacts;
    if (ask.store !== store) {
        throw new SecurityDenial('That belongs to the other store.', { auditEvent: 'authz.denied', fields: { organizationId, askId } });
    }
    return ask;
}

async function offerForStore(organizationId: string, store: LogisticsSupplyStore, rawOfferId: unknown): Promise<{ offer: OfferFacts; ask: AskFacts }> {
    let offerId: string;
    try { offerId = requireUuid(rawOfferId, 'offerId'); } catch { throw new BadRequest('That offer could not be read.'); }
    const { data, error } = await supabase.from('logistics_supply_offers').select(OFFER_FACTS)
        .eq('id', offerId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the offer' });
    if (!data) throw crossOrg(organizationId, { offerId });
    const offer = data as unknown as OfferFacts;
    return { offer, ask: await askForStore(organizationId, store, offer.ask_id) };
}

/** The org's live era now, or null for era 1 (no row). A failed read throws: the ask is not written on a guess. */
async function currentEraId(organizationId: string): Promise<number | null> {
    const { data, error } = await supabase.from('org_eras').select('id')
        .eq('organization_id', organizationId).is('reversed_at', null)
        .order('number', { ascending: false }).limit(1);
    handleSupabaseError({ error, message: 'Failed to load the era' });
    const id = ((data ?? []) as Array<{ id: number }>)[0]?.id;
    return id === undefined ? null : Number(id);
}

// ── Asking and closing ───────────────────────────────────────────────────────────────────────────────

export interface AskSupplyInput { catalogId?: unknown; placeId?: unknown; stockId?: unknown; quantity?: unknown }

/** The line, every id the client sent asserted in the org: kit a catalogue item (the org's or the platform's) at a live place, commodity a stock line at one, of a commodity not archived. */
async function lineOf(organizationId: string, store: LogisticsSupplyStore, input: AskSupplyInput): Promise<{ qm_catalog_id: number | null; location_id: number | null; warehouse_stock_id: number | null; stockId: number | null }> {
    if (store === 'kit') {
        const catalogId = idOf(input.catalogId);
        const placeId = idOf(input.placeId);
        if (catalogId === null) throw new BadRequest('Pick the item from the catalogue.');
        if (placeId === null) throw new BadRequest('Pick the place it goes to.');
        await assertQmCatalogInOrg(organizationId, catalogId);
        await assertPlaceLive(organizationId, placeId);
        return { qm_catalog_id: catalogId, location_id: placeId, warehouse_stock_id: null, stockId: null };
    }
    const stockId = idOf(input.stockId);
    if (stockId === null) throw new BadRequest('Pick the stock line.');
    const { data, error } = await supabase.from('warehouse_stock').select('id, location_id, catalog_id')
        .eq('id', stockId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the stock line' });
    if (!data) throw crossOrg(organizationId, { stockId });
    const stock = data as { location_id: number | null; catalog_id: number };
    await assertPlaceLive(organizationId, stock.location_id);
    // The archive closed this line's asks (lib/db/warehouse.ts): a page still open must not ask for it again.
    const { data: line, error: lineErr } = await supabase.from('warehouse_catalog').select('archived_at')
        .eq('id', stock.catalog_id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: lineErr, message: 'Failed to load the commodity' });
    if ((line as { archived_at?: string | null } | null)?.archived_at) throw new BadRequest('That commodity is archived. Restore it to ask for it.');
    return { qm_catalog_id: null, location_id: null, warehouse_stock_id: stockId, stockId };
}

/** `*:ask_supply` (the store's manage): the row from its allowlist; one bell a store a day to whoever can bring it (above), generic. */
export async function askSupply(organizationId: string, store: LogisticsSupplyStore, actorId: number, input: AskSupplyInput): Promise<{ askId: string }> {
    if (!organizationId) throw new Error('askSupply: organizationId is required');
    const problem = supplyQuantityProblem(input.quantity);
    if (problem) throw new BadRequest(problem);
    const { stockId, ...line } = await lineOf(organizationId, store, input);
    const eraId = await currentEraId(organizationId);
    const { data, error } = await supabase.from('logistics_supply_asks').insert({
        organization_id: organizationId,
        store,
        ...line,
        quantity_wanted: input.quantity as number,
        era_id: eraId,
        status: 'open',
        created_by: actorId,
    }).select('id').single();
    if (error?.code === '23505') {
        throw new RenderableDenial('The org is already asking for this.', {
            auditEvent: 'logistics.supply.already_asked', clientCode: 'SUPPLY_ALREADY_ASKED', httpStatus: 409, outcome: 'refused',
            fields: { organizationId },
        });
    }
    handleSupabaseError({ error, message: 'Failed to ask for it' });
    const askId = (data as { id: string }).id;
    await tellSupplyAsked(organizationId, store, actorId);
    signalStore(organizationId, store, stockId);
    return { askId };
}

interface OfferClose { status: 'declined' | 'withdrawn'; words?: string; resolvedBy: ResolvedBy; strict?: boolean }
interface Swept { offers: string[]; members: Set<number> }

/**
 * Every live offer `narrow` picks, closed a page at a time; each one's owed rows resolve as it moves. `strict`: the rows resolve BEFORE
 * the move and a failed resolve throws, the offer still live, so a delete stops and its next press finds it (moved first, the key's
 * CASCADE would leave a badge nobody can clear). Otherwise a failed resolve is logged and the close stands.
 */
async function sweepOffers(organizationId: string, narrow: { askIds?: readonly string[]; memberId?: number }, close: OfferClose, out: Swept): Promise<void> {
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('sweepOffers: the live offers did not end');
        let live = supabase.from('logistics_supply_offers').select('id')
            .eq('organization_id', organizationId).eq('status', 'offered');
        if (narrow.askIds) live = live.in('ask_id', [...narrow.askIds]);
        if (narrow.memberId !== undefined) live = live.eq('member_id', narrow.memberId);
        const { data, error } = await live.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the live offers' });
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) return;
        if (close.strict) {
            for (const id of ids) await resolveSupplyOfferOwed(organizationId, id, close.resolvedBy);
        }
        const { data: moved, error: moveErr } = await supabase.from('logistics_supply_offers')
            .update({ status: close.status, decline_reason: close.status === 'declined' ? (close.words ?? null) : null, updated_at: new Date().toISOString() })
            .eq('organization_id', organizationId).in('id', ids).eq('status', 'offered')
            .select('id, member_id');
        handleSupabaseError({ error: moveErr, message: 'Failed to close the live offers' });
        const gone = (moved ?? []) as Array<{ id: string; member_id: number | null }>;
        for (const r of gone) {
            if (!close.strict) await resolveQuietly(organizationId, r.id, close.resolvedBy);
            out.offers.push(r.id);
            if (r.member_id !== null) out.members.add(r.member_id);
        }
        // Nothing this page moved (each raced to another exit): the next read would find the same rows; stop.
        if (gone.length === 0) return;
    }
}

interface AskClose { closedBy: number | null; words: string; resolvedBy: ResolvedBy; strict?: boolean }
export interface SupplyClosed { asks: string[]; offers: string[]; members: number[] }

/**
 * Every open ask `narrow` picks, closed a page at a time: its offers first (a failure throws with the ask still open, so the next try
 * finds it), then the ask, then its offers once more for one that landed between the two (none lands after: offerSupply looks again).
 */
async function closeAsks(organizationId: string, narrow: Readonly<Record<string, string | number>>, close: AskClose): Promise<SupplyClosed> {
    const asks: string[] = [];
    const swept: Swept = { offers: [], members: new Set() };
    const offerClose: OfferClose = { status: 'declined', words: close.words, resolvedBy: close.resolvedBy, strict: close.strict };
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('closeAsks: the open asks did not end');
        let open = supabase.from('logistics_supply_asks').select('id').eq('organization_id', organizationId).eq('status', 'open');
        for (const [col, val] of Object.entries(narrow)) open = open.eq(col, val);
        const { data, error } = await open.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the open asks' });
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        if (ids.length === 0) break;
        await sweepOffers(organizationId, { askIds: ids }, offerClose, swept);
        const now = new Date().toISOString();
        const { data: moved, error: moveErr } = await supabase.from('logistics_supply_asks')
            .update({ status: 'closed', closed_by: close.closedBy, closed_at: now, updated_at: now })
            .eq('organization_id', organizationId).in('id', ids).eq('status', 'open')
            .select('id');
        handleSupabaseError({ error: moveErr, message: 'Failed to close the open asks' });
        const closed = ((moved ?? []) as Array<{ id: string }>).map((r) => r.id);
        await sweepOffers(organizationId, { askIds: ids }, offerClose, swept);
        asks.push(...closed);
        if (closed.length === 0) break;
    }
    return { asks, offers: swept.offers, members: [...swept.members] };
}

/** `*:close_supply` (the store's manage): the org has what it asked for, or stopped wanting it. A second press moves nothing. */
export async function closeSupplyAsk(organizationId: string, store: LogisticsSupplyStore, actorId: number, rawAskId: unknown): Promise<{ applied: boolean; offersClosed: number }> {
    if (!organizationId) throw new Error('closeSupplyAsk: organizationId is required');
    const ask = await askForStore(organizationId, store, rawAskId);
    const closed = await closeAsks(organizationId, { id: ask.id }, {
        closedBy: actorId, words: 'The org stopped asking for this.', resolvedBy: { by: 'user', userId: actorId },
    });
    if (closed.asks.length === 0) return { applied: false, offersClosed: 0 };
    await tellOfferers(organizationId, closed.members.filter((id) => id !== actorId), 'A supply offer was closed', 'The org stopped asking for something you offered. Open it to read why.');
    signalStore(organizationId, store, ask.warehouse_stock_id);
    return { applied: true, offersClosed: closed.offers.length };
}

/** An era's start: what an ask names has just been zeroed and the list starts again. The era's handler tells the members; an undo reopens nothing. */
export function closeSupplyForEra(organizationId: string, actorId: number): Promise<SupplyClosed> {
    if (!organizationId) throw new Error('closeSupplyForEra: organizationId is required');
    return closeAsks(organizationId, {}, { closedBy: actorId, words: 'A new era began.', resolvedBy: { by: 'system', reason: 'era' } });
}

/** A member gone (lib/db/logisticsGone.ts): their live offers close. An ask is the org's, not its author's: it stands. */
export async function closeSupplyOffersOfMember(organizationId: string, memberId: number): Promise<{ offers: string[] }> {
    if (!organizationId) throw new Error('closeSupplyOffersOfMember: organizationId is required');
    const swept: Swept = { offers: [], members: new Set() };
    await sweepOffers(organizationId, { memberId }, { status: 'withdrawn', resolvedBy: { by: 'system', reason: 'member_gone' } }, swept);
    if (swept.offers.length > 0) {
        broadcastToOrg(organizationId, 'qm:issuance_update', {});
        broadcastToOrg(organizationId, 'warehouse:stock_update', {});
    }
    return { offers: swept.offers };
}

const LINE_GONE_WORDS = 'What the org asked for left the stores.';
type LineGoneReason = 'line_deleted' | 'line_archived';

async function closeLine(organizationId: string, narrow: Readonly<Record<string, string | number>>, reason: LineGoneReason = 'line_deleted'): Promise<void> {
    const closed = await closeAsks(organizationId, narrow, {
        closedBy: null, words: LINE_GONE_WORDS, resolvedBy: { by: 'system', reason }, strict: true,
    });
    await tellOfferers(organizationId, closed.members, 'A supply offer was closed', 'Something you offered left the stores. Open it to read why.');
}

/** A catalogue row's delete, BEFORE the row goes: the key's CASCADE would take the ask and leave a row naming a live offer. Strict: a failure stops the delete. */
export async function closeSupplyAsksOfCatalog(organizationId: string, catalogId: number): Promise<void> {
    if (!organizationId) throw new Error('closeSupplyAsksOfCatalog: organizationId is required');
    await closeLine(organizationId, { qm_catalog_id: catalogId });
}

/** The same, for a stock line's delete, for the lines a commodity's delete takes with it, and for the lines of a commodity archived. */
export async function closeSupplyAsksOfStocks(organizationId: string, stockIds: readonly number[], reason: LineGoneReason = 'line_deleted'): Promise<void> {
    if (!organizationId) throw new Error('closeSupplyAsksOfStocks: organizationId is required');
    for (const stockId of stockIds) await closeLine(organizationId, { warehouse_stock_id: stockId }, reason);
}

/**
 * A platform catalogue row's delete or merge: every org's open asks on it. Across orgs on purpose (the row is every org's, and the caller
 * is the platform admin's own path); each org's close then runs org-scoped as above. Strict: a failure stops the delete.
 */
export async function closeSupplyAsksOfPlatformItem(catalogId: number): Promise<void> {
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('closeSupplyAsksOfPlatformItem: the open asks did not end');
        const { data, error } = await supabase.from('logistics_supply_asks').select('organization_id')
            .eq('qm_catalog_id', catalogId).eq('status', 'open').limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the open asks' });
        const orgs = [...new Set(((data ?? []) as Array<{ organization_id: string }>).map((r) => r.organization_id))];
        if (orgs.length === 0) return;
        for (const org of orgs) await closeLine(org, { qm_catalog_id: catalogId });
    }
}

// ── Offering ─────────────────────────────────────────────────────────────────────────────────────────

/** `*:offer_supply` (the store's request): the session's own member, refused under a live kit suspension as kit is. */
export async function offerSupply(organizationId: string, store: LogisticsSupplyStore, memberId: number, rawAskId: unknown, rawQuantity: unknown): Promise<{ offerId: string }> {
    if (!organizationId) throw new Error('offerSupply: organizationId is required');
    const problem = supplyQuantityProblem(rawQuantity);
    if (problem) throw new BadRequest(problem);
    // Loaded here: sanctions reaches Government and the bench, whose imports come back round to the stores.
    const { assertNotSuspended } = await import('./sanctions.js');
    await assertNotSuspended(organizationId, memberId, 'kit');
    const ask = await askForStore(organizationId, store, rawAskId);
    if (ask.status !== 'open') throw askClosed(organizationId, ask.id);
    await assertAskTakesStock(organizationId, ask);
    const { data, error } = await supabase.from('logistics_supply_offers').insert({
        organization_id: organizationId,
        ask_id: ask.id,
        member_id: memberId,
        quantity: rawQuantity as number,
        status: 'offered',
    }).select('id').single();
    if (error?.code === '23505') {
        throw new RenderableDenial('You have already offered this. Withdraw it to change it.', {
            auditEvent: 'logistics.supply.already_offered', clientCode: 'SUPPLY_ALREADY_OFFERED', httpStatus: 409, outcome: 'refused',
            fields: { organizationId, askId: ask.id },
        });
    }
    handleSupabaseError({ error, message: 'Failed to make the offer' });
    const offerId = (data as { id: string }).id;
    // A close that ran between the look and the insert has swept already: look again, so no live offer sits on a closed ask.
    const again = await supabase.from('logistics_supply_asks').select('status')
        .eq('id', ask.id).eq('organization_id', organizationId).maybeSingle();
    if (again.error || (again.data as { status?: string } | null)?.status !== 'open') {
        const { error: backErr } = await supabase.from('logistics_supply_offers')
            .update({ status: 'withdrawn', updated_at: new Date().toISOString() })
            .eq('organization_id', organizationId).eq('id', offerId).eq('status', 'offered');
        if (backErr) log.error('an offer on a closed ask was not taken back', { organizationId, offerId, code: backErr.code });
        if (again.error) handleSupabaseError({ error: again.error, message: 'Failed to load the ask' });
        throw askClosed(organizationId, ask.id);
    }
    await oweSupplyOffer(organizationId, store, offerId, memberId);
    // A close landing between that look and the owed row resolved nothing (there was no row yet): look once more, so no badge outlives it.
    const after = await supabase.from('logistics_supply_offers').select('status')
        .eq('organization_id', organizationId).eq('id', offerId).maybeSingle();
    if (!after.error && (after.data as { status?: string } | null)?.status !== 'offered') await resolveQuietly(organizationId, offerId, { by: 'system', reason: 'decided' });
    signalStore(organizationId, store, ask.warehouse_stock_id);
    return { offerId };
}

/**
 * An offer at an archived place could never be received. A place with an open ask refuses its archive (lib/db/places.ts), so this is the
 * ask that got in beside it. In a member's words: restoring a place is a manager's act. A failed read throws: no offer on a guess.
 */
async function assertAskTakesStock(organizationId: string, ask: AskFacts): Promise<void> {
    await assertCommodityLive(organizationId, ask);
    const placeId = await placeOfAsk(organizationId, ask);
    if (placeId === null) return;
    const { data, error } = await supabase.from('quartermaster_locations').select('archived_at')
        .eq('id', placeId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the place' });
    if ((data as { archived_at?: string | null } | null)?.archived_at) {
        throw new RenderableDenial('That place has been archived, so the org cannot take this in for now.', {
            auditEvent: 'logistics.supply.place_archived', clientCode: 'SUPPLY_PLACE_ARCHIVED', httpStatus: 409, outcome: 'refused',
            fields: { organizationId, askId: ask.id },
        });
    }
}

/**
 * An archived commodity takes nothing more (lib/db/warehouse.ts). Its archive closes its asks first, so this is the ask that got in
 * between that close and the stamp. A failed read throws: no offer or receive on a guess.
 */
async function assertCommodityLive(organizationId: string, ask: AskFacts): Promise<void> {
    if (ask.store === 'kit' || ask.warehouse_stock_id === null) return;
    const { data, error } = await supabase.from('warehouse_stock').select('catalog_id')
        .eq('id', ask.warehouse_stock_id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the stock line' });
    const catalogId = (data as { catalog_id?: number | null } | null)?.catalog_id ?? null;
    if (catalogId === null) return;
    const { data: line, error: lineErr } = await supabase.from('warehouse_catalog').select('archived_at')
        .eq('id', catalogId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: lineErr, message: 'Failed to load the commodity' });
    if ((line as { archived_at?: string | null } | null)?.archived_at) {
        throw new RenderableDenial('That commodity has been archived, so the org cannot take this in.', {
            auditEvent: 'logistics.supply.line_archived', clientCode: 'SUPPLY_LINE_ARCHIVED', httpStatus: 409, outcome: 'refused',
            fields: { organizationId, askId: ask.id },
        });
    }
}

/** `*:withdraw_supply_offer` (the store's request): the member's own offer, and only theirs. Already decided: `applied: false`, nothing resolved. */
export async function withdrawSupplyOffer(organizationId: string, store: LogisticsSupplyStore, memberId: number, rawOfferId: unknown): Promise<{ applied: boolean }> {
    if (!organizationId) throw new Error('withdrawSupplyOffer: organizationId is required');
    const { offer, ask } = await offerForStore(organizationId, store, rawOfferId);
    if (offer.member_id !== memberId) {
        throw new SecurityDenial('That offer is not yours.', { auditEvent: 'authz.denied', fields: { organizationId, userId: memberId, offerId: offer.id } });
    }
    const { data, error } = await supabase.from('logistics_supply_offers')
        .update({ status: 'withdrawn', updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId).eq('id', offer.id).eq('member_id', memberId).eq('status', 'offered')
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw the offer' });
    if (((data ?? []) as unknown[]).length === 0) return { applied: false };
    await resolveQuietly(organizationId, offer.id, { by: 'user', userId: memberId });
    signalStore(organizationId, store, ask.warehouse_stock_id);
    return { applied: true };
}

// ── Deciding ─────────────────────────────────────────────────────────────────────────────────────────

/** Where an offer's stock lands, so an archived place is refused in its own words before anything is claimed. */
async function placeOfAsk(organizationId: string, ask: AskFacts): Promise<number | null> {
    if (ask.store === 'kit') return ask.location_id;
    const { data, error } = await supabase.from('warehouse_stock').select('location_id')
        .eq('id', ask.warehouse_stock_id as number).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the stock line' });
    return (data as { location_id: number | null } | null)?.location_id ?? null;
}

/** The store's own add, with the reason `supply`. Kit lands on the place's matching armoury line, or a new one, as Add stock does. Neither reads after its movement: a throw here means the stock did not rise, but for a response lost after the movement committed (the next press adds again). */
async function addToStore(organizationId: string, ask: AskFacts, quantity: number, actorId: number): Promise<void> {
    if (ask.store === 'kit') {
        await addSupplyToInventory(organizationId, actorId, { catalogId: ask.qm_catalog_id as number, locationId: ask.location_id as number, quantity });
        return;
    }
    await addSupplyToStock(organizationId, ask.warehouse_stock_id as number, quantity, actorId);
}

/**
 * `*:receive_supply` (the store's manage). Claim-first: only the press that moved `offered` to `received` reaches the store, so two
 * presses add once and the second answers `applied: false`. An add that fails takes the claim back and says so (a full line in its own
 * words), the owed row still open.
 */
export async function receiveSupplyOffer(organizationId: string, store: LogisticsSupplyStore, actorId: number, rawOfferId: unknown): Promise<{ applied: boolean }> {
    if (!organizationId) throw new Error('receiveSupplyOffer: organizationId is required');
    const { offer, ask } = await offerForStore(organizationId, store, rawOfferId);
    if (offer.status !== 'offered') return { applied: false };
    if (ask.status !== 'open') throw askClosed(organizationId, ask.id);
    await assertCommodityLive(organizationId, ask);
    await assertPlaceLive(organizationId, await placeOfAsk(organizationId, ask));
    const { data, error } = await supabase.from('logistics_supply_offers')
        .update({ status: 'received', received_by: actorId, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId).eq('id', offer.id).eq('status', 'offered')
        .select('id, member_id, quantity');
    handleSupabaseError({ error, message: 'Failed to take the offer in' });
    const claimed = ((data ?? []) as Array<{ id: string; member_id: number | null; quantity: number }>)[0];
    if (!claimed) return { applied: false };
    try {
        await addToStore(organizationId, ask, Number(claimed.quantity), actorId);
    } catch (err) {
        log.warn('a supply offer could not be added to the store', { organizationId, offerId: offer.id, err });
        const { data: back, error: backErr } = await supabase.from('logistics_supply_offers')
            .update({ status: 'offered', received_by: null, updated_at: new Date().toISOString() })
            .eq('organization_id', organizationId).eq('id', offer.id).eq('status', 'received')
            .select('id');
        if (backErr || ((back ?? []) as unknown[]).length === 0) log.error('a failed receive did not go back', { organizationId, offerId: offer.id, code: backErr?.code });
        // 075: a line that is full stays full until units are taken off it, so the manager reads that and not a passing failure.
        if (err instanceof RenderableDenial && err.clientCode === 'STOCK_LINE_FULL') throw err;
        throw new RenderableDenial('The stock could not be added, so this offer is still waiting. Nothing changed.', {
            auditEvent: 'logistics.supply.not_added', clientCode: 'SUPPLY_NOT_ADDED', httpStatus: 409, outcome: 'refused',
            fields: { organizationId, offerId: offer.id },
        });
    }
    await resolveQuietly(organizationId, offer.id, { by: 'user', userId: actorId });
    if (claimed.member_id !== null && claimed.member_id !== actorId) {
        await tellOfferers(organizationId, [claimed.member_id], 'Supplies received', 'What you offered was taken in.');
    }
    signalStore(organizationId, store, ask.warehouse_stock_id);
    return { applied: true };
}

/** `*:decline_supply_offer` (the store's manage): a reason the member reads behind the link, and only behind it. */
export async function declineSupplyOffer(organizationId: string, store: LogisticsSupplyStore, actorId: number, rawOfferId: unknown, rawReason: unknown): Promise<{ applied: boolean }> {
    if (!organizationId) throw new Error('declineSupplyOffer: organizationId is required');
    const problem = reasonProblem(rawReason, DECLINE_REASON_MAX);
    if (problem) throw new BadRequest(problem === 'Say why.' ? 'Say why the offer is declined.' : problem);
    const { offer, ask } = await offerForStore(organizationId, store, rawOfferId);
    const { data, error } = await supabase.from('logistics_supply_offers')
        .update({ status: 'declined', decline_reason: String(rawReason).trim(), updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId).eq('id', offer.id).eq('status', 'offered')
        .select('id, member_id');
    handleSupabaseError({ error, message: 'Failed to decline the offer' });
    const moved = ((data ?? []) as Array<{ id: string; member_id: number | null }>)[0];
    if (!moved) return { applied: false };
    await resolveQuietly(organizationId, offer.id, { by: 'user', userId: actorId });
    if (moved.member_id !== null && moved.member_id !== actorId) {
        await tellOfferers(organizationId, [moved.member_id], 'Supply offer declined', 'An offer of yours was declined. Open it to read why.');
    }
    signalStore(organizationId, store, ask.warehouse_stock_id);
    return { applied: true };
}

// ── The read ─────────────────────────────────────────────────────────────────────────────────────────

/** The viewer's own offers that were decided, newest first (a decline's words live here). The last few across both stores, then this store's. */
async function readOwnDecidedOffers(organizationId: string, store: LogisticsSupplyStore, viewerId: number): Promise<LogisticsSupplyList['mine']> {
    const { data, error } = await supabase.from('logistics_supply_offers').select(OWN_OFFER_COLS)
        .eq('organization_id', organizationId).eq('member_id', viewerId).in('status', ['received', 'declined'])
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(SUPPLY_OWN_OFFERS * 2);
    handleSupabaseError({ error, message: 'Failed to load your offers' });
    const rows = (data ?? []) as unknown as LogisticsSupplyOwnOfferRow[];
    if (rows.length === 0) return [];
    const { data: askRows, error: askErr } = await supabase.from('logistics_supply_asks').select(SUPPLY_ASK_SELECT)
        .eq('organization_id', organizationId).in('id', [...new Set(rows.map((r) => r.ask_id))]).limit(SUPPLY_OWN_OFFERS * 2);
    handleSupabaseError({ error: askErr, message: 'Failed to load your offers' });
    const asks = new Map(((askRows ?? []) as unknown as LogisticsSupplyAskRowWithEmbeds[]).map((a) => [a.id, a]));
    const mine: LogisticsSupplyList['mine'] = [];
    for (const r of rows) {
        const ask = asks.get(r.ask_id);
        if (ask?.store === store && mine.length < SUPPLY_OWN_OFFERS) mine.push(toLogisticsSupplyOwnOffer(r, ask));
    }
    return mine;
}

/**
 * `logistics_supply?kind=`, gated in its handler as `logistics_short` is. The open asks, oldest first, each with the viewer's own live
 * offer; a manager of this store also gets the live offers on them, anyone else only their own (the key is absent). Filtered entirely in
 * SQL, so both windows carry ListMeta. Any read that fails throws: the screen says Unavailable, never "the org is asking for nothing".
 */
export async function readSupplyList(organizationId: string, kind: LogisticsSupplyStore, viewer: { id: number; manages: boolean }): Promise<LogisticsSupplyList> {
    if (!organizationId) throw new Error('readSupplyList: organizationId is required');
    const { data, error } = await supabase.from('logistics_supply_asks').select(SUPPLY_ASK_SELECT)
        .eq('organization_id', organizationId).eq('store', kind).eq('status', 'open')
        .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(SUPPLY_ASK_CAP);
    handleSupabaseError({ error, message: 'Failed to load what the org is asking for' });
    const rows = (data ?? []) as unknown as LogisticsSupplyAskRowWithEmbeds[];
    const meta: ListMeta = listMetaOf(rows, SUPPLY_ASK_CAP);
    const askIds = rows.map((r) => r.id);

    const own = new Map<string, NonNullable<LogisticsSupplyAsk['myOffer']>>();
    if (askIds.length > 0) {
        const { data: mineLive, error: mineErr } = await supabase.from('logistics_supply_offers').select('id, ask_id, quantity')
            .eq('organization_id', organizationId).eq('member_id', viewer.id).eq('status', 'offered').in('ask_id', askIds)
            .limit(SUPPLY_ASK_CAP);
        handleSupabaseError({ error: mineErr, message: 'Failed to load your offers' });
        for (const r of (mineLive ?? []) as Array<{ id: string; ask_id: string; quantity: number }>) own.set(r.ask_id, { id: r.id, quantity: Number(r.quantity) });
    }

    let offersMeta: ListMeta | undefined;
    const offers = new Map<string, LogisticsSupplyOffer[]>();
    if (viewer.manages) {
        let live: LogisticsSupplyOfferRowWithMember[] = [];
        if (askIds.length > 0) {
            const { data: liveRows, error: liveErr } = await supabase.from('logistics_supply_offers').select(OFFER_SELECT)
                .eq('organization_id', organizationId).eq('status', 'offered').in('ask_id', askIds)
                .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(SUPPLY_OFFER_CAP);
            handleSupabaseError({ error: liveErr, message: 'Failed to load the offers' });
            live = (liveRows ?? []) as unknown as LogisticsSupplyOfferRowWithMember[];
        }
        offersMeta = listMetaOf(live, SUPPLY_OFFER_CAP);
        for (const r of live) {
            const list = offers.get(r.ask_id) ?? [];
            list.push(toLogisticsSupplyOffer(r));
            offers.set(r.ask_id, list);
        }
    }

    return {
        kind,
        asks: rows.map((r) => ({
            ...toLogisticsSupplyAsk(r, own.get(r.id) ?? null),
            ...(viewer.manages ? { offers: offers.get(r.id) ?? [] } : {}),
        })),
        meta,
        ...(offersMeta ? { offersMeta } : {}),
        mine: await readOwnDecidedOffers(organizationId, kind, viewer.id),
    };
}

// ── The one handler factory ──────────────────────────────────────────────────────────────────────────

/** What the dispatcher hands a handler; the actor and the org are forced by it, never the client's. */
interface SupplyPayload extends AskSupplyInput {
    organizationId: string;
    userId: number;
    askId?: unknown;
    offerId?: unknown;
    reason?: unknown;
}

/**
 * The six acts of one store, under its namespace (`qm:` for kit, `warehouse:` for commodity): ask, close, receive and decline on the
 * store's manage; offer and withdraw on its request (api/services.ts fullPermissionMap). Each writer scopes to the org and to this store.
 */
export function supplyActions(store: LogisticsSupplyStore) {
    const ns = SUPPLY_STORES[store].namespace;
    return {
        [`${ns}:ask_supply`]: ({ organizationId, userId, catalogId, placeId, stockId, quantity }: SupplyPayload) =>
            askSupply(organizationId, store, userId, { catalogId, placeId, stockId, quantity }),
        [`${ns}:close_supply`]: ({ organizationId, userId, askId }: SupplyPayload) =>
            closeSupplyAsk(organizationId, store, userId, askId),
        [`${ns}:receive_supply`]: ({ organizationId, userId, offerId }: SupplyPayload) =>
            receiveSupplyOffer(organizationId, store, userId, offerId),
        [`${ns}:decline_supply_offer`]: ({ organizationId, userId, offerId, reason }: SupplyPayload) =>
            declineSupplyOffer(organizationId, store, userId, offerId, reason),
        [`${ns}:offer_supply`]: ({ organizationId, userId, askId, quantity }: SupplyPayload) =>
            offerSupply(organizationId, store, userId, askId, quantity),
        [`${ns}:withdraw_supply_offer`]: ({ organizationId, userId, offerId }: SupplyPayload) =>
            withdrawSupplyOffer(organizationId, store, userId, offerId),
    };
}
