// How many of an org's warehouse catalogue lines name exactly one platform commodity: a
// REPORT, never a write (Foundation 05 + 07a).
//
// An optional one-click link to a platform row is offered, never applied automatically" — "a migration
// that renamed 'Salvaged RMC' to the catalogue's spelling would be the single most resented change in
// v16". There is no `apply()`; nothing here can write, in either mode.
//
// THE RULE is the places back-fill's (lib/catalogueMatch.ts): the line's name, folded NFC → trim →
// lower case, against every platform commodity's folded name (commodities have no nickname; the
// tenant search offers every row — lib/db/warehouse.ts searchWarehouseCatalog — so every row is a
// candidate here too). Only live lines not already linked are read: an archived line is history,
// and a linked line has its answer. The commodity catalogue is read only when there is a line to
// try, and an empty one FAILS the step — "every line matches nothing" would be false on an
// unsynced catalogue.
//
// Counts and line ids only, never a name. No notice (the operator reads it), and it owes nobody
// anything (`owedSources: []`).

import { buildNameIndex, matchOne } from '../../../catalogueMatch.js';
import type { CatalogueNameRow } from '../../../catalogueMatch.js';
import { readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UNMATCHED_IDS_CAP, UpliftStepError } from '../types.js';
import { explainMissingMigration, probeCatalogueKeyColumns } from './places.js';

/** A registered tag (the step writes no notice; `warehouse_catalog` is the Warehouse's). */
export const COMMODITIES_MODULE = 'warehouse';
export const COMMODITY_MATCHES_RULE = 'D-466';

/** Above these the step fails (../reads.ts); below them the rows are paged past the server's limit. */
export const CATALOGUE_LINE_READ_CAP = 5000;
export const COMMODITY_CATALOGUE_CAP = 5000;

type LineRow = { id: number; name: string | null };

export interface CommodityMatches {
    /** Line ids (ascending) exactly one commodity answers to. */
    one: number[];
    /** Line ids (ascending) no commodity answers to. */
    none: number[];
    /** Line ids (ascending) two or more commodities answer to. */
    many: number[];
}

/**
 * How this org's live, unlinked catalogue lines match the commodity catalogue. Org-scoped: throws
 * without an org. Reads only; the commodity catalogue only when there is a line to try.
 */
export async function deriveCommodityMatches(db: UpliftDb, organizationId: string): Promise<CommodityMatches> {
    if (!organizationId) throw new Error('deriveCommodityMatches: organizationId is required');
    let lines: LineRow[];
    await probeCatalogueKeyColumns("the org's catalogue lines", () => db.from('warehouse_catalog')
        .select('id, platform_commodity_id')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .limit(1));
    try {
        lines = await readExactly<LineRow>("the org's unlinked catalogue lines", CATALOGUE_LINE_READ_CAP,
            () => db.from('warehouse_catalog').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).is('platform_commodity_id', null).is('archived_at', null),
            (from, to) => db.from('warehouse_catalog').select('id, name')
                .eq('organization_id', organizationId).is('platform_commodity_id', null).is('archived_at', null)
                .order('id', { ascending: true }).range(from, to));
    } catch (e) {
        throw explainMissingMigration(e);
    }

    const out: CommodityMatches = { one: [], none: [], many: [] };
    if (lines.length === 0) return out;

    const commodities = await readExactly<CatalogueNameRow>('the commodity catalogue', COMMODITY_CATALOGUE_CAP,
        () => db.from('warehouse_platform_commodities').select('id', { count: 'exact', head: true }),
        (from, to) => db.from('warehouse_platform_commodities').select('id, name')
            .order('id', { ascending: true }).range(from, to));
    if (commodities.length === 0) {
        throw new UpliftStepError('the commodity catalogue is empty — fetch it in the Admin console, under Data & maintenance; nothing was matched');
    }

    const index = buildNameIndex(commodities);
    for (const line of [...lines].sort((a, b) => a.id - b.id)) {
        const m = matchOne(index, line.name);
        if (m.kind === 'one') out.one.push(line.id);
        else if (m.kind === 'many') out.many.push(line.id);
        else out.none.push(line.id);
    }
    return out;
}

const linesMatch = (n: number): string => (n === 1 ? '1 catalogue line matches' : `${n} catalogue lines match`);

/** The operator's report for this org: counts and line ids, never a name. Nothing is carried. */
export function commodityMatchesOutcome(m: CommodityMatches): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    const line = (n: number, what: string) => {
        if (n > 0) defaulted.push({ what, rule: COMMODITY_MATCHES_RULE });
    };
    line(m.one.length, `${linesMatch(m.one.length)} exactly one commodity, left unlinked`);
    line(m.none.length, `${linesMatch(m.none.length)} no commodity, kept as typed`);
    line(m.many.length, `${linesMatch(m.many.length)} more than one, kept as typed`);
    const left = [...m.none, ...m.many].sort((a, b) => a - b);
    return {
        notices: [],
        carried: 0,
        defaulted,
        unmatched: { count: left.length, ids: left.slice(0, UNMATCHED_IDS_CAP).map(String) },
    };
}

async function planCommodityMatches(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('warehouse.commodity_matches plan: organizationId is required');
    return commodityMatchesOutcome(await deriveCommodityMatches(ctx.db, ctx.org.id));
}

export const commodityMatchesStep: UpliftStep = Object.freeze({
    id: 'warehouse.commodity_matches',
    // The v16.0 census, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: COMMODITIES_MODULE,
    rule: COMMODITY_MATCHES_RULE,
    owedSources: Object.freeze([]),
    plan: planCommodityMatches,
});
