// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

// =============================================================================
// The Academy's ONE navigation: seven pages on three sections for every hat, a hat being a permission, never a role name.
// Learning (Learning, Catalogue) for anyone who may open the view, Teaching (Instruction, Courses, Runs) on
// academy:instruct, Oversight (Sign-off, Records) on academy:manage; hidden, never greyed; never a Client. The landing: a
// Learning Manager on Sign-off, an instructor on Instruction, everyone else on Learning. No two pages share a label or an
// icon. ⌘K offers the seven pages by their own words and New course to an instructor.
// =============================================================================

import { ACADEMY_NAV, MODULE_NAV, TAB_MODULE_NAV, academyLanding, academyPageOfDef, moduleJumpRows, visibleActions, visibleSections } from '../lib/moduleNav';
import { ACADEMY_PAGES } from '../lib/addressable';
import { permissionSatisfied } from '../lib/permissionImplications';
import type { ViewGateContext } from '../lib/viewGates';

const ON = { academy: { enabled: true } };
const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: ON, governmentsEnabled: false, ...extra,
});
const subsets = (perms: readonly string[]): string[][] =>
    Array.from({ length: 1 << perms.length }, (_, m) => perms.filter((_p, i) => m & (1 << i)));
const pagesOf = (ctx: ViewGateContext) => visibleSections(ACADEMY_NAV, ctx).flatMap((s) => s.pages.map(academyPageOfDef));
const allPages = ACADEMY_NAV.sections.flatMap((s) => s.pages);

describe('the Academy is one model', () => {
    it('it is a module of the module bar, not a view\'s tab state, and its seven pages are the address\'s seven pages in order', () => {
        expect(MODULE_NAV.academy).toBe(ACADEMY_NAV);
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('academy');
        expect(allPages.map(academyPageOfDef)).toEqual([...ACADEMY_PAGES]);
        expect(ACADEMY_NAV.sections.map((s) => [s.key, s.pages.map((p) => p.key)])).toEqual([
            ['learning', ['learning', 'catalogue']], ['teaching', ['instruction', 'courses', 'runs']], ['oversight', ['signoff', 'records']],
        ]);
    });

    it('each hat sees its pages and no other, for every holder (hidden, never greyed: a page it may not open is not listed)', () => {
        for (const perms of subsets(['academy:instruct', 'academy:manage'])) {
            const held = ['academy:view', ...perms];
            const has = (p: string) => permissionSatisfied(held, p);
            const want = ['learning', 'catalogue'];
            if (has('academy:instruct') || has('academy:manage')) want.push('instruction', 'courses', 'runs');
            if (has('academy:manage')) want.push('signoff', 'records');
            expect(pagesOf(ctxOf(held)), held.join(',')).toEqual(want);
        }
        // A member has one section, so the header draws page tabs only (one section draws no section row).
        expect(visibleSections(ACADEMY_NAV, ctxOf(['academy:view'])).map((s) => s.key)).toEqual(['learning']);
    });

    it('a Client, a viewer without academy:view and an org with the Academy off are offered nothing, whatever they hold', () => {
        const everything = ['academy:view', 'academy:instruct', 'academy:manage'];
        expect(visibleSections(ACADEMY_NAV, ctxOf(everything, { isClient: true }))).toEqual([]);
        expect(visibleActions(ACADEMY_NAV, ctxOf(everything, { isClient: true }))).toEqual([]);
        expect(visibleSections(ACADEMY_NAV, ctxOf(['hr:view']))).toEqual([]);
        expect(visibleSections(ACADEMY_NAV, ctxOf(everything, { features: { academy: { enabled: false } } }))).toEqual([]);
        expect(moduleJumpRows(ctxOf(everything, { isClient: true })).filter((r) => r.module === 'Academy')).toEqual([]);
    });

    it('lands a Learning Manager on Sign-off, an instructor on Instruction, everyone else on Learning', () => {
        const landing = (perms: string[]) => academyLanding(visibleSections(ACADEMY_NAV, ctxOf(['academy:view', ...perms])));
        expect(landing([])).toBe('learning');
        expect(landing(['academy:instruct'])).toBe('instruction');
        expect(landing(['academy:manage'])).toBe('signoff');
        expect(landing(['academy:instruct', 'academy:manage'])).toBe('signoff');
        expect(academyLanding([])).toBeNull();
    });

    it('no two pages share a label or an icon, and every page names its own glyph', () => {
        const labels = allPages.map((p) => p.label);
        const icons = allPages.map((p) => p.icon);
        expect(new Set(labels).size).toBe(labels.length);
        expect(icons.every((i) => typeof i === 'string' && /^fa-[a-z0-9-]+$/.test(i))).toBe(true);
        expect(new Set(icons).size).toBe(icons.length);
        // The two v15 Schedules (one member's, one staff's, same word and glyph) are gone as words on a tab.
        expect(labels).not.toContain('Schedule');
    });
});

describe('⌘K', () => {
    it('offers the seven pages by their own words, each on its gate, and New course to an instructor (Courses, then the form)', () => {
        const rows = (perms: string[]) => moduleJumpRows(ctxOf(['academy:view', ...perms])).filter((r) => r.module === 'Academy');
        expect(rows([]).map((r) => r.label)).toEqual(['Learning', 'Catalogue']);
        expect(rows(['academy:instruct']).map((r) => r.label)).toEqual(['Learning', 'Catalogue', 'Instruction', 'Courses', 'Runs', 'New course']);
        const manager = rows(['academy:manage']);
        expect(manager.map((r) => r.label)).toEqual(['Learning', 'Catalogue', 'Instruction', 'Courses', 'Runs', 'Sign-off', 'Records', 'New course']);
        expect(new Set(manager.map((r) => r.id)).size).toBe(manager.length);
        expect(manager.find((r) => r.label === 'Sign-off')?.address).toEqual({ view: 'academy', academy: 'signoff' });
        expect(manager.find((r) => r.label === 'Sign-off')?.icon).toBe('fa-stamp');
        expect(manager.find((r) => r.label === 'New course')?.address).toEqual({ view: 'academy', academy: 'courses', act: 'course' });
        // The old tab names still find their page.
        expect(manager.find((r) => r.label === 'Records')?.keywords).toContain('Reporting');
        expect(manager.find((r) => r.label === 'Catalogue')?.keywords).toContain('Course catalog');
        expect(manager.find((r) => r.label === 'Instruction')?.keywords).toContain('Asking to join');
    });
});
