/**
 * The revision a settings blob carries (`value.rev`) so a save lands only over the row it read (the pattern of the
 * operations settings in ops.ts): the save reads the row, builds the whole value from it, stamps the next revision, and
 * writes with `value->>rev` still the one read (or, no row read, inserts only while none exists). A save that lost the row
 * to another save writes nothing and runs once more on what that one wrote; a second loss is refused in words (409).
 *
 * The check is on the revision as the row holds it, whatever its shape, so a hand-edited one never refuses every save for
 * good: none; a string, number or boolean by the text the DATABASE printed for it when the row was read (`rev:value->>rev`,
 * SETTINGS_REV_SELECT), never JS's own (a stored 2.50, 1.0, 1e21 or a number past 2^53 reads back in JS as another text);
 * or, for an object or a list, that it still is one. Every save writes a whole number, so a save that read one lands only
 * while no other has saved since.
 */
export type SettingsRevCheck = { kind: 'none' } | { kind: 'text'; text: string } | { kind: 'shape'; pattern: '{%' | '[%' };

/** The settings read every compare-and-set save starts from: the blob, and its revision as the database prints it. */
export const SETTINGS_REV_SELECT = 'value, rev:value->>rev';

/** A settings row read through SETTINGS_REV_SELECT (none: no row). */
export type SettingsRevRow = { value: unknown; rev: string | null } | null | undefined;

export const settingsRevCheckOf = (row: SettingsRevRow): SettingsRevCheck => {
    const rev = settingsBlobOf(row?.value).rev;
    if (rev === undefined || rev === null) return { kind: 'none' };
    if (typeof rev === 'object') return { kind: 'shape', pattern: Array.isArray(rev) ? '[%' : '{%' };
    if (typeof row?.rev !== 'string') throw new Error('settingsRevCheckOf: the row was read without the text of its revision (SETTINGS_REV_SELECT)');
    return { kind: 'text', text: row.rev };
};

/** The revision a save writes: a whole number past the one read (1 when that one is no number), never its text again. */
export const nextSettingsRev = (rev: unknown): number => {
    const read = typeof rev === 'number' ? rev : typeof rev === 'string' && rev.trim() !== '' ? Number(rev) : Number.NaN;
    const next = Number.isFinite(read) ? Math.max(0, Math.floor(read)) + 1 : 1;
    return Number.isSafeInteger(next) ? next : 1;
};

/** The stored blob as an object to build on: anything that is not a plain object reads as none. */
export const settingsBlobOf = (stored: unknown): Record<string, unknown> =>
    typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored as Record<string, unknown> : {};

interface RevFilterable<Q> {
    is(column: string, value: null): Q;
    eq(column: string, value: string): Q;
    like(column: string, pattern: string): Q;
}

/** An update narrowed to the row whose revision is still the one read. */
export function onlyAtSettingsRev<Q extends RevFilterable<Q>>(query: Q, check: SettingsRevCheck): Q {
    if (check.kind === 'none') return query.is('value->>rev', null);
    if (check.kind === 'text') return query.eq('value->>rev', check.text);
    return query.like('value->>rev', check.pattern);
}
