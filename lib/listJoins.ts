// What names an entry of the lists of the game: moved to the entry that stays when two are joined, and asked before one is deleted.
// The rows are found by the entry alone. An entry belongs to no organisation, and one row left behind would hold it in the database.
import { handleSupabaseError, supabase } from './supabaseServer.js';

export type JoinedList = 'ships' | 'commodities' | 'items';
type Named = readonly [table: string, column: string];

/** Moved as they are. The hulls, seats, stock and stock levels are moved by the join itself. */
const MOVED: Readonly<Record<JoinedList, readonly Named[]>> = {
    ships: [['operation_ship_slots', 'ship_id']],
    commodities: [['marketplace_listing_considerations', 'commodity_id'], ['marketplace_contract_considerations', 'commodity_id']],
    items: [['blueprints', 'qm_catalog_id'], ['blueprint_requests', 'qm_catalog_id'],
        ['marketplace_listing_considerations', 'qm_catalog_id'], ['marketplace_contract_considerations', 'qm_catalog_id']],
};
/** The column a blueprint's list of materials names the entry in. */
const MATERIAL: Readonly<Partial<Record<JoinedList, string>>> = { commodities: 'platform_commodity_id', items: 'qm_catalog_id' };
/** Where an entry is in use, by the name of the page it is used on. */
const USED: Readonly<Record<JoinedList, ReadonlyArray<readonly [page: string, ...Named]>>> = {
    ships: [['Fleet', 'user_ships', 'ship_id'], ['Operations', 'operation_participants', 'ship_id'], ['Operations', 'operation_ship_slots', 'ship_id']],
    commodities: [['Warehouse', 'warehouse_catalog', 'platform_commodity_id'], ['Blueprints', 'blueprint_materials', 'platform_commodity_id']],
    items: [['Quartermaster', 'quartermaster_inventory', 'catalog_id'], ['Quartermaster', 'quartermaster_levels', 'catalog_id'],
        ['Blueprints', 'blueprint_materials', 'qm_catalog_id'], ['Blueprints', 'blueprints', 'qm_catalog_id']],
};

const PAGE = 500;
const QUANTITY_MAX = 1_000_000;
const HALF_WAY = 'Not everything could be moved, so both entries are still there. Join them again to finish.';

/** Every row a filter finds, a page at a time: an answer cut short would leave a row behind. */
async function every<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
    const out: T[] = [];
    for (;;) {
        const { data, error } = await page(out.length, out.length + PAGE - 1);
        handleSupabaseError({ error, message: 'The entries could not be read. Nothing was joined.' });
        const rows = (data ?? []) as T[];
        out.push(...rows);
        if (rows.length < PAGE) return out;
    }
}

interface MaterialRow { id: number; blueprint_id: number; quantity: number }
/** A blueprint has one line for a material, so where both entries are on it their amounts are added up. */
async function moveMaterials(column: string, keepId: number, goneId: number): Promise<void> {
    const linesOf = (id: number) => every<MaterialRow>((from, to) => supabase.from('blueprint_materials').select('id, blueprint_id, quantity').eq(column, id).order('id', { ascending: true }).range(from, to));
    const going = await linesOf(goneId);
    if (going.length === 0) return;
    const kept = new Map((await linesOf(keepId)).map((l) => [l.blueprint_id, l]));
    for (const line of going) {
        const stays = kept.get(line.blueprint_id);
        if (!stays) continue;
        const added = await supabase.from('blueprint_materials').update({ quantity: Math.min(stays.quantity + line.quantity, QUANTITY_MAX) }).eq('id', stays.id);
        handleSupabaseError({ error: added.error, message: HALF_WAY });
        const { error } = await supabase.from('blueprint_materials').delete().eq('id', line.id);
        if (error) {
            // As it was, or joining them again would add the amount twice.
            await supabase.from('blueprint_materials').update({ quantity: stays.quantity }).eq('id', stays.id);
            handleSupabaseError({ error, message: HALF_WAY });
        }
    }
    const { error } = await supabase.from('blueprint_materials').update({ [column]: keepId }).eq(column, goneId);
    handleSupabaseError({ error, message: HALF_WAY });
}

/** A saved operation template holds the ships of its elements inside its text. One naming a ship that is gone could not be used. */
async function moveTemplateShips(keepId: number, goneId: number): Promise<void> {
    const rows = await every<{ id: number; payload: unknown }>((from, to) => supabase.from('operation_templates').select('id, payload').order('id', { ascending: true }).range(from, to));
    for (const { id, payload } of rows) {
        const elements = (payload as { elements?: unknown } | null)?.elements;
        if (!Array.isArray(elements)) continue;
        const names = (e: unknown): e is Record<string, unknown> => e !== null && typeof e === 'object' && (e as { shipId?: unknown }).shipId === goneId;
        if (!elements.some(names)) continue;
        const moved = { ...(payload as Record<string, unknown>), elements: elements.map((e) => (names(e) ? { ...e, shipId: keepId } : e)) };
        const { error } = await supabase.from('operation_templates').update({ payload: moved }).eq('id', id);
        handleSupabaseError({ error, message: HALF_WAY });
    }
}

/**
 * Before an entry goes: whatever names it names the one that stays. Nothing is deleted until all of it is moved, and moving again what
 * is moved does no harm, so a join that stopped half way is finished by pressing it again.
 */
export async function moveNames(list: JoinedList, keepId: number, goneId: number): Promise<void> {
    const material = MATERIAL[list];
    if (material !== undefined) await moveMaterials(material, keepId, goneId);
    if (list === 'ships') await moveTemplateShips(keepId, goneId);
    for (const [table, column] of MOVED[list]) {
        const { error } = await supabase.from(table).update({ [column]: keepId }).eq(column, goneId);
        handleSupabaseError({ error, message: HALF_WAY });
    }
    if (list !== 'items') return;
    // Requests for kit that are over would go with their item, and they are history. The join has closed the open ones.
    const { error } = await supabase.from('logistics_supply_asks').update({ qm_catalog_id: keepId }).eq('qm_catalog_id', goneId).neq('status', 'open');
    handleSupabaseError({ error, message: HALF_WAY });
}

/** The pages an entry is in use on, each once. */
export async function pagesUsing(list: JoinedList, id: number): Promise<string[]> {
    const counts = await Promise.all(USED[list].map(async ([page, table, column]) => {
        const { count, error } = await supabase.from(table).select(column, { count: 'exact', head: true }).eq(column, id);
        handleSupabaseError({ error, message: 'Whether it is in use could not be read. Nothing was deleted.' });
        if (typeof count !== 'number') throw new Error('Whether it is in use could not be read. Nothing was deleted.');
        return count > 0 ? page : null;
    }));
    return [...new Set(counts.filter((p): p is string => p !== null))];
}
