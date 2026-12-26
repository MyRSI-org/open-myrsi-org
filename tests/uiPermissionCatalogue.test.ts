// UI ↔ permission-catalogue parity.
//
// WHY THIS EXISTS. contexts/SessionContext.tsx's `hasPermission` used to short-circuit
// on `currentUser.role === 'Admin'`, and `role` is inferred from the role row's NAME
// (lib/db/mappers.ts inferUserRoleTier). That bypass silently PAPERED OVER UI gates that
// name a permission which does not exist anywhere: no role could hold them, so they were
// reachable only by the Admin tier, and only by accident. Removing the bypass turned three
// of them into dead surfaces — the Dispatch button (gating on `request:dispatch_members`,
// which is an RPC ACTION name, not a permission), the Appearance › Client Dashboard
// sub-tab, and the Personnel Notes editor.
//
// A gate naming a non-existent permission is ALWAYS a bug, in both directions:
//   * with a role-name bypass it grants the Admin tier something no role can be granted;
//   * without one it renders the control unreachable for everyone.
// So this test asserts every permission string the UI gates on is one the system can
// actually issue — from the GLOBAL_PERMISSIONS catalogue or from a module migration.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** Recursive .ts/.tsx walk (no glob dependency in this repo). */
function walk(dir: string, out: string[] = []): string[] {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return out; }
    for (const name of entries) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full, out);
        else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
}

/**
 * Names the app can actually issue:
 *  1. GLOBAL_PERMISSIONS in lib/db/system.ts — seeded/repaired for every org.
 *  2. Optional-module permissions, which live only in their own migration. That split is
 *     deliberate (see the comment on GLOBAL_PERMISSIONS: cataloguing them makes
 *     repairDatabase start rewriting their descriptions), so the migrations are a
 *     first-class source here rather than an exception list.
 */
function knownPermissions(): Set<string> {
    const names = new Set<string>();

    const sys = read('lib/db/system.ts');
    const start = sys.indexOf('const GLOBAL_PERMISSIONS');
    const block = sys.slice(start, sys.indexOf('\n];', start));
    for (const m of block.matchAll(/name:\s*'([^']+)'/g)) names.add(m[1]);

    {
        const sql = read('schema.sql');
        // Permission rows are inserted as ('<name>', '<description>', '<category>').
        for (const m of sql.matchAll(/\(\s*'([a-z][a-z0-9_]*(?::[a-z0-9_]+)+)'\s*,/g)) {
            names.add(m[1]);
        }
    }
    return names;
}

/** Every permission string the UI gates a control on. */
function uiPermissionRefs(): Map<string, string[]> {
    const refs = new Map<string, string[]>();
    const files = ['components', 'contexts', 'hooks'].flatMap(d => walk(join(ROOT, d)));
    for (const file of files) {
        const src = readFileSync(file, 'utf8');
        const rel = file.slice(ROOT.length + 1).replace(/\\/g, '/');
        const add = (perm: string) => {
            if (!refs.has(perm)) refs.set(perm, []);
            if (!refs.get(perm)!.includes(rel)) refs.get(perm)!.push(rel);
        };
        // hasPermission('x') — the overwhelmingly common form.
        for (const m of src.matchAll(/hasPermission\(\s*'([^']+)'\s*\)/g)) add(m[1]);
        // Tab/sub-tab descriptors: `permission: 'x'` and `anyOf: ['x', 'y']`.
        for (const m of src.matchAll(/permission:\s*'([^']+)'/g)) add(m[1]);
        for (const m of src.matchAll(/anyOf:\s*\[([^\]]+)\]/g)) {
            for (const p of m[1].matchAll(/'([^']+)'/g)) add(p[1]);
        }
    }
    return refs;
}

describe('every permission the UI gates on is one the system can actually issue', () => {
    it('has no gate naming a permission that exists in no catalogue and no migration', () => {
        const known = knownPermissions();
        const refs = uiPermissionRefs();

        const unknown = [...refs.entries()]
            .filter(([perm]) => !known.has(perm))
            .map(([perm, files]) => `${perm}  ←  ${files.join(', ')}`)
            .sort();

        // A failure here is one of two bugs, and the message says which to look for:
        //  * a typo / an RPC ACTION name used where a PERMISSION belongs (the
        //    `request:dispatch_members` case — check api/services.ts's fullPermissionMap
        //    for what that action actually maps to); or
        //  * a genuinely new permission that was wired into the UI but never added to
        //    GLOBAL_PERMISSIONS (lib/db/system.ts) or to a module migration.
        expect(unknown, `UI gates on permissions that no role can ever hold:\n  ${unknown.join('\n  ')}`).toEqual([]);
    }, timeBudget(60_000));

    it('sanity: the extractors actually found the catalogue and the UI refs', () => {
        // Guards against the test silently passing because a regex stopped matching.
        const known = knownPermissions();
        const refs = uiPermissionRefs();
        expect(known.size).toBeGreaterThan(60);
        expect(refs.size).toBeGreaterThan(60);
        expect(known.has('admin:access')).toBe(true);
        expect(known.has('request:dispatch')).toBe(true);
        // The three that this branch fixed — two by cataloguing, one by correcting the
        // string. If any regresses, the first test fails; these pin the specific repairs.
        expect(known.has('admin:config:settings')).toBe(true);
        expect(known.has('user:manage:personnel_notes')).toBe(true);
        expect(known.has('request:dispatch_members')).toBe(false); // action name, not a perm
        // The places panel gates on these; they must be catalogued, not only in a v16
        // migration (this catalogue reads root migrations only).
        expect(known.has('org:places:view')).toBe(true);
        expect(known.has('org:places:manage')).toBe(true);
        expect(known.has('org:places:archive')).toBe(false); // action name, not a perm
    }, timeBudget(60_000));
});
