import type { OpAbilities } from '../shell/shellModel';

/**
 * Who draws on the board: the operation's staff and a host-org deputy holding a live RUN grant (the four board writes
 * are host-only and in RUN_SCOPE), until the operation closes. Everyone else who sees it reads it, with live deltas.
 */
export const boardCanDraw = (abilities: Pick<OpAbilities, 'runStaff' | 'host' | 'concluded'>): boolean =>
    abilities.runStaff && abilities.host && !abilities.concluded;

/** Below 40rem the board is a read-only sheet: pan, pinch and tap for a mark's card; the edit tools need the room. */
export const PHONE_QUERY = '(max-width: 39.99rem)';

/** A mark's columns that may stand empty (label, colour, size): an undo back to "none" writes null, never a key JSON would drop. */
const CLEARABLE_MARK_KEYS: ReadonlySet<string> = new Set(['label', 'color', 'width', 'height']);

/** The `before` an edit's undo replays: each edited key as the mark held it, an empty clearable one as null so the undo clears it. */
export function undoSnapshotOf(before: Readonly<Record<string, unknown>>, keys: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of keys) out[key] = before[key] === undefined && CLEARABLE_MARK_KEYS.has(key) ? null : before[key];
    return out;
}

export type MarkDeleteOutcome = { ok: true } | { ok: false; code: string | null; message: string };

/**
 * What the board says after a selection is deleted a mark at a time. A mark another planner already took off is the end this delete
 * wanted, so its "no longer on the board" is said only when nothing in the selection was deleted; any other refusal is said.
 * `undefined`: leave what the last write said.
 */
export function selectionDeleteSays(outcomes: readonly MarkDeleteOutcome[]): string | null | undefined {
    if (!outcomes.some((o) => o.ok)) return undefined;
    const refused = outcomes.filter((o): o is Extract<MarkDeleteOutcome, { ok: false }> => !o.ok && o.code !== 'OP_MARK_GONE');
    return refused.length > 0 ? refused[refused.length - 1].message : null;
}
