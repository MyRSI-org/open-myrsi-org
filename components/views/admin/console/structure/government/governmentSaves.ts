import type { GovStructure } from '../../../../../../lib/governmentReads';
import { SaveQueue, type Save } from '../saveQueue';
import { sameOrder } from '../structureModel';
import { mergedOrder } from '../structureSaves';
import { branchSet, officeSet, reorderCall, type SiblingSet } from './governmentConsoleModel';

/**
 * Government's structure writes, one after another behind the page (saveQueue.ts). A move is drawn at once, and its order
 * and the order it is compared with (`baseIds`) are worked out when it is sent, so a run of moves is never stale by our own
 * doing. Every other write (a branch, an office, a holder) takes its turn in the same queue and is read before the next
 * move goes.
 */
export const governmentSaves = new SaveQueue<GovStructure>();

const moved = (): Error => Object.assign(new Error('The order was changed by someone else and has been reloaded. Try again.'), { code: 'STALE_LIST', status: 409 });

/** `there`: whether the form that asked is still open to say a refusal itself; the section says it otherwise. */
export type GovWrite = (what: string, action: string, payload: Record<string, unknown>, there?: () => boolean) => Promise<unknown>;

const setNow = (s: GovStructure, set: SiblingSet): SiblingSet => (set.key === 'branches' ? branchSet(s) : officeSet(s, set.branchId ?? null));
const inOrder = <T extends { id: number }>(rows: readonly T[], ids: readonly number[]): T[] =>
    ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is T => r !== undefined);

export function orderSet(set: SiblingSet, ids: readonly number[], send: (action: string, payload: Record<string, unknown>) => Promise<unknown>): Save<GovStructure> {
    return {
        what: 'Order', set: set.key, from: set.ids,
        draw: (s) => {
            const next = mergedOrder(setNow(s, set).ids, ids);
            if (set.key === 'branches') return { ...s, branches: inOrder(s.branches, next) };
            if (set.branchId === null || set.branchId === undefined) return { ...s, unbranched: inOrder(s.unbranched, next) };
            return { ...s, branches: s.branches.map((b) => (b.id === set.branchId ? { ...b, offices: inOrder(b.offices, next) } : b)) };
        },
        write: (s, _real, from) => {
            const now = setNow(s, set);
            // The rows both hold are in another order than the one it was made from: somebody else moved them, and `baseIds`
            // alone would put this order over theirs.
            if (!sameOrder(from.filter((id) => now.ids.includes(id)), now.ids.filter((id) => from.includes(id)))) throw moved();
            const next = mergedOrder(now.ids, ids);
            if (sameOrder(now.ids, next)) return null;
            const { action, payload } = reorderCall(now, next);
            return send(action, payload);
        },
    };
}
