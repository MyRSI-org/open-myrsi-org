// =============================================================================
// Jump to's quick find. IMPORT-FREE beside kinds.ts and ladder.ts (tests/clientProgramBoundary.test.ts compiles them
// alone): the browser and nothing else.
// =============================================================================
// Jump to names something the member knows exists, from what the browser ALREADY holds (the chip roster, the slices it has
// read): rungs 1 to 3 of the ladder only (an exact id or handle, the start of a name or of a word in it, a name holding the
// term), the top eight, no fetch, no completeness claim and no provenance (it is a cache, and says nothing about what it did
// not hold). Its last row is always the bridge to Search, which looks everywhere.

import type { SearchRecord } from './kinds.js';
import { compareLadder, ladderRung, type LadderRung } from './ladder.js';

/** At most this many records. */
export const QUICK_FIND_MAX = 8;
/** The fewest characters a term needs before a record is offered (as Search: two). */
export const QUICK_FIND_MIN = 2;

/** A record the browser holds, as Jump to may offer it: only what its row shows is matched. */
export interface QuickFindCandidate {
    record: SearchRecord;
    /** Ids and handles: rung 1 when the whole term is one of them. */
    exact: readonly string[];
    /** The title and the other names the row shows. */
    names: readonly string[];
    /** The instant age orders by inside a rung, or null. */
    at: string | null;
}

export interface QuickFindHit {
    record: SearchRecord;
    rung: Extract<LadderRung, 1 | 2 | 3>;
}

/** The term as words, lower case; none under QUICK_FIND_MIN characters. */
export function quickWords(term: string): string[] {
    const t = typeof term === 'string' ? term.trim().toLowerCase() : '';
    if (Array.from(t).length < QUICK_FIND_MIN) return [];
    return t.split(/\s+/).filter((w) => w !== '');
}

/** The records for this term: rungs 1 to 3, ranked on the ladder (age inside a rung), each once, at most `max`. */
export function quickFind(term: string, candidates: readonly QuickFindCandidate[], max: number = QUICK_FIND_MAX): QuickFindHit[] {
    const words = quickWords(term);
    const take = Math.min(Math.max(Math.trunc(max) || 0, 0), QUICK_FIND_MAX);
    if (words.length === 0 || take === 0) return [];
    const seen = new Set<string>();
    const ranked: Array<{ c: QuickFindCandidate; rung: 1 | 2 | 3; seq: number; key: string }> = [];
    candidates.forEach((c, seq) => {
        const key = `${c.record.kind}:${c.record.id}`;
        if (seen.has(key)) return;
        const rung = ladderRung(words, { exact: c.exact, names: c.names, body: [] });
        if (rung === null || rung > 3) return;
        seen.add(key);
        ranked.push({ c, rung: rung as 1 | 2 | 3, seq, key });
    });
    ranked.sort((a, b) => compareLadder(
        { rung: a.rung, mine: false, at: a.c.at, id: a.key, seq: a.seq },
        { rung: b.rung, mine: false, at: b.c.at, id: b.key, seq: b.seq },
    ));
    return ranked.slice(0, take).map((x) => ({ record: x.c.record, rung: x.rung }));
}

/** Jump to's last row: the term handed to Search. */
export interface QuickBridge { readonly bridge: true; readonly term: string }

export const isQuickBridge = (r: unknown): r is QuickBridge => !!r && typeof r === 'object' && (r as { bridge?: unknown }).bridge === true;

/** The bridge's words. */
export const bridgeWords = (term: string): string => `Search everything for “${term.trim()}”`;

/** These rows, then the bridge, LAST, for any term typed (none for an empty field). */
export function withBridge<T>(rows: readonly T[], term: string): Array<T | QuickBridge> {
    const t = typeof term === 'string' ? term.trim() : '';
    const kept = rows.filter((r) => !isQuickBridge(r));
    return t === '' ? kept : [...kept, { bridge: true, term: t }];
}
