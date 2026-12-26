// v16 Events, the week after: on a TAKEN patch day's page, two counts every reader of the page may see, built from the era's
// own ledger and today's levels, no new data.
//   - zeroed: the lines the era emptied, exactly its `era_wipe` rows (019: one per non-zero line) in the stores switched on;
//   - backAtLevel: the levels met now in those stores, the levelled lines at live places less 019 logistics_short's exact total
//     (after a wipe every holding is 0, so a level met now was rebuilt since; the era must still be the org's newest).
// Counts only: no line, place, item or name, so a member without the store's permission learns a number, never the list. The
// rebuild list itself stays behind its own gates (logistics_short: kit qm:view, commodities warehouse:view, each with its module).
// A figure that could not be taken is null, never 0. Never throws: the page stands whatever this read does.
import { supabase, moduleSwitchOf } from './common.js';
import { log as baseLog } from '../log.js';
import type { EventWeekAfter } from '../events.js';

const log = baseLog.child({ module: 'db.eventsWeekAfter' });

/** The two stores an era empties: each with its switch, its ledger and its levels (019). */
const STORES = [
    { kind: 'kit', module: 'quartermaster', ledger: 'quartermaster_inventory_movements' },
    { kind: 'commodity', module: 'warehouse', ledger: 'warehouse_movements' },
] as const;
type Store = (typeof STORES)[number];

const UNREAD: EventWeekAfter = { zeroed: null, backAtLevel: null };
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

interface CountReply { count?: number | null; error: unknown }

/** An exact head count, or a throw (a failed count is never a 0). */
async function counted(q: PromiseLike<CountReply>): Promise<number> {
    const { count, error } = await q;
    if (error || typeof count !== 'number') throw new Error('eventsWeekAfter: a count could not be taken');
    return count;
}

/** The org's newest era not undone, or null when it has none. Throws on a failed read. */
async function newestLiveEra(organizationId: string): Promise<number | null> {
    const { data, error } = await supabase.from('org_eras').select('id')
        .eq('organization_id', organizationId).is('reversed_at', null)
        .order('number', { ascending: false }).limit(1);
    if (error) throw new Error('eventsWeekAfter: the eras could not be read');
    const id = ((data ?? []) as Array<{ id: unknown }>)[0]?.id;
    return isId(id) ? id : null;
}

/** The lines this era emptied in these stores: its era_wipe rows, exact. */
async function zeroedBy(organizationId: string, eraId: number, stores: readonly Store[]): Promise<number | null> {
    try {
        const each = await Promise.all(stores.map((s) => counted(supabase.from(s.ledger).select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('era_id', eraId).eq('reason', 'era_wipe'))));
        return each.reduce((a, b) => a + b, 0);
    } catch (err) {
        log.warn('the week after: the zeroed lines could not be counted', { organizationId, eraId, err });
        return null;
    }
}

/** How many of one store's levels sit at a live place (and, for a commodity, on a live catalogue line): 019 logistics_short's set. */
function levelledAtLivePlaces(organizationId: string, store: Store): PromiseLike<CountReply> {
    if (store.kind === 'kit') {
        return supabase.from('quartermaster_levels').select('id, place:quartermaster_locations!inner(id)', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('place.archived_at', null);
    }
    return supabase.from('warehouse_stock').select('id, place:quartermaster_locations!inner(id), line:warehouse_catalog!inner(id)', { count: 'exact', head: true })
        .eq('organization_id', organizationId).not('min_level', 'is', null).is('place.archived_at', null).is('line.archived_at', null);
}

/** One store's levels below level now: 019 logistics_short's exact `total` (a page of one row carries it). */
async function shortNow(organizationId: string, store: Store): Promise<number> {
    const { data, error } = await supabase.rpc('logistics_short', { p_org: organizationId, p_kind: store.kind, p_limit: 1 });
    if (error) throw new Error('eventsWeekAfter: the short list could not be read');
    const rows = (data ?? []) as Array<{ total?: unknown }>;
    if (rows.length === 0) return 0;
    const total = Number(rows[0].total);
    if (!Number.isSafeInteger(total) || total < 0) throw new Error('eventsWeekAfter: the short list came back in an unexpected shape');
    return total;
}

/** The levels met now in these stores. Two reads per store, a moment apart: a level set or moved between them that leaves more
 *  short than levelled cannot be told apart from a wrong count, so it is null too. */
async function backAtLevelNow(organizationId: string, stores: readonly Store[]): Promise<number | null> {
    try {
        const each = await Promise.all(stores.map(async (s) => {
            const [levelled, short] = await Promise.all([counted(levelledAtLivePlaces(organizationId, s)), shortNow(organizationId, s)]);
            if (short > levelled) throw new Error('eventsWeekAfter: more short than levelled');
            return levelled - short;
        }));
        return each.reduce((a, b) => a + b, 0);
    } catch (err) {
        log.warn('the week after: the levels met could not be counted', { organizationId, err });
        return null;
    }
}

/**
 * The week after this event, for its page. Undefined (no section) when the row is not a taken patch day with an era, when a
 * newer era has begun since (that era's patch has the week after), or when neither store is on, each decided on what was read;
 * both figures null when the row, or a switch or the eras it still needed, could not be read. Org-scoped (fail closed); the caller has already found the row through the
 * read rule.
 */
export async function readWeekAfter(organizationId: string, eventId: string): Promise<EventWeekAfter | undefined> {
    if (!organizationId) throw new Error('readWeekAfter: organizationId is required');
    try {
        const { data, error } = await supabase.from('org_events').select('era_id')
            .eq('organization_id', organizationId).eq('id', eventId).eq('kind', 'patch_day').eq('offer_state', 'taken').maybeSingle();
        if (error) throw new Error('eventsWeekAfter: the event could not be read');
        const eraId = (data as { era_id?: unknown } | null)?.era_id;
        if (!isId(eraId)) return undefined;
        // `undefined`: the eras could not be read. What IS known decides first: a newer era read, or both stores read off, is
        // no section whatever else failed; only then does an unread switch or era make both figures null.
        const [switches, newest] = await Promise.all([
            Promise.all(STORES.map((s) => moduleSwitchOf(organizationId, s.module))),
            newestLiveEra(organizationId).catch((err: unknown) => { log.warn('the week after: the eras could not be read', { organizationId, err }); return undefined; }),
        ]);
        if (newest !== undefined && newest !== eraId) return undefined;
        if (switches.every((on) => on === false)) return undefined;
        if (newest === undefined || switches.some((on) => on === null)) return { ...UNREAD };
        const stores = STORES.filter((_, i) => switches[i] === true);
        const [zeroed, backAtLevel] = await Promise.all([zeroedBy(organizationId, eraId, stores), backAtLevelNow(organizationId, stores)]);
        return { zeroed, backAtLevel };
    } catch (err) {
        log.warn('the week after could not be read', { organizationId, eventId, err });
        return { ...UNREAD };
    }
}
