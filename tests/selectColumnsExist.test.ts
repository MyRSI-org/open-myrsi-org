// Every column a literal select or write names is a column the database has.
//
// WHY THIS EXISTS. Server reads go through the untyped client, so no compiler sees a select string, and the fakes the suite runs on
// answer whatever they are asked. operations.discord_event_id sat in the code for months with no database holding it. A column this
// walk cannot resolve (an assembled string, a const from another file) is left alone; what it does resolve must exist.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');

/** table or view -> its columns, from the generated types. */
function schemaColumns(typesText: string): Map<string, Set<string>> {
    const text = typesText.split('\r').join('');
    const out = new Map<string, Set<string>>();
    const start = text.indexOf('Tables: {');
    const end = text.indexOf('Functions: {');
    const re = /\n {6}([a-z_0-9]+): \{\n {8}Row: \{\n([\s\S]*?)\n {8}\}/g;
    const block = text.slice(start, end);
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) {
        const cols = new Set<string>();
        for (const line of m[2].split('\n')) {
            const c = /^\s+([a-zA-Z_0-9]+)\??:/.exec(line);
            if (c) cols.add(c[1]);
        }
        out.set(m[1], cols);
    }
    return out;
}

/** The top level of a select string: an embed's own columns belong to another table and are left alone. */
function topLevel(select: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function columnOf(token: string): string | null {
    if (!token || token === '*' || token.includes('(')) return null;
    let t = token.split('::')[0].trim();
    if (t.includes(':')) t = t.split(':')[1].trim();
    if (t.includes('->')) t = t.split('->')[0].trim();
    return /^[a-z_0-9]+$/.test(t) ? t : null;
}

/** Each `table.column` a source names that the schema lacks, with how many literal selects it read. */
function unknownColumns(source: string, schema: Map<string, Set<string>>): { missing: string[]; selects: number } {
    const s = source.split('\r').join('');
    const consts = new Map<string, string>();
    for (const m of s.matchAll(/const ([A-Z][A-Z0-9_]*)\s*(?::\s*string\s*)?=\s*(['"`])([^'"`]*)\2/g)) {
        if (!m[3].includes('${')) consts.set(m[1], m[3]);
    }
    const missing: string[] = [];
    let selects = 0;
    for (const m of s.matchAll(/\.from\(\s*['"]([a-z_0-9]+)['"]\s*\)([\s\S]{0,120}?)\.select\(\s*(?:(['"`])([^'"`]*)\3|([A-Z][A-Z0-9_]*))/g)) {
        const cols = schema.get(m[1]);
        const select = m[4] !== undefined ? m[4] : consts.get(m[5]);
        if (!cols || select === undefined || select.includes('${')) continue;
        selects++;
        for (const token of topLevel(select)) {
            const c = columnOf(token);
            if (c && !cols.has(c)) missing.push(`${m[1]}.${c}`);
        }
    }
    for (const m of s.matchAll(/\.from\(\s*['"]([a-z_0-9]+)['"]\s*\)\s*\.(?:update|insert|upsert)\(\s*\{([^{}]*)\}/g)) {
        const cols = schema.get(m[1]);
        if (!cols) continue;
        for (const k of m[2].matchAll(/(?:^|,|\n)\s*([a-z_][a-z_0-9]*)\s*:/g)) {
            if (!cols.has(k[1])) missing.push(`${m[1]}.${k[1]}`);
        }
    }
    return { missing, selects };
}

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) sources(full, out);
        else if (/\.tsx?$/.test(name) && name !== 'database.types.ts') out.push(full);
    }
    return out;
}

describe('a named column exists', () => {
    const schema = schemaColumns(readFileSync(join(ROOT, 'lib/database.types.ts'), 'utf8'));

    it('every literal select and write in lib and api names real columns', () => {
        const found: string[] = [];
        let selects = 0;
        for (const f of [...sources(join(ROOT, 'lib')), ...sources(join(ROOT, 'api')), join(ROOT, 'server.ts')]) {
            const r = unknownColumns(readFileSync(f, 'utf8'), schema);
            selects += r.selects;
            for (const c of r.missing) found.push(`${relative(ROOT, f).replace(/\\/g, '/')}: ${c}`);
        }
        expect(found).toEqual([]);
        // The walk is reading what it says it reads: a broken pattern would pass the line above with nothing checked.
        expect(selects).toBeGreaterThan(2000);
    }, timeBudget(60_000));

    it('it goes red on the shape that hid, a const in the same file and a plain write', () => {
        const small = new Map([['operations', new Set(['id', 'status'])]]);
        expect(unknownColumns(`const COLS = 'id, nope'; x.from('operations').select(COLS);`, small).missing).toEqual(['operations.nope']);
        expect(unknownColumns(`x.from('operations').select('id, status, gone');`, small).missing).toEqual(['operations.gone']);
        expect(unknownColumns(`x.from('operations').update({ gone: 1 }).eq('id', 1);`, small).missing).toEqual(['operations.gone']);
        expect(unknownColumns(`x.from('operations').select('id, owner:users(id, gone), status');`, small).missing).toEqual([]);
        expect(unknownColumns(`x.from('operations').select('id, s:status, status::text');`, small).missing).toEqual([]);
    });

    it('the schema read finds the tables, so an empty map cannot pass the walk', () => {
        expect(schema.get('operations')?.has('discord_event_id')).toBe(true);
        expect(schema.size).toBeGreaterThan(200);
    });
});
