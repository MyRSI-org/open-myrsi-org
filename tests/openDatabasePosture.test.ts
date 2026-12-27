import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Only the server speaks to the database, with the service key. The two roles a Supabase project gives to browsers must reach
// nothing, so that a key somebody finds, or one an older version put in a page, opens nothing.
/** Without notes and quoted words: the upgrade writes down, as text, what would undo it. */
const sqlOf = (name: string) => readFileSync(join(process.cwd(), name), 'utf8').replace(/\r\n/g, '\n').replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
const schema = sqlOf('schema.sql');

/** What a statement hands to a browser role, or to everybody, which both of them are. */
const handsOut = (sql: string): string[] => sql.split(';').map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => /\bGRANT\b/i.test(s) && /\bTO\b[^;]*\b(?:anon|authenticated|public)\b/i.test(s) && !/\bREVOKE\b/i.test(s));

describe('the database refuses the browser roles', () => {
    it('every table of a new install has row security on', () => {
        const tables = [...schema.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)/gm)].map((m) => m[1]);
        const guarded = new Set([...schema.matchAll(/^ALTER TABLE (?:ONLY )?(?:public\.)?(\w+) ENABLE ROW LEVEL SECURITY/gm)].map((m) => m[1]));
        expect(tables.length).toBeGreaterThan(200);
        expect(tables.filter((t) => !guarded.has(t))).toEqual([]);
    });

    it('nothing is granted to them, by the install or by the upgrade', () => {
        expect(handsOut('GRANT SELECT ON roles TO anon;')).toHaveLength(1);
        for (const name of ['schema.sql', 'v16-upgrade.sql', 'update-16.1.sql']) expect(handsOut(sqlOf(name)), name).toEqual([]);
    });

    // The two files ask the database itself before they finish, and undo everything when one answer is wrong.
    it.each(['schema.sql', 'v16-upgrade.sql'])('%s asks the database at its end: rows guarded, nothing open to them in any way, nothing sent out live', (name) => {
        const raw = readFileSync(join(process.cwd(), name), 'utf8').replace(/\r\n/g, '\n');
        const check = raw.slice(raw.lastIndexOf('-- The file checks its own work.'));
        expect(check.length).toBeGreaterThan(500);
        expect(check.length).toBeLessThan(raw.length / 10);
        for (const asked of ['relrowsecurity', 'has_table_privilege', 'has_any_column_privilege', 'has_sequence_privilege', 'has_function_privilege', 'supabase_realtime']) expect(check, asked).toContain(asked);
        expect(check).toMatch(/RAISE EXCEPTION 'The table "%" could still be read with the public key/);
        expect(check).toMatch(/RAISE EXCEPTION 'These functions are open to the wrong role/);
    });

    // The update of a database that is on the release before: its own tables, shut as the others are.
    it('update-16.1.sql shuts every table and function it makes, and asks', () => {
        const raw = readFileSync(join(process.cwd(), 'update-16.1.sql'), 'utf8').replace(/\r\n/g, '\n');
        const named = (list: string): string[] => (new RegExp(`${list} constant text\\[\\] := '\\{([^}]*)\\}'`).exec(raw)?.[1] ?? '').split(',').sort();
        const made = (what: RegExp): string[] => [...new Set([...raw.matchAll(what)].map((m) => m[1]))].sort();
        expect(made(/^CREATE TABLE public\.(\w+)/gm).length).toBeGreaterThan(3);
        expect(named('v_tables')).toEqual(made(/^CREATE TABLE public\.(\w+)/gm));
        expect(named('v_functions')).toEqual(made(/^CREATE (?:OR REPLACE )?FUNCTION \w+\.(\w+)/gm));
        for (const asked of ['relrowsecurity', 'has_table_privilege', 'has_function_privilege', 'supabase_realtime']) expect(raw.slice(raw.indexOf('checks its own work')), asked).toContain(asked);
    });

    it('and what is made later is not theirs either', () => {
        for (const kind of ['TABLES', 'SEQUENCES', 'ROUTINES']) {
            expect(schema, kind).toMatch(new RegExp(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${kind} FROM PUBLIC, anon, authenticated`));
        }
    });
});
