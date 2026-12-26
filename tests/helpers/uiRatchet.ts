import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/**
 * The UI ratchets' shared parts: the files they count, the string literals a file's classes live in, and the ledger rule.
 * A ledger is a per-file count frozen on a day; a file's count may never rise above its frozen number and a file not in
 * the ledger counts 0. A count that falls is fine and is never a failure (no "ledger is stale"): whoever lowers one may
 * lower its line, and the next freeze does.
 *
 * To freeze again (after a wave of lanes lowers counts): UI_RATCHET_FREEZE=1 with the ratchet test files; each writes its
 * census over its ledger, and the diff is the review.
 */

export const REPO = join(__dirname, '..', '..');
const LEDGER_DIR = join(REPO, 'tests', 'fixtures', 'uiRatchets');

export type Census = Record<string, number>;

const walk = (dir: string, rel: string, out: string[]): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = `${rel}/${entry.name}`;
        if (entry.isDirectory()) walk(join(dir, entry.name), path, out);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path);
    }
};

/** The client tree the ratchets count: every .ts and .tsx under components/, and the root's own .tsx files. Repo-relative, `/`. */
export function clientFiles(): string[] {
    const out: string[] = [];
    walk(join(REPO, 'components'), 'components', out);
    for (const entry of readdirSync(REPO, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.tsx')) out.push(entry.name);
    }
    return out.sort();
}

export const readSource = (file: string): string => readFileSync(join(REPO, file), 'utf8');

/**
 * The string literals of a source in groups, read by the TypeScript parser (never a hand tokenizer: an apostrophe in JSX
 * text, a URL or a template nested in a template must not move a count). A '…', "…" or `…` without a substitution is a group
 * of one. A template with substitutions is one group: first its static text as ONE literal (each `${…}` read as a space, so
 * classes either side of one still share a literal), then every literal inside its `${…}`s, nested templates' own included.
 * The group is what one className builds, so a glyph class anywhere in it makes the whole of it a glyph. JSX text and
 * comments are not literals. A .ts file parses as TypeScript and anything else as TSX. Deterministic, as a frozen count needs.
 */
export function literalGroups(src: string, file = 'source.tsx'): string[][] {
    const kind = /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, kind);
    const groups: string[][] = [];
    const collect = (node: ts.Node, into: string[]): void => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) into.push(node.text);
        else if (ts.isTemplateExpression(node)) into.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' '));
        ts.forEachChild(node, (child) => collect(child, into));
    };
    const visit = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) groups.push([node.text]);
        else if (ts.isTemplateExpression(node)) {
            const group: string[] = [];
            collect(node, group);
            groups.push(group);
        } else ts.forEachChild(node, visit);
    };
    visit(sf);
    return groups;
}

/** Every literal of a source, ungrouped (see `literalGroups`). */
export const stringLiterals = (src: string, file?: string): string[] => literalGroups(src, file).flat();

/** A literal's class tokens. */
export const classTokens = (literal: string): string[] => literal.split(/\s+/).filter(Boolean);

/** A token without its variants (`md:`, `hover:`, `[&>*]:`) and its important mark: the utility itself. */
export function utilityOf(token: string): string {
    let depth = 0;
    let cut = 0;
    for (let i = 0; i < token.length; i++) {
        const c = token[i];
        if (c === '[' || c === '(') depth++;
        else if (c === ']' || c === ')') depth--;
        else if (c === ':' && depth === 0) cut = i + 1;
    }
    return token.slice(cut).replace(/^!/, '').replace(/!$/, '');
}

/** One count per file over the client tree, keeping only the files that count more than 0. `count` gets the file's path
 *  to hand to `stringLiterals` (a .ts file parses as TypeScript). */
export function censusOf(count: (src: string, file: string) => number, include: (file: string) => boolean = () => true): Census {
    const census: Census = {};
    for (const file of clientFiles()) {
        if (!include(file)) continue;
        const n = count(readSource(file), file);
        if (n > 0) census[file] = n;
    }
    return census;
}

/** The files over their frozen count, in words; a file not in the ledger is frozen at 0. Never says a ledger is stale. */
export function overLedger(census: Census, ledger: Census, what: string): string[] {
    return Object.entries(census)
        .filter(([file, n]) => n > (ledger[file] ?? 0))
        .map(([file, n]) => `${file}: ${n} ${what}, frozen at ${ledger[file] ?? 0}`);
}

export const freezing = (): boolean => process.env.UI_RATCHET_FREEZE === '1';

export function readLedger<T>(name: string): T {
    const path = join(LEDGER_DIR, `${name}.json`);
    if (!existsSync(path)) throw new Error(`the ${name} ledger is missing (tests/fixtures/uiRatchets/${name}.json)`);
    return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Writes a census over its ledger, keys sorted, one file a line. Only under UI_RATCHET_FREEZE=1. */
export function writeLedger(name: string, value: unknown): void {
    if (!freezing()) throw new Error('writeLedger runs only under UI_RATCHET_FREEZE=1');
    const sorted = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v);
    writeFileSync(join(LEDGER_DIR, `${name}.json`), `${JSON.stringify(sorted(value), null, 2)}\n`);
}
