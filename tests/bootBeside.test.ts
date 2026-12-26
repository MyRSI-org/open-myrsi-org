import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// The boot's reads start when they can (the performance pass, the boot's reads that wait in a row; api/query.ts
// handleInitialState, lib/db.ts, lib/db/duty.ts, lib/db/eam.ts). The REAL boot and `main` on a fake PostgREST, a table's answers
// held by hand: what a read waits for is seen by what has been asked while it waits.
//   - the setup probe and the caller's own row together, judged probe first; nothing else before the probe has answered;
//   - the ban and the office policy together, judged ban first;
//   - what waits for nothing but the caller (the briefing, the emergency messages, the wiki home's check) beside the lists;
//   - the wiki home's check asks only for a reader the home stays with, is made once, and a failed one is said as it was;
//   - the duty board's tasked members beside their presence; the guests' emergency rows beside the org's threads.
// tests/gateRefusalMatrix.test.ts holds what every refusal answers and costs.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 };

interface Asked { table: string; cols: string; head: boolean }
const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest,
    ctx: null as any,
    issued: new Date(0),
    asked: [] as Array<{ table: string; cols: string; head: boolean }>,
    hold: null as null | { when: (a: { table: string; cols: string; head: boolean }) => boolean; until: Promise<void> },
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = h.fake.supabase.from.bind(h.fake.supabase);
    const supabase = {
        ...h.fake.supabase,
        from: (table: string) => {
            const b = from(table) as any;
            const select = b.select;
            b.select = (cols: string, opts?: { head?: boolean }) => {
                const asked = { table, cols: cols ?? '', head: opts?.head === true };
                const answer = b.then;
                b.then = (ok: any, bad: any) => {
                    h.asked.push(asked);
                    const held = h.hold?.when(asked) ? h.hold.until : null;
                    return held ? held.then(() => answer(ok, bad)) : answer(ok, bad);
                };
                return select(cols, opts);
            };
            return b;
        },
    };
    return { ...(await importOriginal<object>()), supabase };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/maintenanceAdmin', async (o) => ({ ...(await o<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00Z' }), tokenIssuedAt: () => h.issued }));

const { cache } = await import('../lib/cache');
const query = (await import('../api/query')).default;

const PAGE = { open: 'a0000000-0000-4000-8000-000000000001', other: 'a0000000-0000-4000-8000-000000000002', theirs: 'a0000000-0000-4000-8000-000000000003' };
const later = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString();
const role = (id: number, ...names: string[]) => ({ id, name: 'A role', role_permissions: names.map((name) => ({ permission: { name } })) });
const me = () => h.fake.tables.users[0] as any;
const setting = (key: string, value: unknown) => h.fake.tables.settings.push({ organization_id: ORG, key, value });

beforeEach(() => {
    cache.clear();
    h.asked = [];
    h.hold = null;
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.fake.reset();
    h.fake.tables = {
        roles: Object.entries(ROLE).map(([name, id]) => ({ id, organization_id: ORG, name: name[0].toUpperCase() + name.slice(1), is_system: true })),
        users: [
            {
                id: 5, organization_id: ORG, name: 'Five', discord_id: '300000000000000003', role_id: ROLE.member, tokens_valid_from: null, auth_user_id: null,
                created_at: '2026-01-01T00:00:00Z', deleted_at: null, departed_at: null, role: role(ROLE.member, 'user:toggle_duty', 'user:view:roster', 'wiki:view'),
            },
            { id: 6, organization_id: ORG, name: 'Six', discord_id: '300000000000000004', role_id: ROLE.admin, deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z' },
        ],
        organizations: [{ id: ORG, suspended_at: null, over_cap_grace_until: null, member_count: 2, pricing_tier: 'free', subscription_status: 'active', features: {} }],
        pricing_tiers: [{ tier_name: 'free', max_members: 25, is_active: true }],
        platform_settings: [],
        organization_bans: [],
        office_grant_policy: [],
        settings: [{ organization_id: ORG, key: 'brandingConfig', value: { name: 'Lyra', dutyMode: 'availability' } }],
        duty_shifts: [],
        wiki_pages: Object.values(PAGE).map((id) => ({ id, organization_id: id === PAGE.theirs ? 'elsewhere' : ORG, classification_level: 0, unheld: null })),
    };
});

const turns = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
function ask(q: Record<string, string>) {
    const res = mockRes();
    let settled = false;
    const done = (query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res) as Promise<unknown>)
        .then(() => { settled = true; return { status: res.statusCode, body: res.body }; });
    return { done, settled: () => settled };
}
const boot = () => ask({ target: 'initial-state' });
const main = () => ask({ target: 'state', subset: 'main' });
/** Hold every statement `when` names until `go` is called. */
function holding(when: (a: Asked) => boolean) {
    let go!: () => void;
    h.hold = { when, until: new Promise<void>((r) => { go = r; }) };
    return () => { h.hold = null; go(); };
}
const askedOf = (table: string) => h.asked.filter((a) => a.table === table);
const isProbe = (a: Asked) => a.table === 'users' && a.head;

describe('the setup probe and the caller\'s own row', () => {
    it('are out together, and nothing else is until the probe has answered', async () => {
        const go = holding(isProbe);
        const b = boot();
        await turns();
        expect(askedOf('users').map((a) => (a.head ? 'probe' : 'row'))).toEqual(expect.arrayContaining(['probe', 'row']));
        expect(askedOf('users')).toHaveLength(2);
        for (const t of ['organization_bans', 'office_grant_policy', 'settings', 'service_requests']) expect(askedOf(t), t).toEqual([]);
        expect(b.settled()).toBe(false);
        go();
        expect((await b.done).body.currentUser.id).toBe(5);
    });

    it('a row that is slow holds no answer back: a database that is down, and an org with no Admin, are answered at the probe', async () => {
        for (const down of [true, false]) {
            cache.clear();
            h.asked = [];
            if (down) for (let n = 1; n <= 4; n++) h.fake.failOn('roles', n);
            else { h.fake.reset(); h.fake.tables = { roles: [], users: [], settings: [], platform_settings: [] }; }
            const go = holding((a) => a.table === 'users' && !a.head);
            const res = mockRes();
            const done = query({ method: 'GET', query: { target: 'initial-state' }, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
            await turns(20);
            expect(res.body).toMatchObject(down ? { error: 'DATABASE_UNAVAILABLE' } : { needsSetup: true });
            const answered = JSON.stringify(res.body);
            go();
            await done;
            // Answered once: nothing is started or said after it.
            expect(JSON.stringify(res.body)).toBe(answered);
            for (const t of ['organization_bans', 'office_grant_policy', 'service_requests']) expect(askedOf(t), t).toEqual([]);
        }
    });

    it('the row answering first decides nothing: an org with no Admin is the setup screen, whoever asked', async () => {
        h.fake.tables.users = h.fake.tables.users.slice(0, 1);
        const go = holding(isProbe);
        const b = boot();
        await turns();
        go();
        const { body } = await b.done;
        expect(body).toMatchObject({ needsSetup: true });
        expect(body.currentUser).toBeUndefined();
        expect(askedOf('organization_bans')).toEqual([]);
    });
});

describe('the ban and the acting user', () => {
    it('are out together, and the ban is judged first', async () => {
        const go = holding((a) => a.table === 'organization_bans');
        const b = boot();
        await turns();
        expect(askedOf('office_grant_policy')).toHaveLength(1);
        expect(askedOf('settings')).toEqual([]);
        h.fake.tables.organization_bans = [{ id: 7, organization_id: ORG, user_id: 5, reason: 'Griefing', expires_at: null, banned_at: '2026-11-02T00:00:00Z', lifted_at: null }];
        go();
        const { body } = await b.done;
        expect(body.banNotice).toMatchObject({ banId: 7 });
        expect(body.currentUser).toBeUndefined();
        // Nothing of the bundle was started for them.
        expect(askedOf('service_requests')).toEqual([]);
    });

    it('the office policy held: no list is started before it, and it is asked once', async () => {
        const go = holding((a) => a.table === 'office_grant_policy');
        const b = boot();
        await turns();
        expect(askedOf('organization_bans')).toHaveLength(1);
        expect(askedOf('service_requests')).toEqual([]);
        go();
        expect((await b.done).body.currentUser.id).toBe(5);
        expect(askedOf('office_grant_policy')).toHaveLength(1);
    });

    it.each([
        ['their own watermark', () => { me().tokens_valid_from = '2026-11-02T00:00:00Z'; }],
        ['the platform\'s', () => { h.fake.tables.platform_settings = [{ key: 'force_logout_timestamp', value: '2026-11-02T00:00:00.000Z' }]; }],
    ])('a session %s revoked starts no office read', async (_what, revoke) => {
        revoke();
        const { body } = await boot().done;
        expect(body.currentUser).toBeUndefined();
        expect(askedOf('office_grant_policy')).toEqual([]);
    });
});

describe('what waits for nothing but the caller', () => {
    it('is out beside the lists: the briefing, the emergency messages and the guests\' rows, the wiki home once its settings are in', async () => {
        setting('wikiHomeConfig', { featuredPageIds: [PAGE.open] });
        const go = holding((a) => a.table === 'announcements');
        const b = boot();
        await turns(20);
        expect(b.settled()).toBe(false);
        expect(askedOf('users').some((a) => a.cols.includes('release_seen_version'))).toBe(true);
        expect(askedOf('eam_messages')).toHaveLength(1);
        expect(askedOf('eam_recipients')).toHaveLength(1);
        expect(askedOf('wiki_pages')).toHaveLength(1);
        go();
        const { body } = await b.done;
        expect(body.wikiHomeConfig).toEqual({ featuredPageIds: [PAGE.open] });
        expect(askedOf('wiki_pages')).toHaveLength(1);
        expect(askedOf('eam_messages')).toHaveLength(1);
    });

    it('the guests\' emergency rows are out beside the org\'s threads', async () => {
        const go = holding((a) => a.table === 'eam_messages');
        const b = boot();
        await turns(20);
        expect(askedOf('eam_recipients')).toHaveLength(1);
        go();
        expect((await b.done).body.liveEamsUnavailable).toBeUndefined();
    });

    it('the settings failing is still the degraded boot, and nothing started beside them is left unhandled', async () => {
        const unhandled: unknown[] = [];
        const heard = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', heard);
        try {
            h.fake.failOn('settings', 1);
            const { body } = await boot().done;
            expect(body.error).toBe('Database Connection Error');
            // What its screens would draw as none, or wait for, is could-not-tell (degradedBoot.test.tsx lands this body).
            expect(body).toMatchObject({ duty: { onDutyCount: 0, shifts: [], unknown: true }, operationsUnread: true, rosterUnread: true });
            for (const key of ['operations', 'operationTemplates', 'users', 'ranks']) expect(body).not.toHaveProperty(key);
            await turns();
        } finally {
            process.off('unhandledRejection', heard);
        }
        expect(unhandled).toEqual([]);
        expect(askedOf('wiki_pages')).toEqual([]);
    });
});

describe('the wiki home\'s check', () => {
    const home = { featuredPageIds: [PAGE.open, PAGE.theirs], startHerePageId: PAGE.other, welcomeContent: { type: 'doc' } };
    const doors = [['the boot', boot], ['main', main]] as const;

    it.each(doors)('%s: a page they may not read leaves no id, and it is asked once', async (_door, door) => {
        setting('wikiHomeConfig', home);
        const { body } = await door().done;
        expect(body.wikiHomeConfig).toEqual({ featuredPageIds: [PAGE.open], startHerePageId: PAGE.other });
        expect(askedOf('wiki_pages')).toHaveLength(1);
    });

    it.each(doors)('%s: it starts with the settings, before the lists have answered', async (_door, door) => {
        setting('wikiHomeConfig', home);
        const go = holding((a) => a.table === 'member_absences');
        const b = door();
        await turns(20);
        expect(b.settled()).toBe(false);
        expect(askedOf('wiki_pages')).toHaveLength(1);
        go();
        await b.done;
    });

    it.each(doors.flatMap(([name, door]) => [
        [name, 'without wiki:view', door, () => { me().role = role(ROLE.member, 'user:view:roster'); }],
        [name, 'a Client, whatever their role holds', door, () => { me().role_id = ROLE.client; me().role = role(ROLE.client, 'wiki:view', 'request:create'); }],
        [name, 'the Wiki off', door, () => { (h.fake.tables.organizations[0] as any).features = { wiki: { enabled: false } }; }],
    ] as const))('%s, %s: no home, and no page is asked about', async (_door, _who, door, edit) => {
        setting('wikiHomeConfig', home);
        edit();
        const { body } = await door().done;
        expect(body.wikiHomeConfig).toBeUndefined();
        expect(askedOf('wiki_pages')).toEqual([]);
    });

    it.each(doors)('%s: a failed check drops the page keys and says so, and is not asked again', async (_door, door) => {
        setting('wikiHomeConfig', home);
        h.fake.failOn('wiki_pages', 1);
        const { body } = await door().done;
        expect(body.wikiHomeConfig).toEqual({ pagesUnchecked: true });
        expect(askedOf('wiki_pages')).toHaveLength(1);
    });
});

describe('the request window', () => {
    it('asks for partner priority beside the caution check, and marks it after', async () => {
        me().role = role(ROLE.dispatcher, 'request:dispatch', 'intel:view');
        (h.fake.tables.organizations[0] as any).features = { intel: { enabled: true } };
        h.fake.tables.service_requests = [{ id: 'SR-AAAAA1', organization_id: ORG, client_id: null, unregistered_client_rsi_handle: 'Walkin', status: 'Submitted', created_at: '2026-11-24T00:00:00Z', partner_org_id: 'b0000000-0000-4000-8000-000000000001' }];
        const go = holding((a) => a.table === 'intel_subjects');
        const r = ask({ target: 'state', subset: 'requests' });
        await turns(20);
        expect(askedOf('intel_subjects').length).toBeGreaterThan(0);
        expect(askedOf('alliance_terms').length + askedOf('org_alliances').length).toBeGreaterThan(0);
        expect(r.settled()).toBe(false);
        go();
        const { body } = await r.done;
        expect(body.requests).toHaveLength(1);
        expect(body.requests[0].partnerPriority).toBeUndefined();
    });
});

describe('the duty board', () => {
    it('asks who is tasked beside their presence', async () => {
        me().role = role(ROLE.dispatcher, 'request:dispatch', 'user:view:roster', 'user:toggle_duty');
        h.fake.tables.users[1] = { ...h.fake.tables.users[1], role: role(ROLE.admin, 'user:toggle_duty') };
        h.fake.tables.duty_shifts = [{ id: '00000000-0000-4000-8000-000000000001', organization_id: ORG, user_id: 6, capability: null, started_at: '2026-11-24T00:00:00Z', ends_at: later(), ended_at: null, ended_reason: null }];
        h.fake.tables.service_requests = [];
        const tasked = (a: Asked) => a.table === 'service_requests' && a.cols.includes('request_responders');
        const go = holding(tasked);
        const m = main();
        await turns(20);
        expect(askedOf('service_requests').filter(tasked)).toHaveLength(1);
        expect(askedOf('user_presence')[0]).toMatchObject({ head: false });
        go();
        expect((await m.done).body.duty.shifts).toHaveLength(1);
    });
});
