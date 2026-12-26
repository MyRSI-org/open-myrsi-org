// The repeal reason. One place for the column's rules, read by the writers (./legislation.ts) and the readers
// (./reads/**).
//   - a direct repeal keeps its required reason on the act; a repeal by a passed bill leaves it NULL (the bill is the
//     reason); every write that puts an act back in force clears it together with repealed_at (023's CHECK refuses a
//     reason on an act in force);
//   - A read goes again without it (the reason is left out, never a 500), a write that only CLEARS it goes again
//     without it (there is nothing to clear), and the direct repeal refuses in words (the reason it requires has
//     nowhere to go).

/** The columns a write clears when an act goes back into force. */
export const REPEAL_CLEARED = Object.freeze({ repealed_at: null, repealed_by_legislation_id: null, repeal_reason: null });

/** Is this the database saying `repeal_reason` is not there yet? 42703 on a read, PGRST204 on a write. */
export function isRepealReasonMissing(error: unknown): boolean {
    const e = error as { code?: unknown; message?: unknown } | null;
    if (!e || (e.code !== '42703' && e.code !== 'PGRST204')) return false;
    return typeof e.message === 'string' && e.message.includes('repeal_reason');
}

/**
 * A read that names `repeal_reason`; run with the column. `reasonRead` says which answer this is (false: the reason is
 * unknown, and the record leaves it out).
 */
export async function readWithRepealReason<A extends { error: unknown }>(run: (withReason: boolean) => PromiseLike<A>): Promise<{ answer: A; reasonRead: boolean }> {
    const first = await run(true);
    if (!isRepealReasonMissing(first.error)) return { answer: first, reasonRead: true };
    return { answer: await run(false), reasonRead: false };
}
