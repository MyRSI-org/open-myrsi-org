// What a kind of item is to the exchange: how one of theirs is filed here, and what one of ours says when it goes. Everything is read as
// it leaves, never when it was marked.
import type { AllyKind, ItemOf } from '../allyLink.js';
import type { AllyRow, Mark } from './store.js';

export type Body<K extends AllyKind> = Omit<ItemOf<K>, 'n' | 'kind' | 'pair'>;
/** 'drop': nothing stands behind the mark any more. 'wait': it does not fit into this call, or not yet. 'off': it waits until something is switched on again, here or there. */
export type Collected<K extends AllyKind> = Body<K> | 'drop' | 'wait' | 'off';
/** Thrown on something of theirs that is not taken while it is switched off here: they keep it and say it again. */
export class NotNow extends Error { constructor() { super('not now'); this.name = 'NotNow'; } }
export interface KindModule<K extends AllyKind> {
    /** `ally`: the row its pair names, or null where there is none. Said twice it changes nothing twice. What cannot be stored now throws. */
    file: (ally: AllyRow | null, item: ItemOf<K>) => Promise<void>;
    collect: (ally: AllyRow, mark: Mark, room: number) => Promise<Collected<K>>;
}
export type KindModules<K extends AllyKind> = { [T in K]: KindModule<T> };

/** What an item costs beside its own words: its pair, its kind and its number. */
export const AROUND = 160;
export const bytesOf = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8');
