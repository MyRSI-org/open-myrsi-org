/**
 * One formatter for every place a record's classification is written: the app's markings and chips, the Discord card and
 * the exports say the same words in the same order, so a reader learns one shape. The level comes first; the caveats follow
 * in brackets, each once, sorted alphabetically (by code point after upper-casing, never by the reader's locale, so the
 * browser, the server and a CSV agree) and joined by a slash. No caveats: the level alone.
 *
 * Pure and dependency-free (lib/ is compiled by the server too). It formats what it is given and decides nothing about
 * who may read it: a caller hands it only a level and caveats the reader already clears. The parts are cleaned so the
 * shape stays readable whatever an org typed: whitespace is collapsed, control characters dropped, and the three
 * characters that frame the string (`(`, `)`, `/`) are taken out of a part rather than left to break it.
 */

/** Control characters never reach a marking. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/** The characters that frame the string: kept out of a part so "LEVEL (A/B)" always splits back the same way. */
const FRAME = /[()/]/g;

/** One part as it is written: trimmed, upper-cased, whitespace collapsed, framing and control characters removed. */
export function classificationPart(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.replace(CONTROL, ' ').replace(FRAME, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

/** Code-point order, the same on every engine and in every locale. */
const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The caveats as they are written: cleaned, each once, in code-point order. A part that cleans to nothing is left out.
 */
export function classificationCaveats(caveats: readonly unknown[] | null | undefined): string[] {
    if (!Array.isArray(caveats)) return [];
    const out = new Set<string>();
    for (const c of caveats) {
        const part = classificationPart(c);
        if (part !== '') out.add(part);
    }
    return [...out].sort(byCodePoint);
}

/**
 * "CONFIDENTIAL (NOFORN/SEC)": the level, then the caveats in brackets. A level that cleans to nothing gives the empty
 * string (the caller draws nothing rather than a bracket on its own); no caveats give the level alone.
 */
export function classificationString(level: unknown, caveats?: readonly unknown[] | null): string {
    const head = classificationPart(level);
    if (head === '') return '';
    const tail = classificationCaveats(caveats);
    return tail.length > 0 ? `${head} (${tail.join('/')})` : head;
}
