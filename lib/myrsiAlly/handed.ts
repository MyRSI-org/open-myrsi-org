// What the orgs on myrsi.org were handed last, for the regular pass (./memberGone.ts): each one's list of our operations, and who of ours
// the plans name. Kept in memory: after a restart the pass sends the lists once more and reads the rosters.
type Listed = ReadonlyArray<{ op: string; version: number }>;
const textOf = (ops: Listed): string => ops.map((o) => `${o.op}:${o.version}`).sort().join('\n');

const lists = new Map<string, string>();
export const noteList = (partnerId: string, ops: Listed): void => { lists.set(partnerId, textOf(ops)); };
export const listMoved = (partnerId: string, ops: Listed): boolean => lists.get(partnerId) !== textOf(ops);

const named = new Map<string, Set<number>>();
/** Before the pass has looked at the roster nobody knows what other allies hold, and nothing is noted. */
export const noteNamed = (opId: string, ids: readonly number[]): void => { const had = named.get(opId); if (had) for (const id of ids) had.add(id); };
export const namedOn = (opId: string): ReadonlySet<number> | undefined => named.get(opId);
export function setNamed(opId: string, ids: Iterable<number>): void {
    if (named.size >= 5_000) named.clear();
    named.set(opId, new Set(ids));
}
export function forgetHanded(): void { lists.clear(); named.clear(); }
