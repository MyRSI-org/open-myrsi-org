// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
    CONSOLE_AREA_IDS, CONSOLE_PAGES, CONSOLE_PAGE_IDS, canEnterConsole, canOpenPage, consoleAreasFor, type ConsolePageId,
} from '../lib/adminConsole/pages';
import { canOpenConsolePage, consoleModuleOn, type ViewGateContext } from '../lib/navManifest';
import { canOpenView } from '../lib/viewGates';
import { permissionSatisfied } from '../lib/permissionImplications';
import { moduleOn } from '../lib/modules';
import { CONSOLE_REGISTRY } from '../components/views/admin/console/registry';
import { AREA_DRESS, PAGE_DRESS, areaLanding, crumbsOf } from '../components/views/admin/console/shell/consoleNav';

// =============================================================================
// The console's CLIENT gate is the page registry's own rule.
// =============================================================================
// The rail, Home's cards, ⌘K, the address bar, the bell's links and the console's refusal all ask
// lib/navManifest.ts canOpenConsolePage (a ViewGateContext: hasPermission is permissionSatisfied over the
// viewer's resolved set, the server's own answer). The server asks lib/adminConsole/pages.ts canOpenPage /
// canEnterConsole. So the chrome never offers a page the server would refuse, nor hides one it would
// serve; and holds the registry of page components to the registry of pages, one each.

const PAGE_PERMS = [...new Set(CONSOLE_PAGES.flatMap((p) => p.anyOf))];
const EXTRA = ['comms:manage', 'intel:view', 'operations:view', 'request:dispatch', 'admin:broadcast:eam'];

function* sweep(): Generator<{ held: string[]; features: Record<string, { enabled?: boolean }>; gov: boolean; client: boolean }> {
    const singles = [...PAGE_PERMS, ...EXTRA].map((p) => [p]);
    const pairs: string[][] = [];
    for (let i = 0; i < PAGE_PERMS.length; i += 3) pairs.push([PAGE_PERMS[i], PAGE_PERMS[(i + 7) % PAGE_PERMS.length]]);
    // The index's own listing rule (`indexAnyOf`); the invite and the links open pages of Connections the Overview never lists.
    const listing = [['admin:config:branding', 'admin:config:tools'], ['admin:config:branding', 'admin:config:discord'], ['admin:config:tools', 'comms:manage']];
    const sets = [[], ...singles, ...pairs, ...listing, PAGE_PERMS];
    const moduleStates: Array<[Record<string, { enabled?: boolean }>, boolean]> = [[{}, false], [{}, true], [{ intel: { enabled: false } }, true], [{ intel: { enabled: false } }, false]];
    for (const held of sets) {
        for (const [features, gov] of moduleStates) {
            yield { held, features, gov, client: false };
        }
    }
    yield { held: PAGE_PERMS, features: {}, gov: true, client: true };
}

const ctxOf = (held: string[], features: Record<string, { enabled?: boolean }>, gov: boolean, client: boolean): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(held, p),
    isClient: client,
    features,
    governmentsEnabled: gov,
});

describe('canOpenConsolePage is the registry\'s canOpenPage', () => {
    it('agrees for every page, across the sweep (a Client opens nothing)', () => {
        let compared = 0;
        for (const { held, features, gov, client } of sweep()) {
            const ctx = ctxOf(held, features, gov, client);
            const serverModuleOn = (key: string) => (key === 'government' ? gov : moduleOn(features, key));
            for (const id of CONSOLE_PAGE_IDS) {
                const server = !client && canOpenPage(held, id, serverModuleOn);
                expect(canOpenConsolePage(id, ctx), `${id} for [${held.join(', ')}] gov=${gov} intel=${JSON.stringify(features.intel ?? null)} client=${client}`).toBe(server);
                compared++;
            }
            expect(canOpenConsolePage('home', ctx)).toBe(!client && canEnterConsole(held, serverModuleOn));
            expect(canOpenView('admin', ctx)).toBe(!client && canEnterConsole(held, serverModuleOn));
        }
        expect(compared).toBeGreaterThan(1000);
    });

    it('the nav offers no console to a holder of the notices permission alone (their notices are OPERATE › Broadcasts\'), nor of settings alone', () => {
        for (const held of [['admin:config:notices'], ['admin:config:settings'], ['admin:config:notices', 'admin:config:settings']]) {
            const ctx = ctxOf(held, {}, false, false);
            expect(canOpenView('admin', ctx), held.join()).toBe(false);
            expect(canOpenConsolePage('home', ctx), held.join()).toBe(false);
        }
        expect(canOpenView('broadcasts', ctxOf(['admin:config:notices'], {}, false, false))).toBe(true);
    });

    it('reads Government from its own switch and every other module from features', () => {
        const ctx = ctxOf([], { intel: { enabled: false } }, true, false);
        expect(consoleModuleOn(ctx)('government')).toBe(true);
        expect(consoleModuleOn(ctx)('intel')).toBe(false);
        expect(consoleModuleOn(ctxOf([], {}, false, false))('government')).toBe(false);
        expect(consoleModuleOn(ctxOf([], {}, false, false))('intel')).toBe(true); // default-on
    });

    it('the areas the rail draws are the registry\'s areas for the viewer, and each lands on a page they open', () => {
        for (const { held, features, gov } of sweep()) {
            const ctx = ctxOf(held, features, gov, false);
            const canOpen = (p: ConsolePageId) => canOpenConsolePage(p, ctx);
            const drawn = CONSOLE_AREA_IDS.filter((a) => areaLanding(a, canOpen) !== null);
            expect(drawn).toEqual(consoleAreasFor(held, (key) => (key === 'government' ? gov : moduleOn(features, key))));
            for (const a of drawn) expect(canOpen(areaLanding(a, canOpen) as ConsolePageId)).toBe(true);
        }
    });
});

describe('the registry of page components', () => {
    it('has exactly one component for every page id, and nothing else', () => {
        expect(Object.keys(CONSOLE_REGISTRY).sort()).toEqual([...CONSOLE_PAGE_IDS].sort());
        for (const id of CONSOLE_PAGE_IDS) expect(CONSOLE_REGISTRY[id], id).toBeTruthy();
    });

    it('every page and area is dressed (a glyph and its words), and every breadcrumb names the page last', () => {
        for (const id of CONSOLE_PAGE_IDS) {
            expect(PAGE_DRESS[id].icon, id).toMatch(/^fa-/);
            expect(PAGE_DRESS[id].sentence, id).not.toMatch(/\.$/);
        }
        for (const a of CONSOLE_AREA_IDS) expect(AREA_DRESS[a].purpose, a).not.toMatch(/\.$/);
        expect(crumbsOf('platform.data')).toEqual(['Server', 'Data & maintenance']);
        expect(crumbsOf('modules')).toEqual(['Console', 'Modules']);
        expect(crumbsOf('structure')).toEqual(['Console', 'Structure']);
        expect(crumbsOf('home')).toEqual(['Console']);
    });
});
