/**
 * The light select type carries each column as a `{ k, v }` pair. As a `[key, type]` tuple, reading its element resolved
 * the tuple's whole Array surface (about 45 members, and as many again for the `& [string, unknown]` it was read
 * through), once per column of every select string: about 0.16 GB of the full program and of the server program's
 * lib/db. This asks the type checker how many symbols one more column costs, over the light file and a probe row, and
 * fails when a column costs an Array again; that every kind of item (alias, json path, embed with alias, hint or
 * `!inner`) keys the row as postgrest-js does; and that an item that is not a pair is dropped from the row, never
 * widened into an index signature.
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import path from 'node:path';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();
const PROBE = path.join(ROOT, 'tests/__light_pairs_probe__.ts');

function serverOptions(): ts.CompilerOptions {
    const configPath = path.join(ROOT, 'tsconfig.server.json');
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    return { ...ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT).options, noEmit: true };
}

/**
 * The probe's `row`, typed `Row` as `rowType` writes it (`L.` names the light file's exports): the symbols checking it
 * creates, its keys (an embed's as `e.key`), each key's type as the checker writes it, and each level that carries an
 * index signature.
 */
function probeRow(rowType: string): { symbols: number; keys: string[]; types: Map<string, string>; indexSignatures: string[] } {
    const source = `import type * as L from '../lib/postgrestLightSelect.js';
export type Row = ${rowType};
export declare const row: Row;
`;
    const options = serverOptions();
    const host = ts.createCompilerHost(options);
    const readFile = host.readFile.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    host.readFile = (f) => (path.resolve(f) === PROBE ? source : readFile(f));
    host.getSourceFile = (f, lang) => (path.resolve(f) === PROBE ? ts.createSourceFile(f, source, lang) : getSourceFile(f, lang));
    host.fileExists = (f) => path.resolve(f) === PROBE || fileExists(f);
    const program = ts.createProgram({ rootNames: [PROBE], options, host });
    const probe = program.getSourceFiles().find((s) => path.resolve(s.fileName) === PROBE);
    if (!probe) throw new Error('the probe is not in the program');
    const checker = program.getTypeChecker();
    // Everything but the probe first, so the count is the probe row's own work.
    for (const sf of program.getSourceFiles()) if (sf !== probe) program.getSemanticDiagnostics(sf);
    const before = program.getSymbolCount();
    expect(program.getSemanticDiagnostics(probe).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
    const stmt = probe.statements.find(ts.isVariableStatement);
    if (!stmt) throw new Error('no row in the probe');
    const keys: string[] = [];
    const types = new Map<string, string>();
    const indexSignatures: string[] = [];
    const walk = (prefix: string, type: ts.Type): void => {
        if (checker.getIndexInfosOfType(type).length > 0) indexSignatures.push(prefix || '(row)');
        for (const p of checker.getPropertiesOfType(type)) {
            const key = `${prefix}${p.getName()}`;
            keys.push(key);
            const member = checker.getTypeOfSymbolAtLocation(p, probe);
            types.set(key, checker.typeToString(member));
            // An embed: an array of rows.
            if (checker.isArrayType(member)) walk(`${key}.`, checker.getTypeArguments(member as ts.TypeReference)[0]);
        }
    };
    walk('', checker.getTypeAtLocation(stmt.declarationList.declarations[0].name));
    return { symbols: program.getSymbolCount() - before, keys, types, indexSignatures };
}

/** The probe row for `columns` plain columns, at the top and in an embed. */
function rowCost(columns: number): { symbols: number; keys: string[] } {
    const list = Array.from({ length: columns }, (_, i) => `c${i}`).join(', ');
    return probeRow(`L.LightSelectRow<'${list}, e:t(${list})'>`);
}

describe('the light select carries a column as a pair, not a tuple', () => {
    it('one more column costs a handful of symbols, not an Array surface', () => {
        const small = rowCost(1);
        const large = rowCost(41);
        // The row is right: every column at the top and in the embed.
        expect(large.keys).toHaveLength(41 + 1 + 41);
        expect(large.keys).toContain('c40');
        expect(large.keys).toContain('e.c40');
        const perColumn = (large.symbols - small.symbols) / 80;
        // Pairs: about 10 a column (the pair's k and v, the row's member). Tuples: over 100 (the Array surface twice).
        expect(perColumn, `symbols per column ${perColumn.toFixed(1)}: a column costs an Array again (docs/contracts/build-heap.md)`).toBeLessThan(40);
    }, timeBudget(60_000));

    it('every kind of item keys the row: an alias, json paths, an embed by alias, hint or !inner, nested', () => {
        // The light path takes one `->>`, the last arrow of the string (a `->` after a `->>` goes to postgrest-js), so each
        // `->>` shape is its own select. postgrest-js keys these rows alike: `a` typed LsJson says the light path answered.
        const selects: [string, string[]][] = [
            ['who:user_id, name, meta->a, held:meta->c, e:t(id, alias2:col), u!hint(z), inn:v!inner(q, w:r(s))',
                ['who', 'name', 'a', 'held', 'e', 'e.id', 'e.alias2', 'u', 'u.z', 'inn', 'inn.q', 'inn.w', 'inn.w.s']],
            ['meta->a, name, deep->x->>y', ['a', 'name', 'y']],
            ['meta->a, raw:meta->>d', ['a', 'raw']],
            ['meta->a, e:t(alias2:col), meta->>b', ['a', 'e', 'e.alias2', 'b']],
        ];
        for (const [select, expected] of selects) {
            const { keys, indexSignatures, types } = probeRow(`L.LightSelectRow<'${select}'>`);
            expect(types.get('a'), select).toBe('LsJson');
            expect([...keys].sort(), select).toEqual([...expected].sort());
            // No level is widened to `[x: string]: unknown` (an unselected column would read as unknown, not TS2339).
            expect(indexSignatures, select).toEqual([]);
        }
    }, timeBudget(60_000));

    it('an item that is not a pair is dropped, never widened into an index signature', () => {
        const { keys, indexSignatures } = probeRow(`L.LightRowOf<{ k: 'kept'; v: number } | ['tuple', string]>`);
        expect(keys).toEqual(['kept']);
        expect(indexSignatures).toEqual([]);
    }, timeBudget(60_000));
});
