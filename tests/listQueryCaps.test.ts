// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mergeOperationDetail } from '../components/views/operations/mergeOperationDetail';
import type { HydratedOperation } from '../types';
import { timeBudget } from './helpers/timeBudget';

// WHY THIS INVARIANT MATTERS
// --------------------------
// Every list/audit/feed read needs an explicit `.limit(N)` (with an `.order(...)`, so
// the window is deterministic) and any caller-supplied paging must be clamped
// server-side. The reason is not tidiness — the service-role client bypasses RLS and
// runs on ONE shared connection pool for every tenant, so an uncapped multi-embed scan
// is a lever any permitted member can pull to degrade the whole platform, and several
// of these reads re-run on every realtime refetch (N+1 in the number of connected
// clients).
//
// The failure mode is silent and additive: an uncapped read never errors, it just gets
// slower as the table grows, and the next feature adds another one next to it. Without
// a gate, the same debt reaccumulates one query at a time.
//
// So this file SCANS THE SOURCE of the data layer for supabase read chains that return
// a list and terminate with no bound on the OUTER row set, and diffs the result against
// KNOWN_UNCAPPED below. Two properties follow: the remaining debt is documented in one
// readable place, and a NEW uncapped list query fails the build.
//
// SCAN SCOPE: `lib/db/**.ts`, PLUS the `lib/db.ts` barrel.
// The barrel is not a directory-walk accident:
//   * the barrel is not a re-export shim — it owns getMainState / getRequestsState /
//     getAnnouncementsState / getDiscordState / getWarrantsState / getExternalToolsState,
//     i.e. the boot bundle and the most member-reachable list reads in the product. It
//     sits one directory up from `lib/db/`, so a directory walk alone leaves the
//     highest-traffic reads in the repo invisible to this guard.

// `scans the barrel, not just the directory` below pins it so the scope cannot silently narrow again.
//
// STILL OUT OF SCOPE, deliberately and named so it is not mistaken for coverage: api/query.ts holds one uncapped `.in('key',
// [...])` settings read (api/index.ts' went to lib/db/publicCaches.ts readDocumentSettings, capped at its three keys). It is
// literal-bounded and low-risk.
//
// WHAT COUNTS AS A CAP — and the trap this guard exists to not fall into.
// `.limit(N)` bounds the outer row set. `.limit(N, { referencedTable: 'x' })` bounds an
// EMBEDDED CHILD COLLECTION and leaves the outer row set completely unbounded; the two
// read almost identically at a glance and the second one is now in this repo
// (lib/db/ops.ts caps the operation_log_entries embed that way). Treating it as a cap
// would mean the first person to copy that idiom onto a list read that also needs an
// outer bound gets a green build. So an embed-scoped limit does NOT satisfy the outer
// requirement, and `no uncapped read is disguised by an embed-only limit` reports those
// separately — that test is deliberately NOT satisfiable by editing KNOWN_UNCAPPED.
//
// PARSING HONESTY. A regex cannot reliably parse a multi-line fluent chain, so this
// uses a small hand-written chain walker (comment-masking + balanced-bracket scan) and
// deliberately trades coverage for precision — FEWER FALSE POSITIVES beats total
// coverage, because a gate that cries wolf gets deleted. Known, accepted blind spots:
//   * a chain whose `.select()` is added later via a builder variable rather than in
//     the initial `supabase.from(...)` chain is skipped entirely;
//   * a builder variable that gets a cap applied through an expression this walker
//     can't attribute (`await (cond ? q.eq(x) : q.is(y)).maybeSingle()`) is treated as
//     capped rather than reported;
//   * a `.limit()` reached only through a helper (`applyPaging(q)`) is invisible in
//     BOTH directions — it is neither credited nor reported;
//   * PostgREST embeds are only inspected for their own `.limit(..., referencedTable)`;
//     an embed with no limit at all is not reported, because the walker cannot tell a
//     to-one embed from a to-many one by reading the select string;
//   * writes (`insert`/`update`/`upsert`/`delete`) are out of scope;
//   * only `supabase.` / `sb.` receivers are recognised.
// `describe('the scanner itself bites')` below pins the walker against an inline
// fixture in BOTH directions, and the corpus-size assertions fail if the scan stops
// matching — so this file cannot silently degrade into a no-op that always passes.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const DB_DIR = path.join(repoRoot, 'lib', 'db');
const DB_BARREL = path.join(repoRoot, 'lib', 'db.ts');

// ---------------------------------------------------------------------------
// Source-scan machinery
// ---------------------------------------------------------------------------

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
}

/** The barrel FIRST, then the feature modules. */
function scanTargets(): string[] {
    return [DB_BARREL, ...walk(DB_DIR)];
}

/**
 * Blank out comment BODIES while preserving every byte offset and newline, so line
 * numbers stay true and a `.limit(` mentioned in prose ("capped at 100") cannot be
 * mistaken for a real call. String literals are left intact — the select column list
 * is a string and we need to read it.
 */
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
            while (i < src.length && src[i] !== '\n') { out[i] = ' '; i++; }
            continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            const end = src.indexOf('*/', i + 2);
            const stop = end === -1 ? src.length : end + 2;
            for (let k = i; k < stop; k++) if (out[k] !== '\n') out[k] = ' ';
            i = stop; continue;
        }
        i++;
    }
    return out.join('');
}

/**
 * Given the index of an opening bracket, return the index just PAST its match.
 * Tracks (), [], {}, all three string forms and `${}` interpolation, so a bracket or
 * quote nested inside a select string can't terminate the scan early. -1 if unbalanced.
 */
function skipBalanced(src: string, open: number): number {
    let depth = 0;
    let str: string | null = null;
    const tmpl: number[] = [];
    for (let i = open; i < src.length; i++) {
        const c = src[i];
        const prev = src[i - 1];
        if (str) {
            if (c === str && prev !== '\\') str = null;
            else if (str === '`' && c === '{' && prev === '$') { tmpl.push(depth); str = null; depth++; }
            continue;
        }
        if (c === "'" || c === '"' || c === '`') { str = c; continue; }
        if (c === '(' || c === '[' || c === '{') { depth++; continue; }
        if (c === ')' || c === ']' || c === '}') {
            if (c === '}' && tmpl.length && depth - 1 === tmpl[tmpl.length - 1]) {
                tmpl.pop(); depth--; str = '`'; continue; // back into the template string
            }
            depth--;
            if (depth === 0) return i + 1;
        }
    }
    return -1;
}

const skipWs = (s: string, i: number): number => {
    while (i < s.length && /\s/.test(s[i])) i++;
    return i;
};

interface Chain { methods: string[]; args: Record<string, string[]>; end: number }

/** Walk a fluent `.a(...).b(...)` chain from `i` (the index just past the receiver). */
function walkChain(src: string, i: number): Chain {
    const methods: string[] = [];
    const args: Record<string, string[]> = {};
    let cur = i;
    for (;;) {
        let j = skipWs(src, cur);
        if (src[j] === '?' && src[j + 1] === '.') j += 1;   // optional chaining
        if (src[j] !== '.') break;
        j = skipWs(src, j + 1);
        const name = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(j, j + 40))?.[0];
        if (!name) break;
        const k = skipWs(src, j + name.length);
        if (src[k] !== '(') break;                          // property access, not a call
        const after = skipBalanced(src, k);
        if (after === -1) break;
        methods.push(name);
        (args[name] ||= []).push(src.slice(k + 1, after - 1));
        cur = after;
    }
    return { methods, args, end: cur };
}

/**
 * Top-level + nested `function foo(`, `const foo = (…) =>`, and OBJECT-LITERAL ARROW
 * KEYS (`'platform:scan_client_roles': async (…) => {`) — in source order.
 *
 * The third form exists. Its 154 handlers are quoted keys in one exported object
 * literal, which matches neither of the first two patterns, so without it enclosingFn()
 * walks BACKWARDS past the whole map and attributes every read in the file to the last
 * plain `function` above it. Concretely: all 23 portal reads came back as
 * `assertPlatformExportAllowed`, collapsing seven distinct `organizations` reads onto
 * ONE allowlist key — which would silently defeat both the key-based allowlist and the
 * ratchet's "a second uncapped read inside an already-listed function" backstop.
 *
 * Verified not to change a single key in lib/db/** or the barrel (no uncapped read in
 * those files sits under a quoted object key); `attributes a read to its ACTION KEY`
 * below pins the behaviour against the fixture.
 */
function declIndex(src: string): Array<{ idx: number; name: string }> {
    const decls: Array<{ idx: number; name: string }> = [];
    const re = /^[ \t]*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^[ \t]*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=>\n]*)?=>/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) decls.push({ idx: m.index, name: m[1] || m[2] });
    // Dispatcher action keys. Separate pass, so the two regexes can't fight over
    // alternation order; the sort below restores source order across both.
    const keyRe = /^[ \t]*'([^'\n]+)'\s*:\s*(?:async\s*)?\(/gm;
    let k: RegExpExecArray | null;
    while ((k = keyRe.exec(src)) !== null) decls.push({ idx: k.index, name: k[1] });
    // enclosingFn() breaks out of its loop on the first decl PAST the read, so the
    // combined list must be index-ascending. The original single-regex pass was
    // ascending for free; two passes are not.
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

const WRITE_METHODS = new Set(['insert', 'update', 'upsert', 'delete', 'rpc']);
/** Terminators that bound the OUTER row set on their own. `limit` is NOT here — see below. */
const ROW_CAP_METHODS = new Set(['range', 'single', 'maybeSingle', 'csv', 'explain']);
const CAP_CALL_RE = /\.\s*(?:limit|range|single|maybeSingle|csv)\s*\(/g;
/**
 * A `.limit()` carrying `referencedTable` (or its deprecated alias `foreignTable`)
 * applies to an EMBEDDED child collection, not to the rows the query returns. It is a
 * real and necessary cap — it is just not THIS cap, and crediting it would let an
 * unbounded outer list read look bounded.
 */
const EMBED_SCOPED_LIMIT = /referencedTable|foreignTable/;

/**
 * Query "shape", derived mechanically from the filters the walker can attribute to the
 * chain — INCLUDING filters applied later through a builder variable, which is the
 * common form in this codebase (`let q = supabase.from(x).select(y); if (orgId) q =
 * q.eq('organization_id', orgId);`). Attributing only the initial chain silently
 * mislabels every one of those as UNFILTERED, which is how a whole-tenant read ends up
 * filed under "platform-owned reference tables".
 *
 * NOT A SECURITY CLAIM and not a reachability claim: it is how the allowlist below is
 * grouped, and it lets the per-shape ceilings notice a read that LOSES its bound (e.g.
 * an `.in(ids)` filter being replaced by an org filter). A filter applied through an
 * expression the walker cannot attribute still lands in UNFILTERED, so read the bucket
 * as "no filter this scanner could see", never as "no filter".
 */
type Shape = 'IN-BOUNDED' | 'ORG-SCOPED' | 'PARENT-EQ' | 'UNFILTERED';

interface Finding {
    file: string; line: number; table: string; fn: string; shape: Shape; key: string;
    snippet: string;
    /** True when the chain HAS a `.limit()` but every one of them is embed-scoped. */
    embedOnlyLimit: boolean;
}
interface ScanResult { findings: Finding[]; parsed: number; capped: number; builderUncertain: number }

function scanSource(raw: string, rel: string): ScanResult {
    const src = maskComments(raw);
    const rawLines = raw.split(/\r?\n/);
    const decls = declIndex(src);
    const findings: Finding[] = [];
    let parsed = 0, capped = 0, builderUncertain = 0;

    const headRe = /\b(?:supabase|sb)\s*\.\s*from\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = headRe.exec(src)) !== null) {
        const open = m.index + m[0].length - 1;
        const afterFrom = skipBalanced(src, open);
        if (afterFrom === -1) continue;
        const table = /['"`]([^'"`]+)['"`]/.exec(src.slice(open + 1, afterFrom - 1))?.[1] ?? '<dynamic>';
        const chain = walkChain(src, afterFrom);
        const methods = new Set(chain.methods);
        // Mutable copy: builder-applied calls are merged in below so BOTH the cap test
        // and the shape derivation see the same set of calls.
        const args: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(chain.args)) args[k] = [...v];

        // Reads only: a chain with no .select() returns no rows to a client, and a
        // write's returned rows are bounded by what it wrote.
        if (!methods.has('select')) continue;
        if ([...methods].some(x => WRITE_METHODS.has(x))) continue;
        parsed++;

        /** Outer-row bound only: an embed-scoped `.limit()` deliberately does not count. */
        const outerCapped = (): boolean =>
            (args.limit || []).some(a => !EMBED_SCOPED_LIMIT.test(a))
            || [...methods].some(x => ROW_CAP_METHODS.has(x))
            || /head\s*:\s*true/.test((args.select || []).join(' '));

        // Wrapper form: `applyRule(supabase.from(...)…, rule).order(..).limit(..)`, a helper that adds filters to the
        // builder it is handed and returns it. When the chain is the wrapper's FIRST argument (an opening paren right
        // before it, then `,` or `)` right after it), the calls chained onto the wrapper's result apply to the same
        // read, so they are merged in, up to three wrappers deep (`withRule(withRule(…))`). Only a cap ON the wrapper's
        // result is credited: `safeFetch(supabase.from(…)…, [], 'x')` has nothing chained after it and stays reported.
        let exprStart = m.index;
        let exprEnd = chain.end;
        let lifted = false;
        for (let lift = 0; lift < 3; lift++) {
            let s0 = exprStart;
            while (s0 > 0 && /[\w$.]/.test(src[s0 - 1])) s0--;                // a receiver prefix (`db.supabase`)
            let p = s0 - 1;
            while (p >= 0 && /\s/.test(src[p])) p--;
            if (src[p] !== '(') break;
            const nextCh = src[skipWs(src, exprEnd)];
            if (nextCh !== ',' && nextCh !== ')') break;
            const close = skipBalanced(src, p);
            if (close === -1) break;
            const outer = walkChain(src, close);
            for (const x of outer.methods) methods.add(x);
            for (const [k, v] of Object.entries(outer.args)) (args[k] ||= []).push(...v);
            let callee = p;
            while (callee > 0 && /[\w$.]/.test(src[callee - 1])) callee--;
            exprStart = callee;
            exprEnd = outer.end;
            lifted = true;
        }

        // `.select('id', { count: 'exact', head: true })` fetches a count, not rows.
        let isCapped = outerCapped();

        // Builder-variable form: `let q = supabase.from(...)…` then `q = q.order(..).limit(..)`.
        // Look at the rest of the enclosing function for calls applied to the variable or
        // to any alias transitively derived from it. A wrapped chain's variable holds the wrapper's result.
        const declAt = lifted ? exprStart : m.index;
        const before = src.slice(Math.max(0, declAt - 120), declAt);
        const varName = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=\s*$|([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
        const builder = varName ? (varName[1] || varName[2]) : null;
        let uncertain = false;
        if (!isCapped && builder) {
            const boundary = /\n(?:export\s|async\s+function\s|function\s)/g;
            boundary.lastIndex = exprEnd;
            const end = boundary.exec(src)?.index ?? src.length;
            const region = src.slice(exprEnd, end);

            const tracked = new Set([builder]);
            for (let pass = 0; pass < 3; pass++) {
                const aliasRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=\s*([^;]*)/g;
                let a: RegExpExecArray | null;
                while ((a = aliasRe.exec(region)) !== null) {
                    for (const t of tracked) {
                        if (new RegExp(`\\b${t}\\b`).test(a[2])) { tracked.add(a[1]); break; }
                    }
                }
            }
            for (const name of tracked) {
                const useRe = new RegExp(`\\b${name}\\s*\\??\\.`, 'g');
                let u: RegExpExecArray | null;
                while ((u = useRe.exec(region)) !== null) {
                    const dot = region.indexOf('.', u.index + name.length);
                    const applied = walkChain(region, dot);
                    for (const x of applied.methods) methods.add(x);
                    for (const [k, v] of Object.entries(applied.args)) (args[k] ||= []).push(...v);
                }
            }
            isCapped = outerCapped();

            // A cap applied to a parenthesised expression built from the tracked
            // builder — e.g. `await (cond ? q.eq(a) : q.is(b)).maybeSingle()`. Not
            // attributable to a variable, so treat it as capped rather than report it.
            if (!isCapped) {
                CAP_CALL_RE.lastIndex = 0;
                let c: RegExpExecArray | null;
                while ((c = CAP_CALL_RE.exec(region)) !== null) {
                    const stmtStart = Math.max(region.lastIndexOf(';', c.index), region.lastIndexOf('{', c.index));
                    const stmt = region.slice(stmtStart + 1, c.index);
                    if ([...tracked].some(t => new RegExp(`\\b${t}\\b`).test(stmt))) { uncertain = true; break; }
                }
            }
        }
        if (isCapped) { capped++; continue; }
        if (uncertain) { builderUncertain++; continue; }

        const fn = enclosingFn(decls, m.index);
        const eqArgs = (args.eq || []).join(' | ');
        const shape: Shape =
            methods.has('in') ? 'IN-BOUNDED'
                : /organization_id/.test(eqArgs) ? 'ORG-SCOPED'
                    : (args.eq || args.or) ? 'PARENT-EQ'
                        : 'UNFILTERED';
        const line = src.slice(0, m.index).split('\n').length;
        findings.push({
            file: rel, line, table, fn, shape,
            key: `${rel}::${fn}::${table}`,
            snippet: (rawLines[line - 1] || '').trim().slice(0, 100),
            embedOnlyLimit: (args.limit || []).length > 0,
        });
    }
    return { findings, parsed, capped, builderUncertain };
}

function scanDbLayer(): ScanResult {
    const all: ScanResult = { findings: [], parsed: 0, capped: 0, builderUncertain: 0 };
    for (const file of scanTargets()) {
        const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
        const r = scanSource(readFileSync(file, 'utf8'), rel);
        all.findings.push(...r.findings);
        all.parsed += r.parsed;
        all.capped += r.capped;
        all.builderUncertain += r.builderUncertain;
    }
    return all;
}

// ---------------------------------------------------------------------------
// THE ALLOWLIST — the list reads in the data layer that are still deliberately uncapped.
//
// Key is `<file>::<enclosing function>::<table>` (line numbers would churn on every
// edit above them). ADDING A KEY HERE IS A DELIBERATE DEBT DECISION, not the way to
// make a red build green: the default answer for a new list read is `.order(...)` +
// `.limit(N)` sized above the largest plausible real result. Removing a key is always
// safe — capping a read makes its entry stale, and the staleness test then tells you
// to delete the line.
//
// HOW MUCH TO TRUST THIS REGISTER. The group headers state ONLY what the scanner's
// mechanical shape proves about the row bound — that much is checked on every run and
// cannot rot. Everything else is hand research at a point in time:
//   * "platform-admin only" claims were verified by grepping each reader's callers and
//     confirming an `assertPlatformAdmin()` on the portal action. That is a snapshot,
//     not an invariant — nothing re-checks it, and adding a second caller does not
//     invalidate the line.
//   * DEBT markers say "this is member-reachable and grows with tenant activity"; their
//     absence means "not investigated", NOT "safe".
// Treat every line as debt; treat the annotations as leads, not guarantees.
//
// ---------------------------------------------------------------------------
const KNOWN_UNCAPPED: ReadonlySet<string> = new Set([

    // ---- UNFILTERED (16 findings / 16 keys) ----
    // No filter the scanner could attribute — structurally the worst shape here.
    //
    // The previous version of this comment claimed the whole group was unreachable from
    // a tenant member's request. That was FALSE, and the falsification is the first
    // entry below, so it is called out rather than averaged away:
    //
    //   * getPlatformSettings::platform_settings is reached on the UNAUTHENTICATED
    //     paths — SSR meta injection (api/index.ts) and the public news/roadmap
    //     endpoints (api/public.ts) — i.e. by anyone, with no session at all. It stays
    //     tolerable for reasons that have nothing to do with reachability: it is a
    //     platform-owned key/value table with a handful of rows, and getPlatformSettings
    //     serves it from a process cache with a TTL, so the scan does not run per
    //     request. If that table ever becomes per-tenant, this is the first read to fix.
    //
    // The other 15 split cleanly, and each half states its own bound:
    //   (a) PLATFORM-OWNED reference tables whose row count is set by us, not by tenant
    //       activity (ship/commodity/item catalogues + their categories, pricing
    //       tiers, the permissions seed list). Bounded by the catalogue, which we
    //       control. Unbounded, but not a lever a tenant member can pull. Both
    //       are still unbounded scans and should get caps.
    'lib/db/platform.ts::readPlatformSettingsNow::platform_settings',                // UNAUTH-REACHABLE (SSR + public API); tiny + process-cached
    'lib/db/fleet.ts::repairShipCatalogDuplicates::platform_ships',                  // platform admin: catalogue repair
    'lib/db/marketplace.ts::listAllMarketplaceCategories::marketplace_categories',   // platform admin: category CRUD screen
    'lib/db/quartermaster.ts::listPlatformItemCategories::quartermaster_platform_categories',   // platform admin
    'lib/db/quartermaster.ts::loadPlatformCategoryFkLookup::quartermaster_platform_categories', // internal to the game catalogue sync
    'lib/db/seeder.ts::seedNewOrganization::permissions',                            // org provisioning; platform-owned seed list
    'lib/db/warehouse.ts::listPlatformCommodityCategories::warehouse_platform_categories',      // platform admin
    'lib/db/warehouse.ts::repairPlatformCommodityCatalogDuplicates::warehouse_platform_commodities', // platform admin
    'lib/db/warehouse.ts::syncPlatformCommodityCatalog::warehouse_platform_categories',         // platform admin

    // ---- ORG-SCOPED (14 findings / 12 keys) ----
    // Bounded only by "one tenant's rows". This is the group with the REAL
    // member-reachable debt in it: the entries marked DEBT below sit on a subset fetch
    // or a realtime refetch path and grow with what members create, so they are the next
    // ones to cap. The rest are admin-curated structures (roles) or maintenance paths.
    //
    // NOT LISTED, and worth saying out loud because it is what widening the scan bought:
    // the lib/db.ts boot bundle (getMainState's 9 reads + getDiscordState's 2 +
    // getExternalToolsState) is now IN scope and is CLEAN — every one carries a total
    // .order() and a sized .limit() with a saturation warn. Those are the reads every
    // authenticated member triggers on dashboard load; they were unbounded and invisible
    // to this guard until the scan learned to look outside `lib/db/`. If a future edit
    // drops one of those caps it now lands in the `no NEW uncapped list query` failure
    // rather than nowhere.
    'lib/db/common.ts::readSystemRoles::roles',                                      // 4 seeded system roles per org (two call sites, one key)
    'lib/db/government/structure.ts::getGovernmentState::government_branches',       // DEBT: `government` subset
    'lib/db/government/structure.ts::getGovernmentState::government_position_holders', // DEBT: `government` subset, user embeds
    'lib/db/government/structure.ts::getGovernmentState::government_positions',      // DEBT: `government` subset
    'lib/db/quartermaster.ts::listCatalog::quartermaster_catalog',                   // DEBT: `quartermaster` subset, member-grown

    // ---- PARENT-EQ (35 findings / 36 keys) ---- Filtered to ONE parent row: one
    // operation's participants, one election's votes, one contract's milestones. Note
    // the bound is the parent's FAN-OUT, not a constant.
    //
    // A sub-group here must NOT be capped at all: the AGGREGATION reads
    // (computeInventoryQuantities, setOperationPayoutSplits) sum or tally every row they
    // read. A silent `.limit()`
    // there does not protect anything — it produces a WRONG tally, a wrong stock level or
    // a wrong payout split. If those ever need bounding, the answer is a SQL aggregate
    // (as finances.ts did with finance_overview_stats), never a truncating limit.
    'lib/db/academy.ts::getEnrollmentDetail::academy_lesson_progress',
    'lib/db/marketplace.ts::getMarketplaceCategories::marketplace_categories',
    'lib/db/marketplace.ts::updateMarketplaceListing::marketplace_listing_considerations',
    'lib/db/operation-templates.ts::extractTemplatePayloadFromOperation::operation_phases',
    'lib/db/operation-templates.ts::extractTemplatePayloadFromOperation::operation_schedule_entries',
    'lib/db/operation-templates.ts::extractTemplatePayloadFromOperation::operation_tasks',
    'lib/db/ops.ts::broadcastOperationAlert::operation_participants',                // push fan-out for one op
    'lib/db/ops.ts::operationAllowedOrgIds::operation_allied_orgs',
    'lib/db/ops.ts::setOperationPayoutSplits::operation_participants',               // aggregation (split maths)
    'lib/db/quartermaster.ts::repairPlatformItemCatalogDuplicates::quartermaster_catalog',
    'lib/db/requests.ts::dispatchMembers::request_responders',

    // ---- IN-BOUNDED (65 findings / 61 keys) ----
    // Filtered by `.in('<col>', <array>)`, so the result is bounded by the length of an
    // id array that is itself either a request payload (dispatcher body-size limited) or
    // the output of an already-capped read. These are hydration, in-org assertion and
    // dedupe lookups, not feeds.
    //
    // Two caveats worth keeping in view. On a JUNCTION table the fan-out is ids x
    // children, so "bounded" here means bounded, not small. And the scanner sees only
    // that an `.in()` exists — it does NOT check where the array came from, so a read
    // fed by an unbounded upstream list lands in this bucket looking safe. If one of
    // these ever becomes a user-facing list, it needs a real cap rather than this
    // group's reasoning.
    'lib/db/academy.ts::addCourseInstructors::academy_course_instructors',
    'lib/db/academy.ts::addCourseInstructors::users',
    'lib/db/academy.ts::assignStudents::academy_enrollments',
    // (assignStudents::users left this list when the in-org + Client-tier check moved
    // into assertEnrollableStudents and gained an explicit .limit(MAX_ASSIGN) — debt
    // paid off rather than relocated.)
    'lib/db/academy.ts::fetchUserRefs::users',
    'lib/db/alliances.ts::provisionAllianceCredentials::org_directory_profiles',
    'lib/db/assertIds.ts::deny::<dynamic>',                                          // the generic in-org assert helper
    'lib/db/fleet.ts::repairShipCatalogDuplicates::platform_ships',
    'lib/db/fleet.ts::repairShipCatalogDuplicates::user_ships',
    'lib/db/intel.ts::syncOneFeed::security_limiting_markers',
    'lib/db/notifications.ts::assertNotificationsOwned::notifications',
    'lib/db/ops.ts::assertMarkersInOrg::security_limiting_markers',
    'lib/db/ops.ts::createOperation::security_limiting_markers',
    'lib/db/public.ts::getPublicFeaturedTestimonials::service_requests',
    'lib/db/public.ts::verifyFeaturedTestimonialIdsBelongToOrg::service_requests',
    'lib/db/quartermaster.ts::getPlatformItemCatalogWithUsage::quartermaster_inventory',
    'lib/db/quartermaster.ts::issueDirectBulk::quartermaster_inventory',
    'lib/db/quartermaster.ts::mergePlatformItems::quartermaster_catalog',
    'lib/db/quartermaster.ts::returnIssuanceBulk::quartermaster_issuances',
    'lib/db/system.ts::bulkUpsertAchievements::<dynamic>',
    'lib/db/system.ts::getPublicFeedData::intel_bulletin_limiting_markers',
    'lib/db/system.ts::getPublicFeedData::intel_report_limiting_markers',
    'lib/db/system.ts::getPublicSettings::settings',
    'lib/db/system.ts::previewAchievementImport::<dynamic>',
    'lib/db/users.ts::updateUserSpecializations::specialization_tags',
    'lib/db/warehouse.ts::bulkUpsertWarehouseCatalog::warehouse_catalog',
    'lib/db/warehouse.ts::previewWarehouseCatalogImport::warehouse_catalog',
    'lib/db/warehouse.ts::transferWarehouseStock::warehouse_stock',
    'lib/db/wiki.ts::assertWikiMarkersInOrg::security_limiting_markers',
]);

/**
 * Debt ratchet. The key-based allowlist would let a SECOND uncapped read of the same
 * table slip into an already-listed function unnoticed, so the raw finding count is
 * pinned too. These may only ever go DOWN.
 *
 * These are the EXACT current counts, not round numbers, and
 * `the ratchet ceilings carry no slack` asserts equality rather than <=. Any headroom
 * between a ceiling and reality is a free slot for the next uncapped read, which is the
 * failure this ratchet exists to prevent — the <= check below then only fires for a
 * SECOND read added inside an already-allowlisted function, which is not the common case.
 *
 * A NOTE ON THE SHAPE SPLIT, since it moved without any code changing: bringing
 * builder-applied filters into the shape derivation reclassified two reads that were
 * previously filed as if they had no filter at all (deduplicateIntelReports out of
 * UNFILTERED, listOverdueIssuances out of PARENT-EQ — both are org-wide). The total is
 * unchanged; the buckets just stopped lying about where the debt is.
 */
// Ratcheted down by one (IN-BOUNDED 65 → 64) when the Academy's in-org + Client-tier membership check moved into
// assertEnrollableStudents and gained an explicit .limit(MAX_ASSIGN). Debt paid off, so the ceiling comes with it — leaving the
// old number would bank a free slot for the next uncapped read. RAISED by one, deliberately, for getWithdrawnCandidateIds — the
// only increase this ratchet has taken. It is a new AGGREGATION read on the tally path: the withdrawal list decides which
// ballots are void, so a truncating .limit() would silently re-enlist a candidate who stood down and seat them in a government
// position. That is the same carve-out getVotesForElection and the tally reads sit under, and the only shape of read this
// ceiling may ever be raised for. Anything else: cap the read instead. Down by four: deleteQmLocation went (a place is archived,
// never deleted), listQmLocations + deleteWarehouseCatalogItem's stock read gained caps, and the conclude participant read moved
// out of updateOperationStatus into the capped onOperationConcluded. Down by four: the count reads its ballots, candidates and
// withdrawals through readExactly (lib/db/exactReads.ts — paged, checked against an exact head count, org-scoped), so
// getVotesForElection, tallyPreferentialFull and getWithdrawnCandidateIds are gone rather than carved out, and
// getElectionsState's hasVoted read is capped at the list's own 50. The carve-out the RAISE above made is paid back with them.
// Down by six more (motions, bills and orders): the running tallies and the conclusions count each vote value with an exact head
// count (updateLegislationVoteCounts / updateMotionVoteCounts are gone, and with them the last two AGGREGATION carve-outs on
// this path); the order-issuing and veto seat reads are live-seat filtered, org-scoped and capped; the motions hasVoted read is
// capped at the list's own size. The shape split also corrects the elections half's bucket: the HEAD scan filed
// getWithdrawnCandidateIds as ORG-SCOPED, not PARENT-EQ. Down by one (PARENT-EQ 30 → 29, the port of main's c5cafd9):
// broadcastOperationAlert stopped reading every allied org itself and took the ACCEPTED set from operationAllowedOrgIds, whose
// read is already on the list. Down by one: getRatingHistoryForUser went with its only caller (`admin:get_rating_history`, which
// showed the admin's own ratings) and its uncapped participation read. Down by one: notifyDiscordEam went with the old one-row
// EAM; its settings read is now lib/db/eam.ts readEamSettings, capped at the two keys it asks for. Down by one:
// generateAARDraftForOperation reads at most AAR_DRAFT_ENTRY_CAP (500) contributions, newest first. Down by eight: the
// callerless v15 Intelligence readers and writers went (the caution-note writers, the v15 report and bulletin writers, the
// dedupes, the warrant-to-report sync and the hub list). Down by five: certify reads the one recommend rule (recommendReadiness,
// capped and chunked) in place of allRequiredOutcomesCompetent's two reads, and the enrolment detail's verdicts and the bulk
// recommend's two reads gained their caps. Down by two: getPlatformCustomers' org owner read and getPlatformOrgsWithOwners'
// owner emails are paged (lib/db/keysetRead.ts) and chunked. Down by four (total 81 → 77); an org past the cap is judged
// unreadable and written nothing. Down by one: bulkAddIntelTags' read-merge-write fallback went; the tag function answers the
// ids it changed and the server counts those. Down by one: the withdrawal lists' on-hand read is limited to its ids. Down by one
// (total 72 → 71, IN-BOUNDED 39 → 38, mcb-1207): the audit log's actor-email read is limited to its ids. Down by one: an
// officer's feed Sync reads at most TRUSTED_FEEDS_PER_ORG_MAX + 1 feeds. Down by one: the customers page's org counts are
// keyset-paged (orgCountsOfOwners), a failed page thrown in words rather than read as 0. Down by one: the joint signal's
// per-signal ally read is gone; the funnel (decideOperationSignal) reads the links embedded in the operation's own row. Down by
// one: the operation templates list reads at most OPERATION_TEMPLATES_CAP, its meta saying when it reached them.
const MAX_UNCAPPED_TOTAL = 56;
const MAX_UNCAPPED_BY_SHAPE: Record<Shape, number> = {
    'UNFILTERED': 9,
    'ORG-SCOPED': 6,
    'PARENT-EQ': 11,
    'IN-BOUNDED': 30,
};

// ---------------------------------------------------------------------------

const scan = scanDbLayer();

describe('the scanner itself bites (self-test — this file is worthless if it does not)', () => {
    // Inline fixture rather than a real file: it pins the walker's behaviour in BOTH
    // directions without depending on production code that is expected to change.
    // Deliberately at column 0 — the builder-region boundary regex is anchored to a
    // newline + keyword, so an indented fixture would let one builder's region run into
    // the next function and borrow its `.limit()`.
    const FIXTURE = `
export async function fixtureUncapped(organizationId: string) {
    const { data } = await supabase.from('fixture_rows')
        .select('id, name, thing:other(id, name)')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });
    return data;
}
export async function fixtureCapped(organizationId: string) {
    const { data } = await supabase.from('fixture_rows').select('id, name')
        .eq('organization_id', organizationId).order('created_at').limit(50);
    return data;
}
export async function fixtureBuilderCapped(organizationId: string) {
    let q = supabase.from('fixture_rows').select('id').eq('organization_id', organizationId);
    if (organizationId) q = q.order('id', { ascending: true }).limit(10);
    const { data } = await q;
    return data;
}
export async function fixtureBuilderOrgScoped(organizationId: string) {
    let orgQ = supabase.from('fixture_rows').select('id, name').order('id');
    if (organizationId) orgQ = orgQ.eq('organization_id', organizationId);
    const { data } = await orgQ;
    return data;
}
export async function fixtureSingle(organizationId: string) {
    const { data } = await supabase.from('fixture_rows').select('id')
        .eq('organization_id', organizationId).maybeSingle();
    return data;
}
export async function fixtureHeadCount(organizationId: string) {
    const { count } = await supabase.from('fixture_rows')
        .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    return count;
}
export async function fixtureRange(organizationId: string) {
    const { data } = await supabase.from('fixture_rows').select('id')
        .eq('organization_id', organizationId).order('id').range(0, 49);
    return data;
}
export async function fixtureEmbedOnlyLimit(organizationId: string) {
    const { data } = await supabase.from('fixture_rows')
        .select('id, log:fixture_log(id, body)')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false, referencedTable: 'log' })
        .limit(20, { referencedTable: 'log' });
    return data;
}
export async function fixtureEmbedAndOuterLimit(organizationId: string) {
    const { data } = await supabase.from('fixture_rows')
        .select('id, log:fixture_log(id, body)')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false, referencedTable: 'log' })
        .limit(20, { referencedTable: 'log' })
        .order('created_at', { ascending: false }).limit(100);
    return data;
}
export async function fixtureWrite(organizationId: string) {
    const { data } = await supabase.from('fixture_rows').update({ x: 1 })
        .eq('organization_id', organizationId).select('id, name');
    return data;
}
export async function fixtureCommentedOut(organizationId: string) {
    // .limit(10) in a comment must NOT count, and neither must /* .limit(5) */
    const { data } = await supabase.from('fixture_commented').select('id')
        .eq('organization_id', organizationId);
    return data;
}
export async function fixtureWrappedCapped(organizationId: string) {
    const { data } = await withRule(withRule(supabase.from('fixture_rows').select('id')
        .eq('organization_id', organizationId), ruleA), ruleB)
        .order('id', { ascending: true }).limit(25);
    return data;
}
export async function fixtureWrappedBuilderCapped(organizationId: string) {
    let q = withRule(supabase.from('fixture_rows').select('id').eq('organization_id', organizationId), ruleA);
    if (organizationId) q = q.gt('id', 0);
    const { data } = await q.order('id', { ascending: true }).limit(25);
    return data;
}
export async function fixtureWrappedUncapped(organizationId: string) {
    const rows = await safeFetch(supabase.from('fixture_wrapped').select('id')
        .eq('organization_id', organizationId), [], 'fixture');
    return rows;
}
export const fixtureActionMap = {
    'thing:uncapped_action': async (payload) => {
        const { data } = await supabase.from('fixture_rows')
            .select('id, name')
            .eq('organization_id', payload.organizationId)
            .order('id');
        return data;
    },
};
`;
    const fx = scanSource(FIXTURE, 'fixture.ts');

    it('flags exactly the uncapped reads in the fixture and nothing else', () => {
        expect(fx.findings.map(f => f.fn).sort()).toEqual([
            'fixtureBuilderOrgScoped', 'fixtureCommentedOut', 'fixtureEmbedOnlyLimit', 'fixtureUncapped',
            'fixtureWrappedUncapped', 'thing:uncapped_action',
        ]);
    });

    it('counts every read chain in the fixture (14 reads parsed, the update() excluded)', () => {
        expect(fx.parsed, 'a read chain was missed, or the write leaked in').toBe(14);
        // limit / builder-limit / maybeSingle / head:true / range / embed+outer limit / wrapped / wrapped builder
        expect(fx.capped, 'a cap form stopped being recognised').toBe(8);
        expect(fx.findings.length).toBe(6);
        expect(fx.builderUncertain).toBe(0);
    });

    it('attributes a read to its ACTION KEY inside a dispatcher action map', () => {
        // Without the object-key form in declIndex, this read is attributed to whatever
        // plain `function` last appeared in the file. That is a key-space collision, not
        // a cosmetic one.
        const inMap = fx.findings.find(f => f.fn === 'thing:uncapped_action');
        expect(inMap, 'an action-map read was not attributed to its own key').toBeDefined();
        expect(inMap!.key).toBe('fixture.ts::thing:uncapped_action::fixture_rows');
    });

    it('a .limit() that only appears inside a comment does not count as a cap', () => {
        // maskComments is the whole reason the scan is trustworthy: without it, every
        // "// capped at 100" rationale comment would launder an uncapped query.
        const commented = fx.findings.find(f => f.fn === 'fixtureCommentedOut');
        expect(commented, 'a comment-only .limit() was mistaken for a real cap').toBeDefined();
    });

    it('an embed-scoped .limit() does NOT satisfy the outer-row cap', () => {
        // `.limit(20, { referencedTable: 'log' })` bounds the child collection only.
        // If this ever passes, the guard has a hole exactly the shape of the idiom the
        // fix/audit-minimisation branch just introduced into lib/db/ops.ts.
        const embedOnly = fx.findings.find(f => f.fn === 'fixtureEmbedOnlyLimit');
        expect(embedOnly, 'an embed-only .limit() was credited as an outer-row cap').toBeDefined();
        expect(embedOnly!.embedOnlyLimit, 'the embed-only marker did not survive to the finding').toBe(true);
        // ...and the same read with a real outer .limit() alongside it IS capped.
        expect(fx.findings.map(f => f.fn)).not.toContain('fixtureEmbedAndOuterLimit');
    });

    it('classifies the fixture shapes the way the allowlist groups assume', () => {
        expect(fx.findings.find(f => f.fn === 'fixtureUncapped')?.shape).toBe('ORG-SCOPED');
        // The builder form: the org filter arrives via `orgQ = orgQ.eq(...)`, not in the
        // initial chain. Reading the initial chain alone files a whole-tenant read under
        // UNFILTERED — which is how the allowlist's UNFILTERED justification came to
        // cover reads it did not describe.
        expect(
            fx.findings.find(f => f.fn === 'fixtureBuilderOrgScoped')?.shape,
            'a builder-applied .eq(organization_id) was not attributed — the shape buckets are lying',
        ).toBe('ORG-SCOPED');
    });
});

describe('data-layer list-query cap sweep', () => {
    it('scans the lib/db.ts barrel, not just the lib/db/ directory', () => {
        // The barrel owns getMainState/getRequestsState/getWarrantsState/… — the boot
        // bundle. A directory-only walk misses them entirely and this whole file reads
        // as more comprehensive than it is.
        expect(existsSync(DB_BARREL), 'lib/db.ts is gone — did the barrel move?').toBe(true);
        const rels = scanTargets().map(f => path.relative(repoRoot, f).replace(/\\/g, '/'));
        expect(rels, 'lib/db.ts dropped out of the scan set').toContain('lib/db.ts');
        // And it must actually be reached by the walker, not merely listed.
        const barrel = scanSource(readFileSync(DB_BARREL, 'utf8'), 'lib/db.ts');
        expect(barrel.parsed, 'the barrel parsed zero read chains — the walker is not reaching it')
            .toBeGreaterThan(10);
    }, timeBudget(60_000));

    it('the scan actually parsed the data layer (corpus sanity — fails if the walker breaks)', () => {
        // If a refactor breaks the chain walker these collapse toward zero and every
        // assertion below would pass vacuously. Floors are set well under today's
        // numbers so ordinary churn does not trip them but a broken scan does.
        //
        // The previous figures here; were carried forward by arithmetic from an earlier run
        // ("the pre-portal corpus was 49/828/693, plus 47") rather than re-measured, and
        // none of the three matched. That is harmless while the floors are this loose and
        // misleading the moment anyone reads them as a baseline. If you change these,
        // MEASURE them: instrument this test to dump scan.parsed / scan.capped, run it, and
        // paste what it prints.
        expect(scanTargets().length, 'scan file count collapsed — did the scan path change?').toBeGreaterThan(30);
        expect(scan.parsed, 'read-chain count collapsed — the chain walker stopped matching').toBeGreaterThan(600);
        expect(scan.capped, 'capped-chain count collapsed — cap detection stopped matching').toBeGreaterThan(500);
        // The overwhelming majority of reads must be capped.
        expect(scan.capped).toBeGreaterThan(scan.findings.length * 3);
    }, timeBudget(60_000));

    it('no NEW uncapped list query has landed in the data layer', () => {
        const unlisted = scan.findings.filter(f => !KNOWN_UNCAPPED.has(f.key));
        expect(
            unlisted.map(f => `${f.key} (${f.file}:${f.line}, ${f.shape}) — ${f.snippet}`),
            'Uncapped list read(s) not in KNOWN_UNCAPPED. CLAUDE.md Rule 3: add an explicit ' +
            '.order(...) + .limit(N) sized above the largest plausible real result (and clamp any ' +
            'caller-supplied limit/offset server-side). Only add a key to KNOWN_UNCAPPED if the read ' +
            'genuinely must not be truncated — e.g. an aggregation whose answer would go wrong — and ' +
            'say why on the line',
        ).toEqual([]);
    });

    it('no uncapped read is disguised by an embed-only limit', () => {
        // Reported separately from the allowlist ON PURPOSE: this one is not silenceable
        // by adding a key to KNOWN_UNCAPPED. A `.limit(N, { referencedTable })` on an
        // otherwise unbounded list read is the most convincing-looking uncapped query
        // you can write — it has a .limit() right there in the chain.
        const masked = scan.findings.filter(f => f.embedOnlyLimit);
        expect(
            masked.map(f => `${f.key} (${f.file}:${f.line}) — ${f.snippet}`),
            'These reads carry a .limit() that only bounds an EMBEDDED child collection, leaving the ' +
            'outer row set unbounded. Add a plain .limit(N) (with .order(...)) for the outer rows — ' +
            'keep the embed limit too, it is bounding a different thing',
        ).toEqual([]);
    });

    it('KNOWN_UNCAPPED has no stale entries (a capped read must not stay on the debt list)', () => {
        const live = new Set(scan.findings.map(f => f.key));
        const stale = [...KNOWN_UNCAPPED].filter(k => !live.has(k));
        expect(
            stale,
            'KNOWN_UNCAPPED entries that no longer match an uncapped read. If you just capped these, ' +
            'delete the lines AND lower MAX_UNCAPPED_TOTAL / MAX_UNCAPPED_BY_SHAPE by the same amount — ' +
            'the list is only useful as a register of REAL remaining debt. If you renamed/moved the ' +
            'function, update the key',
        ).toEqual([]);
    });

    it('the uncapped total only ever goes down (ratchet)', () => {
        expect(
            scan.findings.length,
            `Uncapped list reads rose to ${scan.findings.length} (ceiling ${MAX_UNCAPPED_TOTAL}). The key-based ` +
            'allowlist alone would miss a second uncapped read added inside an already-listed function; ' +
            'this count catches it. Lower MAX_UNCAPPED_TOTAL when you cap things, never raise it',
        ).toBeLessThanOrEqual(MAX_UNCAPPED_TOTAL);
    });

    it('the ratchet ceilings carry no slack (headroom is a free slot for the next uncapped read)', () => {
        // A ceiling ABOVE the real count is silent headroom: someone lands a new uncapped
        // read, the allowlist test catches it, they add the key, and the ratchet — the
        // backstop for a second read inside an already-listed function — never fires.
        // So the ceilings are pinned to equality, and capping a read means lowering them.
        const counts: Record<string, number> = {};
        for (const f of scan.findings) counts[f.shape] = (counts[f.shape] || 0) + 1;
        expect(
            { total: MAX_UNCAPPED_TOTAL, ...MAX_UNCAPPED_BY_SHAPE },
            'The ceilings drifted above the real counts. Set them to the actual numbers on the right — ' +
            'if you just capped a read, that is the point',
        ).toEqual({
            total: scan.findings.length,
            'UNFILTERED': counts['UNFILTERED'] || 0,
            'ORG-SCOPED': counts['ORG-SCOPED'] || 0,
            'PARENT-EQ': counts['PARENT-EQ'] || 0,
            'IN-BOUNDED': counts['IN-BOUNDED'] || 0,
        });
    });

    it('no shape bucket grows (catches a read LOSING its bound as well as a new one)', () => {
        const counts: Record<string, number> = {};
        for (const f of scan.findings) counts[f.shape] = (counts[f.shape] || 0) + 1;
        for (const [shape, ceiling] of Object.entries(MAX_UNCAPPED_BY_SHAPE)) {
            expect(
                counts[shape] || 0,
                `${shape} uncapped reads rose above ${ceiling}. If an .in(ids)-bounded read was rewritten ` +
                'to an org-wide filter it moved buckets and needs a real .limit()',
            ).toBeLessThanOrEqual(ceiling);
        }
        // And no bucket the allowlist doesn't know about appears.
        expect(Object.keys(counts).sort()).toEqual(Object.keys(MAX_UNCAPPED_BY_SHAPE).sort());
    });
});

// ---------------------------------------------------------------------------
// Narrow pins for the specific readers this branch capped.
//
// The reads below are the ones that were actually dangerous (multi-embed, on a subset
// fetch AND a realtime refetch path), and the scan alone would not notice a cap being
// loosened back to nothing in a way that still parses. These pin the exact mechanism,
// so a revert is a red test rather than a silent perf regression.
// ---------------------------------------------------------------------------

const read = (rel: string) => readFileSync(path.join(repoRoot, rel), 'utf8');

/** Slice a top-level function's source out of a file, to the next top-level declaration. */
function fnBody(rel: string, name: string): string {
    const src = read(rel);
    const decl = new RegExp(`^[ \\t]*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*[(<]`, 'm').exec(src);
    expect(decl, `${name} not found in ${rel} — did it move or get renamed?`).not.toBeNull();
    const start = decl!.index;
    const boundary = /\n(?:export\s|async\s+function\s|function\s|const\s|let\s|interface\s|type\s|class\s|\/\*\*)/g;
    boundary.lastIndex = start + decl![0].length;
    const end = boundary.exec(src)?.index ?? src.length;
    return src.slice(start, end);
}

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe('operations: the board list drops the log embed and every child read is bounded', () => {
    const ops = read('lib/db/ops.ts');

    it('the LIST select (and the by-id row, which reads it) carries no operation_log_entries embed; the DETAIL read does', () => {
        // The log is an append-only child with a joined users row per entry, and the
        // board returns 100 operations — so the outer .limit(100) bounded nothing.
        const decl = (name: string) => {
            const m = new RegExp(`const ${name}\\s*=\\s*([\\s\\S]*?);`).exec(ops);
            expect(m, `${name} not found in lib/db/ops.ts`).not.toBeNull();
            return m![1];
        };
        const base = decl('OPS_SELECT_BASE');
        const listSelect = decl('OPS_LIST_SELECT');

        expect(base, 'the shared base select grew a log embed').not.toMatch(/operation_log_entries/);
        expect(listSelect, 'the board list select grew a log embed back').not.toMatch(/operation_log_entries/);
        expect(listSelect, 'OPS_LIST_SELECT should be composed from the shared base').toMatch(/OPS_SELECT_BASE/);
        // Composed from parts, never string-subtracted: a `.replace()` whose needle stops
        // matching fails SILENTLY, leaving the embed in place and the fix a no-op.
        expect(listSelect, 'OPS_LIST_SELECT must not be derived by string-subtracting the embed').not.toMatch(/\.replace\(/);
        // The by-id row (getOperationById, the realtime operation_detail read) is the list's own select, with the viewer's own
        // run grant beside the row as the legs read it: composed from the list select, no log.
        expect(decl('OPERATION_BY_ID_SELECT').trim(), 'the by-id row grew its own select').toBe('OPS_VIEWER_SELECT');
        expect(decl('OPS_VIEWER_SELECT'), 'the viewer select is the list select and the grant embed').toMatch(/^`\$\{OPS_LIST_SELECT\},\s*my_run:operation_grants\(operation_id\)\s*`$/);
        expect(fnBody('lib/db/ops.ts', 'getFullOperationDetails'), 'the detail read lost its log embed').toMatch(/log:operation_log_entries/);
    });

    it('getOperations uses the log-free select and caps BOTH legs, including joint ops', () => {
        // The board reads in two legs (open by start, closed newest first), each capped, through
        // readOperationLegs — for the org's own operations AND the joint ones.
        const legs = fnBody('lib/db/ops.ts', 'readOperationLegs');
        expect(count(legs, 'select(viewerSelectOf(grantee))'), 'both legs use the log-free select').toBe(2);
        expect(ops, 'the viewer select or the list select, nothing else').toMatch(/const viewerSelectOf = \(grantee: RunGrantee \| null\): string => \(grantee \? OPS_VIEWER_SELECT : OPS_LIST_SELECT\);/);
        expect(legs, 'the legs reverted to the log-carrying detail select').not.toMatch(/select\(OPS_SELECT\)/);
        expect(legs).toMatch(/\.limit\(OPS_OPEN_LIST_CAP\)/);
        expect(legs).toMatch(/\.limit\(OPS_CLOSED_LIST_CAP\)/);
        // getOperations reads the own leg, the links and the joint leg they name; readListedOperations is its rows' half.
        const body = fnBody('lib/db/ops.ts', 'getOperations') + fnBody('lib/db/ops.ts', 'readListedOperations');
        expect(body, 'getOperations reverted to the log-carrying detail select').not.toMatch(/select\(OPS_SELECT\)/);
        // Own-org leg AND the allied/joint leg — the joint leg had no limit at all.
        expect(count(body, 'readOperationLegs('), 'both the own and the joint reads go through the capped legs').toBe(2);
        // The prefetch that seeds the `id.in.(…)` filter: an unbounded list here builds
        // an unbounded PostgREST filter string.
        expect(body).toMatch(/\.limit\(JOINT_LINK_CAP\)/);
    });

    it('the detail read bounds the log embed itself, not just the outer row; the by-id row reads none', () => {
        // A row-level .limit()/.single() does nothing to an embedded child collection —
        // it needs PostgREST's referencedTable form. (The converse is what the sweep's
        // `no uncapped read is disguised by an embed-only limit` test guards: this form
        // does NOT bound the outer rows, so both are required on a list read.)
        // getOperationById's read is readOperationHead's, the board's lean verdict's too: the list select, no log to bound.
        expect(fnBody('lib/db/ops.ts', 'getOperationById')).toMatch(/readOperationHead\(operationId, user\)/);
        expect(fnBody('lib/db/ops.ts', 'readOperationHead')).toMatch(/select\(viewerSelectOf\(grantee\)\)/);
        expect(fnBody('lib/db/ops.ts', 'readOperationHead'), 'the by-id row grew a log embed back').not.toMatch(/referencedTable:\s*'log'/);
        expect(fnBody('lib/db/ops.ts', 'getFullOperationDetails'), 'getFullOperationDetails lost its log embed cap')
            .toMatch(/\.limit\(OP_LOG_EMBED_LIMIT,\s*\{\s*referencedTable:\s*'log'\s*\}\)/);
    });

    it('the log embed is ordered NEWEST-first, so the cap sheds the oldest entries', () => {
        // An embedded limit with no embedded order keeps an arbitrary window — in
        // practice the oldest rows. On an append-only feed that truncates the WRONG end:
        // the Ledger would look current while the most recent deposits and costs were
        // missing. toHydratedOperation (lib/db/mappers.ts) re-sorts ascending for the
        // Comms timeline, which auto-scrolls to the bottom.
        for (const fn of ['getFullOperationDetails']) {
            expect(fnBody('lib/db/ops.ts', fn), `${fn} caps the log embed without ordering it`)
                .toMatch(/\.order\('created_at',\s*\{\s*ascending:\s*false,\s*referencedTable:\s*'log'\s*\}\)/);
        }
        expect(read('lib/db/mappers.ts'), 'the mapper must still sort the log ascending for the timeline')
            .toMatch(/new Date\(a\.createdAt\)\.getTime\(\) - new Date\(b\.createdAt\)\.getTime\(\)/);
    });

    it('the DETAIL VIEW merges log back from fullDetails — the list no longer carries it', () => {
        // THE COMPANION TO DROPPING THE EMBED, and the bug this pin exists for: the board
        // list select omits operation_log_entries, so `listOp.log` is always []. The
        // detail view builds the object every phase receives by spreading listOp and then
        // copying an explicit ALLOWLIST of fields from fullDetails — if `log` is not in
        // that allowlist, RUN's ops log and the ledger render empty, and only appear to
        // work when a realtime operation_update happens to patch that one row in from
        // getOperationById (until the next subset fetch wipes it again).
        //
        // That pinned a WORD, not the behaviour: it would have passed on `log:
        // fullDetails.log` immediately overwritten on the next line, and it broke —
        // correctly but uninformatively — the moment the merge was extracted into its own
        // module. The merge is now a pure function, so assert what it DOES.
        const listOp = { id: 'op-1', log: [] } as unknown as HydratedOperation;
        const fullDetails = { id: 'op-1', log: [{ id: 1, content: 'from detail' }] } as unknown as HydratedOperation;
        const merged = mergeOperationDetail(listOp, fullDetails);
        expect(merged.log, 'the detail view must merge `log` from fullDetails — the list select omits the embed')
            .toHaveLength(1);
    });

    it('every getFullOperationDetails child fetch is capped', () => {
        const body = fnBody('lib/db/ops.ts', 'getFullOperationDetails');
        const childFetches = count(body, 'safeFetch(supabase.from(');
        expect(childFetches, 'the parallel child fetches vanished — did this function move?').toBeGreaterThanOrEqual(10);
        expect(
            count(body, '.limit(OP_CHILD_LIMIT)'),
            'a getFullOperationDetails child collection is unbounded — board_elements and aar_entries ' +
            'genuinely grow on a long-running op, and this view re-fetches on every operation_update',
        ).toBeGreaterThanOrEqual(childFetches);
    });
});

describe('fleet / wiki / quartermaster: the subset fan-outs stay bounded', () => {
    // getFleetState fans out to all three of these on every `fleet` subset load AND on
    // every fleet_update realtime refetch, so all three were unbounded multi-embed scans.
    it.each([
        // A keyset read (lib/db/keysetRead.ts) capped at its constant, a page at a time.
        ['lib/db/fleet.ts', 'readShipCatalogRows', 'SHIP_CATALOG_LIMIT'],
        ['lib/db/fleet.ts', 'getUserShipsByUserIds', 'USER_SHIP_LIMIT'],
    ])('%s %s is a keyset read capped at %s', (file, fn, cap) => {
        expect(fnBody(file, fn), `${fn} lost its keyset read capped at ${cap}`).toMatch(new RegExp(`readKeyset(<[^>]*>)?\\(\\{[^}]*?cap: ${cap}\\b`));
    });

    it.each([
        ['lib/db/fleet.ts', 'getFleetGroups', 'FLEET_GROUP_LIMIT'],
        // The tree (getWikiPages) and the export read through readGatedPages, keyset-paged in pages of this size.
        ['lib/db/wiki.ts', 'readGatedPages', 'WIKI_PAGE_LIST_MAX'],
        ['lib/db/finances.ts', 'listTreasuryAccounts', 'MAX_ACCOUNTS'],
    ])('%s %s is capped at %s', (file, fn, cap) => {
        expect(fnBody(file, fn), `${fn} lost its .limit(${cap})`).toMatch(new RegExp(`\\.limit\\(${cap}\\)`));
    });

    it('The org hulls and the group placements are read EXACTLY — counted and paged, never cut at 1,000 unsaid', () => {
        expect(fnBody('lib/db/fleet.ts', 'getUserShips')).toMatch(/readOrgHulls\(organizationId/);
        expect(fnBody('lib/db/fleetFilters.ts', 'readOrgHulls')).toMatch(/readExactlyAfter<HullRow>\([^)]*FLEET_READ_MAX/);
        expect(fnBody('lib/db/fleet.ts', 'fetchGroupAssignments')).toMatch(/readExactly<AssignmentRow>\([^)]*GROUP_ASSIGNMENT_LIMIT/);
        expect(fnBody('lib/db/fleet.ts', 'getUserShips'), 'never safeFetch: a failure is an error, not an empty fleet').not.toMatch(/safeFetch/);
    });

    it('getFleetState still routes through those capped readers rather than querying directly', () => {
        const body = fnBody('lib/db/fleet.ts', 'getFleetState');
        expect(body).toMatch(/getShipCatalog\(\)/);
        expect(body).toMatch(/getUserShips\(organizationId\)/);
        expect(body).toMatch(/getFleetGroups\(organizationId\)/);
        expect(body, 'getFleetState grew its own uncapped query').not.toMatch(/supabase\.from\(/);
    });

    it('the capped list windows are deterministic (a limit without an order is an arbitrary slice)', () => {
        for (const [file, fn] of [
            ['lib/db/fleet.ts', 'readShipCatalogRows'],
            ['lib/db/fleet.ts', 'getFleetGroups'],
            ['lib/db/wiki.ts', 'readGatedPages'],
        ] as const) {
            expect(fnBody(file, fn), `${fn} caps without ordering — the window is non-deterministic`).toMatch(/\.order\(/);
        }
    });
});

describe('finances: caller-supplied paging is clamped server-side', () => {
    const ledger = fnBody('lib/db/finances.ts', 'listLedgerEntries');

    it('the limit is clamped even when the caller passes none', () => {
        expect(ledger).toMatch(/Math\.min\(MAX_LEDGER_LIMIT,\s*opts\.limit\s*\?\?\s*DEFAULT_LEDGER_LIMIT\)/);
    });

    it('the offset is integer-ised, floored at 0 and ceilinged (no raw deep-offset scan)', () => {
        // The old shape passed opts.offset straight to .range(): a negative value makes a
        // malformed request, a NaN/fractional one reaches PostgREST verbatim, and a huge
        // one is a full scan by another name (Postgres still walks the skipped rows).
        expect(ledger).toMatch(/Math\.trunc\(Number\(opts\.offset\)\)/);
        expect(ledger).toMatch(/MAX_LEDGER_OFFSET/);
        expect(ledger, 'the raw caller-supplied offset reached .range() again').not.toMatch(/\.range\(opts\.offset/);
    });

    it('the JS-aggregation fallback in getFinancesOverview is bounded', () => {
        // Only runs in the deploy window before finance_overview_stats is migrated, but
        // it is a whole-ledger scan on every overview load while it does.
        // 16.0.6: the figures are read by readOverviewFigures, which the overview and the bundle share.
        const overview = fnBody('lib/db/finances.ts', 'readOverviewFigures');
        expect(count(overview, '.limit(MAX_OVERVIEW_SCAN)')).toBeGreaterThanOrEqual(2);
    });

    it('The desk and receivable lists are capped, ordered, and carry an exact count', () => {
        // Both ride the `finances` bundle on every refresh. The behaviour (500 / 200 rows, oldest
        // first, the total exact past the cap and past max-rows) is pinned against the real reader
        // in tests/financeLedgerServer.test.ts; this pins the mechanism beside the other caps.
        const page = fnBody('lib/db/finances.ts', 'ledgerStatusPage');
        expect(page).toMatch(/\.limit\(cap\)/);
        expect(page).toMatch(/\.order\('created_at', \{ ascending: true \}\)/);
        // 16.0.6: the count rides the rows' own statement (one snapshot), and a count that did not come back is refused.
        expect(page).toMatch(/select\(LEDGER_SELECT, \{ count: 'exact' \}\)/);
        expect(page).toMatch(/typeof count !== 'number'[^;]*\)\s*throw/);
        expect(fnBody('lib/db/finances.ts', 'listPendingLedgerEntries')).toMatch(/MAX_PENDING_DESK/);
        expect(fnBody('lib/db/finances.ts', 'listReceivables')).toMatch(/MAX_RECEIVABLES/);
    });
});

describe('requests: the ALL tab\'s page is caller-paged, so its limit is clamped server-side', () => {
    // getRequestsPage (lib/db.ts) is the one request read whose page size a CLIENT asks
    // for (`?limit=`), on a subset any authed member — a Client included — may call. The
    // behaviour (0 / NaN / 'abc' → the page size, 500 → REQUEST_PAGE_MAX, -3 → 1) is
    // pinned in tests/requestsPage.test.ts against the real reader; this pins the
    // MECHANISM so a refactor that starts trusting the raw number is a red test here too.
    const page = fnBody('lib/db.ts', 'getRequestsPage');

    it('clamps the caller-supplied limit into [1, REQUEST_PAGE_MAX] with the page size as the default', () => {
        expect(page).toMatch(/Math\.min\(Math\.max\([^;]*\|\|\s*REQUEST_PAGE_SIZE,\s*1\),\s*REQUEST_PAGE_MAX\)/);
        expect(page, 'the raw caller-supplied limit reached .limit() again').not.toMatch(/\.limit\(limit\)/);
        expect(page).toMatch(/\.limit\(pageSize\)/);
    });

    it('is a keyset over the SAME total order as the window, never an offset scan', () => {
        // `.range(offset, …)` walks every skipped row; the keyset reads only the page.
        expect(page).not.toMatch(/\.range\(/);
        expect(page).toMatch(/\.order\('created_at',\s*\{\s*ascending:\s*false\s*\}\)/);
        expect(page).toMatch(/\.order\('id',\s*\{\s*ascending:\s*false\s*\}\)/);
        expect(fnBody('lib/db.ts', 'getRequestsState')).toMatch(/\.order\('created_at',\s*\{\s*ascending:\s*false\s*\}\)\s*\.order\('id',\s*\{\s*ascending:\s*false\s*\}\)/);
    });
});

describe('the narrow pins cannot be defused by editing the allowlist', () => {
    it('none of the pinned readers appears in KNOWN_UNCAPPED', () => {
        // The tempting "fix" is to paste its key into KNOWN_UNCAPPED; this makes
        // that a second red test rather than a quiet capitulation.
        const pinned = [
            'getOperations', 'getOperationById', 'getFullOperationDetails',
            'getShipCatalog', 'getUserShips', 'getFleetGroups', 'fetchGroupAssignments',
            'getUserShipsByUserIds', 'getFleetState', 'getWikiPages',
            'listTreasuryAccounts', 'listLedgerEntries', 'getFinancesOverview',
            'ledgerStatusPage', 'listPendingLedgerEntries', 'listReceivables',
            // The request window and the ALL tab's page: every authed member reaches both.
            'getRequestsState', 'getRequestsPage',
        ];
        // One documented exception: getFullOperationDetails' CHILD fetches are what the
        // pins above cover. The separate `.in(orgIds)`-bounded allied-org profile
        // hydration it runs beside them (readAllyProfiles) is not one of them, and is
        // legitimately on the debt list under IN-BOUNDED.
        const NOT_A_PINNED_READ = new Set(['lib/db/ops.ts::readAllyProfiles::org_directory_profiles']);
        const smuggled = [...KNOWN_UNCAPPED]
            .filter(k => !NOT_A_PINNED_READ.has(k))
            .filter(k => pinned.some(fn => k.includes(`::${fn}::`)));
        expect(
            smuggled,
            'A pinned high-risk reader was added to KNOWN_UNCAPPED. Restore its .limit() instead',
        ).toEqual([]);
    });
});
