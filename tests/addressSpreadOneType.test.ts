/**
 * The build checks the browser program at 2560 on the 4 GB box. An object literal built from spreads of union-typed parts (`const fin =
 * cond ? { a }: {}`, then `{ ...fin, ...gov, ... }`) is typed as the cross product of the parts: AddressableRecords' address write had
 * thirteen such parts, a union of 18,432 object types that cost the browser program about 54,600 types (about 87 MB retained under forced
 * GC). Each part is typed as `Address`, so the write is one object type. This asks the type checker for the type of every spread-built
 * object literal in the file (the checker reads only what those expressions need: about a second) and fails on a union.
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import path from 'node:path';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();

function clientOptions(): ts.CompilerOptions {
    const configPath = path.join(ROOT, 'tsconfig.client.json');
    const read = ts.readConfigFile(configPath, ts.sys.readFile);
    return { ...ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT).options, noEmit: true };
}

/** Each object literal with two or more spreads in `file`: its line and how many members its type has (1 when not a union). */
function spreadBuiltObjects(program: ts.Program, file: string): Array<{ line: number; members: number }> {
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error(`not in the program: ${file}`);
    const out: Array<{ line: number; members: number }> = [];
    const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node) && node.properties.filter(ts.isSpreadAssignment).length >= 2) {
            const type = checker.getTypeAtLocation(node);
            out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, members: type.isUnion() ? type.types.length : 1 });
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

describe('a spread-built object stays one type', () => {
    it('types the address AddressableRecords writes as one object, not the product of its parts', () => {
        const file = path.join(ROOT, 'components/layout/AddressableRecords.tsx');
        const found = spreadBuiltObjects(ts.createProgram({ rootNames: [file], options: clientOptions() }), file);
        // The address write and the qm part: a probe that found none would guard nothing.
        expect(found.length).toBeGreaterThanOrEqual(2);
        expect(
            found.filter((o) => o.members > 1),
            'a spread of union-typed parts: type each part as Address (docs/contracts/build-heap.md)',
        ).toEqual([]);
    }, timeBudget(60_000));

    it('sees the product when the parts are left untyped, and one type when they are typed', () => {
        const file = path.join(ROOT, '__probe__.ts');
        const source = (typed: boolean) => {
            const t = typed ? ': Parts' : '';
            return `interface Parts { a?: number; b?: number; c?: number }
declare const x: boolean;
const p${t} = x ? { a: 1 } : {};
const q${t} = x ? { b: 2 } : {};
const r${t} = x ? { c: 3 } : {};
export const all = { ...p, ...q, ...r };
`;
        };
        const members = (typed: boolean) => {
            const host = ts.createCompilerHost({ strict: true, noEmit: true });
            const readFile = host.readFile.bind(host);
            const getSourceFile = host.getSourceFile.bind(host);
            host.readFile = (f) => (path.resolve(f) === file ? source(typed) : readFile(f));
            host.getSourceFile = (f, lang) => (path.resolve(f) === file ? ts.createSourceFile(f, source(typed), lang) : getSourceFile(f, lang));
            host.fileExists = ((exists) => (f: string) => path.resolve(f) === file || exists(f))(host.fileExists.bind(host));
            const program = ts.createProgram({ rootNames: [file], options: { strict: true, noEmit: true, lib: ['lib.es2022.d.ts'] }, host });
            return spreadBuiltObjects(program, program.getSourceFiles().find((s) => path.resolve(s.fileName) === file)!.fileName).map((o) => o.members);
        };
        expect(members(false)).toEqual([8]);
        expect(members(true)).toEqual([1]);
    }, timeBudget(60_000));
});
