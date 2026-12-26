// =============================================================================
// The words in SQL, and what a failed read may say.
// =============================================================================
// Each word is one `.or()` tree over the columns a kind matches, and PostgREST ANDs separate `.or()` params, so a row is a
// match only when EVERY word is in one of them. A word is a regex literal, quoted (lib/pgrest.ts containsForOr): nothing
// typed can close its term or open another, and `%`, `_` and `*` are plain characters. The columns are the kind's own,
// and each one reaches this viewer in the row (the second rule): the adapter's match list is exported beside it and
// searchMatrix holds it.
//
// The term is never logged, audited, signalled or put in an error: a PostgREST message can quote the filter, so a failed
// read says its code and nothing else (pgCodeOf).

import { containsForOr } from '../../pgrest.js';
import { ladderRung, ladderWhy, type LadderFields, type LadderRung } from '../../search/ladder.js';
import type { SearchHit } from '../../search/kinds.js';

/**
 * A row as a hit: its rung and why from what it SHOWS. A row none of whose shown fields holds every word is not a match for
 * this viewer and is dropped (null), the second rule's belt; a kind whose SQL matches more loosely than a substring (the
 * Wiki's stemmed text search) names the rung its match stands on instead.
 */
export function hitOf(words: readonly string[], fields: LadderFields, base: Omit<SearchHit, 'rung' | 'why'>, sqlRung?: LadderRung): SearchHit | null {
    const rung = ladderRung(words, fields) ?? sqlRung ?? null;
    if (rung === null) return null;
    return { ...base, rung, why: ladderWhy(rung, base.mine) };
}

/** The `.or()` tree for each word over these columns (one tree a word). */
export function wordTrees(columns: readonly string[], words: readonly string[]): string[] {
    if (columns.length === 0) throw new Error('wordTrees: a kind matches at least one column');
    return words.map((w) => columns.map((c) => `${c}.imatch.${containsForOr(w)}`).join(','));
}

interface OrQuery<Q> { or(filters: string): Q }

/** The query narrowed to rows holding every word in one of these columns. */
export function matchWords<Q extends OrQuery<Q>>(query: Q, columns: readonly string[], words: readonly string[]): Q {
    let q = query;
    for (const tree of wordTrees(columns, words)) q = q.or(tree);
    return q;
}

/**
 * The query narrowed by one tree a word that the kind builds from the word's quoted literal (for a match that needs more
 * than a column list, an operation's description only where it carries no link).
 */
export function matchEachWord<Q extends OrQuery<Q>>(query: Q, words: readonly string[], armsOf: (literal: string) => readonly string[]): Q {
    let q = query;
    for (const w of words) {
        const arms = armsOf(containsForOr(w));
        if (arms.length === 0) throw new Error('matchEachWord: a kind matches at least one arm');
        q = q.or(arms.join(','));
    }
    return q;
}

const PG_CODE_RE = /^[0-9A-Z]{2,8}$/;

/** A failed read's PostgREST or Postgres code, from the error or its cause, or null. Never its message. */
export function pgCodeOf(err: unknown): string | null {
    for (let e: unknown = err, depth = 0; e && typeof e === 'object' && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
        const code = (e as { code?: unknown }).code;
        if (typeof code === 'string' && PG_CODE_RE.test(code)) return code;
    }
    return null;
}

/** A read's rows or a throw that carries the code alone (the message is dropped: it can quote the filter). */
export function rowsOrThrow<T>(res: { data: unknown; error: unknown }, what: string): T[] {
    if (res.error) {
        const e = new Error(`could not read ${what}`) as Error & { code?: string };
        const code = pgCodeOf(res.error);
        if (code) e.code = code;
        throw e;
    }
    if (!Array.isArray(res.data)) throw new Error(`could not read ${what}`);
    return res.data as T[];
}

/** A short line of a longer text for a row, at most `max` characters, cut on a word where it can be. */
export function snippetOf(text: string | null | undefined, max = 160): string | undefined {
    if (typeof text !== 'string') return undefined;
    const t = text.replace(/\s+/g, ' ').trim();
    if (t === '') return undefined;
    if (Array.from(t).length <= max) return t;
    const cut = Array.from(t).slice(0, max).join('');
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
