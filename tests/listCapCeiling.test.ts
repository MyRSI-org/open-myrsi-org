import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// No NEW `.limit()` above PostgREST's 1,000-row response ceiling
// =============================================================================
// PostgREST cuts every response at max-rows (1,000 by default) and says nothing: no error, no
// header the code reads. So `.limit(10_000)` returns 1,000 rows, and a saturation check against
// 10,000 (`rows.length >= cap`) can never fire. That one mistake produced, independently: the
// roster that silently lost every member past the 1,000th, config caps whose warn was
// unreachable, and the ~70 sites frozen below, each recorded for its module's owner (portal
// member counts, the intel target index and stats at 20,000, fleet at 10,000, diplomacy /
// alliances at 2,000-5,000, the low-stock scans, …).
//
// This is a RATCHET, modelled on KNOWN_UNCAPPED in tests/listQueryCaps.test.ts. It scans every
// `.limit(<expr>)` on an outer row set in lib/** and api/** (an embed-scoped `referencedTable`
// limit is not trimmed by max-rows and is skipped), resolves the expression's ceiling from its
// numeric literals and UPPER_CASE numeric constants, and fails on any site above 1,000 that is
// not frozen here — or on a frozen function that gained another. When you fix a site (page it,
// aggregate it in SQL, or bring the cap to ≤ 1,000), LOWER its count or delete its line: the
// frozen counts must equal the real ones, so the list can only shrink.
//
// The right fix is never a bigger number: page with a keyset or `.range()` loop that never takes
// a short page as the end (lib/db/users.ts readRosterWindow, lib/db/permissionHolders.ts), or
// answer in SQL. A limit AT the ceiling (1,000) is allowed — `rows.length >= 1000` fires then.
//
// Parsing honesty: comments are masked CRLF-safely (the Windows tree is CRLF — memory
// "crlf-breaks-source-scan-tests"); a limit fed only by a variable the scanner cannot resolve
// (`.limit(size)`) has no known ceiling and is not reported; `Math.min(x, CAP)` resolves to CAP
// (the ceiling it can reach). `describe('the scanner bites')` pins both directions on a fixture.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const POSTGREST_MAX_ROWS = 1000;

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...walk(full)); }
        else if (e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(full);
    }
    return out;
}

/** Blank comment bodies, keeping every offset and line break (CR and LF both survive). */
function maskComments(src: string): string {
    const out = src.split('');
    let i = 0;
    let str: string | null = null;
    while (i < src.length) {
        const c = src[i];
        const prev = src[i - 1];
        if (str) {
            if (c === str && prev !== '\\') str = null;
            i++; continue;
        }
        if (c === "'" || c === '"' || c === '`') { str = c; i++; continue; }
        if (c === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n' && src[i] !== '\r') { out[i] = ' '; i++; }
            continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            const stop = end === -1 ? src.length : end + 2;
            for (let k = i; k < stop; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
            i = stop; continue;
        }
        i++;
    }
    return out.join('');
}

/** `function f(`, `const f = (…) =>`, and dispatcher object keys (`'ns:act': async (`), in source order. */
function declIndex(src: string): Array<{ idx: number; name: string }> {
    const decls: Array<{ idx: number; name: string }> = [];
    const re = /^[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^[ \t]*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=>\n]*)?=>/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) decls.push({ idx: m.index, name: m[1] || m[2] });
    const keyRe = /^[ \t]*'([^'\n]+)'\s*:\s*(?:async\s*)?\(/gm;
    while ((m = keyRe.exec(src)) !== null) decls.push({ idx: m.index, name: m[1] });
    decls.sort((a, b) => a.idx - b.idx);
    return decls;
}
function enclosingFn(decls: Array<{ idx: number; name: string }>, idx: number): string {
    let best: string | null = null;
    for (const d of decls) {
        if (d.idx <= idx) best = d.name;
        else break;
    }
    return best ?? '<module>';
}

/** Numeric UPPER_CASE constants, per file: `const NAME = 1_000;` / `= 5 * 1000;` / `= OTHER + 1;`. */
function constTable(masked: string): Map<string, string> {
    const t = new Map<string, string>();
    for (const m of masked.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*(?::\s*number\s*)?=\s*([^;\r\n]+)/g)) t.set(m[1], m[2].trim());
    return t;
}

/**
 * The highest value the expression can ask for, or null when nothing in it resolves. Pure
 * arithmetic over numbers and resolved constants is evaluated exactly (`PAGE + 1` is 1,001);
 * anything else (`Math.min(n, CAP)`, `limit ?? D`) is bounded by the largest number in it.
 */
function ceilingOf(expr: string, lookup: (name: string) => string | undefined, depth = 0): number | null {
    if (depth > 4) return null;
    const resolved = expr.replace(/(?<![\w$.])([A-Z][A-Z0-9_]*)(?![\w$])/g, (whole, name: string) => {
        const def = lookup(name);
        if (def === undefined) return whole;
        const v = ceilingOf(def, lookup, depth + 1);
        return v === null ? whole : `(${v})`;
    }).replace(/(\d)_(?=\d)/g, '$1');
    if (/^[\d\s.+\-*/()]+$/.test(resolved)) {
        try {
            const v = Number(new Function(`return (${resolved});`)());
            return Number.isFinite(v) ? v : null;
        } catch { /* not arithmetic after all — fall through */ }
    }
    const nums = [...resolved.matchAll(/(?<![\w$.])(\d+(?:\.\d+)?)(?![\w$])/g)].map(x => Number(x[1]));
    return nums.length > 0 ? Math.max(...nums) : null;
}

interface Site { file: string; fn: string; line: number; ceiling: number; text: string }

function scanSource(raw: string, rel: string, globalConsts: Map<string, string>): { sites: Site[]; limits: number } {
    const src = maskComments(raw);
    const local = constTable(src);
    const lookup = (name: string) => local.get(name) ?? globalConsts.get(name);
    const decls = declIndex(src);
    const sites: Site[] = [];
    let limits = 0;
    for (const m of src.matchAll(/\.\s*limit\s*\(/g)) {
        const open = (m.index ?? 0) + m[0].length - 1;
        let depth = 0;
        let j = open;
        for (; j < src.length; j++) {
            if (src[j] === '(') depth++;
            else if (src[j] === ')') { depth--; if (depth === 0) break; }
        }
        const args = src.slice(open + 1, j);
        if (/referencedTable|foreignTable/.test(args)) continue;
        limits++;
        // The first argument only: `.limit(n, opts)`.
        let d = 0; let k = 0;
        for (; k < args.length; k++) {
            if ('([{'.includes(args[k])) d++;
            else if (')]}'.includes(args[k])) d--;
            else if (args[k] === ',' && d === 0) break;
        }
        const ceiling = ceilingOf(args.slice(0, k), lookup);
        if (ceiling === null || ceiling <= POSTGREST_MAX_ROWS) continue;
        const line = src.slice(0, m.index).split('\n').length;
        sites.push({ file: rel, fn: enclosingFn(decls, m.index ?? 0), line, ceiling, text: args.replace(/\s+/g, ' ').trim().slice(0, 60) });
    }
    return { sites, limits };
}

function scanRepo(): { sites: Site[]; limits: number; files: number } {
    const files = [...walk(path.join(repoRoot, 'lib')), ...walk(path.join(repoRoot, 'api'))];
    const masked = files.map(f => ({ f, raw: readFileSync(f, 'utf8') }));
    // A constant imported from another module resolves through the union; where two files
    // define one name differently, the larger value is kept (the ceiling can only be over-read).
    const global = new Map<string, string>();
    for (const { raw } of masked) {
        for (const [k, v] of constTable(maskComments(raw))) {
            const prev = global.get(k);
            if (prev === undefined) { global.set(k, v); continue; }
            const a = ceilingOf(prev, () => undefined); const b = ceilingOf(v, () => undefined);
            if (b !== null && (a === null || b > a)) global.set(k, v);
        }
    }
    const all: Site[] = [];
    let limits = 0;
    for (const { f, raw } of masked) {
        const rel = path.relative(repoRoot, f).replace(/\\/g, '/');
        const r = scanSource(raw, rel, global);
        all.push(...r.sites);
        limits += r.limits;
    }
    return { sites: all, limits, files: files.length };
}

// ---------------------------------------------------------------------------
// FROZEN. `file:function` → how many `.limit()` calls in it resolve above 1,000. Every line is
// a real, silent 1,000-row truncation today, recorded for its owner — NOT an endorsement. Fix
// the site and lower (or delete) its line; never add one.
// ---------------------------------------------------------------------------
const KNOWN_OVER_CEILING: Readonly<Record<string, number>> = {
    // ---- Platform admin: none left ----

    // ---- Academy: none left (its v16 reads page every fan-out) ----

    // ---- Alliances / diplomacy: none left ----

    //      facets, named recipients and the runoff seeding) ----

    // ---- Intelligence: none left (the v15 dossier, getDossier, was deleted with no caller) ----
};

const keyOf = (s: Site) => `${s.file}::${s.fn}`;
const tally = (sites: Site[]) => sites.reduce<Record<string, number>>((acc, s) => { acc[keyOf(s)] = (acc[keyOf(s)] ?? 0) + 1; return acc; }, {});

describe('the ratchet — no new .limit() above the 1,000-row response ceiling', () => {
    const scan = scanRepo();
    const now = tally(scan.sites);

    it('no site above 1,000 outside the frozen list, and no frozen function gained one', () => {
        const offenders = scan.sites
            .filter(s => (now[keyOf(s)] ?? 0) > (KNOWN_OVER_CEILING[keyOf(s)] ?? 0))
            .map(s => `${s.file}:${s.line} (${s.fn}) .limit(${s.text}) → ${s.ceiling}`);
        expect(offenders, 'PostgREST returns at most 1,000 rows per response and says nothing. Page the read (keyset / .range, never stopping on a short page) or answer in SQL — do not add a line to KNOWN_OVER_CEILING').toEqual([]);
    });

    it('the frozen list carries no slack — a fixed site must leave it (the list only shrinks)', () => {
        expect(now).toEqual(KNOWN_OVER_CEILING);
    });

    it('the scan is not vacuous: it read the data layer and found its limits', () => {
        expect(scan.files).toBeGreaterThan(150);
        expect(scan.limits).toBeGreaterThan(250);
    });
});

describe('the scanner bites (both directions, CRLF and LF)', () => {
    const fixture = [
        "const PAGE = 1_000;",
        "const BIG_CAP = 2_000;",
        "const SMALL_CAP: number = 500;",
        "// .limit(9000) in a comment is not a call",
        "/* .limit(8000) in a block comment either */",
        "export async function readsTooMuch(org: string) {",
        "    return supabase.from('t').select('id').eq('organization_id', org).limit(BIG_CAP);",
        "}",
        "async function asksOneOver() { return q.order('id').limit(PAGE + 1); }",
        "async function atTheCeiling() { return q.order('id').limit(PAGE); }",
        "async function clamped(n: number) { return q.limit(Math.min(Math.max(n ?? 50, 1), 5000)); }",
        "async function underCap() { return q.limit(SMALL_CAP); }",
        "async function unknown(size: number) { return q.limit(size); }",
        "async function embedOnly() { return q.limit(5000, { referencedTable: 'kids' }); }",
        "const handlers = {",
        "    'ns:act': async (p: unknown) => q.limit(10000),",
        "};",
    ];
    for (const [eol, label] of [['\n', 'LF'], ['\r\n', 'CRLF']] as const) {
        it(`finds exactly the four over-ceiling calls, attributed to their functions (${label})`, () => {
            const raw = fixture.join(eol);
            const { sites, limits } = scanSource(raw, 'fixture.ts', new Map());
            expect(sites.map(s => `${s.fn}=${s.ceiling}`)).toEqual([
                'readsTooMuch=2000', 'asksOneOver=1001', 'clamped=5000', 'ns:act=10000',
            ]);
            // Seven outer limits counted (the embed-scoped one is not an outer limit).
            expect(limits).toBe(7);
        });
    }

    it('the comment mask is live on a real CRLF-or-LF repo file (it strips something, keeps every offset)', () => {
        const raw = readFileSync(path.join(repoRoot, 'lib', 'db', 'permissionHolders.ts'), 'utf8');
        const masked = maskComments(raw);
        expect(masked.length).toBe(raw.length);
        expect(masked).not.toBe(raw);
        // That file mentions `.limit(2000)` in prose; it must not count as a call.
        expect(raw).toContain('.limit(2000)');
        expect(scanSource(raw, 'lib/db/permissionHolders.ts', new Map()).sites.filter(s => s.ceiling === 2000)).toEqual([]);
    });

    it('a constant defined in another module resolves through the union', () => {
        const { sites } = scanSource("async function f() { return q.limit(IMPORTED_CAP); }", 'x.ts', new Map([['IMPORTED_CAP', '10_000']]));
        expect(sites.map(s => s.ceiling)).toEqual([10_000]);
    });
});
