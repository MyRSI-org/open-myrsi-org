// Our list of alliances as myrsi.org reads it (lib/allyLink.ts, "roll"). It reads nothing and imports only types.
import type { RollEntry } from '../allyLink.js';

export interface RollRow {
    id: string; status: string; asked_by_us: boolean | null; share_version: number; share_hash: string | null; their_version: number; their_hash: string | null; revoked_at: string | null;
}
/** An ended alliance is still named for this long, so that a side that was put back from a backup hears of the end. */
export const ENDED_DAYS = 90;

/** `answering`: the pairs whose yes of ours has not been taken yet. */
export function rollOf(rows: readonly RollRow[], answering: ReadonlySet<string>, now = Date.now()): RollEntry[] {
    const out: RollEntry[] = [];
    for (const r of rows) {
        if (r.status === 'Dissolved') {
            if (now - Date.parse(r.revoked_at ?? '') < ENDED_DAYS * 86_400_000) out.push([r.id, 'ended']);
            continue;
        }
        const state = r.status === 'Active' ? (answering.has(r.id) ? 'answering' : 'active') : r.asked_by_us ? 'asked_by_us' : 'asked_by_them';
        out.push([r.id, state, r.share_version, r.share_hash, r.their_version, r.their_hash]);
    }
    return out;
}
