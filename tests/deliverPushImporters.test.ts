import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// `deliverPush` (lib/pushTransport.ts) is the raw sender. notify() (lib/db/notifications.ts) and the quiet-hours release
// (lib/db/notificationHolds.ts), whose one summary push deliberately has no bell row of its own. Every module file is
// parsed and every way of reaching the export is looked for: a named import (renamed or not), a namespace or default
// import, a re-export, a dynamic import() or require() of the module. A type-only import reaches nothing.
// =============================================================================

const ROOT = join(__dirname, '..');
const SCAN_DIRS = ['components', 'contexts', 'hooks', 'services', 'utils', 'lib', 'api', 'scripts'];
const SCAN_ROOT = /^[A-Za-z]+\.(?:ts|tsx|mts|mjs|js)$/;
const TRANSPORT = 'lib/pushTransport.ts';
const ALLOWED = ['lib/db/notificationHolds.ts', 'lib/db/notifications.ts'];

const isTransport = (spec: string): boolean => /(?:^|\/)pushTransport(?:\.js|\.ts)?$/.test(spec);

/** How this source reaches deliverPush, if it does: one line per way. */
function reachesDeliverPush(fileName: string, src: string): string[] {
    if (!src.includes('pushTransport')) return [];
    const kind = /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.m?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, kind);
    const ways: string[] = [];
    const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && isTransport(n.moduleSpecifier.text)) {
            const clause = n.importClause;
            if (clause && !clause.isTypeOnly) {
                if (clause.name) ways.push('default import');
                const b = clause.namedBindings;
                if (b && ts.isNamespaceImport(b)) ways.push('namespace import');
                if (b && ts.isNamedImports(b)) {
                    for (const el of b.elements) {
                        if (!el.isTypeOnly && (el.propertyName ?? el.name).text === 'deliverPush') ways.push('named import');
                    }
                }
            }
        }
        if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && isTransport(n.moduleSpecifier.text) && !n.isTypeOnly) {
            const c = n.exportClause;
            if (!c || ts.isNamespaceExport(c)) ways.push('re-export of everything');
            else for (const el of c.elements) if (!el.isTypeOnly && (el.propertyName ?? el.name).text === 'deliverPush') ways.push('re-export');
        }
        if (ts.isCallExpression(n)) {
            const arg = n.arguments[0];
            const dynamic = n.expression.kind === ts.SyntaxKind.ImportKeyword;
            const required = ts.isIdentifier(n.expression) && n.expression.text === 'require';
            if ((dynamic || required) && arg && ts.isStringLiteralLike(arg) && isTransport(arg.text)) ways.push(dynamic ? 'dynamic import' : 'require');
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return ways;
}

function files(dir: string, out: string[] = []): string[] {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') files(p, out); }
        else if (/\.(?:tsx?|mts|mjs|js)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
    }
    return out;
}

const rel = (p: string): string => relative(ROOT, p).split(sep).join('/');

describe('only the spine reaches deliverPush', () => {
    it('the importers are exactly notify() and the quiet-hours release', () => {
        const scanned = [
            ...SCAN_DIRS.flatMap((d) => files(join(ROOT, d))),
            ...readdirSync(ROOT).filter((f) => SCAN_ROOT.test(f)).map((f) => join(ROOT, f)),
        ];
        expect(scanned.length).toBeGreaterThan(100);
        const reaching = scanned
            .map(rel)
            .filter((f) => f !== TRANSPORT)
            .filter((f) => reachesDeliverPush(f, readFileSync(join(ROOT, f), 'utf8')).length > 0)
            .sort();
        expect(reaching).toEqual(ALLOWED);
    }, timeBudget(60_000));
});

describe('the detector sees every way in', () => {
    const cases: Array<[string, string]> = [
        ['a named import', "import { deliverPush } from '../pushTransport.js';"],
        ['a renamed import', "import { deliverPush as send } from './lib/pushTransport';"],
        ['a namespace import', "import * as transport from '../../lib/pushTransport.js';"],
        ['a re-export', "export { deliverPush } from '../pushTransport.js';"],
        ['a re-export of everything', "export * from '../pushTransport.js';"],
        ['a dynamic import', "const m = await import('../pushTransport.js'); m.deliverPush([1], p);"],
        ['a require', "const { deliverPush } = require('../pushTransport.js');"],
    ];
    it.each(cases)('%s', (_label, src) => {
        expect(reachesDeliverPush('lib/db/x.ts', src).length).toBeGreaterThan(0);
    });

    it('a type-only import, or the profile loader alone, reaches nothing', () => {
        expect(reachesDeliverPush('lib/db/x.ts', "import type { PushPayload } from '../pushTransport.js';")).toEqual([]);
        expect(reachesDeliverPush('lib/db/x.ts', "import { type PushPayload, loadRecipientProfiles } from '../pushTransport.js';")).toEqual([]);
        expect(reachesDeliverPush('lib/db/x.ts', "import { deliverPush } from '../somethingElse.js';")).toEqual([]);
    });
});
