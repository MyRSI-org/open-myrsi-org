// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// WHY THIS FILE EXISTS
// --------------------
// The v16 shell makes lib/navManifest.ts the ONE source for what a member can reach: the
// Sidebar renders `visibleNav(ctx)`, the deep-link gate (`canOpenView`) answers from the same
// item gates, the header and ⌘K read `labelForView` / `visibleNav`. Two ways that can rot:
//
//   1. an item names a view DashboardApp's switch does not render (a click lands on the
//      fallback view, silently) — pinned by reading the switch's `case '…'` labels;
//   2. the gates that moved out of the old VIEW_GATES table change meaning in the move —
//      pinned by carrying the OLD table here verbatim and sweeping both against the same
//      viewer contexts. This is a behavioural comparison, not a grep of the new source.
//
// Fixed group order, four pinned, empty groups dropped, detail views resolving to their
// parent.
//
// And the client app: a Client gets flat destinations from the same manifest and the deep-link gate refuses
// them every member view (there is no member shell to land in), admitting only CLIENT_EXTRA_VIEWS besides.
// The old table's contract is therefore a MEMBER contract.

import {
    ALL_NAV_ITEMS, NAV_GROUPS, PINNED, FOOT, ALWAYS, CLIENT_NAV, CLIENT_EXTRA_VIEWS, BLUEPRINTS_IN_LOGISTICS, STORE_ICON,
    visibleNav, visibleNavItems, sidebarSections, labelForView, groupForView, itemForView, clientItemForView, navItemMatches, canOpenGovernmentAddress,
    OFF_SIDEBAR_PLACES, visibleOffSidebarPlaces,
    type ViewGateContext, type NavGroupKey, type VisibleNav,
} from '../lib/navManifest';
import { canOpenView, GATED_VIEWS } from '../lib/viewGates';
import { MODULE_NAV, TAB_MODULE_NAV } from '../lib/moduleNav';
import { parseAddress } from '../lib/addressable';
import { permissionSatisfied } from '../lib/permissionImplications';
import { canEnterConsole } from '../lib/adminConsole/pages';
import { moduleOn } from '../lib/modules';

// The session's hasPermission (contexts/SessionContext.tsx) reads the implication ladder, so the gates below
// are judged as the app judges them: radio:manage satisfies a comms:manage gate.
const ctx = (perms: string[] = [], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: p => permissionSatisfied(perms, p),
    isClient: false,
    features: undefined,
    governmentsEnabled: false,
    ...extra,
});

// The old lib/viewGates.ts VIEW_GATES table, verbatim — PLUS, deliberately, the module switch on the six destinations that
// were permission-only: operations (+ operation-detail), hr (+ its five detail views), fleet, alliances, intel and wiki
// are ALSO gated on `onUnlessOff(c, <key>)`, the DEFAULT-ON reading (absent means on) that lib/modules.ts gives those six
// keys. Nothing else in the table moved; Caution Notes left the sidebar, and the v15 key is read as that address
// (lib/addressable.ts, NavigationContext), so it answers to Intelligence's gate. The leaderboard is REMOVED, and the
// roster is the Personnel directory; OPERATE › Comms is on `comms:manage`, with `radio:manage` its alias through the
// ladder; every radio manager still opens it; comms:manage alone now does.
type Gate = (ctx: ViewGateContext) => boolean;
const on = (c: ViewGateContext, key: string) => c.features?.[key]?.enabled === true;
const onUnlessOff = (c: ViewGateContext, key: string) => c.features?.[key]?.enabled !== false;
const onForViewer = (c: ViewGateContext, key: string) =>
    on(c, key) && (!c.isClient || c.features?.[key]?.client_visible !== false);
const OLD_VIEW_GATES: Readonly<Record<string, Gate>> = {
    dispatch: c => c.hasPermission('request:dispatch'),
    operations: c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    'operation-detail': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    'operation-new': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    // The templates page rides the Operations gate.
    'operation-templates': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    // An operation's Settle page rides the Operations gate (the page holds the debrief's own rule for Settle, finance:manage
    // with Finances on, and the server gates its reads).
    'operation-settle': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    // v16 Events EB (an addition, not a change): an event's page and the New event form ride the Operations gate.
    'event-detail': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    'event-new': c => c.hasPermission('operations:view') && onUnlessOff(c, 'operations'),
    warrants: c => (c.hasPermission('intel:view') || c.hasPermission('intel:create')) && onUnlessOff(c, 'intel'),
    intel: c => (c.hasPermission('intel:view') || c.hasPermission('intel:create')) && onUnlessOff(c, 'intel'),
    roster: c => c.hasPermission('user:view:roster') || c.hasPermission('user:toggle_duty'),
    'member-record': c => c.hasPermission('user:view:roster') || c.hasPermission('user:toggle_duty'),
    'org-chart': c => c.hasPermission('user:view:roster'),
    'unit-detail': c => c.hasPermission('user:view:roster'),
    'people-ops': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    hr: c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    'applicant-detail': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    'security-vetting': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    'case-file-detail': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    'internal-transfer-detail': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    'internal-job-detail': c => c.hasPermission('hr:view') && onUnlessOff(c, 'hr'),
    // Fleet opens on ANY fleet permission (My hangar on fleet:manage_own, the register on fleet:view, the staff pages
    // on fleet:manage), and never for a Client.
    fleet: c => !c.isClient && (c.hasPermission('fleet:manage_own') || c.hasPermission('fleet:view') || c.hasPermission('fleet:manage')) && onUnlessOff(c, 'fleet'),
    alliances: c => c.hasPermission('alliance:view') && onUnlessOff(c, 'alliances'),
    government: c => c.hasPermission('gov:view') && c.governmentsEnabled,
    marketplace: c => c.hasPermission('marketplace:view') && onForViewer(c, 'marketplace'),
    'marketplace-listing': c => c.hasPermission('marketplace:view') && onForViewer(c, 'marketplace'),
    blueprints: c => c.hasPermission('blueprint:view') && onForViewer(c, 'blueprints'),
    // Every non-Client member has My money, so Finances opens without finance:view.
    finances: c => on(c, 'finances') && (c.hasPermission('finance:view') || !c.isClient),
    // A Client never reaches the armoury (every qm; read and action is Client-denied on the server).
    quartermaster: c => !c.isClient && c.hasPermission('qm:view') && on(c, 'quartermaster'),
    warehouse: c => c.hasPermission('warehouse:view') && on(c, 'warehouse'),
    // The Logistics roof (any member while a store feature is on; a Client never) and its pages, each on its own gate
    // (lib/navManifest.ts LOGISTICS_PAGES). Quartermaster and Warehouse above keep their gates exactly.
    logistics: c => !c.isClient && (on(c, 'quartermaster') || on(c, 'warehouse') || on(c, 'blueprints')),
    'logistics-short': c => !c.isClient && ((c.hasPermission('qm:view') && on(c, 'quartermaster')) || (c.hasPermission('warehouse:view') && on(c, 'warehouse'))),
    'logistics-places': c => !c.isClient && c.hasPermission('org:places:view'),
    'logistics-movements': c => !c.isClient && ((c.hasPermission('qm:manage') && on(c, 'quartermaster')) || (c.hasPermission('warehouse:view') && on(c, 'warehouse')) || (c.hasPermission('blueprint:manage') && on(c, 'blueprints'))),
    'logistics-era': c => !c.isClient && (on(c, 'quartermaster') || on(c, 'warehouse') || on(c, 'blueprints')) && c.hasPermission('admin:data:era'),
    // Warehouse's pages after Stock on Warehouse's own gate, Blueprints' pages after Requests on Blueprints' gate and
    // never a Client's.
    'warehouse-withdrawals': c => c.hasPermission('warehouse:view') && on(c, 'warehouse'),
    'warehouse-catalogue': c => c.hasPermission('warehouse:view') && on(c, 'warehouse'),
    'warehouse-movements': c => c.hasPermission('warehouse:view') && on(c, 'warehouse'),
    'blueprints-craftable': c => !c.isClient && c.hasPermission('blueprint:view') && on(c, 'blueprints'),
    'blueprints-registry': c => !c.isClient && c.hasPermission('blueprint:view') && on(c, 'blueprints'),
    // The queue on qm:manage, the catalogue on qm:view, a Q-Record for every member (your own; anyone's with qm:manage,
    // in the server's qm_record). Never a Client's.
    'quartermaster-requests': c => !c.isClient && c.hasPermission('qm:manage') && on(c, 'quartermaster'),
    'quartermaster-catalogue': c => !c.isClient && c.hasPermission('qm:view') && on(c, 'quartermaster'),
    'quartermaster-record': c => !c.isClient && on(c, 'quartermaster'),
    academy: c => on(c, 'academy') && !c.isClient && c.hasPermission('academy:view'),
    wiki: c => c.hasPermission('wiki:view') && onUnlessOff(c, 'wiki'),
    // External tools is every member's, never a Client's.
    'external-tools': c => !c.isClient && onUnlessOff(c, 'externalTools'),
    'radio-control': c => c.hasPermission('comms:manage'),
    // Broadcasts is the org's one voice, so a notices holder opens it too, each for their own half; a Client never,
    // whatever they hold.
    broadcasts: c => !c.isClient && (c.hasPermission('admin:broadcast:eam') || c.hasPermission('admin:config:notices')),
    // The console opens for ANY of its pages' permissions; the page registry's own rule
    // (lib/adminConsole/pages.ts canEnterConsole); not admin:access alone. Held as that rule over the sweep's
    // own permissions, so the gate cannot drift from the registry.
    admin: c => !c.isClient && canEnterConsole(
        ALL_PERMS.filter(p => c.hasPermission(p)),
        key => (key === 'government' ? c.governmentsEnabled : moduleOn(c.features, key)),
    ),
};

const ALL_PERMS = [
    'request:dispatch', 'operations:view', 'warrant:view', 'intel:view', 'intel:create', 'user:toggle_duty',
    'user:view:roster', 'hr:view', 'fleet:view', 'alliance:view', 'gov:view', 'marketplace:view', 'blueprint:view',
    'finance:view', 'qm:view', 'warehouse:view', 'academy:view', 'wiki:view', 'radio:manage', 'admin:access',
    'admin:broadcast:eam', 'comms:manage', 'admin:config:notices',
    // The Logistics pages' own permissions.
    'qm:manage', 'blueprint:manage', 'org:places:view', 'admin:data:era',
    // Fleet's other two permissions.
    'fleet:manage_own', 'fleet:manage',
];
const FEATURE_KEYS = [
    'leaderboard', 'externalTools', 'marketplace', 'blueprints', 'finances', 'quartermaster', 'warehouse', 'academy',
    'operations', 'hr', 'wiki', 'alliances', 'fleet', 'intel',
];

/** Every feature module on, client-visible; Government on. */
const fullFeatures = (): ViewGateContext['features'] =>
    Object.fromEntries(FEATURE_KEYS.map(k => [k, { enabled: true, client_visible: true }]));
const FULL = ctx(ALL_PERMS, { features: fullFeatures(), governmentsEnabled: true });

/**
 * Each single permission alone (features on / off), every single feature flipped off
 * or client-hidden against the full permission set, and Government off.
 */
function viewerSweep(): ViewGateContext[] {
    const out: ViewGateContext[] = [ctx(), FULL];
    for (const p of ALL_PERMS) {
        out.push(ctx([p]));
        out.push(ctx([p], { features: fullFeatures(), governmentsEnabled: true }));
    }
    for (const k of FEATURE_KEYS) {
        out.push(ctx(ALL_PERMS, { features: { ...fullFeatures(), [k]: { enabled: false } }, governmentsEnabled: true }));
        out.push(ctx(ALL_PERMS, { features: { ...fullFeatures(), [k]: { enabled: true, client_visible: false } }, governmentsEnabled: true }));
        out.push(ctx(ALL_PERMS, { features: { ...fullFeatures(), [k]: undefined }, governmentsEnabled: true }));
    }
    out.push(ctx(ALL_PERMS, { features: fullFeatures(), governmentsEnabled: false }));
    return out;
}

/** The Client role's real permission set (lib/clientRolePermissions.ts). */
const CLIENT_PERMS = ['request:create', 'request:cancel', 'request:rate', 'marketplace:view', 'marketplace:contract', 'blueprint:view', 'blueprint:request'];

/**
 * The real client permission set with every module on, every module client-hidden or off
 * in turn, no permissions at all, and; the case the tier rule exists for; a Client whose
 * row somehow carries every member permission.
 */
function clientSweep(): ViewGateContext[] {
    const client = (perms: string[], extra: Partial<ViewGateContext> = {}) => ctx(perms, { isClient: true, features: fullFeatures(), governmentsEnabled: true, ...extra });
    const out: ViewGateContext[] = [
        client(CLIENT_PERMS),
        client([]),
        client(CLIENT_PERMS, { features: undefined, governmentsEnabled: false }),
        client(ALL_PERMS),
        client([...ALL_PERMS, ...CLIENT_PERMS]),
    ];
    for (const k of FEATURE_KEYS) {
        out.push(client(CLIENT_PERMS, { features: { ...fullFeatures(), [k]: { enabled: false } } }));
        out.push(client(CLIENT_PERMS, { features: { ...fullFeatures(), [k]: { enabled: true, client_visible: false } } }));
        out.push(client(ALL_PERMS, { features: { ...fullFeatures(), [k]: { enabled: true, client_visible: false } } }));
    }
    return out;
}

const switchCases = (): Set<string> => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'DashboardApp.tsx'), 'utf8');
    return new Set(Array.from(src.matchAll(/case '([a-z-]+)'/g), m => m[1]));
};

describe('navManifest — every destination is a view DashboardApp renders', () => {
    const cases = switchCases();

    it('reads a non-trivial switch (the harness itself is not broken)', () => {
        expect(cases.size).toBeGreaterThan(20);
        expect(cases.has('dashboard')).toBe(true);
    });

    // 'marketplace-listing' is a PHANTOM: the old Sidebar lit Marketplace for it and the old
    // VIEW_GATES gated it, but DashboardApp has never had a case for it (a deep link to it
    // lands on the switch's default). It stays in the manifest so the deep-link gate keeps
    // the old table's answer verbatim; this list is exact so the exemption retires itself
    // the day a renderer appears (the assertion below flips).
    const PHANTOM_DETAIL_VIEWS = ['marketplace-listing'];
    // An old key the app REDIRECTS, never a view of its own. `hr` (the HR hub) likewise; People Ops' landing by every way
    // in (tests/peopleOpsAddress.test.tsx).
    const REDIRECTED_VIEWS = ['warrants', 'hr'];

    it('every item view AND every alsoActive detail view is a switch case (phantoms listed, and still phantoms)', () => {
        for (const navItem of ALL_NAV_ITEMS) {
            expect(cases.has(navItem.view), `manifest view '${navItem.view}' has no case in DashboardApp`).toBe(true);
            for (const v of navItem.alsoActive ?? []) {
                if (PHANTOM_DETAIL_VIEWS.includes(v)) {
                    expect(cases.has(v), `'${v}' now has a case in DashboardApp — retire it from PHANTOM_DETAIL_VIEWS`).toBe(false);
                    continue;
                }
                if (REDIRECTED_VIEWS.includes(v)) {
                    expect(cases.has(v), `'${v}' is redirected; it must not render a view of its own`).toBe(false);
                    expect(parseAddress(`?view=${v}`).view, v).toBe(navItem.view);
                    continue;
                }
                expect(cases.has(v), `alsoActive view '${v}' of '${navItem.view}' has no case in DashboardApp`).toBe(true);
            }
        }
    });

    it('every CLIENT destination and detail view is a switch case too — `account` included — and so is every extra view a Client may open', () => {
        for (const navItem of CLIENT_NAV) {
            expect(cases.has(navItem.view), `client view '${navItem.view}' has no case in DashboardApp`).toBe(true);
            for (const v of navItem.alsoActive ?? []) {
                if (PHANTOM_DETAIL_VIEWS.includes(v)) continue;
                expect(cases.has(v), `client alsoActive view '${v}' of '${navItem.view}' has no case in DashboardApp`).toBe(true);
            }
        }
        expect(cases.has('account')).toBe(true);
        for (const v of CLIENT_EXTRA_VIEWS) expect(cases.has(v), `client extra view '${v}' has no case in DashboardApp`).toBe(true);
    });

    it('no view is claimed by two items', () => {
        const seen = new Map<string, string>();
        for (const navItem of ALL_NAV_ITEMS) {
            for (const v of [navItem.view, ...(navItem.alsoActive ?? [])]) {
                expect(seen.has(v), `'${v}' is claimed by both '${seen.get(v)}' and '${navItem.view}'`).toBe(false);
                seen.set(v, navItem.view);
            }
        }
        const seenClient = new Map<string, string>();
        for (const navItem of CLIENT_NAV) {
            for (const v of [navItem.view, ...(navItem.alsoActive ?? [])]) {
                expect(seenClient.has(v), `'${v}' is claimed by both client items '${seenClient.get(v)}' and '${navItem.view}'`).toBe(false);
                seenClient.set(v, navItem.view);
            }
        }
    });

    it('views that are not places are absent: profile, search, tos, changelog, radio', () => {
        for (const v of ['profile', 'search', 'tos', 'changelog', 'radio']) expect(itemForView(v)).toBeNull();
    });
});

describe('navManifest — the old VIEW_GATES table is still gated identically (moved, not changed)', () => {
    it('GATED_VIEWS is exactly the old table\'s key set', () => {
        expect([...GATED_VIEWS].sort()).toEqual(Object.keys(OLD_VIEW_GATES).sort());
    });

    it('canOpenView agrees with the old gate for every gated view across the member sweep', () => {
        const sweep = viewerSweep();
        expect(sweep.length).toBeGreaterThan(50);
        expect(sweep.every(c => !c.isClient)).toBe(true);
        for (const [view, oldGate] of Object.entries(OLD_VIEW_GATES)) {
            for (const [i, c] of sweep.entries()) {
                expect(canOpenView(view, c), `'${view}' diverged from the old gate on sweep context #${i}`).toBe(oldGate(c));
            }
        }
    });

    it('the always-open destinations stay open to a viewer with nothing, and unknown views still open', () => {
        const none = ctx();
        for (const v of ['dashboard', 'requests', 'request-detail', 'help', 'profile', 'search', 'tos', 'changelog', 'not-a-view']) {
            expect(canOpenView(v, none), v).toBe(true);
        }
        // External tools opens for every member, a member holding nothing included (its module switch the gate).
        for (const v of GATED_VIEWS) expect(canOpenView(v, none), v).toBe(v === 'external-tools');
    });

    it('the sidebar and the deep-link gate answer from the SAME gate — an item is visible iff its view opens', () => {
        for (const c of viewerSweep()) {
            const visible = new Set(visibleNavItems(visibleNav(c)).map(i => i.view));
            for (const navItem of ALL_NAV_ITEMS) {
                expect(visible.has(navItem.view), navItem.view).toBe(canOpenView(navItem.view, c));
            }
        }
    });
});

describe('navManifest — the client app', () => {
    const CLIENT_FULL = ctx(CLIENT_PERMS, { isClient: true, features: fullFeatures(), governmentsEnabled: true });

    // A Client keeps a Blueprints row (they have no Logistics), on Blueprints' own gate and its client_visible
    // switch, between Marketplace and My account.
    it('CLIENT_NAV is Home · My requests · Marketplace · Blueprints · My account, in that order, on the shared keys plus `account`', () => {
        expect(CLIENT_NAV.map(i => [i.view, i.label])).toEqual([
            ['dashboard', 'Home'],
            ['requests', 'My requests'],
            ['marketplace', 'Marketplace'],
            ['blueprints', 'Blueprints'],
            ['account', 'My account'],
        ]);
        expect(CLIENT_NAV[0].gate).toBe(ALWAYS);
        expect(CLIENT_NAV[1].gate).toBe(ALWAYS);
        expect(CLIENT_NAV[4].gate).toBe(ALWAYS);
        expect(CLIENT_NAV[3].icon).toBe(STORE_ICON.blueprints);
        expect(CLIENT_NAV[1].alsoActive).toEqual(['request-detail']);
        expect(Object.isFrozen(CLIENT_NAV)).toBe(true);
        for (const navItem of CLIENT_NAV) {
            expect(navItem.icon).toMatch(/^fa-[a-z-]+$/);
            expect(navItem.label.toLowerCase()).not.toMatch(/lock|upgrade|premium|plan|seat|billing/);
        }
    });

    it('visibleNav for a Client is the flat rows with Marketplace and Blueprints on their gates and NO group — whatever permissions the row carries', () => {
        for (const [i, c] of clientSweep().entries()) {
            const { pinned, groups, foot } = visibleNav(c);
            expect(groups, `client context #${i} got a group`).toEqual([]);
            // Option A's foot row is a member's: a Client's Help is the header's ? (CLIENT_EXTRA_VIEWS).
            expect(foot, `client context #${i} got a foot row`).toEqual([]);
            const marketplaceOpen = c.hasPermission('marketplace:view') && c.features?.marketplace?.enabled === true && c.features?.marketplace?.client_visible !== false;
            const blueprintsOpen = c.hasPermission('blueprint:view') && c.features?.blueprints?.enabled === true && c.features?.blueprints?.client_visible !== false;
            expect(pinned.map(p => p.view), `client context #${i}`).toEqual([
                'dashboard', 'requests', ...(marketplaceOpen ? ['marketplace'] : []), ...(blueprintsOpen ? ['blueprints'] : []), 'account',
            ]);
        }
        // The full member permission set does not turn a Client into a member.
        const { pinned, groups } = visibleNav(ctx(ALL_PERMS, { isClient: true, features: fullFeatures(), governmentsEnabled: true }));
        expect(pinned.map(p => p.view)).toEqual(['dashboard', 'requests', 'marketplace', 'blueprints', 'account']);
        expect(groups).toEqual([]);
    });

    it('canOpenView refuses a Client every member view — admin, roster, search, dispatch, hr, academy, the lot — even with every member permission', () => {
        const memberViews = ALL_NAV_ITEMS.flatMap(i => [i.view, ...(i.alsoActive ?? [])])
            .filter(v => !clientItemForView(v) && !CLIENT_EXTRA_VIEWS.includes(v));
        expect(memberViews).toEqual(expect.arrayContaining(['admin', 'roster', 'dispatch', 'people-ops', 'hr', 'academy', 'operations', 'intel', 'member-record']));
        for (const c of clientSweep()) {
            for (const v of memberViews) expect(canOpenView(v, c), v).toBe(false);
            // Not a place, but a member's: no ⌘K, no search view for a Client.
            expect(canOpenView('search', c)).toBe(false);
            expect(canOpenView('not-a-view', c)).toBe(false);
        }
    });

    it("admits a Client the four on their gates and the extra views (profile, help, the legal pages, What's coming; Blueprints on its own gate)", () => {
        for (const c of clientSweep()) {
            for (const navItem of CLIENT_NAV) {
                expect(canOpenView(navItem.view, c), navItem.view).toBe(navItem.gate(c));
                for (const v of navItem.alsoActive ?? []) expect(canOpenView(v, c), v).toBe(navItem.gate(c));
            }
            // What's coming is a Client's too (they voice on issues and asks).
            for (const v of ['profile', 'help', 'tos', 'changelog', 'whats-coming']) expect(canOpenView(v, c), v).toBe(true);
            expect(canOpenView('blueprints', c)).toBe(OLD_VIEW_GATES.blueprints(c));
        }
        expect(canOpenView('marketplace', ctx([], { isClient: true, features: fullFeatures() }))).toBe(false);
        expect(canOpenView('marketplace', ctx(CLIENT_PERMS, { isClient: true, features: { ...fullFeatures(), marketplace: { enabled: true, client_visible: false } } }))).toBe(false);
        expect(canOpenView('marketplace', CLIENT_FULL)).toBe(true);
        expect(canOpenView('account', ctx([], { isClient: true }))).toBe(true);
    });

    it('the client sidebar and the client gate answer alike: a client item is visible iff its view opens, and nothing visible is refused', () => {
        for (const c of clientSweep()) {
            const visible = new Set(visibleNav(c).pinned.map(i => i.view));
            for (const navItem of CLIENT_NAV) expect(visible.has(navItem.view), navItem.view).toBe(canOpenView(navItem.view, c));
            for (const v of visible) expect(canOpenView(v, c), v).toBe(true);
        }
    });

    it('labelForView names the place in the client words for a Client, and a detail view resolves to its parent', () => {
        expect(labelForView('dashboard', true)).toBe('Home');
        expect(labelForView('requests', true)).toBe('My requests');
        expect(labelForView('request-detail', true)).toBe('My requests');
        expect(labelForView('marketplace', true)).toBe('Marketplace');
        expect(labelForView('marketplace-listing', true)).toBe('Marketplace');
        expect(labelForView('account', true)).toBe('My account');
        // Not a client destination — the header falls back to the org name.
        for (const v of ['profile', 'help', 'admin', 'roster', 'search', 'nope']) expect(labelForView(v, true), v).toBeNull();
        // The default is the member manifest, and `account` is not a member place.
        expect(labelForView('dashboard')).toBe('Dashboard');
        // The place the copy calls "Comms › Nets" is the name the sidebar and the header show.
        expect(labelForView('radio-control')).toBe('Comms');
        expect(labelForView('account')).toBeNull();
        expect(itemForView('account')).toBeNull();
    });

    it('clientItemForView owns the client keys and their detail views, and no member-only key', () => {
        expect(clientItemForView('request-detail')?.view).toBe('requests');
        expect(clientItemForView('marketplace-listing')?.view).toBe('marketplace');
        expect(clientItemForView('account')?.view).toBe('account');
        expect(clientItemForView('blueprints')?.view).toBe('blueprints');
        // A Client's Blueprints is the one address: Craftable and the Registry stay members' pages.
        for (const v of ['admin', 'roster', 'profile', 'help', 'academy', 'blueprints-craftable', 'blueprints-registry']) expect(clientItemForView(v), v).toBeNull();
        expect(CLIENT_EXTRA_VIEWS).toEqual(['profile', 'help', 'tos', 'changelog', 'whats-coming', 'needs-you']);
        expect(Object.isFrozen(CLIENT_EXTRA_VIEWS)).toBe(true);
    });
});

describe('navManifest — the \'s shape', () => {
    it('five pinned in order (option A): Dashboard · Service requests · Dispatch · Operations · Intelligence; Dashboard and requests always', () => {
        expect(PINNED.map(i => i.view)).toEqual(['dashboard', 'requests', 'dispatch', 'operations', 'intel']);
        expect(PINNED[0].gate).toBe(ALWAYS);
        expect(PINNED[1].gate).toBe(ALWAYS);
    });

    it('three groups in the FIXED order PEOPLE · ASSETS · ORG, and visibleNav never reorders them', () => {
        expect(NAV_GROUPS.map(g => g.key)).toEqual(['people', 'assets', 'org']);
        expect(NAV_GROUPS.map(g => g.label)).toEqual(['People', 'Assets', 'Org']);
        const full = visibleNav(FULL);
        expect(full.groups.map(g => g.key)).toEqual(['people', 'assets', 'org']);
        // A partial viewer sees a SUBSEQUENCE of the fixed order, never a permutation.
        for (const c of viewerSweep()) {
            const keys = visibleNav(c).groups.map(g => g.key);
            const order: NavGroupKey[] = ['people', 'assets', 'org'];
            expect(keys).toEqual(order.filter(k => keys.includes(k)));
        }
    });

    it('group membership is option A\'s: ORG is Wiki · Government · Broadcasts · Comms, Help and the console the foot row', () => {
        const byKey = Object.fromEntries(NAV_GROUPS.map(g => [g.key, g.items.map(i => i.view)]));
        // ONE People Ops row, its five sections the module header's tabs.
        expect(byKey.people).toEqual(['roster', 'org-chart', 'people-ops', 'academy', 'alliances']);
        // Quartermaster and Warehouse moved under Logistics; Blueprints too (BLUEPRINTS_IN_LOGISTICS), Logistics
        // its one door and lit for its pages.
        expect(byKey.assets).toEqual(BLUEPRINTS_IN_LOGISTICS ? ['fleet', 'logistics', 'finances', 'marketplace'] : ['fleet', 'logistics', 'blueprints', 'finances', 'marketplace']);
        // Option A: the org's written word, its law, its voice and its nets.
        expect(byKey.org).toEqual(['wiki', 'external-tools', 'government', 'broadcasts', 'radio-control']);
        expect(FOOT.map(i => i.view)).toEqual(['help', 'admin']);
        expect(Object.isFrozen(FOOT)).toBe(true);
        // 5 pinned + 14 grouped + 2 foot: the twenty rows of the regroup and External tools under the Wiki.
        expect(ALL_NAV_ITEMS).toHaveLength(BLUEPRINTS_IN_LOGISTICS ? 21 : 22);
        expect(ALL_NAV_ITEMS.map(i => i.view).sort()).toEqual([...PINNED, ...NAV_GROUPS.flatMap(g => g.items), ...FOOT].map(i => i.view).sort());
    });

    it('No glyph twice in the tree: the rows, the foot and the rail\'s group glyphs are all different', () => {
        const glyphs = [...ALL_NAV_ITEMS.map(i => i.icon), ...NAV_GROUPS.map(g => g.icon)];
        expect(new Set(glyphs).size).toBe(glyphs.length);
        expect(itemForView('operations')?.icon).toBe('fa-crosshairs');
        expect(itemForView('people-ops')?.icon).toBe('fa-user-plus');
        expect(Object.fromEntries(NAV_GROUPS.map(g => [g.key, g.icon]))).toEqual({ people: 'fa-people-group', assets: 'fa-cubes', org: 'fa-building-flag' });
        // Not a Logistics store's either (the rail's ASSETS glyph once read as Warehouse).
        for (const g of NAV_GROUPS) expect(Object.values(STORE_ICON)).not.toContain(g.icon);
    });

    it('External tools is a row under the Wiki for every member; off with its module; never a Client\'s', () => {
        for (const viewer of [FULL, ctx(), ctx(['wiki:view'])]) {
            const org = visibleNav(viewer).groups.find((g) => g.key === 'org')?.items.map((i) => i.view) ?? [];
            expect(org).toContain('external-tools');
            if (org.includes('wiki')) expect(org.indexOf('external-tools')).toBe(org.indexOf('wiki') + 1);
        }
        expect(groupForView('external-tools')).toBe('org');
        expect(labelForView('external-tools')).toBe('External tools');
        expect(GATED_VIEWS).toContain('external-tools');
        // Every member: no duty permission asked (the old gate shut a member out).
        expect(canOpenView('external-tools', ctx())).toBe(true);
        expect(canOpenView('external-tools', ctx(['user:toggle_duty'], { features: { externalTools: { enabled: false } } }))).toBe(false);
        expect(visibleNavItems(visibleNav(ctx([], { features: { externalTools: { enabled: false } } }))).map((i) => i.view)).not.toContain('external-tools');
        expect(canOpenView('external-tools', ctx(ALL_PERMS, { isClient: true }))).toBe(false);
        expect(OFF_SIDEBAR_PLACES.map((i) => i.view)).not.toContain('external-tools');
    });

    it('Jump to reads the off-sidebar places through their gates: What\'s working and the week, a Client none', () => {
        const views = (viewer: ViewGateContext) => visibleOffSidebarPlaces(viewer).map((i) => i.view);
        // What's working is every member's (its link sits under Help), so a member holding nothing finds it too.
        expect(views(ctx())).toEqual(['status', 'week']);
        expect(views(ctx(ALL_PERMS, { isClient: true }))).toEqual([]);
        const [status] = OFF_SIDEBAR_PLACES;
        expect(navItemMatches(status, 'status')).toBe(true);
        expect(navItemMatches(status, "what's working")).toBe(true);
        // A member opens it; a Client holding everything never (not one of a Client's extra views), and it is no sidebar row.
        expect(canOpenView('status', ctx())).toBe(true);
        expect(canOpenView('status', ctx(ALL_PERMS, { isClient: true }))).toBe(false);
        expect(groupForView('status')).toBeNull();
        expect(labelForView('status')).toBe("What's working");
    });

    it('The week: an off-sidebar place every member opens and Jump to finds by its five words; a Client never; no sidebar row', () => {
        const week = OFF_SIDEBAR_PLACES.find((i) => i.view === 'week');
        expect(week).toBeDefined();
        const place = week as NonNullable<typeof week>;
        expect(place.icon).toBe('fa-calendar-week');
        for (const q of ['the week', 'calendar', 'schedule', 'my week', 'agenda']) expect(navItemMatches(place, q), q).toBe(true);
        expect(canOpenView('week', ctx())).toBe(true);
        expect(canOpenView('week', ctx(ALL_PERMS, { isClient: true }))).toBe(false);
        expect(visibleOffSidebarPlaces(ctx(ALL_PERMS, { isClient: true })).map((i) => i.view)).not.toContain('week');
        expect(groupForView('week')).toBeNull();
        expect(labelForView('week')).toBe('The week');
        // No sidebar row: the pinned, every group's items and the foot hold no `week`.
        const nav = visibleNav(ctx(ALL_PERMS));
        expect(nav.pinned.map((i) => i.view)).toEqual(['dashboard', 'requests', 'dispatch', 'operations', 'intel']);
        expect(visibleNavItems(nav).map((i) => i.view)).not.toContain('week');
    });

    it('Comms: comms:manage opens it, and radio:manage, its alias, still does; nothing else; a Client never', () => {
        expect(canOpenView('radio-control', ctx(['comms:manage']))).toBe(true);
        expect(canOpenView('radio-control', ctx(['radio:manage']))).toBe(true);
        for (const p of ['request:dispatch', 'admin:broadcast:eam', 'admin:access', 'user:receive:eam']) {
            expect(canOpenView('radio-control', ctx([p])), p).toBe(false);
        }
        expect(canOpenView('radio-control', ctx(['comms:manage'], { isClient: true }))).toBe(false);
        expect(labelForView('radio-control')).toBe('Comms');
    });

    it('Broadcasts: the sender OR the notices permission opens it; a Client holding both never; nothing else', () => {
        const allOff = Object.fromEntries(FEATURE_KEYS.map(k => [k, { enabled: false }]));
        expect(canOpenView('broadcasts', ctx(['admin:config:notices']))).toBe(true);
        expect(canOpenView('broadcasts', ctx(['admin:config:notices'], { features: allOff }))).toBe(true);
        expect(canOpenView('broadcasts', ctx(['admin:broadcast:eam', 'admin:config:notices']))).toBe(true);
        expect(canOpenView('broadcasts', ctx(['admin:config:notices'], { isClient: true }))).toBe(false);
        expect(canOpenView('broadcasts', ctx(['admin:broadcast:eam', 'admin:config:notices'], { isClient: true }))).toBe(false);
        // A notices holder who is not a sender has ORG with Broadcasts alone (the console's own entry is the foot row's).
        const { groups } = visibleNav(ctx(['admin:config:notices']));
        expect(groups.find(g => g.key === 'org')?.items.map(i => i.view)).toEqual(['external-tools', 'broadcasts']);
        const broadcasts = itemForView('broadcasts');
        for (const q of ['notices', 'announcements']) {
            expect(navItemMatches(broadcasts as NonNullable<typeof broadcasts>, q), q).toBe(true);
        }
    });

    it('Broadcasts: the sender permission alone opens it, whatever modules are off; a Client never; ⌘K finds it by the EAM\'s words', () => {
        const broadcasts = itemForView('broadcasts');
        expect(broadcasts?.label).toBe('Broadcasts');
        expect(groupForView('broadcasts')).toBe('org');
        expect(labelForView('broadcasts')).toBe('Broadcasts');
        // The permission and nothing else: every module off changes nothing.
        const allOff = Object.fromEntries(FEATURE_KEYS.map(k => [k, { enabled: false }]));
        expect(canOpenView('broadcasts', ctx(['admin:broadcast:eam'], { features: allOff }))).toBe(true);
        expect(canOpenView('broadcasts', ctx(['admin:broadcast:eam']))).toBe(true);
        // Comms' permission, the receive permission and the admin console's are not it.
        for (const p of ['radio:manage', 'user:receive:eam', 'admin:access']) {
            expect(canOpenView('broadcasts', ctx([p])), p).toBe(false);
        }
        expect(canOpenView('broadcasts', ctx(['admin:broadcast:eam'], { isClient: true }))).toBe(false);
        // The sidebar gives a sender who is not a radio manager ORG with External tools (every member's) and Broadcasts, and Help in the foot row.
        const { groups, foot } = visibleNav(ctx(['admin:broadcast:eam']));
        expect(groups.map(g => [g.key, g.items.map(i => i.view)])).toEqual([['org', ['external-tools', 'broadcasts']]]);
        expect(foot.map(i => i.view)).toEqual(['help']);
        // ⌘K: the label, and the EAM's own words, case-insensitive (the palette lower-cases the query).
        for (const q of ['broad', 'eam', 'emergency message', 'emergency']) {
            expect(navItemMatches(broadcasts as NonNullable<typeof broadcasts>, q), q).toBe(true);
        }
        expect(navItemMatches(broadcasts as NonNullable<typeof broadcasts>, 'radio')).toBe(false);
    });

    it('a viewer with no permissions gets Dashboard + Service requests pinned, ORG with External tools alone and Help in the foot row — empty groups are DROPPED', () => {
        const { pinned, groups, foot } = visibleNav(ctx());
        expect(pinned.map(i => i.view)).toEqual(['dashboard', 'requests']);
        expect(groups.map(g => [g.key, g.items.map(i => i.view)])).toEqual([['org', ['external-tools']]]);
        expect(visibleNav(ctx([], { features: { externalTools: { enabled: false } } })).groups).toEqual([]);
        expect(foot.map(i => i.view)).toEqual(['help']);
    });

    it('visibleNav returns fresh arrays and never mutates the manifest', () => {
        const before = NAV_GROUPS.map(g => g.items.length);
        visibleNav(ctx());
        expect(NAV_GROUPS.map(g => g.items.length)).toEqual(before);
        expect(Object.isFrozen(NAV_GROUPS)).toBe(true);
        expect(Object.isFrozen(PINNED)).toBe(true);
        expect(Object.isFrozen(FOOT)).toBe(true);
    });

    it('labelForView resolves a detail view to its parent\'s label and returns null for a non-place', () => {
        expect(labelForView('requests')).toBe('Service requests');
        expect(labelForView('request-detail')).toBe('Service requests');
        expect(labelForView('operation-detail')).toBe('Operations');
        expect(labelForView('case-file-detail')).toBe('People Ops');
        // The old key names the row it opens.
        expect(labelForView('hr')).toBe('People Ops');
        expect(labelForView('people-ops')).toBe('People Ops');
        expect(labelForView('marketplace-listing')).toBe('Marketplace');
        expect(labelForView('profile')).toBeNull();
        expect(labelForView('nope')).toBeNull();
        // The directory is named Personnel; the member's own surface is not a place but has a name.
        expect(labelForView('roster')).toBe('Personnel');
        expect(labelForView('member-record')).toBe('Personnel');
        expect(labelForView('me')).toBe('My record');
        expect(labelForView('me', true)).toBeNull();
        expect(groupForView('me')).toBeNull();
    });

    it('groupForView places detail views with their parent and pinned views in no group', () => {
        expect(groupForView('member-record')).toBe('people');
        expect(groupForView('unit-detail')).toBe('people');
        expect(groupForView('marketplace-listing')).toBe('assets');
        expect(groupForView('wiki')).toBe('org');
        // Option A: Intelligence is pinned and Help and the console are the foot row's, so none is in a group.
        for (const v of ['intel', 'warrants', 'help', 'admin']) expect(groupForView(v), v).toBeNull();
        expect(groupForView('dashboard')).toBeNull();
        expect(groupForView('request-detail')).toBeNull();
        expect(groupForView('profile')).toBeNull();
    });

    it('every item carries an icon and a label; no label says "locked"', () => {
        for (const navItem of ALL_NAV_ITEMS) {
            expect(navItem.icon).toMatch(/^fa-[a-z-]+$/);
            expect(navItem.label.trim().length).toBeGreaterThan(0);
            expect(navItem.label.toLowerCase()).not.toMatch(/lock|upgrade|premium/);
        }
    });

    it('each label is its page header\'s own word (one spelling), the old word kept for Jump to, and no second " " word', () => {
        // The modules whose header reads its definition's label: the sidebar says the same word.
        for (const [view, def] of [...Object.entries(MODULE_NAV), ...Object.entries(TAB_MODULE_NAV)]) {
            const navItem = itemForView(view);
            if (navItem && navItem.view === view) expect(navItem.label, view).toBe(def.label);
        }
        // The pages that title themselves (ServiceRequestsView, OrganisationView, HelpHub, WikiView, ExternalToolsView).
        const titled: Record<string, string> = {
            requests: 'Service requests', dispatch: 'Dispatch', operations: 'Operations', 'org-chart': 'Org chart',
            admin: 'Admin console', wiki: 'Wiki', help: 'Help', 'external-tools': 'External tools',
        };
        for (const [view, word] of Object.entries(titled)) expect(labelForView(view), view).toBe(word);
        // Sentence case: no capital after the first word but a proper name's or an initialism's.
        for (const navItem of [...ALL_NAV_ITEMS, ...OFF_SIDEBAR_PLACES]) {
            expect(navItem.label.split(' ').slice(1).filter((w) => /^[A-Z][a-z]/.test(w) && !['Ops'].includes(w)), navItem.label).toEqual([]);
        }
        const old: Array<[string, string]> = [
            ['requests', 'Service Requests'], ['dispatch', 'Dispatch Console'], ['operations', 'Operations Center'], ['org-chart', 'Org Chart'],
            ['admin', 'Admin Console'], ['wiki', 'Org Wiki'], ['help', 'Help & Docs'],
        ];
        for (const [view, word] of old) expect(navItemMatches(itemForView(view)!, word.toLowerCase()), word).toBe(true);
        expect(navItemMatches(itemForView('external-tools')!, 'external tools')).toBe(true);
        for (const navItem of [...ALL_NAV_ITEMS, ...OFF_SIDEBAR_PLACES, ...CLIENT_NAV]) expect('canonLabel' in navItem).toBe(false);
    });
});

// Navigation option A: the tree each kind of viewer gets, the flat group of one and the foot row. Built from the real
// gates, so a row that moves group keeps its gate and switch exactly.
describe('navManifest — option A, the tree per viewer', () => {
    /** The seeded Member role's grants (lib/db/seeder.ts MEMBER_DEFAULT_PERMS). */
    const MEMBER_PERMS = [
        'user:receive:eam', 'fleet:view', 'fleet:manage_own', 'hr:view', 'intel:view', 'intel:view:clearance', 'intel:create', 'operations:view',
        'request:create', 'request:create_adhoc', 'request:accept', 'request:start', 'request:complete', 'request:cancel', 'request:rate',
        'user:toggle_duty', 'user:view:roster', 'user:manage:self', 'wiki:view', 'gov:view', 'gov:participate',
        'marketplace:view', 'marketplace:list', 'marketplace:contract', 'qm:view', 'qm:request', 'warehouse:view', 'warehouse:request',
        'finance:view', 'finance:deposit', 'finance:withdraw_request', 'blueprint:view', 'blueprint:register', 'blueprint:request', 'blueprint:craft',
        'academy:view',
    ];
    const tree = (nav: VisibleNav) => ({
        pinned: nav.pinned.map(i => i.view),
        groups: nav.groups.map(g => [g.key, g.items.map(i => i.view)]),
        foot: nav.foot.map(i => i.view),
    });

    it('an admin with every module on: five pinned, PEOPLE · ASSETS · ORG, and Help and the console in the foot row', () => {
        expect(tree(visibleNav(FULL))).toEqual({
            pinned: ['dashboard', 'requests', 'dispatch', 'operations', 'intel'],
            groups: [
                ['people', ['roster', 'org-chart', 'people-ops', 'academy', 'alliances']],
                ['assets', ['fleet', 'logistics', 'finances', 'marketplace']],
                ['org', ['wiki', 'external-tools', 'government', 'broadcasts', 'radio-control']],
            ],
            foot: ['help', 'admin'],
        });
    });

    it('a plain member with every module on: Intelligence pinned, no Dispatch, ORG is Wiki and Government, the foot row Help alone', () => {
        expect(tree(visibleNav(ctx(MEMBER_PERMS, { features: fullFeatures(), governmentsEnabled: true })))).toEqual({
            pinned: ['dashboard', 'requests', 'operations', 'intel'],
            groups: [
                ['people', ['roster', 'org-chart', 'people-ops', 'academy']],
                ['assets', ['fleet', 'logistics', 'finances', 'marketplace']],
                ['org', ['wiki', 'external-tools', 'government']],
            ],
            foot: ['help'],
        });
    });

    it('a plain member in a new org (the modules\' defaults): Fleet a group of one, drawn flat; ORG the Wiki and External tools', () => {
        const nav = visibleNav(ctx(MEMBER_PERMS));
        expect(tree(nav)).toEqual({
            pinned: ['dashboard', 'requests', 'operations', 'intel'],
            groups: [['people', ['roster', 'org-chart', 'people-ops']], ['assets', ['fleet']], ['org', ['wiki', 'external-tools']]],
            foot: ['help'],
        });
        const sections = sidebarSections(nav.groups);
        expect(sections.map(s => (s.kind === 'group' ? ['group', s.group.key] : ['flat', s.items.map(i => i.view), s.keys]))).toEqual([
            ['group', 'people'],
            ['flat', ['fleet'], ['assets']],
            ['group', 'org'],
        ]);
    });

    it('a member with Intelligence switched off loses only the Intelligence row: its switch and gate moved with it into the pinned', () => {
        const off = ctx(MEMBER_PERMS, { features: { ...fullFeatures(), intel: { enabled: false } }, governmentsEnabled: true });
        const on = ctx(MEMBER_PERMS, { features: fullFeatures(), governmentsEnabled: true });
        expect(visibleNav(off).pinned.map(i => i.view)).toEqual(['dashboard', 'requests', 'operations']);
        expect(visibleNavItems(visibleNav(on)).map(i => i.view).filter(v => v !== 'intel')).toEqual(visibleNavItems(visibleNav(off)).map(i => i.view));
        expect(canOpenView('intel', off)).toBe(false);
        expect(canOpenView('warrants', off)).toBe(false);
        // Without intel:view or intel:create the row is not drawn either, whatever the switch says.
        expect(visibleNav(ctx(MEMBER_PERMS.filter(p => !p.startsWith('intel:')), { features: fullFeatures() })).pinned.map(i => i.view)).not.toContain('intel');
    });

    it('a Client gets the client rows and nothing of the tree: no group, no foot row, no Intelligence', () => {
        const nav = visibleNav(ctx([...ALL_PERMS, ...CLIENT_PERMS], { isClient: true, features: fullFeatures(), governmentsEnabled: true }));
        expect(tree(nav)).toEqual({ pinned: ['dashboard', 'requests', 'marketplace', 'blueprints', 'account'], groups: [], foot: [] });
        expect(sidebarSections(nav.groups)).toEqual([]);
    });

    it('A group of two or more stays a group; a group of one is flat; a run of them shares one flat section, in the fixed order', () => {
        const g = (key: NavGroupKey, n: number) => ({ key, label: key, icon: `fa-${key}`, items: NAV_GROUPS.find(x => x.key === key)!.items.slice(0, n) });
        const shape = (groups: ReturnType<typeof g>[]) => sidebarSections(groups).map(s => (s.kind === 'group' ? s.group.key : `flat:${s.keys.join('+')}`));
        expect(shape([g('people', 2), g('assets', 2), g('org', 2)])).toEqual(['people', 'assets', 'org']);
        expect(shape([g('people', 1), g('assets', 3), g('org', 1)])).toEqual(['flat:people', 'assets', 'flat:org']);
        expect(shape([g('people', 1), g('assets', 1), g('org', 4)])).toEqual(['flat:people+assets', 'org']);
        expect(shape([g('people', 5), g('assets', 1), g('org', 1)])).toEqual(['people', 'flat:assets+org']);
        // Nothing lost or added: every row of every group comes back once, in order.
        const groups = [g('people', 1), g('assets', 4), g('org', 1)];
        const rows = sidebarSections(groups).flatMap(s => (s.kind === 'group' ? s.group.items : s.items)).map(i => i.view);
        expect(rows).toEqual(groups.flatMap(x => x.items.map(i => i.view)));
    });

    it('Help is every member\'s foot row; the console\'s foot row follows the console\'s own gate', () => {
        for (const c of viewerSweep()) {
            const foot = visibleNav(c).foot.map(i => i.view);
            expect(foot[0]).toBe('help');
            expect(foot.includes('admin'), 'admin').toBe(canOpenView('admin', c));
        }
        expect(labelForView('help')).toBe('Help');
        expect(labelForView('admin')).toBe('Admin console');
    });
});

// The case-only frame's ONE rule: Government's own gate, or a court case or a judgment for any member who is not a Client
// while Government is on. The boot, Back, a notice's link, the dashboard and the shell ask it.
describe('canOpenGovernmentAddress', () => {
    const CASE = { kind: 'case' };
    const JUDGMENT = { kind: 'judgment' };
    it('gov:view with Government on opens any Government address, a record or none', () => {
        const c = ctx(['gov:view'], { governmentsEnabled: true });
        for (const r of [null, undefined, CASE, JUDGMENT, { kind: 'bill' }]) expect(canOpenGovernmentAddress(r, c)).toBe(true);
    });
    it('without gov:view only a case or a judgment opens, and only while Government is on', () => {
        const c = ctx([], { governmentsEnabled: true });
        expect(canOpenGovernmentAddress(CASE, c)).toBe(true);
        expect(canOpenGovernmentAddress(JUDGMENT, c)).toBe(true);
        for (const r of [null, undefined, { kind: 'bill' }, { kind: 'order' }, { kind: 'office' }]) expect(canOpenGovernmentAddress(r, c)).toBe(false);
        expect(canOpenGovernmentAddress(CASE, ctx([], { governmentsEnabled: false }))).toBe(false);
        expect(canOpenGovernmentAddress(CASE, ctx(['gov:view'], { governmentsEnabled: false }))).toBe(false);
    });
    it('never a Client, whatever it holds', () => {
        const c = ctx(['gov:view', 'gov:admin'], { governmentsEnabled: true, isClient: true });
        for (const r of [null, CASE, JUDGMENT]) expect(canOpenGovernmentAddress(r, c)).toBe(false);
    });
});
