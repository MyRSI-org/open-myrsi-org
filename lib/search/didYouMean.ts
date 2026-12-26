// =============================================================================
// "Did you mean". From what the viewer already holds, or not at all: the names and handles on the roster the browser holds
// (a near miss against anything it does not hold, a classified title above all, would be a disclosure, not a spelling
// hint). Offered by the page only on the true negative: every group searched on the server, none cut, nothing found.
// IMPORT-FREE but for the parse beside it: the browser and nothing else.
// =============================================================================

import { parseSearchQuery } from './parseQuery.js';

/** The fewest letters a word needs before it is corrected (a two-letter word is a near miss of everything). */
export const DID_YOU_MEAN_MIN = 3;

/** Edit distance with adjacent swaps (an "okonkow" is one slip from "okonkwo"), stopping once past `max`. */
export function editDistance(a: string, b: string, max: number): number {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    const rows: number[][] = [];
    for (let i = 0; i <= a.length; i++) rows.push([i]);
    for (let j = 1; j <= b.length; j++) rows[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        let best = Infinity;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
            rows[i][j] = v;
            if (v < best) best = v;
        }
        if (best > max) return max + 1;
    }
    return rows[a.length][b.length];
}

/** How far a word of this length may be from what is held: one slip under six letters, two from six. */
const reach = (n: number): number => (n < 6 ? 1 : 2);

/**
 * The term with each plain word that is in nothing held replaced by the nearest held name or name part, or null when
 * nothing held is near (or every word is already held). Tokens (`type:`, `@`, dates) and phrases are kept as typed.
 */
export function didYouMean(term: string, held: readonly string[]): string | null {
    const parsed = parseSearchQuery(term);
    if (!parsed.ok) return null;
    const names = held.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim());
    const lower = names.map((s) => s.toLowerCase());
    const parts = [...new Map(names.flatMap((n) => [n, ...n.split(/\s+/)]).map((p) => [p.toLowerCase(), p] as const)).entries()];
    let changed = false;
    const out = parsed.query.tokens.map((t) => {
        if (t.kind !== 'word') return t.kind === 'phrase' ? `"${t.text}"` : t.text;
        const w = t.text.toLowerCase();
        if (Array.from(w).length < DID_YOU_MEAN_MIN || lower.some((n) => n.includes(w))) return t.text;
        let best: { text: string; d: number } | null = null;
        for (const [key, text] of parts) {
            const d = editDistance(w, key, reach(w.length));
            if (d === 0 || d > reach(w.length)) continue;
            if (best === null || d < best.d) best = { text, d };
        }
        if (best === null) return t.text;
        changed = true;
        return best.text;
    });
    return changed ? out.join(' ') : null;
}
