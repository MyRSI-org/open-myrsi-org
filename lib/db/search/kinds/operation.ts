// The operations this org hosts that the viewer reads in full, read in two phases with the gate in both
// (lib/db/opSearch.ts). Matches the name, the place and a description that carries no link; a stub, a hidden row, the
// commander's notes and the situation never match. Opens the operation.

import { OPERATION_SEARCH_COLUMNS, readOperationRowsById, searchOperationRows } from '../../opSearch.js';
import { isRecentlyMine } from '../../../search/ladder.js';
import { hitOf, snippetOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { HydratedOperation } from '../../../../types.js';
import { isClassifiedOperation } from '../../../operations/classified.js';

/** An operation as a row names it (the search hit and the recents' row alike), from the board's projection. */
const operationRecordOf = (op: HydratedOperation): SearchRecord => ({
    kind: 'operation',
    id: op.id,
    title: op.name,
    sub: [op.type, op.status, op.locationText].filter((s): s is string => typeof s === 'string' && s !== '').join(' · '),
    link: `?view=operation-detail&operation=${op.id}`,
    status: op.status,
});

/**
 * An operation's marking as a wiki hit carries its own: the row keeps the name, place and brief of one with a clearance
 * or a caveat out of a report's picture. Empty for an open operation.
 */
const marksOf = (op: HydratedOperation): string[] => [
    ...((op.clearanceLevel ?? 0) > 0 ? [`L${op.clearanceLevel}`] : []),
    ...(op.limitingMarkers ?? []).map((m) => m.code || m.name).filter((s): s is string => typeof s === 'string' && s !== ''),
];

/** A description that carries a link token is never matched or shown in a search: the stored token holds an id. */
const plainText = (s: string | null | undefined): string => (typeof s === 'string' && !s.includes('[[') ? s : '');

export const operationAdapter: SearchAdapter = {
    kind: 'operation',
    mirrors: { subset: 'operations' },
    dated: true,
    // `@` is the commander (the owner, shown on every row read in full; a stub is never a result), in each leg's SQL
    // before its cut. The window is not read in SQL: the row's date is the scheduled start (else the creation), so run.ts
    // narrows on the date the row shows (`at`).
    involves: true,
    // Phase one at once: the viewer's seats and grants beside their own leg and the open arm (four), counted at the org's 2.
    statements: 4,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return OPERATION_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap, nowMs }) {
        const { ops, cut } = await searchOperationRows(organizationId, viewer, words, cap + 1, { since, before }, involves);
        const rows: SearchHit[] = [];
        for (const op of ops) {
            const description = plainText(op.description);
            const own = op.ownerId === viewer.id || (op.participants ?? []).some((p) => p.userId === viewer.id);
            const marks = marksOf(op);
            const hit = hitOf(words, { exact: [], names: [op.name ?? ''], body: [op.locationText ?? '', description] }, {
                ...operationRecordOf(op),
                at: op.scheduledStart ?? op.createdAt ?? null,
                mine: isRecentlyMine(own, op.updatedAt, nowMs),
                snippet: snippetOf(description),
                ...(marks.length > 0 ? { marks } : {}),
            });
            if (hit) rows.push(hit);
        }
        return { rows, more: ops.length > cap, state: cut ? 'recent' : 'server' };
    },
    // The same two phases by id, the gate in both.
    recheck: {
        statements: 4,
        async read({ organizationId, viewer, ids }) {
            // With its marking: the recents hold a classified one's name for a report picture's net.
            return (await readOperationRowsById(organizationId, viewer, ids)).map((op) => ({ ...operationRecordOf(op), classified: isClassifiedOperation(op) }));
        },
    },
};
