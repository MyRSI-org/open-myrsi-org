// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// =============================================================================
// Who may touch an emergency message's tables. "seen" is readable only on one message's delivery list,
// only by those who may send one; a message's delivery "appears on no member's record and in no
// report; no read path from Personnel, HR or anywhere else".
//
//                    head's cascade and never names it).
//   eam_messages     read and written ONLY by lib/db/eam.ts and the retention sweep
//                    (lib/db/sweeps/retention.ts).
//
// A structural inventory in the style of tests/sweepActionsInventory.test.ts, not a word pin: it
// finds every `.from(<table>)` CALL in server and client code (comments stripped, CRLF-safe) and every
// MENTION of either table as a word anywhere in that code — a string literal, a PostgREST embed inside
// a select string (`users` → `eam_recipients(app, acked_rev)` rides the foreign key 013 declares, and
// would put a member's seen / acknowledged history on their record), an aliased embed, a row's
// property — and every `.rpc('eam_…')`, and requires each to sit in the allowed files. A new reader —
// a query subset, an embed, an RPC, a component, an export — fails here.
// =============================================================================

const ROOT = process.cwd();
const SCAN_DIRS = ['lib', 'api', 'components', 'contexts', 'hooks', 'services', 'scripts'];
const SCAN_FILES = ['server.ts', 'App.tsx', 'index.tsx', 'types.ts', 'DashboardApp.tsx'];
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

/** A `.from(<table>)` call. */
const callOf = (table: string) => new RegExp(`\\.from\\(\\s*(['"\`])${table}\\1\\s*\\)`);
/**
 * The table named as a WORD anywhere in code: a whole literal, an embed in a select string, an alias
 * target, a property. `\b` holds on both sides, so `xeam_messages` or `eam_messages_old` is not it.
 */
const mentionOf = (table: string) => new RegExp(`\\b${table}\\b`);
const EAM_RPC = /\.rpc\(\s*(['"`])eam_\w+\1/;
/** 013's function names as words — not the `broadcast:eam_stand_down` action, which only names the action. */
const EAM_FUNCTION = /(?<!broadcast:)\beam_(?:send|stand_down|reach_counts)\b/;

const sources = new Map(files.map((f) => [f, stripComments(readFileSync(path.join(ROOT, f), 'utf8'))]));

function sites(table: string): { calls: string[]; literals: string[] } {
    const call = callOf(table);
    const mention = mentionOf(table);
    const calls: string[] = [];
    const literals: string[] = [];
    for (const [f, src] of sources) {
        if (call.test(src)) calls.push(f);
        if (mention.test(src)) literals.push(f);
    }
    return { calls: calls.sort(), literals: literals.sort() };
}

/**
 * Files that name a table without reading it: generated types, the export spec (which EXCLUDES both), and the purge's pure
 * registry (lib/console/purgeTargets.ts, no database access): it lists every key into a purged table (pinned to the generated
 * keys), eam_messages.operation_id among them as a key the purge UNLINKS — a name the confirm screen's words stand on, never a
 * read (tests/consolePurge.test.ts pins the counted lines to four operation tables). The key onto a wing head's unit, a count
 * of rows on the delete page and never a row (tests/structureReaders.test.ts holds every key into a unit there).
 */
const NAMES_ONLY = new Set(['lib/database.types.ts', 'lib/db/exportColumns.ts', 'lib/console/purgeTargets.ts', 'lib/structure/readers.ts']);
const EAM_MODULE = 'lib/db/eam.ts';
const SWEEP = 'lib/db/sweeps/retention.ts';

describe('eam_recipients — lib/db/eam.ts alone', () => {
    const { calls, literals } = sites('eam_recipients');

    it('every .from(\'eam_recipients\') is in lib/db/eam.ts', () => {
        expect(calls.filter((f) => f !== EAM_MODULE)).toEqual([]);
    });

    it('no other file even names the table: no const-built .from(), and no embed through users or anything else', () => {
        expect(literals.filter((f) => f !== EAM_MODULE && !NAMES_ONLY.has(f))).toEqual([]);
    });

    it('vacuity: the scan finds the one reader', () => {
        expect(calls).toEqual([EAM_MODULE]);
        expect(files.length).toBeGreaterThan(500);
    });
});

describe('eam_messages — lib/db/eam.ts and the 90-day sweep', () => {
    const { calls, literals } = sites('eam_messages');

    it('every .from(\'eam_messages\') is in lib/db/eam.ts or the retention sweep', () => {
        expect(calls.filter((f) => f !== EAM_MODULE && f !== SWEEP)).toEqual([]);
    });

    it('no other file names the table (an embed through operations or users included)', () => {
        expect(literals.filter((f) => f !== EAM_MODULE && f !== SWEEP && !NAMES_ONLY.has(f))).toEqual([]);
    });

    it('vacuity: both are found', () => {
        expect(calls).toEqual([EAM_MODULE, SWEEP]);
    });
});

describe("013's three functions — lib/db/eam.ts alone", () => {
    it('every .rpc(\'eam_…\') is in lib/db/eam.ts, and no other file names a function', () => {
        const rpcs = [...sources].filter(([, src]) => EAM_RPC.test(src)).map(([f]) => f);
        expect(rpcs).toEqual([EAM_MODULE]);
        const named = [...sources].filter(([f, src]) => EAM_FUNCTION.test(src) && f !== EAM_MODULE && !NAMES_ONLY.has(f)).map(([f]) => f);
        expect(named).toEqual([]);
    });
});

describe('the scanner bites', () => {
    it('finds a call through quotes and whitespace, and ignores one in a comment (LF and CRLF)', () => {
        const call = callOf('eam_recipients');
        expect(call.test(stripComments("x.from( 'eam_recipients' )"))).toBe(true);
        expect(call.test(stripComments('x.from(`eam_recipients`)'))).toBe(true);
        expect(call.test(stripComments("// x.from('eam_recipients')\r\ny();"))).toBe(false);
        expect(call.test(stripComments("/* x.from('eam_recipients') */"))).toBe(false);
        const real = readFileSync(path.join(ROOT, EAM_MODULE), 'utf8');
        expect(stripComments(real).length).toBeLessThan(real.length);
    });

    it('finds an embed, an aliased embed, a row property and an RPC; not a longer name or the action', () => {
        const recipients = mentionOf('eam_recipients');
        const messages = mentionOf('eam_messages');
        expect(recipients.test(stripComments("supabase.from('users').select('id, eam_recipients(app, acked_rev)')"))).toBe(true);
        expect(recipients.test(stripComments("supabase.from('users').select('id, receipts:eam_recipients(app)')"))).toBe(true);
        expect(recipients.test(stripComments('const seen = row.eam_recipients;'))).toBe(true);
        expect(messages.test(stripComments('.select(`id, name, eam_messages!operation_id(body)`)'))).toBe(true);
        expect(recipients.test(stripComments("// eam_recipients(app)\r\n/* eam_recipients */"))).toBe(false);
        expect(messages.test(stripComments("const t = 'eam_messages_archive'; const u = 'xeam_messages';"))).toBe(false);
        expect(EAM_RPC.test(stripComments("supabase.rpc('eam_stand_down', { p_org })"))).toBe(true);
        expect(EAM_RPC.test(stripComments('supabase.rpc( "eam_send", {})'))).toBe(true);
        expect(EAM_FUNCTION.test(stripComments("const fn = 'eam_reach_counts';"))).toBe(true);
        expect(EAM_FUNCTION.test(stripComments("const action = 'broadcast:eam_stand_down';"))).toBe(false);
        expect(EAM_FUNCTION.test(stripComments("const action = 'broadcast:eam_reach';"))).toBe(false);
    });
});

// lib/db/eam.ts imports lib/secrets.ts and lib/discord.ts, which import lib/db.ts (the barrel), which
// re-exports lib/db/system.ts. A STATIC edge from system.ts to eam.ts closes that cycle while system.ts
// loads, and a test that mocks system.ts over importOriginal (tests/publicDoor.test.ts) then waits on
// its own mock for ever: a hung run, not a red test. So the system broadcast imports it when it runs,
// as system.ts already does ./public.js, and this says so in a test that fails instead of hanging.
describe('lib/db/system.ts reaches lib/db/eam.ts only when the system broadcast runs', () => {
    const STATIC_EAM_EDGE = /^[ \t]*(?:import|export)\s+(?!type\b)(?:[^;]*?\bfrom\s+)?(['"])\.\/eam\.js\1/m;

    it('no static import or re-export of ./eam.js; the system broadcast imports it when it runs', () => {
        const src = stripComments(readFileSync(path.join(ROOT, 'lib/db/system.ts'), 'utf8'));
        expect(STATIC_EAM_EDGE.test(src)).toBe(false);
        expect(src).toMatch(/await import\((['"])\.\/eam\.js\1\)/);
    });

    it('the check bites (LF and CRLF, one line or several), and passes a type-only or dynamic import', () => {
        expect(STATIC_EAM_EDGE.test("import { eamAudienceRoles } from './eam.js';\r\n")).toBe(true);
        expect(STATIC_EAM_EDGE.test('x();\r\nimport {\r\n    eamAudienceRoles,\r\n} from "./eam.js";\r\n')).toBe(true);
        expect(STATIC_EAM_EDGE.test("import './eam.js';\n")).toBe(true);
        expect(STATIC_EAM_EDGE.test("export { eamAudienceRoles } from './eam.js';\n")).toBe(true);
        expect(STATIC_EAM_EDGE.test("import type { EamActor } from './eam.js';\n")).toBe(false);
        expect(STATIC_EAM_EDGE.test("    const { eamAudienceRoles } = await import('./eam.js');\n")).toBe(false);
        expect(STATIC_EAM_EDGE.test("import { notify } from './notifications.js';\n")).toBe(false);
    });
});
