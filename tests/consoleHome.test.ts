// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The console's own reads (lib/db/console.ts): the permission-shaped home, a page's footnote and the owner's
// set-up list, against the row-store fake.
//   - an area, a figure or a needs-a-human row exists only for a page the viewer can open — absent, never empty, and
//     the reads behind an unopenable page never run;
//   - every block is read on its own and is `unavailable` when its read failed (never a zero for a failure).
//   - the needs-a-human rail is ordered by consequence;
//   - keeping a set-up row needs the row's own permission (SecurityDenial) and the first answer stands;
//   - the footnote counts the OTHER holders, and says "many" past the holder cap, never a capped number.
// =============================================================================

import type { ConsoleDb } from './fixtures/consoleDb';
import { timeBudget } from './helpers/timeBudget';

const h = vi.hoisted(() => ({
    db: null as unknown as ConsoleDb,
    government: true,
    /** Modules switched off (isModuleOn answers true for every other key). */
    off: new Set<string>(),
    calls: [] as string[],
    fail: new Set<string>(),
    holders: {} as Record<string, number>,
    /** The Clients who hold a permission, counted only when the caller passes `excludeClients: false`. */
    clientHolders: {} as Record<string, number>,
    saturated: new Set<string>(),
    /** Per-permission role walks (rolesHoldingPermission); absent = roles 4 and 7. */
    roles: {} as Record<string, number[]>,
    saturatedRoles: new Set<string>(),
    /** The office half of a family's people (officeHoldersOf), per permission. */
    office: {} as Record<string, { state: 'none' } | { state: 'unread' } | { state: 'ok'; members: Array<{ id: number; roleId: number }>; saturated: boolean }>,
    /** The org's features blob as getOrgFeatures answers it (null: the read failed). */
    features: {} as Record<string, unknown> | null,
    enforcement: { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 412, memberLimit: 500, graceUntil: null } as Record<string, unknown>,
    overview: { roles: [] as Array<{ lock: string | null; holderCount: number }>, unheld: [] as string[] },
    settings: {} as Record<string, unknown>,
    /** What getSystemRoles answers (a Client role it cannot place is unknown, never "no Clients"). */
    systemRoles: null as unknown,
    /** A mocked reader: logs its name, fails when told to. */
    read<T>(name: string, value: () => T): T {
        this.calls.push(name);
        if (this.fail.has(name)) throw new Error(`${name} failed`);
        return value();
    },
}));

// The release line, per test: 16.0, the one the set-up decisions belong to (lib/adminConsole/setupDecisions.ts).
const release = vi.hoisted(() => ({ key: '16.0' }));
vi.mock('../lib/version.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/version')>();
    return { ...actual, get RELEASE_KEY() { return release.key; } };
});
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.db.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : k === 'removeChannel' ? () => undefined : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isGovernmentEnabled: async () => h.government,
    isModuleOn: async (_o: string, key: string) => !h.off.has(key),
    getOrgFeatures: async () => h.features,
    getSystemRoles: async () => h.systemRoles,
}));
// The Wiki tools' figure is the gated count of the pages the viewer may read (its gate is proved over the wiki world,
// tests/wikiExportGate.test.ts); here, which viewer it is asked for.
vi.mock('../lib/db/wiki.js', () => ({
    countWikiPagesForReader: async (org: string, viewer: { id?: number }) => h.read(`wiki count for ${viewer?.id}`, () => h.db.tables.wiki_pages.filter((p) => p.organization_id === org).length),
}));
vi.mock('../lib/db/rolesEditor.js', () => ({ getRolesOverview: async () => h.read('overview', () => h.overview) }));
vi.mock('../lib/db/organizations.js', () => ({ getOrgEnforcement: async () => h.read('enforcement', () => h.enforcement) }));
vi.mock('../lib/db/system.js', () => ({ getAllSettings: async () => h.read('settings', () => h.settings) }));
vi.mock('../lib/db/eam.js', () => ({ getLiveEamsFor: async () => h.read('eams', () => []) }));
// The platform notices the slot delivers to the org's members (none unless a test opens one).
const notices = vi.hoisted(() => ({ live: [] as Array<{ id: string; kind: string }> }));
vi.mock('../lib/db/tenantNotices.js', () => ({ getActiveTenantNotices: async () => h.read('notices', () => notices.live) }));
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: async (_o: string, p: string, opts: { excludeClients?: boolean } = {}) => {
        h.calls.push(`holders:${p}`);
        if (h.fail.has(`holders:${p}`)) throw new Error('holders failed');
        return { count: (h.holders[p] ?? 0) + (opts.excludeClients === false ? h.clientHolders[p] ?? 0 : 0), saturated: h.saturated.has(p) };
    },
    // As the real walk: the system Client role (by its id, getSystemRoles) is left out unless the caller passes excludeClients: false.
    rolesHoldingPermission: async (_o: string, p: string, opts: { excludeClients?: boolean } = {}) => {
        const clientId = (h.systemRoles as { client?: { id: number } } | null)?.client?.id;
        const roleIds = (h.roles[p] ?? [4, 7]).filter((r) => opts.excludeClients === false || r !== clientId);
        return { roleIds, saturated: h.saturatedRoles.has(p) };
    },
    HolderLookupUnavailable: class HolderLookupUnavailable extends Error {},
    HOLDER_CAP_MAX: 2000,
}));
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    officeHoldersOf: async (_o: string, p: string) => h.office[p] ?? { state: 'none' },
}));

import { makeConsoleDb } from './fixtures/consoleDb';
import { getConsoleHome, getConsolePageMeta, getSetupSummary, answerSetupDecision, getAdminData, getConsoleModules, MODULE_FIGURES, readAdvertisingPrompt, keepPositionAdvertising } from '../lib/db/console';
import { SecurityDenial } from '../lib/errors';
import { RELEASE_KEY } from '../lib/version';
import { MODULES } from '../lib/modules';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

const ORG = '00000000-0000-4000-8000-0000000000c1';
const NOW = Date.UTC(2026, 9, 3, 12, 0, 0);
const OWNER = ['admin:access', 'admin:view:roster', 'admin:view:clients', 'admin:user:ban', 'admin:config:roles', 'admin:config:units', 'admin:config:ranks',
    'hr:manage:positions', 'admin:config:features', 'admin:config:notices', 'admin:config:discord', 'radio:manage', 'admin:config:ai', 'intel:manage',
    'admin:config:branding', 'admin:data:purge', 'admin:config:servicetypes', 'admin:config:clearance', 'gov:admin', 'admin:broadcast:eam'];
const viewer = (permissions: string[]) => ({ id: 1001, roleId: 4, permissions });

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.db.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.government = true;
    h.systemRoles = { client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } };
    h.off = new Set();
    h.calls = [];
    h.fail = new Set();
    h.holders = { 'admin:config:roles': 3, 'admin:data:purge': 3, 'admin:broadcast:eam': 31, 'user:toggle_duty': 40, 'radio:manage': 6, 'admin:config:notices': 1 };
    h.saturated = new Set();
    h.clientHolders = {};
    h.roles = {};
    h.saturatedRoles = new Set();
    h.office = {};
    h.features = {};
    h.enforcement = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 512, memberLimit: 500, graceUntil: '2026-10-17T00:00:00.000Z' };
    h.overview = { roles: [{ lock: null, holderCount: 1 }, { lock: 'client', holderCount: 1 }, { lock: null, holderCount: 5 }], unheld: ['admin:config:ai', 'gov:vote'] };
    h.settings = { brandingConfig: { termsOfService: '<p>&nbsp;</p>' }, discordConfig: {}, radioConfig: {}, aiConfig: {}, publicPageConfig: { enabled: true }, themeConfig: {} };
    h.db = makeConsoleDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: {}, last_exported_at: null }],
        users: [
            { id: 1001, organization_id: ORG, name: 'Jim', role_id: 4, unit_id: 31, deleted_at: null },
            { id: 1002, organization_id: ORG, name: 'Ana', role_id: 2, unit_id: null, deleted_at: null },
            { id: 1003, organization_id: ORG, name: 'Cy', role_id: 1, unit_id: null, deleted_at: null },
        ],
        // Jim holds Lead (an open holding); a Client's holding of Pilot leaves it vacant.
        user_hr_position_history: [
            { id: 901, organization_id: ORG, user_id: 1001, position_id: 61, position_label: 'Lead', started_at: '2026-01-01T00:00:00.000Z', ended_at: null },
            { id: 902, organization_id: ORG, user_id: 1003, position_id: 62, position_label: 'Pilot', started_at: '2026-01-01T00:00:00.000Z', ended_at: null },
            { id: 903, organization_id: ORG, user_id: 1002, position_id: 62, position_label: 'Pilot', started_at: '2025-01-01T00:00:00.000Z', ended_at: '2025-06-01T00:00:00.000Z' },
        ],
        units: [{ id: 31, organization_id: ORG, name: 'Command' }, { id: 32, organization_id: ORG, name: 'Reserve' }],
        personnel_positions: [{ id: 61, organization_id: ORG, name: 'Lead' }, { id: 62, organization_id: ORG, name: 'Pilot' }],
        organization_ban_appeals: [
            { id: 'a1', organization_id: ORG, ban_id: 501, status: 'pending', created_at: '2026-09-29T00:00:00.000Z' },
            { id: 'a2', organization_id: ORG, ban_id: 502, status: 'pending', created_at: '2026-10-01T00:00:00.000Z' },
            { id: 'a3', organization_id: ORG, ban_id: 503, status: 'accepted', created_at: '2026-08-01T00:00:00.000Z' },
        ],
        // Each appealed ban and who placed it (the placer is recused from its appeal): Ana placed both pending ones.
        organization_bans: [
            { id: 501, organization_id: ORG, user_id: 2001, banned_by: 1002 },
            { id: 502, organization_id: ORG, user_id: 2002, banned_by: 1002 },
            { id: 503, organization_id: ORG, user_id: 2003, banned_by: 1001 },
        ],
        trusted_intel_feeds: [{ id: 1, organization_id: ORG, api_key: 'enc:k' }, { id: 2, organization_id: ORG, api_key: '' }],
        org_setup_answers: [{ organization_id: ORG, release: RELEASE_KEY, decision_key: 'duty.shifts', answered_by: 1001, answered_at: '2026-10-02T00:00:00.000Z' }],
        permissions: [{ id: 1, name: 'admin:config:roles', description: 'Manage permission sets', category: 'System' }],
    });
});

describe('the home is shaped by what the viewer can open', () => {
    // A departed member sits on the Client role but is not a client.
    it('the capacity count leaves a departed member out of the clients', async () => {
        h.db.tables.users.push({ id: 1004, organization_id: ORG, name: 'Dee', role_id: 1, unit_id: null, deleted_at: null, departed_at: '2026-10-03T00:00:00.000Z' });
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.counts).toEqual({ state: 'ok', data: { members: 512, limit: 500, clients: 1 } });
    });
    it('an owner: every area, the counts, the set-up list, and the needs-a-human rail by consequence', async () => {
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(Object.keys(home.areas)).toEqual(['people', 'structure', 'modules', 'connections', 'public', 'platform']);
        for (const [a, b] of Object.entries(home.areas)) expect(b?.state, a).toBe('ok');
        expect(home.counts).toEqual({ state: 'ok', data: { members: 512, limit: 500, clients: 1 } });
        // Never the last export (the org has never been exported here, and still no row).
        expect(home.needsHuman.items.map((i) => i.kind)).toEqual(['over_capacity', 'ban_appeals', 'zero_holder_permissions', 'terms_unpublished', 'setup']);
        expect(home.needsHuman.items[0]).toEqual({ kind: 'over_capacity', members: 512, limit: 500, writesStopAt: '2026-10-17T00:00:00.000Z' });
        expect(home.needsHuman.items[1]).toEqual({ kind: 'ban_appeals', count: 2, oldestAt: '2026-09-29T00:00:00.000Z' });
        expect(home.needsHuman.unavailable).toEqual([]);
        expect(home.setup?.state).toBe('ok');
        const people = home.areas.people?.state === 'ok' ? home.areas.people.data : null;
        expect(people).toEqual({ appealsWaiting: 2, membersNoUnit: 1, members: 512, limit: 500 });
        const structure = home.areas.structure?.state === 'ok' ? home.areas.structure.data : null;
        // Reserve has nobody; Pilot is held by nobody; one set (not the Client set) has a single holder
        expect(structure).toEqual({ emptyUnits: 1, vacantPositions: 1, setsWithOneHolder: 1 });
    });

    // The placer of a ban is recused from its appeal, so the home neither counts nor dates an appeal on a ban they placed.
    it('an appeal on a ban the viewer placed is not counted: the count is the other one, and the oldest is its date', async () => {
        h.db.tables.organization_bans[0].banned_by = 1001;
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.needsHuman.items.find((i) => i.kind === 'ban_appeals')).toEqual({ kind: 'ban_appeals', count: 1, oldestAt: '2026-10-01T00:00:00.000Z' });
        const people = home.areas.people?.state === 'ok' ? home.areas.people.data : null;
        expect(people?.appealsWaiting).toBe(1);
    });
    it('a viewer who placed neither ban counts both; a ban with no placer on record is counted', async () => {
        h.db.tables.organization_bans[1].banned_by = null;
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.needsHuman.items.find((i) => i.kind === 'ban_appeals')).toEqual({ kind: 'ban_appeals', count: 2, oldestAt: '2026-09-29T00:00:00.000Z' });
    });
    it('the placer of both: no ban appeals row at all, and the card says none wait', async () => {
        for (const b of h.db.tables.organization_bans) b.banned_by = 1001;
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.needsHuman.items.map((i) => i.kind)).not.toContain('ban_appeals');
        const people = home.areas.people?.state === 'ok' ? home.areas.people.data : null;
        expect(people?.appealsWaiting).toBe(0);
    });

    it('a member who holds only admin:config:notices opens no console page, so nothing is read for them', async () => {
        const home = await getConsoleHome(ORG, viewer(['admin:config:notices']), NOW);
        expect(home.pages).toEqual([]);
        expect(Object.keys(home.areas)).toEqual([]);
        expect(home).not.toHaveProperty('counts');
        expect(home).not.toHaveProperty('setup');
        expect(home.needsHuman).toEqual({ items: [], unavailable: [] });
        expect(h.calls).toEqual([]);
        expect(h.db.reads('organization_ban_appeals')).toEqual([]);
        expect(h.db.reads('users')).toEqual([]);
    });

    it('no live-EAM card any more: the home never reads the emergency messages (they are OPERATE › Broadcasts\')', async () => {
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.areas).not.toHaveProperty('broadcast');
        expect(h.calls).not.toContain('eams');
    });

    it('the Government page (and its area figure) is absent while Government is off', async () => {
        h.government = false;
        const home = await getConsoleHome(ORG, viewer(['gov:admin', 'admin:config:discord']), NOW);
        expect(home.pages).not.toContain('structure.government');
        // Modules opens for gov:admin with Government off (its switch is there).
        expect(Object.keys(home.areas)).toEqual(['modules', 'connections']);
    });

    it('A gov:admin opens Modules for Government\'s switch alone, so is sent no set-up list, no set-up row and no count of modules on', async () => {
        const home = await getConsoleHome(ORG, viewer(['gov:admin']), NOW);
        expect(home.pages).toContain('modules');
        expect(home).not.toHaveProperty('setup');
        expect(home.needsHuman.items.map((i) => i.kind)).not.toContain('setup');
        expect(home.areas.modules).toEqual({ state: 'ok', data: {} });
        // The holder walks behind the set-up rows' facts never run for them.
        expect(h.calls.filter((c) => c.startsWith('holders:'))).toEqual([]);
        // The module switches' holder is sent all three.
        const owner = await getConsoleHome(ORG, viewer(['gov:admin', 'admin:config:features']), NOW);
        expect(owner.setup?.state).toBe('ok');
        expect(owner.needsHuman.items.map((i) => i.kind)).toContain('setup');
        expect(owner.areas.modules?.state === 'ok' && owner.areas.modules.data.on).toEqual(expect.any(Number));
    });

    it('the client invite is Branding › Clients\': a branding holder alone opens no Connections page and gets no card', async () => {
        const home = await getConsoleHome(ORG, viewer(['admin:config:branding']), NOW);
        expect(home.pages).not.toContain('connections.discord');
        expect(home.pages).toContain('public.legal');
        expect(home.areas.connections).toBeUndefined();
        const both = await getConsoleHome(ORG, viewer(['admin:config:branding', 'admin:config:discord']), NOW);
        expect(both.areas.connections?.state === 'ok' && both.areas.connections.data.discord).toBeTruthy();
    });

    // The Branding and Platform cards carried every figure to anyone who could open ONE of their pages.
    it('the Branding card carries only the figures of the pages the viewer opens', async () => {
        const theme = await getConsoleHome(ORG, viewer(['admin:config:theme']), NOW);
        expect(theme.areas.public).toEqual({ state: 'ok', data: { customTheme: false } });
        // The custom theme is Colour's figure (admin:config:theme), not every Branding page's.
        const owner = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(owner.areas.public).toEqual({ state: 'ok', data: { pageLive: true, termsPublished: false } });
        const both = await getConsoleHome(ORG, viewer([...OWNER, 'admin:config:theme']), NOW);
        expect(both.areas.public).toEqual({ state: 'ok', data: { pageLive: true, customTheme: false, termsPublished: false } });
    });

    it('Terms that are one long "<" are read as words in linear time, and answered as they were', async () => {
        h.settings = { ...h.settings, brandingConfig: { termsOfService: '<'.repeat(120_000) } };
        const started = performance.now();
        const owner = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(performance.now() - started).toBeLessThan(timeBudget(2_000));
        expect(owner.areas.public).toEqual({ state: 'ok', data: { pageLive: true, termsPublished: true } });
    });

    it('The Platform card never carries the last export, and the home never reads it (Data & maintenance alone does)', async () => {
        const capacity = await getConsoleHome(ORG, viewer(['admin:user:update_role']), NOW);
        expect(capacity.pages).toEqual(['home', 'platform.capacity']);
        expect(capacity.areas.platform).toEqual({ state: 'ok', data: {} });
        expect(h.db.reads('organizations')).toEqual([]);
        const data = await getConsoleHome(ORG, viewer(['admin:data:purge']), NOW);
        expect(data.areas.platform).toEqual({ state: 'ok', data: {} });
        expect(h.db.reads('organizations')).toEqual([]);
        expect(await getAdminData(ORG, { permissions: ['admin:data:purge'] })).toMatchObject({ lastExportedAt: { state: 'ok', data: null } });
    });
});

// getSystemRoles answers nothing for the Client slot when its read fails. Counting every Client as a member, and that
// failure as "0 clients", was a zero for a failure: each figure that needs the Client role is unknown.
describe('a Client role that cannot be placed is unknown, never "no Clients"', () => {
    it('the counts, the People and Structure cards and the terms row are unavailable; the rest stand', async () => {
        h.systemRoles = { client: undefined, member: undefined, dispatcher: undefined, admin: undefined };
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.counts).toEqual({ state: 'unavailable' });
        expect(home.areas.people).toEqual({ state: 'unavailable' });
        expect(home.areas.structure).toEqual({ state: 'unavailable' });
        expect(home.needsHuman.unavailable).toContain('terms_unpublished');
        expect(home.areas.connections?.state).toBe('ok');
        expect(home.areas.modules?.state).toBe('ok');
    });
});

describe('the Connections figure counts the feeds the Feeds list shows', () => {
    it('a retired feed (blank key: deleted while its intel was on file) is not counted', async () => {
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.areas.connections?.state === 'ok' && home.areas.connections.data.intelFeeds).toBe(1);
    });
});

describe('a failed read is unavailable, never a zero', () => {
    it('the capacity read failing: no counts figure, the over-capacity row unknown, the People card unavailable — the rest stand', async () => {
        h.fail.add('enforcement');
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.counts).toEqual({ state: 'unavailable' });
        expect(home.needsHuman.unavailable).toContain('over_capacity');
        expect(home.needsHuman.items.map((i) => i.kind)).not.toContain('over_capacity');
        expect(home.areas.people).toEqual({ state: 'unavailable' });
        expect(home.areas.modules?.state).toBe('ok');
        expect(home.areas.connections?.state).toBe('ok');
    });

    it('the settings read failing: Connections and Branding unavailable, the terms row unknown', async () => {
        h.fail.add('settings');
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.areas.connections).toEqual({ state: 'unavailable' });
        expect(home.areas.public).toEqual({ state: 'unavailable' });
        expect(home.needsHuman.unavailable).toContain('terms_unpublished');
        expect(home.areas.platform?.state).toBe('ok');
    });

    it('a table read failing takes its card, not the home', async () => {
        h.db.fail = (c) => (c.table === 'organization_ban_appeals' ? { code: '57014', message: 'timeout' } : null);
        const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
        expect(home.needsHuman.unavailable).toContain('ban_appeals');
        expect(home.areas.people).toEqual({ state: 'unavailable' });
        expect(home.areas.structure?.state).toBe('ok');
    });

    it('a set-up row whose facts cannot be read is unavailable on its own', async () => {
        h.fail.add('holders:admin:broadcast:eam');
        const s = await getSetupSummary(ORG);
        const row = s.rows.find((r) => r.key === 'roles.emergency_senders');
        expect(row?.facts).toEqual({ state: 'unavailable' });
        expect(s.rows.filter((r) => r.facts.state === 'ok').length).toBe(s.total - 1);
    });

    it('The last export is never a needs-a-human row, however old or never taken (a rule that fails if undone)', async () => {
        for (const at of [null, new Date(NOW - 400 * 86_400_000).toISOString(), new Date(NOW - 86_400_000).toISOString()]) {
            h.db.rows('organizations')[0].last_exported_at = at;
            const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
            expect(home.needsHuman.items.map((i) => i.kind as string)).not.toContain('no_export');
            expect(home.needsHuman.unavailable as string[]).not.toContain('no_export');
            expect(JSON.stringify(home)).not.toMatch(/export/i);
        }
    });
});

describe('the set-up list', () => {
    it('counts this release\'s kept answers and every row\'s facts', async () => {
        const s = await getSetupSummary(ORG);
        expect(s.release).toBe(RELEASE_KEY);
        expect(s.answered).toBe(1);
        expect(s.total).toBe(7);
        expect(s.rows.find((r) => r.key === 'duty.shifts')).toMatchObject({ answered: true, answeredAt: '2026-10-02T00:00:00.000Z' });
        expect(s.rows.find((r) => r.key === 'console.purge_holders')?.facts).toEqual({ state: 'ok', data: { holders: 3 } });
    });

    it('keeping a row needs the row\'s own permission; refused, nothing is written', async () => {
        const e = await answerSetupDecision(ORG, { id: 1002, permissions: ['admin:config:features'] }, 'roles.emergency_senders').catch((x) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect((e as SecurityDenial).auditEvent).toBe('authz.setup_answer.denied');
        expect(h.db.writes('org_setup_answers')).toEqual([]);
    });

    it('a key not on the list is refused before anything is read', async () => {
        await expect(answerSetupDecision(ORG, { id: 1001, permissions: OWNER }, 'roles.everything')).rejects.toThrow('That is not on the set-up list.');
        expect(h.db.calls).toEqual([]);
    });

    it('keeps it for this release, by this member; the first answer stands', async () => {
        const first = await answerSetupDecision(ORG, { id: 1001, permissions: OWNER }, 'roles.emergency_senders');
        expect(first).toMatchObject({ key: 'roles.emergency_senders', answered: true });
        const rows = () => h.db.rows('org_setup_answers').filter((r) => r.decision_key === 'roles.emergency_senders');
        expect(rows()).toEqual([expect.objectContaining({ organization_id: ORG, release: RELEASE_KEY, answered_by: 1001 })]);
        const at = rows()[0].answered_at;
        await answerSetupDecision(ORG, { id: 1002, permissions: OWNER }, 'roles.emergency_senders');
        expect(rows()).toHaveLength(1);
        expect(rows()[0]).toMatchObject({ answered_by: 1001, answered_at: at });
    });
});

describe('Openings\' advertising prompt (owner, 2026-11-22): the set-up row, asked where People Ops works', () => {
    const POSITIONS = ['hr:manage:positions'];
    const advertise = (a: string, b: string) => {
        const [p1, p2] = h.db.rows('personnel_positions');
        p1.advertise = a; p2.advertise = b;
    };

    it('asks a member who may set advertising while a position is advertised nowhere, with how many', async () => {
        advertise('none', 'internal');
        expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toEqual({ unadvertised: 1 });
        advertise('none', 'none');
        expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toEqual({ unadvertised: 2 });
    });

    it('asks nobody who may not set it, and nothing once every position is advertised', async () => {
        advertise('none', 'none');
        expect(await readAdvertisingPrompt(ORG, { permissions: ['hr:manager', 'admin:config:features'] })).toBeNull();
        expect(h.db.calls).toEqual([]);
        advertise('both', 'external');
        expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toBeNull();
    });

    it('once kept it never asks again, for anyone in the org, this release; the console row reads Answered', async () => {
        advertise('none', 'none');
        await keepPositionAdvertising(ORG, { id: 1002, permissions: POSITIONS });
        expect(h.db.rows('org_setup_answers').filter((r) => r.decision_key === 'people.position_advertising'))
            .toEqual([expect.objectContaining({ organization_id: ORG, release: RELEASE_KEY, answered_by: 1002 })]);
        expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toBeNull();
        const s = await getSetupSummary(ORG);
        expect(s.rows.find((r) => r.key === 'people.position_advertising')).toMatchObject({ answered: true, facts: { state: 'ok', data: { unadvertised: 2, positions: 2 } } });
    });

    it('keeping it needs the row\'s own permission; refused, nothing is written', async () => {
        const e = await keepPositionAdvertising(ORG, { id: 1003, permissions: ['hr:manager'] }).catch((x) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes('org_setup_answers')).toEqual([]);
    });

    it('on a later release line it asks nothing, though kept only on the earlier one (no Keep that would be refused)', async () => {
        advertise('none', 'none');
        await keepPositionAdvertising(ORG, { id: 1002, permissions: POSITIONS });
        release.key = '16.1';
        try {
            expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toBeNull();
            await expect(keepPositionAdvertising(ORG, { id: 1002, permissions: POSITIONS })).rejects.toThrow('That decision belongs to another release.');
        } finally {
            release.key = '16.0';
        }
    });

    it('on a later release line Home is sent no set-up list and no row asking for it: the line has no decisions', async () => {
        release.key = '16.1';
        try {
            const home = await getConsoleHome(ORG, viewer(OWNER), NOW);
            expect(home.setup).toBeUndefined();
            expect(home.needsHuman.items.map((i) => i.kind)).not.toContain('setup');
            expect(home.needsHuman.unavailable).not.toContain('setup');
        } finally {
            release.key = '16.0';
        }
    });

    it('a read that fails asks nothing (the prompt never guesses)', async () => {
        advertise('none', 'none');
        h.db.fail = (c) => (c.table === 'personnel_positions' ? { code: '57014', message: 'timeout' } : null);
        expect(await readAdvertisingPrompt(ORG, { permissions: POSITIONS })).toBeNull();
    });
});

describe('Data & maintenance (1n): each figure only for the people whose tool it is', () => {
    const ELSEWHERE = '00000000-0000-4000-8000-0000000000c2';
    beforeEach(() => {
        h.db.tables.wiki_pages = [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }, { id: 3, organization_id: ELSEWHERE }];
    });

    it('admin:access alone (a seeded Dispatcher) draws the last export and no wiki count; wiki:edit_page draws the count of the pages its holder may read', async () => {
        const data = await getAdminData(ORG, { id: 1001, permissions: ['admin:access'] });
        expect(data).toEqual({ lastExportedAt: { state: 'ok', data: null } });
        expect(data).not.toHaveProperty('resets');
        expect(h.calls.filter((c) => c.startsWith('wiki count'))).toEqual([]);
        const editor = await getAdminData(ORG, { id: 1002, permissions: ['wiki:edit_page'] });
        expect(editor).toEqual({ lastExportedAt: { state: 'ok', data: null }, wiki: { state: 'ok', data: { pages: 2 } } });
        // Counted for the viewer themselves (their clearance and caveats), never for the org.
        expect(h.calls.filter((c) => c.startsWith('wiki count'))).toEqual(['wiki count for 1002']);
    });

    // Nobody is offered one, whatever they hold.
    it('admin:data:purge with admin:config:roles: no reset; no wiki count without the wiki\'s tools', async () => {
        const data = await getAdminData(ORG, { permissions: ['admin:data:purge', 'admin:config:roles'] });
        expect(data).toEqual({ lastExportedAt: { state: 'ok', data: null } });
        expect(data).not.toHaveProperty('resets');
    });

    it('no wiki count while the Wiki is off; the last export is unavailable when it cannot be read, never "never"', async () => {
        h.off.add('wiki');
        h.db.fail = (c) => (c.table === 'organizations' ? { code: '57014', message: 'timeout' } : null);
        expect(await getAdminData(ORG, { permissions: ['wiki:edit_page'] })).toEqual({ lastExportedAt: { state: 'unavailable' } });
        expect(h.calls.filter((c) => c.startsWith('wiki count'))).toEqual([]);
    });

    it('fails closed without an org', async () => {
        await expect(getAdminData('', { permissions: ['admin:data:purge'] })).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

describe('a page\'s footnote', () => {
    it('names the permission and counts the others who hold it', async () => {
        const meta = await getConsolePageMeta(ORG, viewer(['admin:config:roles']), 'people.sets');
        expect(meta).toEqual({ page: 'people.sets', permission: 'admin:config:roles', label: 'Manage permission sets', others: { state: 'ok', data: 2 } });
    });

    it('says "many" past the holder cap, never a capped number', async () => {
        h.saturated.add('admin:config:roles');
        const meta = await getConsolePageMeta(ORG, viewer(['admin:config:roles']), 'people.sets');
        expect(meta?.others).toEqual({ state: 'ok', data: 'many' });
    });

    it('null for a module page while its module is off, though the viewer holds its permission — nobody is counted', async () => {
        h.government = false;
        expect(await getConsolePageMeta(ORG, viewer(['gov:admin']), 'structure.government')).toBeNull();
        expect(h.calls.filter((c) => c.startsWith('holders:'))).toEqual([]);
        h.government = true;
        expect((await getConsolePageMeta(ORG, viewer(['gov:admin']), 'structure.government'))?.permission).toBe('gov:admin');
    });

    it('null for a page the viewer cannot open, and for Home; unavailable when the count failed', async () => {
        expect(await getConsolePageMeta(ORG, viewer(['admin:config:notices']), 'people.sets')).toBeNull();
        expect(await getConsolePageMeta(ORG, viewer(OWNER), 'home')).toBeNull();
        h.fail.add('holders:admin:config:roles');
        expect((await getConsolePageMeta(ORG, viewer(['admin:config:roles']), 'people.sets'))?.others).toEqual({ state: 'unavailable' });
    });
});

// =============================================================================
// 1m draws each module with what it is doing NOW ("Right now: 3 stores, 214 items, 9 open draw requests") and the
// consequence of its switch in people ("hides Warehouse for 61 members"). Slice 1 supplied only {on, of}.
// =============================================================================
describe('the Modules page: each module\'s figures right now, and who its switch reaches (1m)', () => {
    beforeEach(() => {
        h.db.tables.operations = [
            { id: 'o1', organization_id: ORG, status: 'Active' }, { id: 'o2', organization_id: ORG, status: 'Active' },
            { id: 'o3', organization_id: ORG, status: 'Scheduled' }, { id: 'o4', organization_id: ORG, status: 'Concluded' },
            { id: 'o9', organization_id: '00000000-0000-4000-8000-0000000000c9', status: 'Active' },
        ];
        h.db.tables.wiki_pages = [{ id: 'w1', organization_id: ORG }];
    });

    // Sweep (recorded item): a gov:admin reading Modules read every module's figures and the duty block, then the query
    // dropped them. Mutant: drop the `only` filter and the other modules' holders are read here.
    it("only: that one module's row, and nothing else read (no other holders, no duty)", async () => {
        h.holders['gov:view'] = 5;
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['gov:admin'] }, { only: 'government' });
        expect(m.modules.map((x) => x.key)).toEqual(['government']);
        expect(m.modules[0].holders).toEqual({ state: 'ok', data: 5 });
        expect(h.calls.filter((c) => c.startsWith('holders:'))).toEqual(['holders:gov:view']);
    });

    it('every module in order, its view permission\'s holders, and figures only while it is on', async () => {
        h.holders['operations:view'] = 61;
        h.saturated.add('hr:view');
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['admin:config:features'] });
        expect(m.modules.map((x) => x.key)).toEqual(MODULES.map((x) => x.key));
        expect(m.modules.find((x) => x.key === 'operations')).toEqual({
            key: 'operations', on: true, viewPermission: 'operations:view', holders: { state: 'ok', data: 61 },
            now: { state: 'ok', data: [{ count: 2, words: 'operations live now' }, { count: 1, words: 'operation published, not yet live' }] },
        });
        expect(m.modules.find((x) => x.key === 'wiki')?.now).toEqual({ state: 'ok', data: [{ count: 1, words: 'page' }] });
        // The wiki's figure is the pages the viewer may read, counted for them (never a total of every page).
        expect(h.calls.filter((c) => c.startsWith('wiki count'))).toEqual(['wiki count for 1003']);
        expect(h.db.reads('wiki_pages')).toEqual([]);
        expect(m.modules.find((x) => x.key === 'hr')?.holders).toEqual({ state: 'ok', data: 'many' });
        // off (absent means off for the Academy): who it would reach, never a "right now"
        const academy = m.modules.find((x) => x.key === 'academy');
        expect(academy).toMatchObject({ on: false, viewPermission: 'academy:view', holders: { state: 'ok', data: 0 } });
        expect(academy).not.toHaveProperty('now');
        // no total of intel reports (it would count the ones a reader is not cleared for)
        expect(m.modules.find((x) => x.key === 'intel')).not.toHaveProperty('now');
        expect(m.modules.find((x) => x.key === 'externalTools')).toMatchObject({ viewPermission: null, holders: null });
        expect(m.modules.find((x) => x.key === 'government')).toMatchObject({ on: true, viewPermission: 'gov:view' });
    });

    // Clients trade and request crafting (the Client set holds marketplace:view and blueprint:view), so switching
    // Marketplace or Blueprints off reaches them too; a module only members hold counts as before.
    it('Marketplace and Blueprints count the Clients who hold their view permission; Operations counts members only', async () => {
        h.features = { marketplace: { enabled: true }, blueprints: { enabled: true } };
        for (const p of ['marketplace:view', 'blueprint:view', 'operations:view']) { h.holders[p] = 2; h.clientHolders[p] = 1; }
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['admin:config:features'] });
        expect(m.modules.find((x) => x.key === 'marketplace')?.holders).toEqual({ state: 'ok', data: 3 });
        expect(m.modules.find((x) => x.key === 'blueprints')?.holders).toEqual({ state: 'ok', data: 3 });
        expect(m.modules.find((x) => x.key === 'operations')?.holders).toEqual({ state: 'ok', data: 2 });
    });
    it("a module whose Client sub-switch keeps Clients out counts members only", async () => {
        h.features = { marketplace: { enabled: true, client_visible: false } };
        h.holders['marketplace:view'] = 2; h.clientHolders['marketplace:view'] = 1;
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['admin:config:features'] });
        expect(m.modules.find((x) => x.key === 'marketplace')?.holders).toEqual({ state: 'ok', data: 2 });
    });
    // A figure that turns on the switches is never drawn from a read of them that failed.
    it('the switches unread: Marketplace, Blueprints and a parent are unavailable, never counted as if every switch were unset', async () => {
        h.features = null;
        for (const p of ['marketplace:view', 'blueprint:view', 'operations:view']) { h.holders[p] = 2; h.clientHolders[p] = 1; }
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['admin:config:features'] });
        expect(m.modules.find((x) => x.key === 'marketplace')?.holders).toEqual({ state: 'unavailable' });
        expect(m.modules.find((x) => x.key === 'blueprints')?.holders).toEqual({ state: 'unavailable' });
        expect(m.modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'unavailable' });
        expect(h.calls).not.toContain('holders:marketplace:view');
        // A figure that does not turn on the switches is still counted.
        expect(m.modules.find((x) => x.key === 'operations')?.holders).toEqual({ state: 'ok', data: 2 });
    });

    it('a figure that cannot be read is unavailable for its module alone; a failed holder walk for its own', async () => {
        h.fail.add('wiki count for 1003');
        h.fail.add('holders:operations:view');
        const m = await getConsoleModules(ORG, NOW, { id: 1003, permissions: ['admin:config:features'] });
        expect(m.modules.find((x) => x.key === 'wiki')?.now).toEqual({ state: 'unavailable' });
        expect(m.modules.find((x) => x.key === 'operations')?.holders).toEqual({ state: 'unavailable' });
        expect(m.modules.find((x) => x.key === 'operations')?.now?.state).toBe('ok');
    });

    it('covers every registry module, and every view permission is a real one', () => {
        expect(Object.keys(MODULE_FIGURES).sort()).toEqual(MODULES.map((x) => x.key).sort());
        const catalogue = permissionCatalogue();
        for (const [key, spec] of Object.entries(MODULE_FIGURES)) {
            if (spec.viewPermission !== null) expect(catalogue.has(spec.viewPermission), `${key}: ${spec.viewPermission}`).toBe(true);
        }
    });

    // Duty shifts' consequence was the length of the roster the browser held; "no one" when the roster did not load,
    // a capped number past the cap. The server counts it like a module's, from the same walk.
    it("who Duty shifts' switch reaches: the duty control's holders, counted like a module's", async () => {
        h.holders['user:toggle_duty'] = 40;
        expect((await getConsoleModules(ORG, NOW)).duty).toEqual({ permission: 'user:toggle_duty', holders: { state: 'ok', data: 40 } });
        expect(h.calls).toContain('holders:user:toggle_duty');
        h.saturated.add('user:toggle_duty');
        expect((await getConsoleModules(ORG, NOW)).duty).toEqual({ permission: 'user:toggle_duty', holders: { state: 'ok', data: 'many' } });
        h.saturated.delete('user:toggle_duty');
        h.fail.add('holders:user:toggle_duty');
        const m = await getConsoleModules(ORG, NOW);
        expect(m.duty).toEqual({ permission: 'user:toggle_duty', holders: { state: 'unavailable' } });
        // Its own block: a failed duty walk takes nothing else with it.
        expect(m.modules.find((x) => x.key === 'operations')?.holders?.state).toBe('ok');
    });

    // Logistics' switch takes its features with it, so who it reaches is everyone holding the hub's permission OR the
    // permission of a feature whose own switch is on, each person once (never the hub's holders alone).
    it('a parent reaches the union of its own holders and its on features\' holders, each person once', async () => {
        h.features = { logistics: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: true } };
        // Jim holds role 4 (places and qm), Ana role 2 (warehouse), Cy role 1 (blueprints, whose own switch is off).
        h.roles = { 'org:places:view': [4], 'warehouse:view': [2], 'qm:view': [4], 'blueprint:view': [1] };
        const m = await getConsoleModules(ORG, NOW);
        expect(m.modules.find((x) => x.key === 'logistics')).toMatchObject({ viewPermission: 'org:places:view', holders: { state: 'ok', data: 2 } });
        expect(h.calls).not.toContain('holders:org:places:view');
        // A feature row is still its own permission's holders.
        expect(h.calls).toContain('holders:warehouse:view');
        h.features = { logistics: { enabled: false }, warehouse: { enabled: true }, quartermaster: { enabled: true }, blueprints: { enabled: true } };
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 3 });
        h.saturatedRoles.add('warehouse:view');
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 'many' });
    });

    // rel-server review: Blueprints is under Logistics, so Logistics' switch takes crafting from the Clients too; its figure
    // counts them while Blueprints' Client sub-switch lets them in, as Blueprints' own row does.
    it("a parent counts the Clients a feature under it reaches while that feature's Client sub-switch lets them in", async () => {
        const stores = { logistics: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: true } };
        h.features = { ...stores, blueprints: { enabled: true } };
        // Jim role 4 (places), Ana role 2 (warehouse), Cy on the system Client role (1), who holds blueprint:view.
        h.roles = { 'org:places:view': [4], 'warehouse:view': [2], 'qm:view': [4], 'blueprint:view': [1, 4] };
        const on = await getConsoleModules(ORG, NOW);
        expect(on.modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 3 });
        h.features = { ...stores, blueprints: { enabled: true, client_visible: false } };
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 2 });
        // A feature that does not count the Clients never brings the Client role in.
        h.features = { ...stores, blueprints: { enabled: false } };
        h.roles['warehouse:view'] = [1, 2];
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 2 });
    });

    it('A parent counts the members an office gives one of the permissions, once each, on no holding role', async () => {
        h.features = { logistics: { enabled: true }, warehouse: { enabled: true }, quartermaster: { enabled: true } };
        h.roles = { 'org:places:view': [4], 'warehouse:view': [2], 'qm:view': [4], 'blueprint:view': [1] };
        // Two office-only members (on role 9), one of them through two permissions; one office holder whose role already counts.
        h.office = {
            'warehouse:view': { state: 'ok', members: [{ id: 501, roleId: 9 }, { id: 502, roleId: 9 }, { id: 503, roleId: 2 }], saturated: false },
            'qm:view': { state: 'ok', members: [{ id: 501, roleId: 9 }], saturated: false },
        };
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 4 });
        h.office['qm:view'] = { state: 'ok', members: [], saturated: true };
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'ok', data: 'many' });
        // An office half that could not be read is Unavailable, never "many" and never the role count alone.
        h.office['qm:view'] = { state: 'unread' };
        expect((await getConsoleModules(ORG, NOW)).modules.find((x) => x.key === 'logistics')?.holders).toEqual({ state: 'unavailable' });
    });

    it('fails closed without an org', async () => {
        await expect(getConsoleModules('', NOW)).rejects.toThrow('organizationId is required');
    });
});

// The home's Connections figure names the feeds line as its page and the index card do.
describe('the home Connections figure', () => {
    it("names the feeds line Feeds and keys, with the page's icon", async () => {
        const { connectionLines } = await import('../components/views/admin/console/home/homeModel');
        const line = connectionLines({ intelFeeds: 2 } as never).find((l) => l.key === 'intel');
        expect(line).toMatchObject({ name: 'Feeds and keys', icon: 'fa-key', word: '2 trusted', tone: 'ok' });
    });
});

// An admin:access holder opens What's working alone; the Connections card said "Nothing here needs you" over an open
// incident. The incident and degraded notices live for the members are counted on the card; a failed read says so.
describe("the Connections card during an incident", () => {
    beforeEach(() => { notices.live = []; });
    it("counts the open incident and degraded notices for a viewer who opens What's working", async () => {
        notices.live = [{ id: 'n1', kind: 'incident' }, { id: 'n2', kind: 'degraded' }, { id: 'n3', kind: 'maintenance' }];
        const home = await getConsoleHome(ORG, viewer(['admin:access']), NOW);
        expect(home.areas.connections).toEqual({ state: 'ok', data: { openIncidents: 2 } });
        notices.live = [];
        expect((await getConsoleHome(ORG, viewer(['admin:access']), NOW)).areas.connections).toEqual({ state: 'ok', data: { openIncidents: 0 } });
    });
    it('a failed notices read is "could not tell" (null), never 0, and the card keeps its other lines', async () => {
        h.fail.add('notices');
        const home = await getConsoleHome(ORG, viewer(['admin:access', 'admin:config:ai']), NOW);
        expect(home.areas.connections).toMatchObject({ state: 'ok', data: { openIncidents: null, ai: expect.any(String) } });
    });
    it("a viewer who does not open What's working is sent no incident fact", async () => {
        notices.live = [{ id: 'n1', kind: 'incident' }];
        const home = await getConsoleHome(ORG, viewer(['admin:config:ai']), NOW);
        expect(home.areas.connections?.state === 'ok' && 'openIncidents' in home.areas.connections.data).toBe(false);
    });
    it('the card draws first and never its quiet line over one', async () => {
        const { connectionLines } = await import('../components/views/admin/console/home/homeModel');
        expect(connectionLines({ openIncidents: 2, ai: 'own_key' })[0]).toMatchObject({ key: 'status', word: '2 incidents', tone: 'warn' });
        expect(connectionLines({ openIncidents: 1 })).toEqual([expect.objectContaining({ key: 'status', word: '1 incident' })]);
        expect(connectionLines({ openIncidents: null })).toEqual([expect.objectContaining({ key: 'status', word: 'Could not check' })]);
        expect(connectionLines({ openIncidents: 0 })).toEqual([]);
    });
});
