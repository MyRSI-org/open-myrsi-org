import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PostgrestClient } from '@supabase/postgrest-js';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The org's reference lists in one statement (lib/db/orgLists.ts), and the request tabs' seven counts in one
// (lib/db.ts countRequestTabs). Reads sent together queue at the database, so a list each costs a turn each.
//
// Held here: the combined read and the list read alone answer the same rows in the same order under the same cap, on the same
// fake rows and on the wire (the REAL postgrest-js builds both URLs); every list the combined read asks for is taken from it
// and by exactly one reader, so a list cannot be added to one path alone; a combined read that fails, or finds no org, costs
// one warn (the org's id alone) and every list is read alone under its own failure rule; the request counts equal the HEAD
// counts for every viewer scope, and a count that could not be read either way is null, never 0.
//
// An order, a cap or a column dropped from one path; a list left out of BOOT_LISTS or of MAIN_LISTS; a list never taken from
// the combined read; the org scope removed from either read; a rule moved (positions' throw, 42P01's empty); the org row not
// carried.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 };

const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest,
    ctx: null as unknown,
    /** The real client with a recording fetch, when a case asks what goes on the wire. */
    wire: null as null | { from(table: string): unknown },
    hold: null as null | { table: string; until: Promise<void> },
    warn: vi.fn(),
}));

// The board rule refuses the system Client ROLE ID first: the org's roles are placed here, the board's readers carry a
// non-Client role (3, the Dispatcher), and the Client is role 1.
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common.js')>()),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
}));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = h.fake.supabase.from.bind(h.fake.supabase);
    return {
        ...(await importOriginal<object>()),
        supabase: {
            ...h.fake.supabase,
            from: (table: string) => {
                if (h.wire) return h.wire.from(table);
                const b = from(table) as any;
                if (h.hold?.table === table) {
                    const { until } = h.hold;
                    const answer = b.then;
                    b.then = (ok: any, bad: any) => until.then(() => answer(ok, bad));
                }
                return b;
            },
        },
    };
});
vi.mock('../lib/log', async (importOriginal) => {
    const logger: any = { debug: () => undefined, info: () => undefined, error: () => undefined, warn: (...a: unknown[]) => h.warn(...a), child: () => logger };
    return { ...(await importOriginal<object>()), log: logger };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/maintenanceAdmin', async (o) => ({ ...(await o<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00Z' }), tokenIssuedAt: () => new Date(0) }));

const { cache } = await import('../lib/cache');
const query = (await import('../api/query')).default;
const db = await import('../lib/db');
const { ORG_LISTS, MAIN_LISTS, BOOT_LISTS, ORG_ROW_COLS, orgList, readOrgLists } = await import('../lib/db/orgLists');
const { ROSTER_ROLE_GRANTS_SELECT, ROSTER_GRANTS_ALIAS } = await import('../lib/db/roleGrantsSelect');
type Key = keyof typeof ORG_LISTS;
const KEYS = Object.keys(ORG_LISTS) as Key[];
/** A list's table (`hr_open_postings` is an alias of hr_job_postings, the Open rows). */
const tableOf = (key: Key): string => ORG_LISTS[key].table ?? key;
/** The boot's lists for this suite's viewer (hr:view, no hr:manager): the vacancies' narrow form. */
const VIEWER_BOOT = db.bootListsFor({}, false);

const ONE_READ_WARNS = /could not be read in one statement/;
const oneReadWarns = () => h.warn.mock.calls.filter((c) => ONE_READ_WARNS.test(String(c[0])));

/** Rows of one list: ties on every sort key, a null one, another org's, in no order at all. */
function rowsOf(key: Key, n: number): Array<Record<string, unknown>> {
    return Array.from({ length: n }, (_, i) => {
        const id = ((i * 7) % n) + 1;
        return {
            id, discord_role_id: String(id).padStart(5, '0'), organization_id: i % 5 === 4 ? OTHER : ORG, name: `Same ${id % 2}`, sort_order: id % 4 === 0 ? null : id % 3,
            level: id % 3, created_at: `2026-11-0${(id % 3) + 1}T00:00:00Z`, description: `d${id}`, status: id % 3 === 0 ? 'Draft' : 'Open', title: `t${id}`,
            rank_id: id, role_id: null, position: { id: 1, name: 'P' }, secret_column: 'never read', kind: key,
        };
    });
}

const perms = (...names: string[]) => ({ id: ROLE.member, name: 'Member', role_permissions: names.map((name) => ({ permission: { name } })) });

function seed() {
    h.fake.reset();
    h.fake.children = { organizations: 'organization_id' };
    h.fake.tables = {
        ...Object.fromEntries(KEYS.map((k) => [tableOf(k), rowsOf(k, 12)])),
        // `grants`: the roster's roles' grants, carried by the combined read under their own alias, never in `roles`.
        roles: [
            ...Object.entries(ROLE).map(([name, id]) => ({ id, organization_id: ORG, name: name[0].toUpperCase() + name.slice(1), is_system: true, grants: [] })),
            { id: 90, organization_id: OTHER, name: 'Theirs', is_system: false, grants: [] },
        ],
        users: [
            {
                id: 5, organization_id: ORG, name: 'Five', discord_id: '300000000000000003', role_id: ROLE.member, tokens_valid_from: null, auth_user_id: null,
                // hr:view: the boot reads the People Ops slice.
                created_at: '2026-01-01T00:00:00Z', deleted_at: null, departed_at: null, role: perms('user:toggle_duty', 'user:view:roster', 'request:accept', 'hr:view'),
            },
            { id: 6, organization_id: ORG, name: 'Six', discord_id: '300000000000000004', role_id: ROLE.admin, deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z' },
        ],
        // Another org's row first: a read that forgets its org takes theirs.
        organizations: [{ id: OTHER, pricing_tier: 'theirs', subscription_status: 'theirs', features: {} }, { id: ORG, suspended_at: null, over_cap_grace_until: null, member_count: 2, pricing_tier: 'pro', subscription_status: 'trialing', features: { fleet: true } }],
        pricing_tiers: [{ tier_name: 'pro', max_members: 25, is_active: true }],
        settings: [{ organization_id: ORG, key: 'brandingConfig', value: { name: 'Lyra', dutyMode: 'off' } }],
    };
}

beforeEach(() => {
    cache.clear();
    h.wire = null;
    h.hold = null;
    h.warn.mockClear();
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    seed();
});

/** A list read alone: the whole list under its own columns, by org alone, cut at its own cap. */
const aloneReads = (key: string) => {
    const spec = ORG_LISTS[key as Key];
    const filters = [['eq', 'organization_id', ORG], ...(spec?.where ? [['eq', spec.where.col, spec.where.value]] : [])];
    return h.fake.calls.filter((c) => c.table === tableOf(key as Key) && c.limit === spec?.cap && c.select === spec?.cols
        && JSON.stringify(c.filters) === JSON.stringify(filters)).length;
};
/** The roster's roles' grants read alone (the combined read did not carry them). */
const grantsAloneReads = () => h.fake.calls.filter((c) => c.table === 'roles' && c.select === ROSTER_ROLE_GRANTS_SELECT).length;
const orgRow = () => h.fake.tables.organizations.find((o) => o.id === ORG) as Record<string, unknown>;
const orgReads = () => h.fake.calls.filter((c) => c.table === 'organizations').length;

async function get(q: Record<string, string>) {
    const res = mockRes();
    h.fake.calls = [];
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
    return { status: res.statusCode, body: res.body };
}
/** The second of two, so what is cached for a minute (the system roles) is warm and only this answer's reads are counted. */
async function warm(q: Record<string, string>) {
    await get(q);
    h.warn.mockClear();
    return get(q);
}
const boot = () => warm({ target: 'initial-state' });
/** The boot reads the Discord lists only for a viewer whose answer keeps them (admin:config:discord keeps both). */
const keepsDiscord = () => {
    (h.fake.tables.users[0] as Record<string, unknown>).role = perms('user:toggle_duty', 'user:view:roster', 'request:accept', 'hr:view', 'admin:config:discord');
};
const main = () => warm({ target: 'state', subset: 'main' });

describe('the combined read and the list read alone are one list', () => {
    it.each(KEYS)('%s: the same rows, in the same order, projected alike, never another org\'s', async (key) => {
        h.fake.project = true;
        const together = await orgList(ORG, key, readOrgLists(ORG, KEYS));
        expect(h.fake.calls.map((c) => c.table)).toEqual(['organizations']);
        const alone = await orgList(ORG, key);
        expect(h.fake.calls.map((c) => c.table)).toEqual(['organizations', tableOf(key)]);
        expect(together).toEqual({ data: alone.data, error: null });
        expect(alone.data?.length).toBeGreaterThan(3);
        const where = ORG_LISTS[key].where;
        const wholeOrg = h.fake.tables[tableOf(key)].filter((r) => r.organization_id === ORG && (!where || r[where.col] === where.value)).length;
        expect(alone.data).toHaveLength(wholeOrg);
        expect(JSON.stringify(together.data)).not.toMatch(/never read|secret_column/);
    });

    it.each(KEYS)('%s: the last order is unique, so the window a cap keeps is always the same', (key) => {
        const last = ORG_LISTS[key].order.at(-1);
        expect(['id', 'discord_role_id']).toContain(typeof last === 'string' ? last : last?.col);
    });

    it.each(KEYS)('%s: past its cap both keep the same window', async (key) => {
        h.fake.tables[tableOf(key)] = rowsOf(key, 1300).map((r) => ({ ...r, organization_id: ORG, status: 'Open' }));
        const together = await orgList(ORG, key, readOrgLists(ORG, [key]));
        const alone = await orgList(ORG, key);
        expect(together.data).toHaveLength(ORG_LISTS[key].cap);
        expect(together.data).toEqual(alone.data);
    });

    it('on the wire: the same select, orders and limit for each, scoped by the org and by nothing else', async () => {
        const urls: URL[] = [];
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown) => { urls.push(new URL(String(input))); return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }); },
        }) as never;
        await readOrgLists(ORG, BOOT_LISTS);
        const combined = urls[0].searchParams;
        expect(urls[0].pathname).toBe('/organizations');
        expect(combined.get('id')).toBe(`eq.${ORG}`);
        const unspaced = (s: string | null) => (s ?? '').replace(/\s/g, '');
        const expectedSelect: string[] = [unspaced(ORG_ROW_COLS)];
        const params = new Set(['select', 'id']);
        for (const key of BOOT_LISTS) {
            urls.length = 0;
            await orgList(ORG, key);
            expect(urls).toHaveLength(1);
            expect(urls[0].pathname).toBe(`/${key}`);
            const alone = urls[0].searchParams;
            expect([...alone.keys()].sort()).toEqual(['limit', 'order', 'organization_id', 'select']);
            expect(alone.get('organization_id')).toBe(`eq.${ORG}`);
            expect(combined.get(`${key}.order`), key).toBe(alone.get('order'));
            expect(combined.get(`${key}.limit`), key).toBe(alone.get('limit'));
            expectedSelect.push(`${key}(${unspaced(alone.get('select'))})`);
            params.add(`${key}.order`).add(`${key}.limit`);
        }
        expect(unspaced(combined.get('select'))).toBe(expectedSelect.join(','));
        expect(new Set(combined.keys())).toEqual(params);
    });

    it('The Open vacancies are one list in both paths, under their alias, filtered alike', async () => {
        const urls: URL[] = [];
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown) => { urls.push(new URL(String(input))); return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }); },
        }) as never;
        await readOrgLists(ORG, ['hr_open_postings']);
        const combined = urls[0].searchParams;
        urls.length = 0;
        await orgList(ORG, 'hr_open_postings');
        const alone = urls[0].searchParams;
        expect(urls[0].pathname).toBe('/hr_job_postings');
        expect(alone.get('status')).toBe('eq.Open');
        expect(combined.get('hr_open_postings.status')).toBe('eq.Open');
        expect(combined.get('hr_open_postings.order')).toBe(alone.get('order'));
        expect(combined.get('hr_open_postings.limit')).toBe(alone.get('limit'));
        expect((combined.get('select') ?? '').replace(/\s/g, '')).toContain(`hr_open_postings:hr_job_postings(${(alone.get('select') ?? '').replace(/\s/g, '')})`);
        expect(alone.get('select')?.replace(/\s/g, '')).toBe('id,title,status,updated_at');
    });

    it('the one URL stays well inside a gateway\'s line', async () => {
        let url = '';
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown) => { url = String(input); return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }); },
        }) as never;
        await readOrgLists(ORG, BOOT_LISTS);
        expect(url.length).toBeLessThan(6_000);
    });

    it('no org is no read: the combined read answers nothing, a list refuses', async () => {
        expect(await readOrgLists('', BOOT_LISTS)).toBeNull();
        await expect(orgList('', 'ranks')).rejects.toThrow('organizationId is required');
        expect(h.fake.calls).toEqual([]);
    });
});

describe('every list is in both paths', () => {
    it('the boot asks for all of them, and `main` for its own', () => {
        // The vacancies are one list in two forms: whole for an hr:manager holder, the Open ones' rows for anyone else.
        expect([...BOOT_LISTS].sort()).toEqual(KEYS.filter((k) => k !== 'hr_open_postings').sort());
        expect(db.bootListsFor({}, true)).toEqual(BOOT_LISTS);
        expect(VIEWER_BOOT).toEqual(BOOT_LISTS.map((k) => (k === 'hr_job_postings' ? 'hr_open_postings' : k)));
        expect(BOOT_LISTS).toEqual(expect.arrayContaining([...MAIN_LISTS]));
        expect(new Set(BOOT_LISTS).size).toBe(BOOT_LISTS.length);
    });

    it('the boot: one combined read, no list read alone, the verdict\'s own org read beside it', async () => {
        const r = await boot();
        expect(r.body.currentUser.id).toBe(5);
        for (const key of VIEWER_BOOT) expect(aloneReads(key), key).toBe(0);
        // The roster's roles' grants ride the combined read under their own alias: no statement of their own, and no
        // grant in the role list beside them (nor anywhere on the answer).
        expect(grantsAloneReads()).toBe(0);
        const combined = h.fake.calls.find((c) => c.table === 'organizations' && c.select?.includes(ROSTER_GRANTS_ALIAS));
        expect(combined?.rows?.[0]?.[ROSTER_GRANTS_ALIAS]).toEqual(expect.arrayContaining([expect.objectContaining({ id: ROLE.member, grants: [] })]));
        expect(r.body.users.length).toBe(2);
        expect(JSON.stringify(r.body)).not.toMatch(/"grants"|role_permissions|rosterRoleGrants/);
        // The suspend and lock verdict is cached, so a warm boot reads the org twice: the lists, and the request tabs' counts.
        expect(orgReads()).toBe(2);
        expect(oneReadWarns()).toEqual([]);
        expect(r.body.ranks.length).toBeGreaterThan(3);
        expect(r.body.orgMeta).toMatchObject({ pricingTier: 'pro', subscriptionStatus: 'trialing', features: { fleet: true } });
    });

    it('A viewer whose answer keeps no Discord list reads neither, in the combined read or alone', async () => {
        orgRow().synced_discord_roles = null;
        orgRow().rank_mappings = null;
        const r = await boot();
        const combined = h.fake.calls.find((c) => c.table === 'organizations' && c.select?.includes('ranks('));
        expect(combined?.select).not.toMatch(/synced_discord_roles|rank_mappings/);
        expect(aloneReads('synced_discord_roles') + aloneReads('rank_mappings')).toBe(0);
        expect(r.body.syncedDiscordRoles).toBeUndefined();
        expect(r.body.rankMappings).toBeUndefined();
    });

    it('`main`: the same, and it asks for `main`\'s lists alone', async () => {
        const r = await main();
        for (const key of BOOT_LISTS) expect(aloneReads(key), key).toBe(0);
        expect(orgReads()).toBe(1);
        // The roster's roles' grants ride `main`'s combined read too (no statement of their own), never on the answer.
        expect(grantsAloneReads()).toBe(0);
        expect(h.fake.calls.some((c) => c.table === 'organizations' && c.select?.includes(ROSTER_GRANTS_ALIAS))).toBe(true);
        expect(r.body.users.length).toBe(2);
        expect(JSON.stringify(r.body)).not.toMatch(/"grants"|role_permissions|rosterRoleGrants/);
        expect(r.body.units.length).toBeGreaterThan(3);
        h.fake.failEmbed('organizations', 'rank_mappings');
        h.warn.mockClear();
        await main();
        expect(oneReadWarns()).toEqual([]);
    });

    it.each([...VIEWER_BOOT])('%s: the boot takes it from the combined read, and reads it alone once when it is not there', async (key) => {
        // The seeded org row already holds the list as something that is not a list: the answer carries every other one.
        orgRow()[key] = null;
        keepsDiscord();
        await boot();
        for (const other of VIEWER_BOOT) expect(aloneReads(other), other).toBe(other === key ? 1 : 0);
    });

    it.each([...MAIN_LISTS])('%s: and so does `main`', async (key) => {
        orgRow()[key] = null;
        await main();
        for (const other of BOOT_LISTS) expect(aloneReads(other), other).toBe(other === key ? 1 : 0);
    });

    it('the answers are equal, the statement counts apart: 16 lists and the org row are one statement', async () => {
        keepsDiscord();
        const together = await boot();
        const few = h.fake.calls.length;
        h.fake.failEmbed('organizations', 'ranks');
        const apart = await boot();
        // And the roster's roles' grants, which the combined read carried, read alone once.
        expect(h.fake.calls.length - few).toBe(BOOT_LISTS.length + 2);
        expect(grantsAloneReads()).toBe(1);
        const steady = (b: Record<string, unknown>) => JSON.parse(JSON.stringify({ ...b, serverNow: null, serverTime: null }));
        expect(steady(apart.body)).toEqual(steady(together.body));
    });

    it('`main` the same: 11 lists and the org row', async () => {
        const together = await main();
        const few = h.fake.calls.length;
        h.fake.failEmbed('organizations', 'ranks');
        const apart = await main();
        expect(h.fake.calls.length - few).toBe(MAIN_LISTS.length + 2);
        expect(grantsAloneReads()).toBe(1);
        expect(JSON.parse(JSON.stringify(apart.body))).toEqual(JSON.parse(JSON.stringify(together.body)));
    });

    it('is out beside the roster, not after it', async () => {
        let release!: () => void;
        h.hold = { table: 'users', until: new Promise<void>((r) => { release = r; }) };
        h.fake.calls = [];
        const done = db.getMainState(ORG);
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        expect(h.fake.calls.some((c) => c.table === 'organizations' && JSON.stringify(c.filters) === JSON.stringify([['eq', 'id', ORG]]) && c.rows?.[0]?.ranks)).toBe(true);
        release();
        expect((await done).ranks?.length).toBeGreaterThan(3);
    });
});

describe('a combined read that could not answer', () => {
    it('costs one warn with the org\'s id alone, and every list is read alone, once', async () => {
        h.fake.failEmbed('organizations', 'commendations', '42703');
        keepsDiscord();
        const r = await boot();
        expect(oneReadWarns().map((c) => c[1])).toEqual([{ organizationId: ORG }]);
        for (const key of VIEWER_BOOT) expect(aloneReads(key), key).toBe(1);
        expect(r.body.ranks.length).toBeGreaterThan(3);
        expect(r.body.orgMeta).toMatchObject({ pricingTier: 'pro', subscriptionStatus: 'trialing', features: { fleet: true } });
    });

    it('finding no org is the same: the lists are read alone and orgMeta is off, as before', async () => {
        h.fake.tables.organizations = [];
        const state = await db.getMainState(ORG);
        expect(oneReadWarns()).toHaveLength(1);
        expect(state.ranks?.length).toBeGreaterThan(3);
        expect(state.orgMeta).toBeNull();
    });

    it('a throw is the same', async () => {
        h.wire = { from: () => { throw new Error('socket'); } };
        expect(await readOrgLists(ORG, MAIN_LISTS)).toBeNull();
        expect(oneReadWarns()).toHaveLength(1);
    });

    it('a 503 is sent once, with no inner retry, and the list read alone runs straight after', async () => {
        const sent: string[] = [];
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown) => {
                const path = new URL(String(input)).pathname;
                sent.push(path);
                if (path === '/organizations') return new Response('{"code":"PGRST002","message":"x"}', { status: 503, headers: { 'content-type': 'application/json' } });
                return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
            },
        }) as never;
        const started = Date.now();
        const lists = readOrgLists(ORG, MAIN_LISTS);
        expect(await lists).toBeNull();
        await orgList(ORG, 'ranks', lists);
        expect(sent).toEqual(['/organizations', '/ranks']);
        expect(Date.now() - started).toBeLessThan(timeBudget(900));
    });

    describe('each list then fails by its own rule', () => {
        beforeEach(() => { h.fake.failEmbed('organizations', 'ranks'); });

        it('a structure list that fails is off the answer, never an empty one; the rest stand', async () => {
            h.fake.failOn('locations', 1);
            const state = await db.getMainState(ORG);
            expect(state).not.toHaveProperty('locations');
            expect(state.units?.length).toBeGreaterThan(3);
        });

        it.each(['service_types', 'security_clearances', 'security_limiting_markers'] as const)('%s that fails is off the answer, never an empty one; the rest stand', async (key) => {
            h.fake.failOn(key, 1);
            const state = await db.getMainState(ORG);
            const slice = { service_types: 'serviceTypes', security_clearances: 'securityClearances', security_limiting_markers: 'limitingMarkers' } as const;
            expect(state).not.toHaveProperty(slice[key]);
            expect(state.ranks?.length).toBeGreaterThan(3);
            for (const other of Object.values(slice).filter((s) => s !== slice[key])) expect(state[other]?.length, other).toBeGreaterThan(0);
        });

        it('the boot the same: a clearances read that fails leaves securityClearances off and the ranks standing', async () => {
            // The warm boot's own read alone is the second of the table (the first boot is the cold one).
            h.fake.failOn('security_clearances', 2);
            const r = await boot();
            expect(r.status).toBe(200);
            expect(r.body).not.toHaveProperty('securityClearances');
            expect(r.body.ranks.length).toBeGreaterThan(3);
            expect(r.body.serviceTypes.length).toBeGreaterThan(0);
        });

        it('read answers carry all three, mapped as before', async () => {
            const state = await db.getMainState(ORG);
            const mine = (key: Key) => h.fake.tables[key].filter((r) => r.organization_id === ORG);
            expect(state.serviceTypes?.map((s) => s.id).sort()).toEqual(mine('service_types').map((r) => r.id).sort());
            expect(Object.keys(state.serviceTypes?.[0] ?? {}).sort()).toEqual(['color', 'description', 'discordChannelId', 'icon', 'id', 'isActive', 'name']);
            expect(state.securityClearances?.[0]).toEqual(expect.objectContaining({ id: expect.any(Number), level: expect.any(Number), name: expect.any(String) }));
            const marker = state.limitingMarkers?.[0];
            expect(Object.keys(marker ?? {}).sort()).toEqual(['code', 'description', 'id', 'name', 'syncRestricted']);
            expect(marker?.syncRestricted).toBe(false);
        });

        it('HR\'s positions, templates and gazette throw, or read empty where the table is not there yet', async () => {
            const lists = readOrgLists(ORG, BOOT_LISTS);
            const hr = await import('../lib/db/hr');
            h.fake.failOn('personnel_positions', 1);
            await expect(hr.getPersonnelPositions(ORG, lists)).rejects.toThrow();
            h.fake.failOn('personnel_positions', 2, '42P01');
            expect(await hr.getPersonnelPositions(ORG, lists)).toEqual([]);
            h.fake.failOn('hr_interview_templates', 1);
            await expect(hr.getHRInterviewTemplates(ORG, lists)).rejects.toThrow();
            h.fake.failOn('hr_interview_templates', 2, '42P01');
            expect(await hr.getHRInterviewTemplates(ORG, lists)).toEqual([]);
            h.fake.failOn('hr_job_postings', 1);
            await expect(hr.getJobPostings(ORG, lists, true)).rejects.toThrow();
            h.fake.failOn('hr_job_postings', 2, '42P01');
            expect(await hr.getJobPostings(ORG, lists, true)).toEqual([]);
            h.fake.failOn('hr_job_postings', 3);
            await expect(hr.getJobPostings(ORG, lists)).rejects.toThrow();
        });

        it('a Discord list that fails is off the answer', async () => {
            h.fake.failOn('synced_discord_roles', 1);
            h.fake.failOn('rank_mappings', 1);
            expect(await db.getDiscordState(ORG, { config: false, lists: readOrgLists(ORG, BOOT_LISTS) })).toEqual({});
        });

        it('the org row that fails leaves orgMeta off and the lists standing', async () => {
            // The verdict's read is the first, the combined one the second (it fails on its embed), the row alone the third.
            h.fake.failOn('organizations', 3);
            const state = await db.getMainState(ORG);
            expect(state.orgMeta).toBeNull();
            expect(state.ranks).toBeDefined();
            expect(state.units?.length).toBeGreaterThan(3);
        });
    });
});

describe('the request tabs\' seven counts in one statement', () => {
    const NOW = Date.parse('2026-09-20T15:30:00Z');
    const BOARD = { id: 9, roleId: 3, permissions: ['request:triage', 'request:dispatch'] };
    const CLIENT = { id: 42, roleId: 1, permissions: ['request:create', 'request:cancel', 'request:rate'] };
    // A member off the board (the Member role, no board perm): a crew seat widens their scope; a Client is never widened.
    const RESPONDER = { id: 42, roleId: 2, permissions: ['request:create', 'request:cancel', 'request:rate'] };
    let seq = 0;
    const req = (over: Record<string, unknown>) => ({
        id: `SR-${String(++seq).padStart(6, '0')}`, organization_id: ORG, client_id: 1, status: 'Submitted', queued_reason: null, closed_at: null,
        created_at: `2026-09-20T10:${String(seq % 60).padStart(2, '0')}:00Z`, request_responders: [], statusHistory: [], ...over,
    });
    beforeEach(() => {
        seq = 0;
        h.fake.logic = true;
        h.fake.tables.service_requests = [
            req({ client_id: 42 }), req({}), req({ queued_reason: 'no_units', client_id: 42 }), req({ queued_reason: 'duty_off' }), req({ status: 'Triaged' }),
            req({ status: 'Accepted', client_id: 42 }), req({ status: 'In-Progress' }), req({ status: 'In-Progress' }),
            req({ status: 'Success', closed_at: '2026-09-20T09:00:00Z', client_id: 42 }), req({ status: 'Cancelled', closed_at: '2026-09-20T00:00:00Z' }),
            req({ status: 'Success', closed_at: '2026-09-19T23:59:59Z' }), req({ status: 'Aborted', closed_at: null }),
            req({ organization_id: OTHER }), req({ status: 'Success', closed_at: '2026-09-20T12:00:00Z', organization_id: OTHER, client_id: 42 }),
        ];
        h.fake.tables.request_responders = [];
        h.fake.calls = [];
    });
    const headReads = () => h.fake.calls.filter((c) => c.table === 'service_requests' && c.rows === undefined).length;
    const state = (viewer: typeof BOARD, now = NOW) => { h.fake.calls = []; return db.getRequestsState(ORG, viewer as never, now); };

    it('a board viewer: the org\'s counts, one statement, no HEAD', async () => {
        const { counts, requests } = await state(BOARD);
        expect(counts).toEqual({ open: 8, needs_triage: 2, queued: 2, accepted: 1, en_route: 2, closed_today: 2, all: 12 });
        expect(requests).toHaveLength(12);
        expect(headReads()).toBe(0);
        expect(orgReads()).toBe(1);
    });

    it('a Client: their own, under the list\'s own scope', async () => {
        const { counts } = await state(CLIENT);
        expect(counts).toEqual({ open: 3, needs_triage: 1, queued: 1, accepted: 1, en_route: 0, closed_today: 1, all: 4 });
        expect(headReads()).toBe(0);
    });

    it('a responder\'s widened scope reaches every count', async () => {
        h.fake.tables.request_responders = [{ request_id: 'SR-000007', user_id: 42, created_at: '2026-09-20T10:00:00Z' }];
        const { counts } = await state(RESPONDER);
        expect(counts).toMatchObject({ open: 4, en_route: 1, all: 5 });
        expect(headReads()).toBe(0);
    });

    it('an empty scope is a real 0', async () => {
        h.fake.tables.service_requests = [];
        expect((await state(BOARD)).counts).toEqual({ open: 0, needs_triage: 0, queued: 0, accepted: 0, en_route: 0, closed_today: 0, all: 0 });
        expect(headReads()).toBe(0);
    });

    it.each([['board', BOARD, 0], ['client', CLIENT, 0], ['responder', RESPONDER, 30], ['responder past the URL bound', RESPONDER, 90]] as const)('%s: equal to the seven HEAD counts', async (_n, viewer, held) => {
        h.fake.tables.request_responders = Array.from({ length: held }, (_, i) => ({ request_id: `SR-${String(i + 1).padStart(6, '0')}`, user_id: 42, created_at: '2026-09-20T10:00:00Z' }));
        const now = Date.parse('2026-09-19T23:59:59Z');
        const together = (await state(viewer as typeof BOARD, now)).counts;
        // Past the bound the scope would be said seven times in one URL: the counts are read one by one, and nothing warns.
        expect(headReads()).toBe(held === 90 ? 7 : 0);
        expect(oneReadWarns()).toEqual([]);
        h.fake.failEmbed('organizations', 'service_requests');
        const apart = (await state(viewer as typeof BOARD, now)).counts;
        expect(headReads()).toBe(7);
        expect(apart).toEqual(together);
    });

    it('a 503 on the one statement is sent once, with no inner retry, and the counts are read one by one straight after', async () => {
        const sent: Array<{ method: string; path: string }> = [];
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown, init?: { method?: string }) => {
                const path = new URL(String(input)).pathname;
                sent.push({ method: init?.method ?? 'GET', path });
                if (path === '/organizations') return new Response('{"code":"PGRST002","message":"x"}', { status: 503, headers: { 'content-type': 'application/json' } });
                return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
            },
        }) as never;
        const started = Date.now();
        await db.getRequestsState(ORG, BOARD as never, NOW).catch(() => undefined);
        expect(sent.filter((s) => s.path === '/organizations')).toHaveLength(1);
        expect(sent.filter((s) => s.method === 'HEAD')).toHaveLength(7);
        expect(Date.now() - started).toBeLessThan(timeBudget(900));
    });

    it('a read that could not answer costs one warn (the org\'s id alone) and the counts are read one by one', async () => {
        h.fake.failEmbed('organizations', 'service_requests', 'PGRST123');
        const { counts } = await state(BOARD);
        expect(oneReadWarns().map((c) => c[1])).toEqual([{ organizationId: ORG }]);
        expect(counts).toMatchObject({ open: 8, all: 12 });
    });

    it('an answer short of one count is not believed for the others', async () => {
        orgRow().n_queued = [];
        const { counts } = await state(BOARD);
        expect(headReads()).toBe(7);
        expect(counts).toMatchObject({ queued: 2, open: 8 });
    });

    it('a count that could not be read either way: the counts are not known (null), never 0, and the list still arrives', async () => {
        h.fake.failEmbed('organizations', 'service_requests');
        h.fake.failOn('service_requests', 3);
        const { counts, requests, _meta } = await state(BOARD);
        expect(counts).toBeNull();
        expect(requests).toHaveLength(12);
        expect(_meta.returned).toBe(12);
    });

    it('a HEAD that answers neither a count nor an error (its 404 carries neither) is not a 0', async () => {
        h.wire = new PostgrestClient('http://rest.test', {
            fetch: async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }),
        }) as never;
        const { counts, requests } = await db.getRequestsState(ORG, BOARD as never, NOW);
        expect(requests).toEqual([]);
        expect(counts).toBeNull();
    });

    it('on the wire each alias carries the HEAD count\'s own filters, the viewer\'s scope with them', async () => {
        const sent: Array<{ method: string; url: URL }> = [];
        let refuse = false;
        h.fake.tables.request_responders = [];
        const real = new PostgrestClient('http://rest.test', {
            fetch: async (input: unknown, init?: { method?: string }) => {
                const url = new URL(String(input));
                sent.push({ method: init?.method ?? 'GET', url });
                if (url.pathname === '/organizations' && refuse) return new Response('{"code":"42703","message":"x"}', { status: 400, headers: { 'content-type': 'application/json' } });
                return new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'content-range': '*/0' } });
            },
        });
        h.wire = real as never;
        refuse = true;
        await db.getRequestsState(ORG, CLIENT as never, NOW).catch(() => undefined);
        const combined = sent.find((s) => s.url.pathname === '/organizations')?.url.searchParams;
        const heads = sent.filter((s) => s.method === 'HEAD').map((s) => s.url.searchParams);
        expect(heads).toHaveLength(7);
        const tabs = ['open', 'needs_triage', 'accepted', 'en_route', 'queued', 'closed_today', 'all'];
        expect((combined?.get('select') ?? '').replace(/\s/g, '')).toBe(tabs.map((t) => `n_${t}:service_requests(count)`).join(','));
        expect(combined?.get('id')).toBe(`eq.${ORG}`);
        const named = new Set(['select', 'id']);
        tabs.forEach((tab, i) => {
            const own = [...heads[i].keys()].filter((k) => k !== 'select' && k !== 'organization_id');
            expect(own).toContain('or');
            for (const k of own) {
                expect(combined?.getAll(`n_${tab}.${k}`), `${tab}.${k}`).toEqual(heads[i].getAll(k));
                named.add(`n_${tab}.${k}`);
            }
            expect(heads[i].get('organization_id')).toBe(`eq.${ORG}`);
        });
        expect(new Set(combined?.keys())).toEqual(named);
    });
});
