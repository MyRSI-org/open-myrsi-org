// The entries of the lists every form picks from, put right by hand: ships, commodities, items, places, the groups they are sorted in
// and the marketplace's categories. A fetch fills the first four; this is for what it got wrong and for what an org wants called otherwise.
import { BadRequest } from '../api/actions/badRequest.js';
import { securityAudit } from './audit.js';
import { deletePlatformShip, mergePlatformShips, repairShipCatalogDuplicates, updatePlatformShip } from './db/fleet.js';
import { deletePlatformLocation, updatePlatformLocation } from './db/locations.js';
import { deleteMarketplaceCategory, upsertMarketplaceCategory } from './db/marketplace.js';
import { deletePlatformItem, deletePlatformItemCategory, mergePlatformItems, updatePlatformItem, updatePlatformItemCategory } from './db/quartermaster.js';
import { deletePlatformCommodity, deletePlatformCommodityCategory, mergePlatformCommodities, updatePlatformCommodity, updatePlatformCommodityCategory } from './db/warehouse.js';
import { isOpaqueServerError, PlatformRefusal, refusedDenial, SecurityDenial } from './errors.js';
import { sanitizeImageUrl } from './imageUrl.js';
import { THE_ORG_ID } from './installation.js';
import { sanitizePublicLinkUrl } from './linkUrl.js';
import { pagesUsing, type JoinedList } from './listJoins.js';
import { STARTING_CATEGORIES, type StartingCategory } from './marketCategories.js';
import { escapeLikePattern } from './pgrest.js';
import { supabase } from './supabaseServer.js';

type Kind = 'text' | 'long' | 'number' | 'flag' | 'link' | 'picture' | 'choice';
export interface EntryField { key: string; label: string; kind: Kind; required?: boolean; options?: ReadonlyArray<{ value: string; label: string }> }
type Value = string | number | boolean | null;
type Values = Record<string, Value>;
interface Spec {
    table: string;
    /** Every column read, written out: the id, the name, the line under it and the fields. */
    cols: string;
    name: string;
    note?: string;
    only?: readonly [string, string];
    fields: readonly EntryField[];
    save: (id: number | null, changed: Values, whole: Values) => Promise<unknown>;
    remove: (id: number) => Promise<unknown>;
    merge?: (keep: number, gone: number) => Promise<unknown>;
    /** The lists whose entries are named on other pages: one in use is joined to another, never deleted. */
    usedAs?: JoinedList;
    canAdd?: true;
}

const f = (key: string, label: string, kind: Kind = 'text', more: Partial<EntryField> = {}): EntryField => ({ key, label, kind, ...more });
const NAME = f('name', 'Name', 'text', { required: true });
const GROUP_FIELDS = [f('display_name', 'Name', 'text', { required: true }), f('sort_order', 'Order', 'number'), f('is_hidden', 'Hidden', 'flag')];
/** The ships' own writer names its fields its own way. */
const SHIP_KEYS: Readonly<Record<string, string>> = { crew_min: 'crewMin', crew_max: 'crewMax', cargo_capacity: 'cargoCapacity', image_url: 'imageUrl', wiki_url: 'wikiUrl', production_status: 'productionStatus' };
/** These take the id of an entry that is there; only the marketplace's categories can be new. */
const known = (id: number | null): number => { if (id === null) throw new BadRequest('Nothing can be added to this list by hand.'); return id; };

const LISTS: Readonly<Record<string, Spec>> = {
    ships: {
        table: 'platform_ships', name: 'name', note: 'manufacturer',
        cols: 'id, name, manufacturer, role, career, size, crew_min, crew_max, cargo_capacity, production_status, image_url, wiki_url, description',
        fields: [NAME, f('manufacturer', 'Manufacturer'), f('role', 'Role'), f('career', 'Career'), f('size', 'Size'), f('crew_min', 'Crew, least', 'number'), f('crew_max', 'Crew, most', 'number'),
            f('cargo_capacity', 'Cargo, SCU', 'number'), f('production_status', 'Production status'), f('image_url', 'Picture', 'picture'), f('wiki_url', 'Wiki page', 'link'), f('description', 'Description', 'long')],
        save: (id, changed) => updatePlatformShip(known(id), Object.fromEntries(Object.entries(changed).map(([k, v]) => [SHIP_KEYS[k] ?? k, v]))),
        remove: deletePlatformShip, merge: mergePlatformShips, usedAs: 'ships',
    },
    commodities: {
        table: 'warehouse_platform_commodities', name: 'name', note: 'kind',
        cols: 'id, name, code, kind, weight_scu, is_illegal, is_visible, wiki_url',
        fields: [NAME, f('code', 'Code'), f('kind', 'Kind'), f('weight_scu', 'Weight', 'number'), f('is_illegal', 'Illegal', 'flag'), f('is_visible', 'Can be picked', 'flag'), f('wiki_url', 'Wiki page', 'link')],
        save: (id, changed) => updatePlatformCommodity(known(id), changed), remove: deletePlatformCommodity, merge: mergePlatformCommodities, usedAs: 'commodities',
    },
    items: {
        table: 'quartermaster_catalog', name: 'name', note: 'company_name', only: ['source', 'platform'],
        cols: 'id, name, subcategory, company_name, size_label, color, thumbnail_url, wiki_url',
        fields: [NAME, f('subcategory', 'Kind'), f('company_name', 'Manufacturer'), f('size_label', 'Size'), f('color', 'Colour'), f('thumbnail_url', 'Picture', 'picture'), f('wiki_url', 'Wiki page', 'link')],
        save: (id, changed) => updatePlatformItem(known(id), changed), remove: deletePlatformItem, merge: mergePlatformItems, usedAs: 'items',
    },
    places: {
        table: 'platform_locations', name: 'name', note: 'path',
        cols: 'id, name, path, nickname, is_hidden, wiki_url',
        fields: [f('nickname', 'What the org calls it'), f('is_hidden', 'Hidden from every place picker', 'flag'), f('wiki_url', 'Wiki page', 'link')],
        save: (id, changed) => updatePlatformLocation(known(id), changed), remove: deletePlatformLocation,
    },
    commodity_groups: {
        table: 'warehouse_platform_categories', name: 'display_name', cols: 'id, display_name, sort_order, is_hidden', fields: GROUP_FIELDS,
        save: (id, changed) => updatePlatformCommodityCategory(known(id), changed), remove: deletePlatformCommodityCategory,
    },
    item_groups: {
        table: 'quartermaster_platform_categories', name: 'display_name', cols: 'id, display_name, sort_order, is_hidden', fields: GROUP_FIELDS,
        save: (id, changed) => updatePlatformItemCategory(known(id), changed), remove: deletePlatformItemCategory,
    },
    market: {
        table: 'marketplace_categories', name: 'name', note: 'slug', canAdd: true,
        cols: 'id, name, slug, parent_id, listing_kind, icon, sort_order, active',
        fields: [NAME, f('slug', 'Short name', 'text', { required: true }), f('parent_id', 'Under', 'choice'),
            f('listing_kind', 'For', 'choice', { required: true, options: [{ value: 'item', label: 'Items' }, { value: 'service', label: 'Services' }, { value: 'both', label: 'Both' }] }),
            f('icon', 'Icon'), f('sort_order', 'Order', 'number'), f('active', 'In use', 'flag')],
        save: (id, _changed, w) => upsertMarketplaceCategory({
            ...(id === null ? {} : { id }), name: String(w.name), slug: String(w.slug), parentId: w.parent_id === null ? null : Number(w.parent_id),
            listingKind: w.listing_kind as 'item' | 'service' | 'both', icon: w.icon === null ? null : String(w.icon), sortOrder: Number(w.sort_order ?? 0), active: w.active !== false,
        }),
        remove: deleteMarketplaceCategory,
    },
};

export const ENTRY_LISTS: readonly string[] = Object.freeze(Object.keys(LISTS));
const PAGE = 25;
const specOf = (list: unknown): Spec => {
    if (typeof list !== 'string' || !Object.hasOwn(LISTS, list)) throw new BadRequest('Choose a list.');
    return LISTS[list];
};
const idOf = (v: unknown): number => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new BadRequest('Choose an entry.'); return v; };

export interface Entry { id: number; name: string; note: string | null; values: Values }
const entryOf = (s: Spec, row: Record<string, unknown>): Entry => ({
    id: Number(row.id), name: String(row[s.name] ?? ''), note: s.note !== undefined && typeof row[s.note] === 'string' && row[s.note] !== '' ? row[s.note] as string : null,
    values: Object.fromEntries(s.fields.map((x) => [x.key, (row[x.key] ?? null) as Value])),
});
async function rowsOf(s: Spec, ask: { search?: string; from?: number; size: number; id?: number; top?: true }): Promise<Entry[]> {
    let q = supabase.from(s.table).select(s.cols);
    if (s.only) q = q.eq(s.only[0], s.only[1]);
    if (ask.id !== undefined) q = q.eq('id', ask.id);
    if (ask.top) q = q.is('parent_id', null);
    if (ask.search) q = q.ilike(s.name, `%${escapeLikePattern(ask.search)}%`);
    const from = ask.from ?? 0;
    const { data, error } = await q.order(s.name, { ascending: true }).order('id', { ascending: true }).range(from, from + ask.size - 1);
    if (error) throw new Error(`listEntries: a list could not be read (${error.code ?? 'unknown'})`);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((r) => entryOf(s, r));
}

/** A marketplace category sits under one at the top or under none. */
async function fieldsOf(s: Spec): Promise<readonly EntryField[]> {
    if (!s.fields.some((x) => x.key === 'parent_id')) return s.fields;
    const tops = await rowsOf(s, { size: 500, top: true });
    return s.fields.map((x) => (x.key === 'parent_id' ? { ...x, options: tops.map((t) => ({ value: String(t.id), label: t.name })) } : x));
}

export async function listEntries(list: unknown, search: unknown, from: unknown): Promise<{ fields: readonly EntryField[]; rows: Entry[]; more: boolean; canAdd: boolean; canMerge: boolean }> {
    const s = specOf(list);
    const term = typeof search === 'string' ? search.trim().slice(0, 80) : '';
    const start = typeof from === 'number' && Number.isSafeInteger(from) && from > 0 ? Math.min(from, 100_000) : 0;
    const [fields, rows] = await Promise.all([fieldsOf(s), rowsOf(s, { search: term, from: start, size: PAGE + 1 })]);
    return { fields, rows: rows.slice(0, PAGE), more: rows.length > PAGE, canAdd: s.canAdd === true, canMerge: s.merge !== undefined };
}

function valueOf(x: EntryField, v: unknown): Value {
    const wrong = (): never => { throw new BadRequest(`${x.label} is not right. Change it and try again.`); };
    if (x.kind === 'flag') return typeof v === 'boolean' ? v : wrong();
    if (v === null || v === '') { if (x.required) throw new BadRequest(`${x.label} is needed.`); return null; }
    if (x.kind === 'number') return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9 ? v : wrong();
    if (typeof v !== 'string') return wrong();
    const t = v.trim();
    if (t.length > (x.kind === 'long' ? 4_000 : x.kind === 'text' ? 200 : 2_000)) throw new BadRequest(`${x.label} is too long.`);
    if (t === '') return valueOf(x, null);
    if (x.kind === 'choice') return x.options?.some((o) => o.value === t) ? t : wrong();
    if (x.kind === 'picture') return sanitizeImageUrl(t) ?? wrong();
    if (x.kind === 'link') return sanitizePublicLinkUrl(t) ?? wrong();
    return t;
}

/** A refusal in words keeps them; anything else a write threw is the server's own business. */
async function inWords<T>(write: () => Promise<T>): Promise<T> {
    try { return await write(); } catch (e) {
        if (e instanceof PlatformRefusal) throw refusedDenial(e.message, { auditEvent: 'list_entries.refused', httpStatus: e.httpStatus, clientCode: e.clientCode, fields: { organizationId: THE_ORG_ID } });
        if (e instanceof SecurityDenial || e instanceof BadRequest || !(e instanceof Error) || isOpaqueServerError(e)) throw e;
        throw refusedDenial(e.message.replace(/^Cannot delete: /, 'It is in use. ').replace(/^Slug /, 'The short name '), { auditEvent: 'list_entries.refused', httpStatus: 409, clientCode: 'LIST_ENTRY_REFUSED', fields: { organizationId: THE_ORG_ID } });
    }
}
const record = (event: string, userId: number, list: unknown, entryId: number | null): void => {
    securityAudit({ event, outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action: String(list), entryId });
};

export async function saveEntry(userId: number, list: unknown, id: unknown, values: unknown): Promise<{ success: true }> {
    const s = specOf(list);
    const entryId = id === undefined || id === null ? null : idOf(id);
    if (entryId === null && !s.canAdd) known(null);
    if (values === null || typeof values !== 'object' || Array.isArray(values)) throw new BadRequest('Nothing was sent to save.');
    const fields = await fieldsOf(s);
    const sent = values as Record<string, unknown>;
    if (Object.keys(sent).some((k) => !fields.some((x) => x.key === k))) throw new BadRequest('That cannot be changed here.');
    const [now] = entryId === null ? [undefined] : await rowsOf(s, { id: entryId, size: 1 });
    if (entryId !== null && now === undefined) throw refusedDenial('That entry is gone.', { auditEvent: 'list_entries.gone', httpStatus: 404, clientCode: 'RECORD_GONE', fields: { organizationId: THE_ORG_ID } });
    const changed: Values = {};
    for (const x of fields) if (Object.hasOwn(sent, x.key) || (entryId === null && x.required)) changed[x.key] = valueOf(x, sent[x.key] ?? null);
    if (Object.keys(changed).length === 0) throw new BadRequest('Nothing was changed.');
    if (entryId !== null && changed.parent_id === String(entryId)) throw new BadRequest('A category cannot sit under itself.');
    await inWords(() => s.save(entryId, changed, { ...now?.values, ...changed }));
    record('list_entries.saved', userId, list, entryId);
    return { success: true };
}

/** One still in use is refused in words by the list's own rules. */
export async function deleteEntry(userId: number, list: unknown, id: unknown): Promise<{ success: true }> {
    const s = specOf(list);
    const entryId = idOf(id);
    await inWords(async () => {
        const pages = s.usedAs ? await pagesUsing(s.usedAs, entryId) : [];
        if (pages.length > 0) throw refusedDenial(`It is in use in ${pages.join(' and ')}. Join it to another entry instead.`, { auditEvent: 'list_entries.in_use', httpStatus: 409, clientCode: 'LIST_ENTRY_IN_USE', fields: { organizationId: THE_ORG_ID } });
        await s.remove(entryId);
    });
    record('list_entries.deleted', userId, list, entryId);
    return { success: true };
}

/** What names the one that goes is moved to the one that stays. */
export async function mergeEntries(userId: number, list: unknown, keepId: unknown, goneId: unknown): Promise<{ success: true }> {
    const s = specOf(list);
    const keep = idOf(keepId);
    const gone = idOf(goneId);
    if (!s.merge) throw new BadRequest('Entries of this list cannot be joined.');
    if (keep === gone) throw new BadRequest('Choose another entry to keep.');
    const merge = s.merge;
    await inWords(() => merge(keep, gone));
    record('list_entries.merged', userId, list, gone);
    return { success: true };
}

/** Ships the Star Citizen Wiki lists twice are joined, the one in use kept. */
export async function repairShips(userId: number): Promise<{ merged: number; failed: number }> {
    const r = await repairShipCatalogDuplicates();
    record('list_entries.ships_repaired', userId, 'ships', null);
    return { merged: r.shipsMerged, failed: r.errors };
}

/** The marketplace categories an install starts with: those that are missing come back, and one that is there is left as it is. */
export async function restoreMarketCategories(userId: number): Promise<{ added: number }> {
    const idsBySlug = async (): Promise<Map<string, number>> => {
        const { data, error } = await supabase.from('marketplace_categories').select('id, slug').in('slug', STARTING_CATEGORIES.map((c) => c.slug)).limit(STARTING_CATEGORIES.length);
        if (error) throw Object.assign(new Error('the categories could not be read'), { code: error.code });
        return new Map((data ?? []).map((r) => [String(r.slug), Number(r.id)]));
    };
    const add = async (rows: readonly StartingCategory[], parents: ReadonlyMap<string, number>): Promise<number> => {
        const missing = rows.map((c) => ({ slug: c.slug, name: c.name, parent_id: c.under === null ? null : parents.get(c.under) ?? null, listing_kind: c.kind, icon: c.icon, sort_order: c.order }));
        if (missing.length === 0) return 0;
        const { error } = await supabase.from('marketplace_categories').upsert(missing, { onConflict: 'slug', ignoreDuplicates: true });
        if (error) throw Object.assign(new Error('the categories could not be written'), { code: error.code });
        return missing.length;
    };
    const before = await idsBySlug();
    const missing = STARTING_CATEGORIES.filter((c) => !before.has(c.slug));
    const tops = await add(missing.filter((c) => c.under === null), before);
    const under = await add(missing.filter((c) => c.under !== null), tops > 0 ? await idsBySlug() : before);
    record('list_entries.categories_restored', userId, 'market', null);
    return { added: tops + under };
}
