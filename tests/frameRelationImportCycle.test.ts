// @vitest-environment node
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The picture's relation rule (lib/db/support/frameRelation.ts) asks page readers from across the modules. lib/db.ts reaches
// the support module (departure -> support/gone -> question -> triage -> frames -> frameRelation), so a reader whose module
// reaches lib/db.ts, imported statically, closes a module cycle. A test that mocks a module on that cycle with importOriginal
// then binds the real one: tests/academyLessonTime.test.ts went red when frameRelation imported academy/reads/course.ts
// (course.ts -> wikiReading -> users -> ... -> lib/db.ts -> ... -> frameRelation). So a reader comes from a module that stays
// off the cycle (academy/reads/courseGate.ts) or is loaded when asked (events.ts). frameOrgs.ts's edge predates the reader
// kinds and is the one standing; any other edge that reaches back fails here. Parsed with the TypeScript parser: value
// imports and re-exports only (a type-only one is erased; import() is not static).
// =============================================================================

const ROOT = process.cwd();
const FRAME_RELATION = path.join(ROOT, 'lib/db/support/frameRelation.ts');
/** No edge back: the escalation that had one is not in this edition. */
const STANDING: string[] = [];

const deps = new Map<string, string[]>();

function valueSpecifiers(file: string): string[] {
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
    const out: string[] = [];
    for (const st of sf.statements) {
        if (ts.isImportDeclaration(st)) {
            const clause = st.importClause;
            if (clause?.isTypeOnly) continue;
            const named = clause?.namedBindings;
            if (clause && !clause.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly)) continue;
            if (ts.isStringLiteral(st.moduleSpecifier)) out.push(st.moduleSpecifier.text);
        } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
            if (st.isTypeOnly) continue;
            const named = st.exportClause;
            if (named && ts.isNamedExports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly)) continue;
            out.push(st.moduleSpecifier.text);
        }
    }
    return out;
}

function depsOf(file: string): string[] {
    const known = deps.get(file);
    if (known) return known;
    const out: string[] = [];
    for (const spec of valueSpecifiers(file)) {
        if (!spec.startsWith('.')) continue;
        const base = path.resolve(path.dirname(file), spec).replace(/\.js$/, '');
        const hit = [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find((c) => existsSync(c));
        if (hit) out.push(hit);
    }
    deps.set(file, out);
    return out;
}

function reaches(from: string, to: string): boolean {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length > 0) {
        const file = queue.shift()!;
        if (file === to) return true;
        for (const d of depsOf(file)) if (!seen.has(d)) { seen.add(d); queue.push(d); }
    }
    return false;
}

const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');

describe("the relation rule's readers close no module cycle", () => {
    it('no module frameRelation imports statically reaches it back', () => {
        const back = depsOf(FRAME_RELATION).filter((d) => reaches(d, FRAME_RELATION)).map(rel).sort();
        expect(back).toEqual(STANDING);
    }, timeBudget(30_000));

    it("courseGate reaches neither course.ts, the Wiki's reading nor frameRelation, and events.ts is never imported statically", () => {
        const gate = path.join(ROOT, 'lib/db/academy/reads/courseGate.ts');
        expect(depsOf(FRAME_RELATION).map(rel)).toContain('lib/db/academy/reads/courseGate.ts');
        expect(depsOf(FRAME_RELATION).map(rel)).not.toContain('lib/db/events.ts');
        expect(reaches(gate, path.join(ROOT, 'lib/db/academy/reads/course.ts'))).toBe(false);
        expect(reaches(gate, path.join(ROOT, 'lib/db/wikiReading.ts'))).toBe(false);
        expect(reaches(gate, FRAME_RELATION)).toBe(false);
    }, timeBudget(30_000));
});
