// Levels and the short list.
//
// A kit level is per ITEM at a PLACE; a commodity level is per stock line (warehouse_stock.min_level). No level is "No
// level" and never short. Both writers assert every client-supplied id in-org and the place live (a place is archived,
// never deleted). The short list is SQL (019 logistics_short): worst first, at most the cap, with the EXACT total beside
// it; a failed read throws.

import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { assertPlaceLive } from './places.js';
import { assertQmCatalogInOrg } from './quartermaster.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { listMetaOf } from '../listMeta.js';
import { levelProblem, LEVEL_CUSTOM_NAME_MAX } from '../logistics/rules.js';
import { log as baseLog } from '../log.js';
import type { LogisticsShortList, LogisticsShortRow } from '../../types.js';

const log = baseLog.child({ module: 'db.stockLevels' });

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The short list's largest page (019 logistics_short refuses a limit over 1,000). */
export const SHORT_LIST_MAX = 1000;

/**
 * `qm:set_level` {placeId, catalogId | customName, minLevel | null}. A level is set, changed, or (null) cleared — a
 * level is a setting, not a ledger, so clearing it deletes its row. The place must be this org's and live; a catalogue
 * row must be the platform's or this org's own (assertQmCatalogInOrg).
 */
export async function setKitLevel(
    organizationId: string,
    actorUserId: number,
    input: { placeId?: unknown; catalogId?: unknown; customName?: unknown; minLevel?: unknown },
): Promise<{ placeId: number; minLevel: number | null }> {
    if (!organizationId) throw new Error('setKitLevel: organizationId is required');
    const problem = input.minLevel === undefined ? 'Set a level, or clear it.' : levelProblem(input.minLevel, 'kit');
    if (problem) throw new Error(problem);
    if (!isId(input.placeId)) throw new Error('Choose a place.');
    const hasCatalog = input.catalogId !== undefined && input.catalogId !== null;
    const hasName = typeof input.customName === 'string' && input.customName.trim() !== '';
    if (hasCatalog === hasName) throw new Error('Choose one item: from the catalogue, or by its name.');
    let customName: string | null = null;
    if (hasCatalog) {
        if (!isId(input.catalogId)) throw new Error('Choose an item from the catalogue.');
        await assertQmCatalogInOrg(organizationId, input.catalogId);
    } else {
        customName = (input.customName as string).trim();
        if ([...customName].length > LEVEL_CUSTOM_NAME_MAX) throw new Error(`Keep the name to ${LEVEL_CUSTOM_NAME_MAX} characters.`);
    }
    await assertPlaceLive(organizationId, input.placeId);
    const placeId = input.placeId;
    const catalogId = hasCatalog ? (input.catalogId as number) : null;
    const minLevel = input.minLevel as number | null;

    // A level is kept of an item the place holds: setting one needs a live line of it there in this org (the armoury draws a
    // level only on a line, so a level with none could never be cleared). Clearing is always allowed, an orphan included.
    if (minLevel !== null) {
        let lines = supabase.from('quartermaster_inventory').select('id')
            .eq('organization_id', organizationId)
            .eq('location_id', placeId)
            .eq('is_archived', false);
        lines = catalogId !== null ? lines.eq('catalog_id', catalogId) : lines.is('catalog_id', null).eq('custom_name', customName as string);
        const { data: held, error: heldErr } = await lines.limit(1);
        handleSupabaseError({ error: heldErr, message: 'Failed to load the lines at the place' });
        if (!held || held.length === 0) {
            throw new RenderableDenial('Nothing of this item is kept at this place. Add a line of it here, then set its level.', {
                auditEvent: 'quartermaster.level.no_line', outcome: 'refused', clientCode: 'LEVEL_NO_LINE', httpStatus: 409, fields: { organizationId, locationId: placeId },
            });
        }
    }

    let existing = supabase.from('quartermaster_levels').select('id')
        .eq('organization_id', organizationId)
        .eq('location_id', placeId);
    existing = catalogId !== null ? existing.eq('catalog_id', catalogId) : existing.is('catalog_id', null).eq('custom_name', customName as string);
    const { data: found, error: findErr } = await existing.maybeSingle();
    handleSupabaseError({ error: findErr, message: 'Failed to load the level' });

    const now = new Date().toISOString();
    if (minLevel === null) {
        if (found) {
            const { error } = await supabase.from('quartermaster_levels').delete()
                .eq('id', found.id).eq('organization_id', organizationId);
            handleSupabaseError({ error, message: 'Failed to clear the level' });
        }
    } else if (found) {
        const { error } = await supabase.from('quartermaster_levels')
            .update({ min_level: minLevel, set_by_id: actorUserId, set_at: now })
            .eq('id', found.id).eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to set the level' });
    } else {
        const { error } = await supabase.from('quartermaster_levels').insert({
            organization_id: organizationId,
            location_id: placeId,
            catalog_id: catalogId,
            custom_name: customName,
            min_level: minLevel,
            set_by_id: actorUserId,
            set_at: now,
        });
        // Two managers setting the same new level at once: the partial UNIQUE keeps one row; the second is told.
        if (error?.code === '23505') throw new Error('Someone set this level a moment ago. Look again and change it there.');
        handleSupabaseError({ error, message: 'Failed to set the level' });
    }
    broadcastToOrg(organizationId, 'qm:inventory_update', { placeId });
    return { placeId, minLevel };
}

/** `warehouse:set_level` {stockId, minLevel | null}: a commodity line's level, in the line's unit. */
export async function setStockLevel(
    organizationId: string,
    actorUserId: number,
    input: { stockId?: unknown; minLevel?: unknown },
): Promise<{ stockId: number; minLevel: number | null }> {
    if (!organizationId) throw new Error('setStockLevel: organizationId is required');
    const problem = input.minLevel === undefined ? 'Set a level, or clear it.' : levelProblem(input.minLevel, 'commodity');
    if (problem) throw new Error(problem);
    if (!isId(input.stockId)) throw new Error('Choose a stock line.');
    const { data: stock, error: readErr } = await supabase.from('warehouse_stock')
        .select('id, location_id')
        .eq('id', input.stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: readErr, message: 'Failed to load the stock line' });
    if (!stock) {
        throw new SecurityDenial('Stock does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, stockId: input.stockId },
        });
    }
    await assertPlaceLive(organizationId, stock.location_id);
    const minLevel = input.minLevel as number | null;
    const { error } = await supabase.from('warehouse_stock')
        .update(minLevel === null
            ? { min_level: null, min_level_set_by_id: null, min_level_set_at: null }
            : { min_level: minLevel, min_level_set_by_id: actorUserId, min_level_set_at: new Date().toISOString() })
        .eq('id', input.stockId)
        .eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'Failed to set the level' });
    broadcastToOrg(organizationId, 'warehouse:stock_update', { stockId: input.stockId });
    return { stockId: input.stockId, minLevel };
}

interface ShortRpcRow {
    ref_id: number; place_id: number; place_name: string; catalog_id: number | null;
    item_name: string; unit: string | null; held: number; min_level: number; total: number;
}

/** The lines below their level, worst first, at most `limit` (1–1,000), with the exact total. Throws on a failed read. */
export async function readShortList(organizationId: string, kind: 'kit' | 'commodity', limit: number): Promise<LogisticsShortList> {
    if (!organizationId) throw new Error('readShortList: organizationId is required');
    const cap = Math.min(Math.max(Math.trunc(limit) || 1, 1), SHORT_LIST_MAX);
    const { data, error } = await supabase.rpc('logistics_short', { p_org: organizationId, p_kind: kind, p_limit: cap });
    handleSupabaseError({ error, message: 'Failed to load the short list' });
    const raw = (data ?? []) as ShortRpcRow[];
    const rows: LogisticsShortRow[] = raw.map((r) => ({
        refId: Number(r.ref_id),
        placeId: Number(r.place_id),
        placeName: r.place_name,
        catalogId: r.catalog_id === null ? null : Number(r.catalog_id),
        itemName: r.item_name,
        unit: r.unit ?? null,
        held: Number(r.held),
        minLevel: Number(r.min_level),
    }));
    const total = raw.length > 0 ? Number(raw[0].total) : 0;
    // How many lines carry a level at all, so a list with nothing short can say "no levels yet" apart from "every
    // level is met". A count of ids only, in this org; a failed count throws like the list.
    const counted = kind === 'kit'
        ? await supabase.from('quartermaster_levels').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
        : await supabase.from('warehouse_stock').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).not('min_level', 'is', null);
    handleSupabaseError({ error: counted.error, message: 'Failed to load the short list' });
    const levelled = Math.max(total, Number(counted.count ?? 0));
    return { kind, rows, total, levelled, meta: listMetaOf(rows, cap) };
}

/** Warehouse must be on before stock is linked to a listing. */
export async function assertWarehouseOnForListing(organizationId: string): Promise<void> {
    if (!(await isModuleOn(organizationId, 'warehouse'))) {
        throw new RenderableDenial('Warehouse is switched off, so a listing cannot sell from or deliver to its stock.', {
            auditEvent: 'feature.disabled',
            clientCode: 'WAREHOUSE_OFF',
            httpStatus: 409,
            fields: { organizationId },
        });
    }
}

/** BELOW_LEVEL's sentence for a stock line: its place and the most it can offer. */
const stockListWords = (place: string, most: number, minLevel: number | null): string =>
    `The stock at ${place} can list at most ${most}: the rest is held for open requests${minLevel ? ` and keeps ${minLevel} back for its level` : ''}.`;

/**
 * A sell listing linked to a stock line may offer at most what is on hand, less what is reserved, less the line's
 * level. Refused in words, naming the place and the most that can be listed (409 BELOW_LEVEL). Also refuses while
 * Warehouse is off.
 */
export async function assertListableAboveLevel(organizationId: string, stockId: number, quantity: number): Promise<void> {
    if (!organizationId) throw new Error('assertListableAboveLevel: organizationId is required');
    await assertWarehouseOnForListing(organizationId);
    const { data, error } = await supabase.from('v_warehouse_stock_with_qty')
        .select('id, quantity_on_hand, quantity_reserved, min_level, location:quartermaster_locations(name)')
        .eq('id', stockId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to check the stock for this listing' });
    if (!data) {
        throw new SecurityDenial('Stock does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, stockId },
        });
    }
    const row = data as unknown as { quantity_on_hand: number | null; quantity_reserved: number | null; min_level: number | null; location?: { name?: string } | null };
    const most = Math.max(0, Number(row.quantity_on_hand ?? 0) - Number(row.quantity_reserved ?? 0) - Number(row.min_level ?? 0));
    if (quantity > most) {
        const place = row.location?.name ?? 'that place';
        throw new RenderableDenial(stockListWords(place, most, row.min_level), {
            auditEvent: 'marketplace.listing.below_level',
            clientCode: 'BELOW_LEVEL',
            httpStatus: 409,
            fields: { organizationId, stockId },
            data: { most, place },
        });
    }
}

/** Quartermaster must be on before an armoury line is sold through a listing (a source needs its store). */
export async function assertArmouryOnForListing(organizationId: string): Promise<void> {
    if (!(await isModuleOn(organizationId, 'quartermaster'))) {
        throw new RenderableDenial('Quartermaster is switched off, so a listing cannot sell from the armoury.', {
            auditEvent: 'feature.disabled',
            clientCode: 'QUARTERMASTER_OFF',
            httpStatus: 409,
            fields: { organizationId },
        });
    }
}

interface ArmouryLineQty {
    id: number;
    catalog_id: number | null;
    custom_name: string | null;
    location_id: number | null;
    is_archived: boolean | null;
    quantity_on_hand: number | null;
    quantity_held: number | null;
}
const ARMOURY_QTY_COLS = 'id, catalog_id, custom_name, location_id, is_archived, quantity_on_hand, quantity_held';
const spare = (r: Pick<ArmouryLineQty, 'quantity_on_hand' | 'quantity_held'>): number =>
    Number(r.quantity_on_hand ?? 0) - Number(r.quantity_held ?? 0);

/**
 * A sell listing linked to an armoury line may offer at most what the line has on hand less what is held for buyers (036
 * quantity_held), and never so much that the ITEM at its place falls below its level: a kit level is the item's at the
 * place, every condition line, archived lines aside (019 logistics_short), so the item's spare (on hand less held, over
 * those lines) less the level bounds it too. No level is no bound. Refused in words, naming the place and the most that
 * can be listed (409 BELOW_LEVEL); also refused while Quartermaster is off. Every read is in the caller's org; a line not
 * in it is a cross-org SecurityDenial. A failed read throws.
 */
export async function assertArmouryListableAboveLevel(organizationId: string, inventoryId: number, quantity: number): Promise<void> {
    if (!organizationId) throw new Error('assertArmouryListableAboveLevel: organizationId is required');
    await assertArmouryOnForListing(organizationId);
    const { data, error } = await supabase.from('v_qm_inventory_with_qty')
        .select(ARMOURY_QTY_COLS)
        .eq('id', inventoryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to check the armoury for this listing' });
    const line = data as unknown as ArmouryLineQty | null;
    if (!line) {
        throw new SecurityDenial('That armoury line does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, inventoryId },
        });
    }
    let most = spare(line);
    let level: number | null = null;
    if (line.location_id != null && (line.catalog_id != null || line.custom_name)) {
        let lq = supabase.from('quartermaster_levels').select('min_level')
            .eq('organization_id', organizationId)
            .eq('location_id', line.location_id);
        lq = line.catalog_id != null ? lq.eq('catalog_id', line.catalog_id) : lq.is('catalog_id', null).eq('custom_name', line.custom_name as string);
        const { data: lv, error: lvErr } = await lq.maybeSingle();
        handleSupabaseError({ error: lvErr, message: 'Failed to check the armoury for this listing' });
        level = lv && (lv as { min_level: number | null }).min_level != null ? Number((lv as { min_level: number }).min_level) : null;
        if (level != null) {
            // The item's lines at the place: one per condition (the identity is item, place and condition), so a handful.
            let iq = supabase.from('v_qm_inventory_with_qty').select('quantity_on_hand, quantity_held')
                .eq('organization_id', organizationId)
                .eq('location_id', line.location_id)
                .eq('is_archived', false);
            iq = line.catalog_id != null ? iq.eq('catalog_id', line.catalog_id) : iq.is('catalog_id', null).eq('custom_name', line.custom_name as string);
            const { data: lines, error: iErr } = await iq.limit(100);
            handleSupabaseError({ error: iErr, message: 'Failed to check the armoury for this listing' });
            const itemSpare = ((lines ?? []) as Array<Pick<ArmouryLineQty, 'quantity_on_hand' | 'quantity_held'>>).reduce((n, r) => n + spare(r), 0);
            most = Math.min(most, itemSpare - level);
        }
    }
    most = Math.max(0, most);
    if (quantity > most) {
        const place = await armouryPlaceName(organizationId, line.location_id);
        const held = Number(line.quantity_held ?? 0);
        const why = (held > 0 ? ` ${held} is sold and held for buyers.` : '') + (level ? ` It keeps ${level} back for its level.` : '');
        throw new RenderableDenial(`The armoury at ${place} can list at most ${most} of this.${why}`, {
            auditEvent: 'marketplace.listing.below_level',
            clientCode: 'BELOW_LEVEL',
            httpStatus: 409,
            fields: { organizationId, inventoryId },
            data: { most, place },
        });
    }
}

/** The name of an armoury line's place, in the caller's org ('that place' when it has none). A failed read throws. */
async function armouryPlaceName(organizationId: string, locationId: number | null): Promise<string> {
    if (locationId == null) return 'that place';
    const { data, error } = await supabase.from('quartermaster_locations').select('name')
        .eq('id', locationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to check the armoury' });
    return (data as { name?: string } | null)?.name ?? 'that place';
}

/**
 * 045 (decision 6): an accept of a line-linked sale refused under the line's lock (marketplace_accept_line's NOT_SPARE, the most
 * in its DETAIL): the free figure was read after the lock, so two listings of one line never both take it. These two answer
 * it in BELOW_LEVEL's words, naming the place and what it can spare. The words only: what the line spared was the SQL's to
 * say. A read here that fails still refuses, with 'that place' and no held figure, never a refusal lost to a fault.
 */
function belowLevelAtAccept(words: string, organizationId: string, field: Record<string, number>, most: number, place: string): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'marketplace.accept.below_spare',
        outcome: 'refused',
        clientCode: 'BELOW_LEVEL',
        httpStatus: 409,
        fields: { organizationId, ...field },
        data: { most, place },
    });
}

/** The armoury's answer to NOT_SPARE: on hand less what is held for buyers (036 quantity_held). */
export async function armouryNotSpare(organizationId: string, inventoryId: number, most: number): Promise<RenderableDenial> {
    if (!organizationId) throw new Error('armouryNotSpare: organizationId is required');
    let place = 'that place';
    let held = 0;
    try {
        const { data, error } = await supabase.from('v_qm_inventory_with_qty')
            .select('id, location_id, quantity_held')
            .eq('id', inventoryId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the armoury line' });
        const line = data as unknown as Pick<ArmouryLineQty, 'location_id' | 'quantity_held'> | null;
        held = Number(line?.quantity_held ?? 0);
        place = await armouryPlaceName(organizationId, line?.location_id ?? null);
    } catch (err) {
        log.warn('an accept was refused and the armoury line could not be named', { organizationId, inventoryId, err });
    }
    return belowLevelAtAccept(`The armoury at ${place} can spare ${most} of this now.${held > 0 ? ` ${held} is sold and held for buyers.` : ''}`, organizationId, { inventoryId }, most, place);
}

/** The warehouse's answer to NOT_SPARE: on hand less what is reserved, in the sentence a stock listing's refusal reads. */
export async function stockNotSpare(organizationId: string, stockId: number, most: number): Promise<RenderableDenial> {
    if (!organizationId) throw new Error('stockNotSpare: organizationId is required');
    let place = 'that place';
    try {
        const { data, error } = await supabase.from('v_warehouse_stock_with_qty')
            .select('id, location:quartermaster_locations(name)')
            .eq('id', stockId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the stock line' });
        place = (data as unknown as { location?: { name?: string } | null } | null)?.location?.name ?? place;
    } catch (err) {
        log.warn('an accept was refused and the stock line could not be named', { organizationId, stockId, err });
    }
    return belowLevelAtAccept(stockListWords(place, most, null), organizationId, { stockId }, most, place);
}
