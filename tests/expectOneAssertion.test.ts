/**
 * `npm run typecheck` checks the whole program, tests included, at 6144. Vitest types `expect(x)` as `Assertion<void,
 * typeof x>`, so every distinct type of x built the whole assertion surface again (Chai's chain, Jest's and jest-dom's
 * matchers): 114,000 calls, about 1.5M symbols and 0.6 GB of the full program. Only the snapshot matchers' property
 * argument reads that type, and no test passes one, so tests/setup.ts adds a first overload that types every `expect(x)`
 * as ONE `Assertion<void, unknown>`; `expect<T>(x)` with a type argument keeps Vitest's generic overload (write it that
 * way for a snapshot with property matchers).
 *
 * These ask the type checker, over tests/setup.ts and a probe file: which assertion type `expect(x)` gets, that a matcher
 * name is still checked, and which matchers read the received type: the installed Vitest's, and those of every file of the
 * full program's own list that augments Vitest's types (re-judged on a Vitest upgrade by the version pin below).
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();
const SETUP = path.join(ROOT, 'tests/setup.ts');
const PROBE = path.join(ROOT, 'tests/__expect_probe__.ts');

let rootConfig: ts.ParsedCommandLine | undefined;
/** The root tsconfig: `npm run typecheck`'s options and its own file list. */
function rootParsed(): ts.ParsedCommandLine {
    if (!rootConfig) {
        const read = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile);
        rootConfig = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT);
    }
    return rootConfig;
}

function rootOptions(): ts.CompilerOptions {
    return { ...rootParsed().options, noEmit: true };
}

/** A module augmentation of Vitest's types, as a statement (at a line's start or after a `;`). */
const AUGMENTS_VITEST = /(?:^|;)\s*declare\s+module\s+['"](?:vitest|@vitest\/expect)['"]/m;

/**
 * Every file of the full program's own list (the root tsconfig, which holds tests/setup.ts) that augments Vitest's types,
 * plus any of `virtual` that does: a matcher declared in any of them is a member of every assertion, so the walk below
 * reads them all, not tests/setup.ts alone.
 */
function filesAugmentingVitest(virtual: Record<string, string> = {}): string[] {
    const own = new Map(Object.entries(virtual).map(([f, text]) => [path.resolve(f), text]));
    const candidates = [...rootParsed().fileNames, ...own.keys()];
    return candidates.filter((f) => AUGMENTS_VITEST.test(own.get(path.resolve(f)) ?? ts.sys.readFile(f) ?? ''));
}

/** A program of `roots` plus the probe file holding `source`; the files of `virtual` (path to text) are served, not rooted. */
function programWith(source: string, roots: string[], virtual: Record<string, string> = {}): { program: ts.Program; probe: ts.SourceFile } {
    const options = rootOptions();
    const host = ts.createCompilerHost(options);
    const served = new Map<string, string>([[PROBE, source], ...Object.entries(virtual).map(([f, text]): [string, string] => [path.resolve(f), text])]);
    const readFile = host.readFile.bind(host);
    const getSourceFile = host.getSourceFile.bind(host);
    const fileExists = host.fileExists.bind(host);
    host.readFile = (f) => served.get(path.resolve(f)) ?? readFile(f);
    host.getSourceFile = (f, lang) => {
        const text = served.get(path.resolve(f));
        return text === undefined ? getSourceFile(f, lang) : ts.createSourceFile(f, text, lang);
    };
    host.fileExists = (f) => served.has(path.resolve(f)) || fileExists(f);
    const program = ts.createProgram({ rootNames: [...roots, PROBE], options, host });
    const probe = program.getSourceFiles().find((s) => path.resolve(s.fileName) === PROBE);
    if (!probe) throw new Error('the probe is not in the program');
    return { program, probe };
}

/** The type of each exported const in the probe, by name, as the checker writes it. */
function exportedTypes(program: ts.Program, probe: ts.SourceFile): Map<string, { text: string; type: ts.Type }> {
    const checker = program.getTypeChecker();
    const out = new Map<string, { text: string; type: ts.Type }>();
    for (const stmt of probe.statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        for (const d of stmt.declarationList.declarations) {
            const type = checker.getTypeAtLocation(d.name);
            out.set(d.name.getText(probe), { text: checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation), type });
        }
    }
    return out;
}

const CALLS = `import { expect } from 'vitest';
export const obj = expect({ x: 1, y: 'two' });
export const str = expect('s');
export const typed = expect<number>(1);
expect(1).toBe(1);
expect(1).toBeNotAMatcher();
`;

/**
 * The received types the walk instantiates the assertion with: `unknown` (what the overload gives every `expect(x)`), and
 * three named ones a reader can tell apart (an object with keys, a function, a Promise). The named ones print as their
 * names, so a member that only hands the assertion on prints alike under each once the name is set back to Brand.
 */
const RECEIVED = ['Brand', 'BrandFn', 'BrandPromise', 'unknown'] as const;
const NAMED = 3;
const RECEIVED_DECLARATIONS = `interface Brand { readonly __received: true }
interface BrandFn { (received: number): string }
interface BrandPromise extends Promise<number> { readonly __received: true }`;

/**
 * Each member of `Assertion<R, T>` that is not the same type for every received type of RECEIVED, decided by instantiation,
 * not by finding the received type's name in what it prints (a mapped type over T, or a conditional on T, prints without
 * it): a matcher that reads the received type, written as it prints for Brand. Left out: a member that hands the same
 * assertion on (`.to`, `.not`, `.called`, `resolves`; a chain object such as `.deep` is walked into), and one that prints
 * the same under every received type without naming it (a member of an interface declared in more than one place is a new
 * type object per instantiation whether or not it reads T). The program holds every file that augments Vitest's types
 * (`filesAugmentingVitest`), `virtual` ones included.
 */
function membersReadingTheReceivedType(extra: string, virtual: Record<string, string> = {}): string[] {
    const declare = (label: string, r: string) => RECEIVED.map((t) => `export declare const ${label}_${t}: Assertion<${r}, ${t}>;`).join('\n');
    const source = `import type { Assertion } from 'vitest';
${RECEIVED_DECLARATIONS}
${extra}
${declare('plain', 'void')}
${declare('resolved', 'Promise<void>')}
`;
    const { program, probe } = programWith(source, filesAugmentingVitest(virtual), virtual);
    const checker = program.getTypeChecker();
    const types = exportedTypes(program, probe);
    const named = (text: string) => text.replace(/\bBrand(?:Fn|Promise)\b/g, 'Brand');
    const handsOn = /^(Assertion<(void|Promise<void>), Brand>|PromisifyAssertion<Brand>)$/;
    const chain = /^VitestAssertion<\w+, (void|Promise<void>), Brand>$/;
    const found: string[] = [];
    const seen = new Set<string>();
    const walk = (where: string, under: ts.Type[]): void => {
        for (const prop of checker.getPropertiesOfType(under[0])) {
            const members = under.map((t) => {
                const p = checker.getPropertyOfType(t, prop.getName());
                return p ? checker.getTypeOfSymbolAtLocation(p, probe) : undefined;
            });
            // The same type object whatever is received: the member does not read it.
            if (members.every((m) => m === members[0])) continue;
            const texts = members.map((m) => (m ? named(checker.typeToString(m, undefined, ts.TypeFormatFlags.NoTruncation)) : '(absent)'));
            const alike = texts.slice(0, NAMED).every((t) => t === texts[0]);
            if (alike && handsOn.test(texts[0])) continue;
            if (alike && chain.test(texts[0]) && members.every((m) => m !== undefined)) {
                if (!seen.has(texts[0])) {
                    seen.add(texts[0]);
                    walk(`${where}.${prop.getName()}`, members as ts.Type[]);
                }
                continue;
            }
            if (texts.every((t) => t === texts[0]) && !/\bBrand\b/.test(texts[0])) continue;
            found.push(`${where}.${prop.getName()}: ${texts[0]}`);
        }
    };
    for (const label of ['plain', 'resolved']) {
        const under = RECEIVED.map((t) => types.get(`${label}_${t}`)?.type);
        if (under.some((t) => t === undefined)) throw new Error(`the probe lost ${label}`);
        walk(label, under as ts.Type[]);
    }
    return found;
}

/** The snapshot matchers' property argument (`U extends { [P in keyof T]: any }`): the one reader, used by no test. */
const SNAPSHOT_READERS = [
    'plain.matchSnapshot: SnapshotMatcher<void, Brand>',
    'plain.toMatchSnapshot: SnapshotMatcher<void, Brand>',
    'plain.toMatchInlineSnapshot: InlineSnapshotMatcher<void, Brand>',
    'resolved.matchSnapshot: SnapshotMatcher<Promise<void>, Brand>',
    'resolved.toMatchSnapshot: SnapshotMatcher<Promise<void>, Brand>',
    'resolved.toMatchInlineSnapshot: InlineSnapshotMatcher<Promise<void>, Brand>',
];

describe('expect(x) is one assertion type', () => {
    it('types expect(x) as Assertion<void, unknown> whatever x is, and still checks the matcher name', () => {
        const { program, probe } = programWith(CALLS, [SETUP]);
        const types = exportedTypes(program, probe);
        expect(types.get('obj')?.text).toBe('Assertion<void, unknown>');
        expect(types.get('str')?.text).toBe('Assertion<void, unknown>');
        // One type object, not two equal-looking instantiations.
        expect(types.get('obj')?.type).toBe(types.get('str')?.type);
        // A type argument still picks Vitest's generic overload.
        expect(types.get('typed')?.text).toBe('Assertion<void, number>');
        const errors = program.getSemanticDiagnostics(probe).map((d) => `${probe.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}:TS${d.code}`);
        expect(errors).toEqual(['6:TS2339']);
    }, timeBudget(60_000));

    it('without the overload, each type of x is its own assertion type (what the overload removes)', () => {
        const { program, probe } = programWith(CALLS, []);
        const types = exportedTypes(program, probe);
        expect(types.get('obj')?.text).toBe('Assertion<void, { x: number; y: string; }>');
        expect(types.get('str')?.text).toBe('Assertion<void, string>');
    }, timeBudget(60_000));

    it('only the snapshot matchers read the received type, and a planted reader is seen', () => {
        expect(membersReadingTheReceivedType(''), 'a matcher reads the received type: judge the overload in tests/setup.ts again').toEqual(SNAPSHOT_READERS);
        const planted = `declare module 'vitest' { interface Matchers<R, T> { toBeReceived: (expected: T) => R } }`;
        expect(membersReadingTheReceivedType(planted)).toEqual(
            expect.arrayContaining([
                'plain.toBeReceived: (expected: Brand) => void',
                'resolved.toBeReceived: (expected: Brand) => Promise<void>',
            ]),
        );
        expect(membersReadingTheReceivedType(planted)).toHaveLength(SNAPSHOT_READERS.length + 2);
    }, timeBudget(60_000));

    it('decides a reader by instantiation, so a mapped type over T or a conditional on T is seen', () => {
        // Each prints without the received type's name (`{ readonly __received?: ... }`, `any[]`), and each is checked
        // against the received type without the overload (TS2353, TS2345) and not with it.
        const planted = `declare module 'vitest' { interface Matchers<R, T> {
    toMatchPartialRow: (expected: { [K in keyof T]?: T[K] }) => R;
    toHaveBeenCalledWithTyped: (...args: T extends (...a: any[]) => any ? Parameters<T> : any[]) => R;
} }`;
        const found = membersReadingTheReceivedType(planted);
        expect(found).toEqual(
            expect.arrayContaining([
                'plain.toMatchPartialRow: (expected: { readonly __received?: true | undefined; }) => void',
                'plain.toHaveBeenCalledWithTyped: (...args: any[]) => void',
                'resolved.toMatchPartialRow: (expected: { readonly __received?: true | undefined; }) => Promise<void>',
                'resolved.toHaveBeenCalledWithTyped: (...args: any[]) => Promise<void>',
            ]),
        );
        expect(found).toHaveLength(SNAPSHOT_READERS.length + 4);
    }, timeBudget(60_000));

    it('reads every file that augments Vitest, so a reader declared outside tests/setup.ts is seen', () => {
        const roots = filesAugmentingVitest().map((f) => path.resolve(f));
        expect(roots).toContain(SETUP);
        // A file of the program, not the probe and not tests/setup.ts, that declares a reader.
        const elsewhere = { [path.join(ROOT, 'tests/helpers/__expect_reader_probe__.ts')]: `export {}; declare module 'vitest' { interface Matchers<R, T> { toBeElsewhere: (expected: T) => R } }` };
        expect(filesAugmentingVitest(elsewhere).map((f) => path.resolve(f))).toEqual([...roots, ...Object.keys(elsewhere)]);
        const found = membersReadingTheReceivedType('', elsewhere);
        expect(found).toEqual(
            expect.arrayContaining([
                'plain.toBeElsewhere: (expected: Brand) => void',
                'resolved.toBeElsewhere: (expected: Brand) => Promise<void>',
            ]),
        );
        expect(found).toHaveLength(SNAPSHOT_READERS.length + 2);
    }, timeBudget(60_000));

    it('is pinned to the Vitest version whose matchers were judged', () => {
        // On a Vitest upgrade: the test above re-judges the matchers; when it passes, move this pin.
        const { version } = JSON.parse(readFileSync(path.join(ROOT, 'node_modules/vitest/package.json'), 'utf8')) as { version: string };
        expect(version).toBe('5.1.2');
    });
});
