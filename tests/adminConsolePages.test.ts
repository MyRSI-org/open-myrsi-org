import { describe, it, expect } from 'vitest';

// =============================================================================
// The admin console's pure registries (lib/adminConsole/pages.ts, lib/adminConsole/setupDecisions.ts,
// lib/console/purgeTargets.ts) held to the things they name.
//   - every page gate is a real permission (the catalogue a role can be granted), and one the SERVER uses: a page
//     opens only for someone an action or a subset lets do something there;
//   - the gate is a permission, never a role, and an area the viewer cannot open is ABSENT.
//   - `placeOf` is the nav label › area › page as rendered, so a frozen notice names a page that exists;
//   - the set-up list's keys fit 017's CHECK, its permissions are real, its links are pages, its words registered;
//   - the purge targets name tables and columns the schema has, and words the vocabulary knows.
// =============================================================================

import {
    CONSOLE_AREA_IDS, CONSOLE_AREAS, CONSOLE_NAV_LABEL, CONSOLE_PAGES, CONSOLE_PAGE_IDS, RETIRED_CONSOLE_PAGES, areaPages, canEnterConsole,
    canOpenPage, consoleAreasFor, consolePagesFor, consolePage, footnotePermission, isConsolePageId, isRetiredConsolePageId, listedOnIndex, placeOf, type ModuleOn,
} from '../lib/adminConsole/pages';
import { SETUP_DECISIONS, SETUP_DECISION_KEY_RE, isSetupDecisionKey, setupDecisionsFor, setupRowNow } from '../lib/adminConsole/setupDecisions';
import { PURGE_TARGETS } from '../lib/console/purgeTargets';
import { permissionCatalogue } from './fixtures/permissionCatalogue';
import { columnsOf } from './fixtures/consoleDb';
import { fullPermissionMap } from '../api/services';
import { SUBSET_REQUIRED_PERMISSION } from '../api/query';
import { labelForView } from '../lib/navManifest';
import { isRegisteredStatus } from '../lib/statusVocabulary';
import { RELEASE_LINE_RE } from '../lib/releaseNotices';
import { MODULES } from '../lib/modules';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { DISPATCHER_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS } from '../lib/db/seeder';

const allOn: ModuleOn = () => true;
const allOff: ModuleOn = () => false;
const catalogue = permissionCatalogue();
const serverPermissions = new Set([...Object.values(fullPermissionMap), ...Object.values(SUBSET_REQUIRED_PERMISSION)]);

describe('the page registry', () => {
    it('lists every page once, in rail order, each in a known area', () => {
        expect(CONSOLE_PAGES.map((p) => p.id)).toEqual([...CONSOLE_PAGE_IDS]);
        expect(new Set(CONSOLE_PAGE_IDS).size).toBe(CONSOLE_PAGE_IDS.length);
        for (const p of CONSOLE_PAGES) if (p.area !== null) expect(CONSOLE_AREA_IDS, p.id).toContain(p.area);
        for (const a of CONSOLE_AREA_IDS) expect(areaPages(a).length, a).toBeGreaterThan(0);
    });

    it('has six areas, Modules after Structure; the Broadcast area is gone', () => {
        expect(CONSOLE_AREAS.map((a) => a.label)).toEqual(['People', 'Structure', 'Modules', 'Connections', 'Branding', 'Server']);
        expect(CONSOLE_PAGE_IDS.some((id) => id.startsWith('broadcast'))).toBe(false);
    });

    it('Branding is Identity and a tab per audience, each on the permission its writes sit on', () => {
        expect(areaPages('public').map((p) => [p.id, p.label, [...p.anyOf]])).toEqual([
            ['public.name', 'Identity', ['admin:config:branding', 'admin:config:theme']],
            ['public.page', 'Public page', ['admin:config:branding']],
            ['public.legal', 'Clients', ['admin:config:branding']],
            ['public.sounds', 'Sounds', ['admin:config:branding']],
            ['public.preview', 'Link preview', ['admin:config:metadata']],
        ]);
        for (const [id, action] of [
            ['public.name', 'admin:update_branding_identity'], ['public.name', 'admin:update_theme_config'], ['public.page', 'admin:update_public_page_config'],
            ['public.legal', 'admin:update_branding_config'], ['public.legal', 'admin:update_hero_config'], ['public.sounds', 'admin:update_branding_config'],
            ['public.preview', 'admin:update_opengraph_config'],
        ] as const) {
            expect(consolePage(id).anyOf, `${id} ${action}`).toContain(fullPermissionMap[action]);
        }
    });

    it('Links members use is Connections\' (was Broadcast › Resource links); Discord is the bot\'s alone (the client invite is Clients\')', () => {
        expect(consolePage('connections.links')).toMatchObject({ area: 'connections', label: 'Links members use' });
        expect(consolePage('connections.links').anyOf).toEqual(['admin:config:tools']);
        expect(consolePage('connections.discord').anyOf).toEqual(['admin:config:discord']);
    });

    // The permission each of the old admin panel's 24 tabs sat on, frozen here as the record of what already
    // opened this work.
    const OLD_ADMIN_TAB_GATES = new Set([
        'admin:access', 'admin:view:roster', 'admin:view:clients', 'admin:config:units', 'admin:config:ranks', 'hr:manage:positions',
        'admin:config:roles', 'admin:config:clearance', 'admin:user:ban', 'admin:config:certifications', 'admin:config:notices',
        'admin:config:tools', 'gov:admin', 'admin:config:discord', 'radio:manage', 'admin:config:ai', 'intel:manage',
        'admin:config:branding', 'admin:config:theme', 'admin:config:settings', 'admin:config:metadata', 'admin:config:features',
        'admin:config:servicetypes',
    ]);

    it('every gate is a real permission that already opened this work: an action or a subset sits on it, or the old admin tab did', () => {
        const gates = [...new Set(CONSOLE_PAGES.flatMap((p) => p.anyOf))];
        expect(gates.length).toBeGreaterThan(15);
        for (const g of gates) {
            expect(catalogue.has(g), `${g} is not in the permission catalogue`).toBe(true);
            expect(serverPermissions.has(g) || OLD_ADMIN_TAB_GATES.has(g), `${g} opens a page but nothing on the server or the old panel sits on it`).toBe(true);
        }
        // the new ones are the server's: deleting old records, and the two award catalogues Credentials gained
        for (const g of ['admin:data:purge', 'admin:config:commendations', 'admin:config:specializations', 'admin:user:update_role']) {
            expect(serverPermissions.has(g), g).toBe(true);
        }
    });

    it('a module page names a real module key', () => {
        const keys = new Set([...MODULES.map((m) => m.key), 'government']);
        for (const p of CONSOLE_PAGES) if (p.module) expect(keys.has(p.module), p.id).toBe(true);
    });

    it('only Home and the index pages have a derived gate', () => {
        for (const p of CONSOLE_PAGES) {
            if (p.id === 'home' || p.index) expect(p.anyOf, p.id).toEqual([]);
            else expect(p.anyOf.length, p.id).toBeGreaterThan(0);
        }
    });
});

describe('the gate — a permission, never a role; absent, never greyed', () => {
    it('a member with only admin:config:notices does not enter: their notices are written on OPERATE › Broadcasts', () => {
        const held = ['admin:config:notices'];
        expect(canEnterConsole(held, allOn)).toBe(false);
        expect(consolePagesFor(held, allOn)).toEqual([]);
        expect(consoleAreasFor(held, allOn)).toEqual([]);
    });

    it('a holder of the branding permission alone opens Identity and the four audience tabs it writes, nothing of Connections', () => {
        expect(consolePagesFor(['admin:config:branding'], allOn)).toEqual([
            'home', 'public.name', 'public.page', 'public.legal', 'public.sounds',
        ]);
        expect(consolePagesFor(['admin:config:theme'], allOn)).toEqual(['home', 'public.name']);
        expect(consolePagesFor(['admin:config:metadata'], allOn)).toEqual(['home', 'public.preview']);
        // admin:config:settings gates no write: it opens nothing of the console now.
        expect(canEnterConsole(['admin:config:settings'], allOn)).toBe(false);
    });

    it('an index opens only when it lists a page for the viewer: Connections\' Overview never for the links alone', () => {
        for (const held of [['admin:config:tools'], ['admin:config:branding', 'admin:config:tools']]) {
            expect(canOpenPage(held, 'connections', allOn), held.join()).toBe(false);
            expect(canOpenPage(held, 'connections.links', allOn), held.join()).toBe(true);
        }
        expect(canOpenPage(['admin:config:branding'], 'connections.discord', allOn)).toBe(false);
        for (const held of [['admin:config:discord'], ['comms:manage'], ['admin:config:ai'], ['admin:config:branding', 'comms:manage']]) {
            expect(canOpenPage(held, 'connections', allOn), held.join()).toBe(true);
        }
        expect(listedOnIndex(['admin:config:discord'], consolePage('connections.discord'))).toBe(true);
        expect(listedOnIndex(['admin:config:tools'], consolePage('connections.links'))).toBe(false);
        expect(listedOnIndex(['admin:config:units'], consolePage('structure.units'))).toBe(true);
    });

    it('nobody without a page permission enters: the seeded Client and Member defaults, and an empty set', () => {
        for (const held of [[], CLIENT_DEFAULT_PERMS, MEMBER_DEFAULT_PERMS]) {
            expect(canEnterConsole(held, allOn)).toBe(false);
            expect(consolePagesFor(held, allOn)).toEqual([]);
            expect(consoleAreasFor(held, allOn)).toEqual([]);
        }
    });

    it('an index page opens with any page of its area, and only then', () => {
        expect(canOpenPage(['admin:config:ranks'], 'structure', allOn)).toBe(true);
        expect(canOpenPage(['admin:config:ai'], 'structure', allOn)).toBe(false);
        expect(canOpenPage(['admin:config:ai'], 'connections', allOn)).toBe(true);
    });

    it('a module page is absent while its module is off', () => {
        expect(canOpenPage(['gov:admin'], 'structure.government', allOn)).toBe(true);
        expect(canOpenPage(['gov:admin'], 'structure.government', allOff)).toBe(false);
        expect(canOpenPage(['intel:manage'], 'connections.intel', allOff)).toBe(false);
        // the area goes with it when it was the only page
        expect(consoleAreasFor(['intel:manage'], allOff)).toEqual([]);
    });

    // Modules also opens for gov:admin, whatever Government's switch says (it is where Government is turned back on);
    // the page draws only Government's switch for them. Nothing else widens: no other page or area.
    it('Modules opens for gov:admin, Government on or off; nothing else opens for gov:admin alone', () => {
        expect(consolePage('modules').anyOf).toEqual(['admin:config:features', 'gov:admin']);
        expect(consolePage('modules').module).toBeUndefined();
        expect(consolePagesFor(['gov:admin'], allOff)).toEqual(['home', 'modules']);
        expect(consolePagesFor(['gov:admin'], allOn).sort()).toEqual(['home', 'modules', 'structure', 'structure.government', 'structure.office_grants']);
        expect(consoleAreasFor(['gov:admin'], allOff)).toEqual(['modules']);
    });

    it('a seeded Dispatcher opens what its permissions open — Positions, Radio, Analytics, Data — not Permission sets', () => {
        const pages = consolePagesFor(DISPATCHER_DEFAULT_PERMS, allOn);
        expect(pages).toEqual(expect.arrayContaining(['structure.positions', 'connections.radio', 'analytics', 'platform.data']));
        expect(pages).not.toContain('people.sets');
        expect(pages).not.toContain('connections.discord');
    });

    it('the footnote names the first page permission the viewer holds; none for a derived page', () => {
        expect(footnotePermission(['admin:config:theme', 'admin:config:metadata'], 'public.name')).toBe('admin:config:theme');
        expect(footnotePermission(['admin:config:branding', 'admin:config:theme'], 'public.name')).toBe('admin:config:branding');
        expect(footnotePermission(['admin:config:branding', 'admin:config:discord'], 'connections.discord')).toBe('admin:config:discord');
        expect(footnotePermission(['admin:access'], 'platform.data')).toBe('admin:access');
        expect(footnotePermission(['admin:config:roles'], 'home')).toBeNull();
        expect(footnotePermission([], 'people.sets')).toBeNull();
    });

    it('the registry source never names a role', async () => {
        const { readFileSync } = await import('node:fs');
        const src = readFileSync('lib/adminConsole/pages.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        expect(src.length).toBeGreaterThan(2000);
        expect(src).not.toMatch(/\.role\b|role\s*===|roleName|roleId|'Admin'|"Admin"|'Client'|"Client"/);
    });
});

describe('placeOf — the words a notice names a page with', () => {
    it('is the nav label › area › page as rendered, a repeated word said once', () => {
        expect(CONSOLE_NAV_LABEL).toBe(labelForView('admin'));
        expect(placeOf('home')).toBe('Admin console');
        expect(placeOf('modules')).toBe('Admin console › Modules');
        expect(placeOf('structure')).toBe('Admin console › Structure');
        expect(placeOf('structure.positions')).toBe('Admin console › Structure › Positions');
        expect(placeOf('people.sets')).toBe('Admin console › People › Permission sets');
        expect(placeOf('analytics')).toBe('Admin console › Analytics');
        expect(placeOf('public.name')).toBe('Admin console › Branding › Identity');
        expect(placeOf('connections.links')).toBe('Admin console › Connections › Links members use');
        for (const id of CONSOLE_PAGE_IDS) expect(placeOf(id).startsWith('Admin console'), id).toBe(true);
    });

    it('a retired page is never a page, and every place it went is one', () => {
        expect(Object.keys(RETIRED_CONSOLE_PAGES).sort()).toEqual(['broadcast.announcements', 'broadcast.links', 'people-bans', 'platform-audit', 'public.colour', 'public.identity']);
        for (const [old, r] of Object.entries(RETIRED_CONSOLE_PAGES)) {
            expect(isConsolePageId(old), old).toBe(false);
            expect(isRetiredConsolePageId(old), old).toBe(true);
            expect(r.view !== undefined || (r.pages !== undefined && r.pages.length > 0), old).toBe(true);
            for (const p of [...(r.pages ?? []), ...Object.values(r.items ?? {}).flat()]) expect(isConsolePageId(p), `${old} → ${p}`).toBe(true);
        }
        expect(RETIRED_CONSOLE_PAGES['broadcast.announcements'].view).toBe('broadcasts');
        expect(RETIRED_CONSOLE_PAGES['broadcast.links'].pages).toEqual(['connections.links']);
        // Identity & theme's four sections: each to the page that holds it now (the client dashboard to Clients' invite).
        expect(RETIRED_CONSOLE_PAGES['public.identity'].items).toEqual({
            identity: ['public.name', 'public.sounds'], theme: ['public.name'], metadata: ['public.preview'], client: ['public.legal'],
        });
        // Colour is Identity's colour band now.
        expect(RETIRED_CONSOLE_PAGES['public.colour'].pages).toEqual(['public.name']);
        for (const bad of ['__proto__', 'constructor', 'toString', 'public.page', '']) expect(isRetiredConsolePageId(bad), bad).toBe(false);
    });

    it('isConsolePageId takes only a registered id', () => {
        for (const bad of ['', 'Home', 'people', 'people.members ', '__proto__', 'constructor', 7, null]) expect(isConsolePageId(bad), String(bad)).toBe(false);
        for (const id of CONSOLE_PAGE_IDS) expect(isConsolePageId(id)).toBe(true);
    });
});

describe('the set-up list', () => {
    it('v16.0 has the six rows in order, then the advertising row (owner, 2026-11-22)', () => {
        expect(setupDecisionsFor('16.0').map((d) => d.key)).toEqual([
            'roles.emergency_senders', 'discord.alert_routes', 'duty.shifts', 'modules.arrived_on', 'comms.net_managers', 'console.purge_holders',
            'people.position_advertising',
        ]);
    });

    it('every key fits 017\'s CHECK, every release is a release line, every permission is real, every link a page', () => {
        for (const d of SETUP_DECISIONS) {
            expect(SETUP_DECISION_KEY_RE.test(d.key), d.key).toBe(true);
            expect(RELEASE_LINE_RE.test(d.release), d.key).toBe(true);
            expect(catalogue.has(d.permission), d.permission).toBe(true);
            expect(isConsolePageId(d.link), d.link).toBe(true);
            expect(isSetupDecisionKey(d.key)).toBe(true);
        }
        expect(isSetupDecisionKey('Bad Key')).toBe(false);
        expect(isSetupDecisionKey('__proto__')).toBe(false);
    });

    it('every word a row can show is a registered status word', () => {
        const words = new Set<string>(['Answered']);
        const d = (k: string) => SETUP_DECISIONS.find((x) => x.key === k)!;
        words.add(String(d('roles.emergency_senders').now({ senders: 31, outsideAdmin: 29 } as never).word));
        words.add(String(d('discord.alert_routes').now({ connected: false, routed: 0, routes: 5 } as never).word));
        for (const w of words) expect(isRegisteredStatus(w), w).toBe(true);
        for (const w of ['Not set up', 'Channel missing', 'Too wide', 'Answered', 'Blocked', 'Listed', 'Not listed', 'Never filled']) {
            expect(isRegisteredStatus(w), w).toBe(true);
        }
    });

    it('an answered row reads Answered and keeps its own line', () => {
        const d = SETUP_DECISIONS.find((x) => x.key === 'console.purge_holders')!;
        expect(setupRowNow(d, { holders: 3 } as never, true)).toEqual({ word: 'Answered', detail: '3 people can manage permission sets' });
        expect(setupRowNow(d, { holders: 1 } as never, false)).toEqual({ word: null, detail: '1 person can manage permission sets' });
    });
});

describe('the purge targets name what the schema has', () => {
    it('each table, date column and cascade key exists; each signal is a known event word', () => {
        for (const t of PURGE_TARGETS) {
            const cols = columnsOf(t.table);
            expect(cols, t.table).not.toBeNull();
            for (const d of t.dateColumns) expect(cols!.has(d), `${t.table}.${d}`).toBe(true);
            expect(cols!.has('organization_id'), `${t.table}.organization_id`).toBe(true);
            for (const c of [...t.cascade, ...t.alsoGoes, ...t.unlinked]) {
                const cc = columnsOf(c.table);
                expect(cc, c.table).not.toBeNull();
                expect(cc!.has(c.column), `${c.table}.${c.column}`).toBe(true);
            }
        }
    });
});

// The console's Government page (tests/govConsolePage.test.tsx draws it).
describe('structure.government', () => {
    it('opens on gov:admin while Government is on, never on gov:manage or gov:view alone, never for a Client', async () => {
        const { canOpenConsolePage } = await import('../lib/navManifest');
        expect(canOpenPage(['gov:admin'], 'structure.government', allOn)).toBe(true);
        expect(canOpenPage(['gov:manage', 'gov:view', 'gov:electoral_officer'], 'structure.government', allOn)).toBe(false);
        expect(canOpenPage(['gov:admin'], 'structure.government', allOff)).toBe(false);
        const ctx = (perms: string[], isClient: boolean) => ({
            hasPermission: (p: string) => perms.includes(p), isClient, features: {}, governmentsEnabled: true,
        }) as unknown as Parameters<typeof canOpenConsolePage>[1];
        expect(canOpenConsolePage('structure.government', ctx(['gov:admin'], false))).toBe(true);
        expect(canOpenConsolePage('structure.government', ctx(['gov:admin'], true))).toBe(false);
        expect(canOpenConsolePage('structure.government', ctx(['gov:manage'], false))).toBe(false);
    });
});
