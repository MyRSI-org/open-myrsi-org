// The week's `era`: an era begun inside the week and not reversed, gated as the eras list is (subset `logistics_era`: any
// member, the Logistics switch, never a Client), through the list's own columns windowed in SQL (lib/db/eras.ts readWeekEras).
// One point row: "Era 4 began: <name>", linked to Logistics › New era. Never the era's live figures. A taken patch day is
// already an `event` row; both stand.

import { readWeekEras, type WeekEraRow } from '../../eras.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

export const ERA_WEEK_WORDS = Object.freeze({ began: (n: number, name: string) => `Era ${n} began: ${name}` });
/** Logistics › New era (lib/navManifest.ts), where an era is started and undone. */
export const ERA_WEEK_LINK = '?view=logistics-era';

/** A week row of one era, field by field. Mine and The org alike: an era begins for everyone. */
export function eraWeekRow(e: WeekEraRow, scope: WeekScope): WeekRow {
    return {
        kind: 'era', id: String(e.id), title: ERA_WEEK_WORDS.began(e.number, typeof e.name === 'string' ? e.name : ''), sub: '',
        at: e.startedAt, endsAt: null, link: ERA_WEEK_LINK, mine: scope === 'mine',
    };
}

const NOT_UNIT: readonly WeekScope[] = ['mine', 'org'];

export const eraWeekAdapter: WeekAdapter = {
    kind: 'era',
    parts: [{ key: 'eras', mirrors: { subset: 'logistics_era' }, scopes: NOT_UNIT }],
    scopes: NOT_UNIT,
    statements: 1,
    async read({ organizationId, scope, window, cap }) {
        const { rows, more } = await readWeekEras(organizationId, { from: window.from, to: window.to, cap });
        return { rows: rows.map((e) => eraWeekRow(e, scope)), more, partial: false };
    },
};
