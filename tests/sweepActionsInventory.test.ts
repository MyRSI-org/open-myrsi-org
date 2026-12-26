// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// =============================================================================
//
//   sweep_actions     written by lib/db/sweeps/** (the log writer, the pruner), read ONLY by
//                     lib/db/platform.ts (the health strip's two head counts and last-at).
//   government_clock  read and written ONLY by lib/db/sweeps/** (the runner's watch row, the
//                     switch's pause).
//
// A structural inventory, not a word pin: it finds every `.from(<table>)` CALL in server and client
// code (comments stripped, CRLF-safe) and every string literal naming either table, and requires
// each to sit in the allowed files. A new reader — a query subset, an RPC, a component — fails here.
// =============================================================================

const ROOT = process.cwd();
const SCAN_DIRS = ['lib', 'api', 'components', 'contexts', 'hooks', 'services', 'scripts'];
const SCAN_FILES = ['server.ts', 'App.tsx', 'index.tsx', 'types.ts'];
const EXT = /\.(ts|tsx|mjs|js)$/;

function walk(dir: string, out: string[]): void {
    let entries: string[];
    try { entries = readdirSync(path.join(ROOT, dir)); } catch { return; }
    for (const e of entries) {
        const rel = `${dir}/${e}`;
        const st = statSync(path.join(ROOT, rel));
        if (st.isDirectory()) walk(rel, out);
        else if (EXT.test(e)) out.push(rel);
    }
}

const files: string[] = [];
for (const d of SCAN_DIRS) walk(d, files);
for (const f of SCAN_FILES) { try { statSync(path.join(ROOT, f)); files.push(f); } catch { /* absent */ } }

/** Block and line comments out, CRLF-safe (a `$`-anchored stripper is a no-op on CRLF). */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n\r]*/g, '');

function sites(table: string): { calls: string[]; literals: string[] } {
    const call = new RegExp(`\\.from\\(\\s*(['"\`])${table}\\1\\s*\\)`);
    const literal = new RegExp(`(['"\`])${table}\\1`);
    const calls: string[] = [];
    const literals: string[] = [];
    for (const f of files) {
        const src = stripComments(readFileSync(path.join(ROOT, f), 'utf8'));
        if (call.test(src)) calls.push(f);
        if (literal.test(src)) literals.push(f);
    }
    return { calls: calls.sort(), literals: literals.sort() };
}

const inSweeps = (f: string) => f.startsWith('lib/db/sweeps/');
/** Files that name a table without reading it: generated types, the export spec (which EXCLUDES both). */
const NAMES_ONLY = new Set(['lib/database.types.ts', 'lib/db/exportColumns.ts']);

describe('sweep_actions — written by the sweeps, read only by the health strip', () => {
    const { calls, literals } = sites('sweep_actions');

    it('every .from(\'sweep_actions\') is in lib/db/sweeps/** or lib/db/platform.ts', () => {
        expect(calls.filter((f) => !inSweeps(f) && f !== 'lib/db/platform.ts')).toEqual([]);
    });

    it('no other file even names the table (a const-built .from() would dodge the call check)', () => {
        expect(literals.filter((f) => !inSweeps(f) && f !== 'lib/db/platform.ts' && !NAMES_ONLY.has(f))).toEqual([]);
    });

    it('vacuity: the scan finds the writer, the pruner and the reader', () => {
        expect(calls).toEqual(expect.arrayContaining(['lib/db/sweeps/log.ts', 'lib/db/sweeps/retention.ts']));
        expect(files.length).toBeGreaterThan(500);
    });
});

describe('government_clock — the runner\'s alone', () => {
    const { calls, literals } = sites('government_clock');

    it('every .from(\'government_clock\') is in lib/db/sweeps/**', () => {
        expect(calls.filter((f) => !inSweeps(f))).toEqual([]);
        expect(literals.filter((f) => !inSweeps(f) && !NAMES_ONLY.has(f))).toEqual([]);
    });

    it('vacuity: the watch row module is found', () => {
        expect(calls).toContain('lib/db/sweeps/watch.ts');
    });
});

describe('the scanner bites', () => {
    it('finds a call through quotes and whitespace, and ignores one in a comment (LF and CRLF)', () => {
        const call = /\.from\(\s*(['"`])sweep_actions\1\s*\)/;
        expect(call.test(stripComments("x.from( 'sweep_actions' )"))).toBe(true);
        expect(call.test(stripComments('x.from("sweep_actions")'))).toBe(true);
        expect(call.test(stripComments("// x.from('sweep_actions')\r\ny();"))).toBe(false);
        expect(call.test(stripComments("/* x.from('sweep_actions') */"))).toBe(false);
        // Against a real file: comments really are stripped.
        const real = readFileSync(path.join(ROOT, 'lib/db/sweeps/log.ts'), 'utf8');
        expect(stripComments(real).length).toBeLessThan(real.length);
    });
});
