import type { StructurePositionRow, StructureRankRow, StructureSubset, StructureUnitRow } from '../../../../../types';
import type { StructureSend } from '../../../../../contexts/landing';
import { NotSent, realOf, SaveQueue, type QueueState, type RealId, type Save } from './saveQueue';
import { childrenOf, ladderOrder, nextSortOrder, sameOrder } from './structureModel';
import { unitCreatePayload, type UnitFormValues } from './unitFormModel';

/**
 * The saves of Units, Ranks and Positions: one queue for the tab, so an act on one page and the next on another go out in
 * the order they were made (saveQueue.ts). Each maker here says how an act is drawn on the chart and what it sends.
 */
export const structureSaves = new SaveQueue<StructureSubset>(keepBlocks);

/**
 * A read over the one held: a block that failed now but had been read keeps its last rows, so nothing is worked out on an
 * empty list and no form loses the rows it stands on. `whole`: nothing was kept.
 */
export function keepBlocks(held: StructureSubset | null, read: StructureSubset): { chart: StructureSubset; whole: boolean } {
    const chart = { ...read };
    let whole = true;
    for (const k of ['units', 'ranks', 'positions', 'unassigned'] as const) {
        if (read[k].state === 'ok' || held?.[k].state !== 'ok') continue;
        Object.assign(chart, { [k]: held[k] });
        whole = false;
    }
    return { chart: whole ? read : chart, whole };
}

/** An order or a place is worked out on the rows that are there: with none read, it is refused in words, never taken as done. */
const mustRead = (block: { state: string }): void => {
    if (block.state !== 'ok') throw new NotSent("List not loaded. Try again shortly.");
};
/** The rows both hold are in another order than the one the move was made from: somebody else moved them, and theirs stands. */
const mustFollow = (from: readonly number[], now: readonly number[], words: string): void => {
    if (!sameOrder(from.filter((id) => now.includes(id)), now.filter((id) => from.includes(id)))) throw Object.assign(new Error(words), { code: 'STALE_LIST', status: 409 });
};
/** Only ids the server knows are sent. */
const known = (ids: number[]): number[] => ids.filter((id) => id > 0);

type SaveOf = Save<StructureSubset>;

const RANKS_STALE = 'The order was changed by someone else and has been reloaded. Try again.';
const UNITS_STALE = 'The order was changed by someone else and has been reloaded. Try again.';

/** What a refused form had typed, so the page it is on opens it again (`Save.draft`). */
export type RefusedForm =
    | { form: 'rank'; values: NewRank }
    | { form: 'unit'; values: UnitFormValues; parentId: number | null }
    | { form: 'unit-edit'; id: number }
    | { form: 'rank-edit'; id: number }
    | { form: 'position'; values: Record<string, unknown> }
    | { form: 'position-edit'; id: number };

// A block that could not be read has nothing to draw on.
const onRanks = (c: StructureSubset, f: (rows: StructureRankRow[]) => StructureRankRow[]): StructureSubset =>
    (c.ranks.state === 'ok' ? { ...c, ranks: { state: 'ok', data: f(c.ranks.data) } } : c);
const onUnits = (c: StructureSubset, f: (rows: StructureUnitRow[]) => StructureUnitRow[]): StructureSubset =>
    (c.units.state === 'ok' ? { ...c, units: { state: 'ok', data: f(c.units.data) } } : c);
const onPositions = (c: StructureSubset, f: (rows: StructurePositionRow[]) => StructurePositionRow[]): StructureSubset =>
    (c.positions.state === 'ok' ? { ...c, positions: { state: 'ok', data: f(c.positions.data) } } : c);
const ranksOf = (c: StructureSubset): StructureRankRow[] => (c.ranks.state === 'ok' ? c.ranks.data : []);
const unitsOf = (c: StructureSubset): StructureUnitRow[] => (c.units.state === 'ok' ? c.units.data : []);

/** The ids among these whose own add has not answered: the act cannot go without them. */
const temps = (...ids: Array<number | null>): number[] => ids.filter((id): id is number => id !== null && id < 0);
const without = <T extends { id: number }>(rows: T[], id: number): T[] => rows.filter((r) => r.id !== id);
const patched = <T extends { id: number }>(rows: T[], id: number, patch: Partial<T>): T[] => rows.map((r) => (r.id === id ? { ...r, ...patch } : r));

/**
 * The order asked for, over the rows that are there now: one that has gone is left out, and one the order did not name (made
 * since, here or by somebody else) stays after the row it followed.
 */
export function mergedOrder(now: readonly number[], asked: readonly number[]): number[] {
    const here = new Set(now);
    const out = [...new Set(asked)].filter((id) => here.has(id));
    now.forEach((id, i) => {
        if (asked.includes(id)) return;
        const at = i === 0 ? -1 : out.indexOf(now[i - 1]);
        out.splice(at + 1, 0, id);
    });
    return out;
}
/** Steps of ten, as the server writes an order. */
const numbered = <T extends { id: number; sortOrder: number }>(rows: T[], order: readonly number[]): T[] => {
    const at = new Map(order.map((id, i) => [id, (i + 1) * 10]));
    return rows.map((r) => (at.has(r.id) ? { ...r, sortOrder: at.get(r.id) as number } : r));
};

// ── Ranks ─────────────────────────────────────────────────────────────────────────────────────────────

export interface NewRank { name: string; abbreviation: string | null; iconUrl: string | null }
export interface RankEdits { name?: string; abbreviation?: string | null; iconUrl?: string | null }

const ladderIds = (c: StructureSubset): number[] => ladderOrder(ranksOf(c)).map((r) => r.id);

/** `from`: the order on screen when the move was made. */
export function orderRanks(from: readonly number[], ids: readonly number[], send: StructureSend): SaveOf {
    const next = (c: StructureSubset, real: RealId) => mergedOrder(ladderIds(c), ids.map(real));
    return {
        what: 'Rank order', set: 'ranks', from, stale: RANKS_STALE,
        draw: (c, real) => onRanks(c, (rows) => (sameOrder(ladderIds(c), next(c, real)) ? rows : numbered(rows, next(c, real)))),
        write: (c, real, was) => {
            mustRead(c.ranks);
            mustFollow(was.map(real), ladderIds(c), RANKS_STALE);
            return sameOrder(ladderIds(c), next(c, real)) ? null : send('admin:reorder_ranks', { ids: known(next(c, real)), baseIds: known(ladderIds(c)) });
        },
    };
}

export function addRank(temp: number, r: NewRank, send: StructureSend): SaveOf {
    return {
        what: `Rank “${r.name}”`, adds: temp, draft: { form: 'rank', values: r } satisfies RefusedForm,
        draw: (c, real) => onRanks(c, (rows) => (rows.some((x) => x.id === real(temp)) ? rows : [...rows, {
            id: real(temp), name: r.name, abbreviation: r.abbreviation, iconUrl: r.iconUrl,
            sortOrder: rows.reduce((n, x) => Math.max(n, x.sortOrder), 0) + 10, holders: 0, advises: 0,
        }])),
        write: () => send('admin:add_rank', { name: r.name, abbreviation: r.abbreviation, iconUrl: r.iconUrl }),
    };
}

export function editRank(rank: StructureRankRow, edits: RankEdits, send: StructureSend): SaveOf {
    return {
        what: `Changes to ${rank.name}`, on: `rank:${rank.id}`, act: 'edit', needs: temps(rank.id), edits: { ...edits }, draft: { form: 'rank-edit', id: rank.id } satisfies RefusedForm,
        draw: (c, real) => onRanks(c, (rows) => patched(rows, real(rank.id), edits)),
        write: (_c, real) => send('admin:update_rank', { id: real(rank.id), ...edits }),
    };
}

export function deleteRank(rank: StructureRankRow, send: StructureSend): SaveOf {
    return {
        what: `Deletion of ${rank.name}`, on: `rank:${rank.id}`, act: 'delete', needs: temps(rank.id),
        draw: (c, real) => onRanks(c, (rows) => without(rows, real(rank.id))),
        write: (_c, real) => send('admin:delete_rank', { rankId: real(rank.id) }),
    };
}

// ── Units ─────────────────────────────────────────────────────────────────────────────────────────────

const siblingIds = (c: StructureSubset, parentId: number | null): number[] => (childrenOf(unitsOf(c)).get(parentId) ?? []).map((u) => u.id);
const realParent = (parentId: number | null, real: RealId): number | null => (parentId === null ? null : real(parentId));

/** `from`: the siblings' order on screen when the move was made. */
export function orderUnits(parentId: number | null, from: readonly number[], ids: readonly number[], send: StructureSend): SaveOf {
    const now = (c: StructureSubset, real: RealId) => siblingIds(c, realParent(parentId, real));
    const next = (c: StructureSubset, real: RealId) => mergedOrder(now(c, real), ids.map(real));
    return {
        what: 'Unit order', set: `units:${parentId ?? 'top'}`, from, stale: UNITS_STALE, needs: temps(parentId),
        draw: (c, real) => onUnits(c, (rows) => (sameOrder(now(c, real), next(c, real)) ? rows : numbered(rows, next(c, real)))),
        write: (c, real, was) => {
            mustRead(c.units);
            mustFollow(was.map(real), now(c, real), UNITS_STALE);
            return sameOrder(now(c, real), next(c, real)) ? null
                : send('admin:reorder_units', { ids: known(next(c, real)), baseIds: known(now(c, real)), parentId: realParent(parentId, real) });
        },
    };
}

export function nestUnit(unit: StructureUnitRow, parentId: number | null, send: StructureSend): SaveOf {
    const place = (c: StructureSubset, real: RealId) => {
        const parent = realParent(parentId, real);
        return { parentUnitId: parent, sortOrder: nextSortOrder(unitsOf(c), parent, real(unit.id)) };
    };
    return {
        what: `Move of ${unit.name}`, on: `unit:${unit.id}`, act: 'place', needs: temps(unit.id, parentId),
        draw: (c, real) => onUnits(c, (rows) => patched(rows, real(unit.id), place(c, real))),
        write: (c, real) => {
            mustRead(c.units);
            return send('admin:update_unit', { id: real(unit.id), ...place(c, real) });
        },
    };
}

export function addUnit(temp: number, values: UnitFormValues, parentId: number | null, send: StructureSend): SaveOf {
    const name = values.name.trim();
    const place = (c: StructureSubset, real: RealId) => nextSortOrder(unitsOf(c), realParent(parentId, real), real(temp));
    return {
        what: `Unit “${name}”`, adds: temp, needs: temps(parentId), draft: { form: 'unit', values, parentId } satisfies RefusedForm,
        draw: (c, real) => onUnits(c, (rows) => (rows.some((u) => u.id === real(temp)) ? rows : [...rows, {
            id: real(temp), name, parentUnitId: realParent(parentId, real), sortOrder: place(c, real), leaderId: values.leaderId,
            description: values.description.trim() || null, isRestricted: values.isRestricted, members: 0, positions: 0,
        }])),
        write: (c, real) => {
            mustRead(c.units);
            return send('admin:add_unit', unitCreatePayload(values, realParent(parentId, real), place(c, real)));
        },
    };
}

export function editUnit(unit: StructureUnitRow, patch: Record<string, unknown>, values: UnitFormValues, send: StructureSend): SaveOf {
    const shown: Partial<StructureUnitRow> = {};
    if (typeof patch.name === 'string') shown.name = patch.name;
    if ('description' in patch) shown.description = patch.description as string | null;
    if ('leaderId' in patch) shown.leaderId = patch.leaderId as number | null;
    if ('isRestricted' in patch) shown.isRestricted = patch.isRestricted === true;
    // Only what was typed: a field another admin changes meanwhile stays theirs when the form opens again.
    const changed = Object.fromEntries(Object.entries(values).filter(([k]) => k in patch)) as Partial<UnitFormValues>;
    return {
        what: `Changes to ${unit.name}`, on: `unit:${unit.id}`, act: 'edit', needs: temps(unit.id), edits: changed, draft: { form: 'unit-edit', id: unit.id } satisfies RefusedForm,
        draw: (c, real) => onUnits(c, (rows) => patched(rows, real(unit.id), shown)),
        write: (_c, real) => send('admin:update_unit', { id: real(unit.id), ...patch }),
    };
}

export function deleteUnit(unit: StructureUnitRow, send: StructureSend): SaveOf {
    return {
        what: `Deletion of ${unit.name}`, on: `unit:${unit.id}`, act: 'delete', needs: temps(unit.id),
        draw: (c, real) => onUnits(c, (rows) => without(rows, real(unit.id))),
        write: (_c, real) => send('admin:delete_unit', { unitId: real(unit.id) }),
    };
}

/** Members are counted by the server alone, so nothing is drawn until it has been read again. */
export function postMembers(unit: StructureUnitRow, ids: number[], send: StructureSend): SaveOf {
    return {
        what: `Move to ${unit.name}`, on: `unit:${unit.id}`, act: 'members', needs: temps(unit.id),
        write: (_c, real) => send('admin:bulk_assign_unit', { targetUserIds: ids, unitId: real(unit.id) }),
    };
}

// ── Positions ─────────────────────────────────────────────────────────────────────────────────────────

/** The fields a position's row draws, of the ones sent. */
const POSITION_FIELDS = ['name', 'description', 'unitId', 'minRankId', 'want', 'advertise', 'requirements'] as const;
const drawnFields = (fields: Record<string, unknown>): Partial<StructurePositionRow> =>
    Object.fromEntries(POSITION_FIELDS.filter((k) => k in fields).map((k) => [k, fields[k]])) as Partial<StructurePositionRow>;

export function addPosition(temp: number, fields: Record<string, unknown>, send: StructureSend): SaveOf {
    return {
        what: `Position “${String(fields.name)}”`, adds: temp, draft: { form: 'position', values: fields } satisfies RefusedForm,
        draw: (c, real) => onPositions(c, (rows) => (rows.some((p) => p.id === real(temp)) ? rows : [...rows, {
            id: real(temp), name: '', description: null, icon: null, unitId: null, minRankId: null, want: null, advertise: 'none', requirements: [],
            holders: 0, filledOnRecord: false, ...(c.hrListings === 'shown' ? { listedInHr: false } : {}), ...drawnFields(fields),
        }])),
        write: () => send('admin:create_position', fields),
    };
}

export function editPosition(row: StructurePositionRow, fields: Record<string, unknown>, send: StructureSend): SaveOf {
    return {
        what: `Changes to ${row.name}`, on: `position:${row.id}`, act: 'edit', edits: fields, draft: { form: 'position-edit', id: row.id } satisfies RefusedForm, needs: temps(row.id),
        compared: ['requirements', 'baseRequirements'],
        stale: `The requirements of ${row.name} were changed by someone else and have been reloaded. Review and save again.`,
        draw: (c, real) => onPositions(c, (rows) => patched(rows, real(row.id), drawnFields(fields))),
        write: (_c, real) => send('admin:update_position', { positionId: real(row.id), ...fields }),
    };
}

export function deletePosition(row: StructurePositionRow, send: StructureSend): SaveOf {
    return {
        what: `Deletion of ${row.name}`, on: `position:${row.id}`, act: 'delete', needs: temps(row.id),
        draw: (c, real) => onPositions(c, (rows) => without(rows, real(row.id))),
        write: (_c, real) => send('admin:delete_position', { positionId: real(row.id) }),
    };
}

/** What the unit's own saves still out have typed: the bundle does not hold it yet, and the form opens on it. */
export function typedOf(saves: Pick<QueueState<StructureSubset>, 'entries' | 'ids'>, id: number): Partial<UnitFormValues> {
    const real = realOf(saves);
    return saves.entries.reduce<Partial<UnitFormValues>>((typed, { save }) => {
        const draft = save.draft as RefusedForm | undefined;
        if (draft?.form === 'unit' && save.adds !== undefined && real(save.adds) === id) return { ...typed, ...draft.values };
        return draft?.form === 'unit-edit' && real(draft.id) === id ? { ...typed, ...save.edits } : typed;
    }, {});
}
