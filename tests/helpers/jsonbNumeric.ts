/**
 * A number as a jsonb value holds it, its own text kept (a hand-edited `2.50`, `1.0`, `1e21`, or digits past 2^53). The database
 * prints that text for `->>`, and a read of the value parses it as JSON.parse would, so JS sees another text (2.5, 1, 1e+21, a
 * rounded integer). The fakes of the service client honour it (tests/fixtures/sweepFakeDb.ts, tests/fixtures/treasuryLedgerDb.ts),
 * so a compare-and-set that compared JS's text would be caught (lib/db/settingsRev.ts).
 */
export class JsonbNumeric {
    constructor(readonly text: string) {}
}

export const jsonbNumeric = (text: string): JsonbNumeric => new JsonbNumeric(text);

/** A stored value as a read returns it: every JsonbNumeric inside parsed as JSON.parse parses its text. */
export function asReadJson(v: unknown): unknown {
    if (v instanceof JsonbNumeric) return JSON.parse(v.text) as number;
    if (Array.isArray(v)) return v.map(asReadJson);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, asReadJson(x)]));
    return v;
}

/** The text `->>` prints for a stored value: a JsonbNumeric its own, an object or list its JSON, null for none. */
export function jsonbText(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    if (v instanceof JsonbNumeric) return v.text;
    return typeof v === 'object' ? JSON.stringify(asReadJson(v)) : String(v);
}
