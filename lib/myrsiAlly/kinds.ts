// Every kind of item two servers say to each other, by the module that knows it. What is named here is what this server tells myrsi.org
// it understands.
import type { AllyKind } from '../allyLink.js';
import type { Body, KindModule } from './kind.js';
import { INTEL_KINDS, followLists, refreshLists, wantedRecords } from './intel.js';
import { SAY_KINDS } from './messages.js';
import { OP_KINDS, operationsOn, wantedOps } from './ops.js';
import { PAIR_KINDS } from './pairs.js';
import type { AllyRow } from './store.js';

export const KINDS = { ...PAIR_KINDS, ...SAY_KINDS, ...INTEL_KINDS, ...OP_KINDS } satisfies { [K in AllyKind]?: KindModule<K> };
const TAKES = Object.keys(KINDS) as readonly (keyof typeof KINDS)[];
/** What this server takes in this call. Nothing of operations while the module is off or cannot be read: they keep it until it is on again. */
export const takesNow = async (): Promise<readonly (keyof typeof KINDS)[]> => await operationsOn() ? TAKES : TAKES.filter((k) => !Object.hasOwn(OP_KINDS, k));
export { followLists as settleLists, refreshLists };

/** What we lack of each ally, asked for anew in every call. */
export async function wantsNow(active: readonly AllyRow[]): Promise<Array<{ pair: string } & Body<'want'>>> {
    const [records, ops] = [await wantedRecords(active), await wantedOps(active)];
    return [...new Set([...records.keys(), ...ops.keys()])].map((pair) => ({ pair, records: records.get(pair) ?? { reports: [], warrants: [], bulletins: [] }, ops: ops.get(pair) ?? [] }));
}
