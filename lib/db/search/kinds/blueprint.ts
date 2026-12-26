// The Blueprints Registry, gated as its read is (action blueprint:list_registry; blueprint:view, the Blueprints switch under
// Logistics, never a Client), its select and mapping, the org's blueprints whose item name holds every word in SQL, in its
// order. Matches the item name, as the Registry's own search does; never the notes. Opens the Registry on that blueprint
// (`?view=blueprints-registry&blueprint=<id>`).

import { BLUEPRINT_SEARCH_COLUMNS, searchRegistryBlueprints } from '../../blueprints.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { Blueprint } from '../../../../types.js';

/** A blueprint as the search draws it and the recents re-check names it. */
const blueprintRecordOf = (b: Blueprint): SearchRecord => ({
    kind: 'blueprint',
    id: String(b.id),
    title: b.itemName,
    sub: [b.category ?? null, b.offersCrafting ? 'Offered for crafting' : null].filter((s): s is string => !!s && s.trim() !== '').join(' · '),
    link: `?view=blueprints-registry&blueprint=${b.id}`,
    ...(b.offersCrafting ? { status: 'offered' } : {}),
});

export const blueprintAdapter: SearchAdapter = {
    kind: 'blueprint',
    mirrors: { action: 'blueprint:list_registry' },
    dated: false,
    // `@` is the owner (the Registry names the owner of every blueprint to every member who reads it), in SQL before the cut.
    involves: true,
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return BLUEPRINT_SEARCH_COLUMNS; },
    async read({ organizationId, words, since, before, involves, cap }) {
        if (since !== null || before !== null) throw new Error('blueprint: no date narrows a blueprint');
        const found = await searchRegistryBlueprints(organizationId, { words, ownerId: involves }, cap + 1);
        const rows: SearchHit[] = [];
        for (const b of found.slice(0, cap)) {
            const hit = hitOf(words, { exact: [], names: [b.itemName], body: [] }, { ...blueprintRecordOf(b), at: b.updatedAt ?? null, mine: false });
            if (hit) rows.push(hit);
        }
        return { rows, more: found.length > cap, state: 'server' };
    },
    // The Registry's read by id.
    recheck: {
        statements: 1,
        async read({ organizationId, ids }) {
            return (await searchRegistryBlueprints(organizationId, { ids: ids.map(Number) }, ids.length)).map(blueprintRecordOf);
        },
    },
};
