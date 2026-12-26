// The org's ships, gated as the register (fleet_register; fleet:view, the Fleet switch, never a Client), each hull through
// the register's own projection (projectHull; a member who left or a Client's hull is no row; a private hull is neither
// matched nor counted, the owner's own included). A count is a result: an ORG hull is a row by its name; members' hulls are
// one row a model, "Reclaimer, 3 member-owned", their owners named only to fleet:manage, counting only the hulls lent to
// the org on the loanable rung. Matches an org hull's name and the model's name; never a member's hull name or anyone's
// loadout notes. An org hull opens its record; a model opens Hulls filtered to it.

import { fleetManages, HULL_SEARCH_COLUMNS, projectHull, readSearchedHulls, requireClientRoleId, searchHullRows, type HullRow } from '../../fleetFilters.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { FleetHull, User } from '../../../../types.js';

/** A model group's id: the catalogue model's, apart from any hull id. */
export const hullModelId = (shipId: number): string => `model-${shipId}`;

/** Hulls on the bell's address shape (letters, digits, hyphens): the model's longest word, as the Hulls list filters by it. */
const modelFilterWord = (model: string): string =>
    model.split(/[^A-Za-z0-9-]+/).filter((w) => w.length >= 2).sort((a, b) => b.length - a.length)[0] ?? '';

interface HullEntry { kind: 'org'; hull: FleetHull; at: string | null }
interface ModelEntry { kind: 'model'; shipId: number; model: string; maker: string; count: number; owners: string[]; at: string | null }

/** The rows this viewer reads, as the register projects them: org hulls one each, members' hulls grouped by model. */
function entriesOf(rows: readonly HullRow[], viewer: User, clientRoleId: number): Array<HullEntry | ModelEntry> {
    const manage = fleetManages(viewer);
    const out: Array<HullEntry | ModelEntry> = [];
    const models = new Map<number, ModelEntry>();
    for (const row of rows) {
        const hull = projectHull(row, viewer, { manage, clientRoleId });
        if (!hull || !hull.ship) continue;
        if (hull.orgOwned) { out.push({ kind: 'org', hull, at: hull.createdAt }); continue; }
        // A member's hull is counted only lent to the org, on the loanable rung: a private, visible or pledged hull
        // neither matches nor counts. The read leaves private ones out; the rung is held here.
        if (hull.claimLevel !== 'loanable') continue;
        let m = models.get(hull.ship.id);
        if (!m) {
            m = { kind: 'model', shipId: hull.ship.id, model: hull.ship.name, maker: hull.ship.manufacturer, count: 0, owners: [], at: null };
            models.set(hull.ship.id, m);
            out.push(m);
        }
        m.count++;
        if (manage && hull.owner?.name && !m.owners.includes(hull.owner.name)) m.owners.push(hull.owner.name);
        if (hull.createdAt && (m.at === null || hull.createdAt > m.at)) m.at = hull.createdAt;
    }
    return out;
}

const conditionWords: Readonly<Record<string, string>> = Object.freeze({ flyable: 'Ready', needs_work: 'Needs work', in_repair: 'In repair', destroyed: 'Destroyed' });

/** A row as the search draws it and the recents re-check names it. */
function recordOf(e: HullEntry | ModelEntry): SearchRecord {
    if (e.kind === 'org') {
        const model = e.hull.ship?.name ?? '';
        const named = e.hull.name && e.hull.name.trim() !== '' ? e.hull.name : null;
        return {
            kind: 'hull', id: String(e.hull.id),
            title: named ? `${model} “${named}”` : model,
            sub: ['Org hull', conditionWords[String(e.hull.condition)] ?? null, e.hull.lentOut ? 'Lent out' : null].filter((s): s is string => !!s).join(' · '),
            link: `?view=fleet&hull=${e.hull.id}`,
            status: 'org',
        };
    }
    const word = modelFilterWord(e.model);
    return {
        kind: 'hull', id: hullModelId(e.shipId),
        title: `${e.model}, ${e.count} member-owned`,
        sub: e.owners.length > 0 ? e.owners.join(', ') : e.maker,
        link: word ? `?view=fleet&page=hulls&q=${word}` : '?view=fleet&page=hulls',
        status: 'members',
    };
}

export const hullAdapter: SearchAdapter = {
    kind: 'hull',
    mirrors: { subset: 'fleet_register' },
    dated: false,
    involves: false,
    // The Client role beside the models, then the hulls.
    statements: 2,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return HULL_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves }) {
        if (since !== null || before !== null || involves !== null) throw new Error('hull: `since:`, `before:` and `@` arrive with T3');
        const [rows, clientRoleId] = await Promise.all([searchHullRows(organizationId, words), requireClientRoleId(organizationId)]);
        const out: SearchHit[] = [];
        for (const e of entriesOf(rows, viewer, clientRoleId)) {
            const r = recordOf(e);
            const names = e.kind === 'org' ? [e.hull.name ?? '', e.hull.ship?.name ?? ''] : [e.model];
            const hit = hitOf(words, { exact: [], names, body: [] }, { ...r, at: e.at, mine: false });
            if (hit) out.push(hit);
        }
        // Every match was read and grouped (at most the read's cap): the group's cut and `truncated` are run.ts's.
        return { rows: out, more: false, state: 'server' };
    },
    // An org hull by id, a model by its member-owned hulls: the same filter and projection, no words.
    recheck: {
        statements: 2,
        async read({ organizationId, viewer, ids }) {
            const hullIds = ids.filter((id) => /^[1-9][0-9]{0,9}$/.test(id)).map(Number);
            const modelIds = ids.map((id) => /^model-([1-9][0-9]{0,9})$/.exec(id)?.[1]).filter((v): v is string => v !== undefined).map(Number);
            const [rows, clientRoleId] = await Promise.all([readSearchedHulls(organizationId, hullIds, modelIds), requireClientRoleId(organizationId)]);
            return entriesOf(rows, viewer, clientRoleId).map(recordOf).filter((r) => ids.includes(r.id));
        },
    },
};
