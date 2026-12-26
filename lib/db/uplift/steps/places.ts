// Pin an org's places to the platform location catalogue where the name is unambiguous
// (everything else goes in the upgrade report").
//
// This step fills it once, on release day, for the places whose name says which catalogue row they
// are: "Area18" pins itself, "Main Hangar" stays exactly as typed and works exactly as before.
// Nothing else about a place changes — not its name, type, parent or `updated_at`.
//
// THE RULE (lib/catalogueMatch.ts): the place's name, folded NFC → trim → lower case, against the
// folded `name` and `nickname` of every catalogue row a tenant can pick (`is_internal = false AND
// is_hidden = false` — the tenant search's own filter, lib/db/locations.ts searchPlatformLocations;
// decommissioned rows stay eligible, as they are there: an old "Port Olisar" place really is that
// place). Exactly one distinct row pins; none or several leave the place as typed and reported. A
// `type = 'ship'` place is never attempted: kit aboard a hull is in Fleet, not at a place in the
// catalogue.
//
//   plan()   (both modes) reads the org's live, unpinned places, and the catalogue only when one of
//            them can be tried. `carried` = the places that would pin.
//   apply()  (--apply only) derives again from a fresh read, then writes ONLY
//            `platform_location_id`, guarded on this org, these ids, still unpinned and not
//            archived — so a pin made meanwhile is never overwritten and a re-run pins nothing
//            new. `carried` = the places pinned NOW.
//
// The operator's report carries the counts and the ids of the places left as typed — never a
// place's name. It owes nobody anything (`owedSources: []`): an unpinned place is not broken.
//
// An empty visible catalogue FAILS the step rather than report "0 pinned": the catalogue is synced
// from UEX by the operator, and an unsynced one would otherwise read as "nothing matched".
//
// RE-RUN TRAP: `--apply` after the deploy (the README's fix for orgs created in the gap) also pins
// a place created on the new build whose name exactly equals one catalogue row, and re-pins one a
// manager unpinned. Low harm, and recorded in the README: the name the member typed is kept; the
// pin adds the catalogue key beside it.

import { buildNameIndex, matchOne } from '../../../catalogueMatch.js';
import type { CatalogueNameRow } from '../../../catalogueMatch.js';
import { chunksOf, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';

/** A registered tag (the step writes no notice; `quartermaster_locations` is the places table). */
export const PLACES_MODULE = 'quartermaster';
export const PLACE_PINS_RULE = 'D-452';
/** The migration that adds the columns this step reads and writes. */
export const PLACES_MIGRATION = 'v16-upgrade.sql';

/** Above these the step fails (../reads.ts); below them the rows are paged past the server's limit. */
export const PLACE_READ_CAP = 5000;
export const LOCATION_CATALOGUE_CAP = 20000;

const SHIP_TYPE = 'ship';

type PlaceRow = { id: number; name: string | null; type: string | null };

export interface PlacePins {
    /** Catalogue id → the place ids (ascending) that pin to it, by catalogue id ascending. */
    pins: Array<[number, number[]]>;
    /** Place ids (ascending) no catalogue row answers to. */
    none: number[];
    /** Place ids (ascending) two or more catalogue rows answer to. */
    many: number[];
    /** Place ids (ascending) of `type = 'ship'`, never attempted. */
    ship: number[];
}

const DB_CODE_MISSING_COLUMN = new Set(['42703', 'PGRST204']);

/** Anything else is returned as it was. */
export function explainMissingMigration(e: unknown): unknown {
    if (!(e instanceof UpliftStepError)) return e;
    const cause = e.cause;
    const code = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined;
    if (typeof code !== 'string' || !DB_CODE_MISSING_COLUMN.has(code)) return e;
    return new UpliftStepError(`the catalogue key columns are missing — run ${PLACES_MIGRATION} first`, { cause });
}

/**
 * Does the table carry 007's columns? Asked with a one-row GET BEFORE any count: a HEAD count that
 * fails comes back with no body, so postgrest-js reports `{ message: '' }` with no code and the
 * missing column cannot be told apart from any other failure. A GET's error carries Postgres's
 */
export async function probeCatalogueKeyColumns(what: string, probe: () => PromiseLike<{ error: unknown }>): Promise<void> {
    const { error } = await probe();
    if (error) throw explainMissingMigration(new UpliftStepError(`could not read ${what}`, { cause: error }));
}

/**
 * What the back-fill would do in this org, from a fresh read. Org-scoped: throws without an org.
 * Reads the org's live, unpinned places; the location catalogue only when one of them can be tried.
 */
export async function derivePlacePins(db: UpliftDb, organizationId: string): Promise<PlacePins> {
    if (!organizationId) throw new Error('derivePlacePins: organizationId is required');
    let places: PlaceRow[];
    await probeCatalogueKeyColumns("the org's places", () => db.from('quartermaster_locations')
        .select('id, platform_location_id, archived_at')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(1));
    try {
        places = await readExactly<PlaceRow>("the org's unpinned places", PLACE_READ_CAP,
            () => db.from('quartermaster_locations').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).is('platform_location_id', null).is('archived_at', null),
            (from, to) => db.from('quartermaster_locations').select('id, name, type')
                .eq('organization_id', organizationId).is('platform_location_id', null).is('archived_at', null)
                .order('id', { ascending: true }).range(from, to));
    } catch (e) {
        throw explainMissingMigration(e);
    }

    const out: PlacePins = { pins: [], none: [], many: [], ship: [] };
    const ordered = [...places].sort((a, b) => a.id - b.id);
    const tryable = ordered.filter((p) => p.type !== SHIP_TYPE);
    out.ship = ordered.filter((p) => p.type === SHIP_TYPE).map((p) => p.id);
    if (tryable.length === 0) return out;

    const catalogue = await readExactly<CatalogueNameRow>('the location catalogue', LOCATION_CATALOGUE_CAP,
        () => db.from('platform_locations').select('id', { count: 'exact', head: true })
            .eq('is_internal', false).eq('is_hidden', false),
        (from, to) => db.from('platform_locations').select('id, name, nickname')
            .eq('is_internal', false).eq('is_hidden', false)
            .order('id', { ascending: true }).range(from, to));
    if (catalogue.length === 0) {
        throw new UpliftStepError('the location catalogue has no rows a tenant can pick — fetch it in the Admin console, under Data & maintenance; nothing was pinned');
    }

    const index = buildNameIndex(catalogue);
    const pins = new Map<number, number[]>();
    for (const place of tryable) {
        const m = matchOne(index, place.name);
        if (m.kind === 'one') {
            const ids = pins.get(m.id);
            if (ids) ids.push(place.id);
            else pins.set(m.id, [place.id]);
        } else if (m.kind === 'many') {
            out.many.push(place.id);
        } else {
            out.none.push(place.id);
        }
    }
    out.pins = [...pins.entries()].sort((a, b) => a[0] - b[0]);
    return out;
}

/** How many places `pins` would pin. */
export const pinCount = (d: Pick<PlacePins, 'pins'>): number => d.pins.reduce((n, [, ids]) => n + ids.length, 0);

/**
 * Pin these places and return how many were pinned NOW. Writes `platform_location_id` and nothing
 * else, only on this org's rows that are still unpinned and not archived. Throws on a failed write —
 * the step fails and a re-run pins the rest.
 */
export async function writePlacePins(write: UpliftDb, organizationId: string, pins: PlacePins['pins']): Promise<number> {
    if (!organizationId) throw new Error('writePlacePins: organizationId is required');
    let pinned = 0;
    for (const [platformLocationId, placeIds] of pins) {
        for (const ids of chunksOf(placeIds)) {
            const { data, error } = await write.from('quartermaster_locations')
                .update({ platform_location_id: platformLocationId })
                .eq('organization_id', organizationId)
                .in('id', ids)
                .is('platform_location_id', null)
                .is('archived_at', null)
                .select('id');
            if (error) throw new UpliftStepError("could not pin the org's places to the location catalogue", { cause: error });
            pinned += Array.isArray(data) ? data.length : 0;
        }
    }
    return pinned;
}

const places = (n: number): string => (n === 1 ? '1 place' : `${n} places`);
const placesMatch = (n: number): string => (n === 1 ? '1 place matches' : `${n} places match`);

/** The operator's report for this org: counts and place ids, never a name. */
export function placePinsOutcome(pinned: number, d: Omit<PlacePins, 'pins'>): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    const line = (n: number, what: string) => {
        if (n > 0) defaulted.push({ what, rule: PLACE_PINS_RULE });
    };
    line(pinned, `${places(pinned)} pinned to a catalogue location by an exact name match`);
    line(d.none.length, `${placesMatch(d.none.length)} no catalogue location, kept as typed`);
    line(d.many.length, `${placesMatch(d.many.length)} more than one, kept as typed`);
    line(d.ship.length, `${places(d.ship.length)} aboard a ship, left for Fleet`);
    const left = [...d.none, ...d.many, ...d.ship].sort((a, b) => a - b);
    return {
        notices: [],
        carried: pinned,
        defaulted,
        unmatched: { count: left.length, ids: left.slice(0, UNMATCHED_IDS_CAP).map(String) },
    };
}

async function planPlacePins(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('quartermaster.place_pins plan: organizationId is required');
    const d = await derivePlacePins(ctx.db, ctx.org.id);
    return placePinsOutcome(pinCount(d), d);
}

async function applyPlacePins(ctx: UpliftWriteCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('quartermaster.place_pins apply: organizationId is required');
    const d = await derivePlacePins(ctx.db, ctx.org.id);
    return placePinsOutcome(await writePlacePins(ctx.write, ctx.org.id, d.pins), d);
}

export const placePinsStep: UpliftStep = Object.freeze({
    id: 'quartermaster.place_pins',
    // The v16.0 back-fill, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: PLACES_MODULE,
    rule: PLACE_PINS_RULE,
    owedSources: Object.freeze([]),
    plan: planPlacePins,
    apply: applyPlacePins,
});
