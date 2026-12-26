/**
 * The classified words a screen's own read holds, beside the stores. The classified net (frameNets.ts) is built when a
 * report sheet opens from what the browser holds: the operations, wiki and bulletin stores
 * (components/help/report/classifiedTitles.ts), and this. A read whose answer lives in its screen, not in a store, holds
 * here what the net must know.
 *
 * - every Intelligence read (useIntelRead, readIntel): each subject's handle and each title it landed;
 * - Wanted: a label only a classified page gives (its words come from that page's body);
 * - Search's recents: an Intelligence record's title; a wiki page's or an operation's as a candidate, judged against the
 *   stores when the sheet opens (classified, or one the store does not hold, is in the net: classifiedTitles.ts).
 *
 * Each source holds one list and a new read replaces it. Main bundle: strings and nothing else, no rule and no net (those load
 * with the frame). It is never read for anything but the net, and the sheet's own words are never in it.
 */

/**
 * Sources held at once (the oldest goes), words per source, and words handed to the net (the newest sources first, each word
 * once): the net is one pattern run over every text of the page, so its size is what a picture costs to draw. A read that is
 * on screen is among the newest (a read again replaces its source and makes it the newest).
 */
export const HELD_SOURCES_MAX = 100;
export const HELD_WORDS_PER_SOURCE = 500;
export const HELD_WORDS_MAX = 2000;

const held = new Map<string, readonly string[]>();

/** What a source holds now, replacing what it held. Strings only, trimmed, empty ones dropped. */
export function holdClassified(source: string, words: Iterable<unknown>): void {
    const out: string[] = [];
    for (const w of words) {
        if (typeof w !== 'string') continue;
        const t = w.trim();
        if (t === '') continue;
        out.push(t);
        if (out.length >= HELD_WORDS_PER_SOURCE) break;
    }
    held.delete(source);
    if (out.length === 0) return;
    held.set(source, out);
    while (held.size > HELD_SOURCES_MAX) {
        const oldest = held.keys().next().value;
        if (oldest === undefined) break;
        held.delete(oldest);
    }
}

/** The words held, the newest source first, each once (without case), at most HELD_WORDS_MAX. */
export function heldClassified(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const words of Array.from(held.values()).reverse()) {
        for (const w of words) {
            const key = w.toLocaleLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(w);
            if (out.length >= HELD_WORDS_MAX) return out;
        }
    }
    return out;
}

/** A record the browser holds by kind and id whose marking the read did not say: the stores judge it when the sheet opens. */
export interface HeldCandidate { kind: 'wiki' | 'operation'; id: string; title: string }

const candidates = new Map<string, readonly HeldCandidate[]>();

/** What a source holds now as candidates, replacing what it held. */
export function holdCandidates(source: string, items: Iterable<HeldCandidate>): void {
    const out: HeldCandidate[] = [];
    for (const c of items) {
        if (!c || (c.kind !== 'wiki' && c.kind !== 'operation') || typeof c.id !== 'string' || typeof c.title !== 'string' || c.title.trim() === '') continue;
        out.push({ kind: c.kind, id: c.id, title: c.title.trim() });
        if (out.length >= HELD_WORDS_PER_SOURCE) break;
    }
    candidates.delete(source);
    if (out.length === 0) return;
    candidates.set(source, out);
    while (candidates.size > HELD_SOURCES_MAX) {
        const oldest = candidates.keys().next().value;
        if (oldest === undefined) break;
        candidates.delete(oldest);
    }
}

/** Every candidate held, by every source. */
export function heldCandidates(): HeldCandidate[] {
    const out: HeldCandidate[] = [];
    for (const items of candidates.values()) out.push(...items);
    return out;
}

/** For the tests: nothing held. */
export function forgetHeldClassified(): void {
    held.clear();
    candidates.clear();
}

const INTEL_KEYS: ReadonlySet<string> = new Set(['handle', 'title']);
const INTEL_DEPTH = 8;

/** Every subject handle and title an Intelligence read answered (its shape aside): walked, never trusted. */
export function intelWordsOf(data: unknown): string[] {
    const out: string[] = [];
    const walk = (v: unknown, depth: number) => {
        if (depth > INTEL_DEPTH || v === null || typeof v !== 'object' || out.length >= HELD_WORDS_PER_SOURCE) return;
        if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
        for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
            if (typeof x === 'string') { if (INTEL_KEYS.has(k)) out.push(x); } else walk(x, depth + 1);
        }
    };
    walk(data, 0);
    return out;
}

/** An Intelligence read's answer, held under its query (the subset and its filters). */
export function holdIntelRead(query: string, data: unknown): void {
    holdClassified(`intel:${query}`, intelWordsOf(data));
}
