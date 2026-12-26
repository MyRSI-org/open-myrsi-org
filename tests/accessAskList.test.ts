// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { HOME_WIDGETS } from '../components/views/home/widgetRegistry';
import {
    ASKABLE_VIEWS, ASKABLE_WIDGETS, ASK_KEYS, HOLDER_NAMEABLE, HOLDER_NAMES_MAX, askAgainAt, askTargetOf, askTextOf,
} from '../lib/accessAsks';
import { isRetiredPermission } from '../lib/retiredPermissions';
import { moduleSpec } from '../lib/modules';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

// =============================================================================
// The names a member may read the holders of, and ask for, are an ALLOWLIST. Never an admin name, a clearance name or a
// retired one; every ask target's names on it; the seven held-able Home widgets asked for under exactly the registry's
// permissions and switch (so the tray and the server answer the same question); every key fits 045's CHECK; every module a
// real switch. Pure: lib/accessAsks.ts imports nothing.
// =============================================================================

const KEY_CHECK = /^[a-z][a-z0-9_:.-]{0,79}$/; // 045 access_asks_key_check

describe('HOLDER_NAMEABLE', () => {
    it('never an admin, console or clearance name, never a retired one, at most HOLDER_NAMES_MAX', () => {
        expect(HOLDER_NAMEABLE.length).toBeLessThanOrEqual(HOLDER_NAMES_MAX);
        const catalogue = permissionCatalogue();
        for (const name of HOLDER_NAMEABLE) {
            expect(catalogue.has(name)).toBe(true);
            expect(name).not.toMatch(/^admin:/);
            expect(name).not.toMatch(/clearance/);
            expect(name).not.toMatch(/^(system|support|console|platform):/);
            expect(isRetiredPermission(name)).toBe(false);
        }
    });
});

describe('the ask targets', () => {
    it('every held-able Home widget, under exactly its registry permissions and switch; none other', () => {
        const held = Object.values(HOME_WIDGETS).filter((w) => w.permissions.length > 0);
        expect(Object.keys(ASKABLE_WIDGETS).sort()).toEqual(held.map((w) => w.key).sort());
        for (const w of held) {
            const t = ASKABLE_WIDGETS[w.key];
            expect([...t.names].sort()).toEqual([...w.permissions].sort());
            expect(t.module ?? null).toEqual(w.government ? 'government' : (w.feature ?? null));
        }
    });

    it('every target: its names nameable, its key 045-shaped and its own, its switch a real module', () => {
        expect(new Set(ASK_KEYS).size).toBe(ASK_KEYS.length);
        for (const t of [...Object.values(ASKABLE_WIDGETS), ...Object.values(ASKABLE_VIEWS)]) {
            expect(t.key).toMatch(KEY_CHECK);
            expect(t.names.length).toBeGreaterThan(0);
            for (const n of t.names) expect(HOLDER_NAMEABLE).toContain(n);
            if (t.module) expect(moduleSpec(t.module)?.key).toBe(t.module);
            expect(askTargetOf(t.key)).toBe(t);
        }
        for (const [view, t] of Object.entries(ASKABLE_VIEWS)) expect(t.key).toBe(`view:${view}`);
    });

    it('anything else is no target', () => {
        for (const k of ['finances', 'view:finances', 'view:admin', 'assigned_work', 'view:', 'constructor', 'view:constructor', 'OPERATIONS', 1, null]) {
            expect(askTargetOf(k)).toBeNull();
        }
    });
});

describe('the words and the cool-down', () => {
    it('a reason: trimmed, required, at most 300 characters', () => {
        expect(askTextOf('  why  ', 'missing')).toEqual({ text: 'why' });
        expect(askTextOf(' ', 'missing')).toEqual({ problem: 'missing' });
        expect(askTextOf(7, 'missing')).toEqual({ problem: 'missing' });
        expect(askTextOf('x'.repeat(301), 'missing')).toEqual({ problem: 'Keep it to 300 characters.' });
    });

    it('7 days after a decline, 1 after a withdrawal, none after a grant or a close', () => {
        const at = '2026-11-03T10:00:00.000Z';
        const now = Date.parse(at) + 3_600_000;
        expect(askAgainAt('declined', at, now)).toBe('2026-11-10T10:00:00.000Z');
        expect(askAgainAt('withdrawn', at, now)).toBe('2026-11-04T10:00:00.000Z');
        expect(askAgainAt('withdrawn', at, Date.parse(at) + 2 * 86_400_000)).toBeNull();
        expect(askAgainAt('granted', at, now)).toBeNull();
        expect(askAgainAt('closed', at, now)).toBeNull();
    });
});
