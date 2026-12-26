import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member's notification settings are their own. Through the REAL dispatcher (api/services.ts) and the REAL router
// (api/query.ts), the REAL handlers and lib/db/notificationPrefs.ts against a row store.
//   - notifications:set_preferences and notifications:set_quiet_hours write the CALLER's row in the caller's org, whatever
//     member or org ids the payload names (userId and organizationId are forced by the dispatcher);
//   - a key outside the ten switches refuses the whole patch, nothing written;
//   - the notification_settings subset reads the caller's own settings, whatever the query names;
//   - any member, a Client too, reads and writes their own (no permission, feature or Client gate).
// Mutation-proved: a handler that took the member from the payload, or a reader that took it from the query, fails here.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', async () => (await import('./fixtures/academyReadsHarness')).dbMock());
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));

const services = (await import('../api/services')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const query = (await import('../api/query')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { world, U, ORG, resetAcademyWorld } = await import('./fixtures/academyWorld');
const { harness, readAs, OTHER_ORG } = await import('./fixtures/academyReadsHarness');
const { EAM_RECEIVE_PERMISSION } = await import('../lib/eam');

const ME = U.student;
const OTHER = U.student2;
const member = (id: number, permissions: string[] = []) => ({ id, permissions });

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} } as never;
    const headers: Record<string, unknown> = {};
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { headers[k] = v; return res; };
    res.getHeader = (k: string) => headers[k];
    return res;
}
async function act(as: { id: number; permissions: string[] }, action: string, payload: Record<string, unknown>) {
    harness.user = as;
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } }, res);
    return res;
}
const prefRows = () => world.store.tables.notification_preferences ?? [];
const rowOf = (org: string, userId: number) => prefRows().find((r) => r.organization_id === org && r.user_id === userId);
const FORGED = { userId: OTHER, targetUserId: OTHER, memberId: OTHER, user_id: OTHER, organizationId: OTHER_ORG, organization_id: OTHER_ORG };

beforeEach(() => {
    resetAcademyWorld();
    harness.user = null;
    world.store.tables.notification_preferences = [];
    world.store.tables.users.find((u) => u.id === ME)!.timezone = 'Europe/London';
    world.store.tables.users.find((u) => u.id === OTHER)!.timezone = 'America/New_York';
});

describe('notifications:set_preferences: the caller, in the caller\'s org', () => {
    it('forged member and org ids on every key a payload could carry: only the caller\'s row is written', async () => {
        const res = await act(member(ME), 'notifications:set_preferences', { ...FORGED, preferences: { push_trade: false, discord_work: true } });
        expect(res.statusCode).toBe(200);
        expect(prefRows()).toHaveLength(1);
        expect(rowOf(ORG, ME)).toMatchObject({ push_trade: false, discord_work: true });
        expect(rowOf(ORG, OTHER)).toBeUndefined();
        expect(prefRows().some((r) => r.organization_id === OTHER_ORG)).toBe(false);
    });

    it('null restores the default; a key the patch does not name is left as it was', async () => {
        await act(member(ME), 'notifications:set_preferences', { preferences: { push_trade: false, push_work: false } });
        await act(member(ME), 'notifications:set_preferences', { preferences: { push_trade: null } });
        expect(rowOf(ORG, ME)).toMatchObject({ push_trade: null, push_work: false });
    });

    it.each([
        ['a column that is not a switch', { discord_dm_channel_id: '123456789012345678' }],
        ['the member column', { push_trade: false, user_id: OTHER }],
        ['the org column', { push_trade: false, organization_id: OTHER_ORG }],
        ['the quiet window (its own action)', { quiet_start: 0 }],
        ['an emergency switch (the floor stores nothing)', { push_emergency: false }],
        ['a stamp column, nulled', { discord_failed_at: null }],
        ['the cached DM channel, nulled', { discord_dm_channel_id: null }],
        ['a value that is not on, off or the default', { push_trade: 'off' }],
    ])('%s: the whole patch refused, nothing written', async (_label, preferences) => {
        const res = await act(member(ME), 'notifications:set_preferences', { preferences });
        expect(res.statusCode).toBe(400);
        expect(prefRows()).toEqual([]);
    });
});

describe('notifications:set_quiet_hours: the caller, in the caller\'s org', () => {
    it('forged ids: only the caller\'s window is written, on the caller\'s stored zone', async () => {
        const res = await act(member(ME), 'notifications:set_quiet_hours', { ...FORGED, window: { start: 1320, end: 420 }, browserTimeZone: 'Asia/Tokyo' });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ quietHours: { start: 1320, end: 420 }, timezone: 'Europe/London', timezoneSaved: false });
        expect(prefRows()).toHaveLength(1);
        expect(rowOf(ORG, ME)).toMatchObject({ quiet_start: 1320, quiet_end: 420 });
        expect(world.store.tables.users.find((u) => u.id === OTHER)!.timezone).toBe('America/New_York');
    });
});

describe('the notification_settings subset reads the caller\'s own', () => {
    beforeEach(() => {
        world.store.tables.notification_preferences = [
            { organization_id: ORG, user_id: ME, push_work: null, push_about_me: null, push_ops_duty: null, push_org_business: null, push_trade: false, discord_work: null, discord_about_me: null, discord_ops_duty: null, discord_org_business: null, discord_trade: null, quiet_start: null, quiet_end: null },
            { organization_id: ORG, user_id: OTHER, push_work: false, push_about_me: false, push_ops_duty: false, push_org_business: false, push_trade: true, discord_work: true, discord_about_me: true, discord_ops_duty: true, discord_org_business: true, discord_trade: true, quiet_start: 60, quiet_end: 120 },
        ];
    });

    it('whatever member or org the query names: the caller\'s choices, window and zone', async () => {
        const res = await readAs(query, member(ME), { subset: 'notification_settings', userId: String(OTHER), id: String(OTHER), memberId: String(OTHER), organizationId: OTHER_ORG });
        expect(res.statusCode).toBe(200);
        const kinds = res.body.kinds as Array<{ category: string; push: boolean; pushIsDefault: boolean; discord: boolean }>;
        expect(kinds.find((k) => k.category === 'trade')).toMatchObject({ push: false, pushIsDefault: false });
        expect(kinds.find((k) => k.category === 'work')).toMatchObject({ push: true, pushIsDefault: true, discord: false });
        expect(res.body.quietHours).toBeNull();
        expect(res.body.timezone).toBe('Europe/London');
        expect(res.body.receivesEmergency).toBe(false);
    });

    it('receivesEmergency is today\'s Alerts rule on the caller\'s own grants', async () => {
        const res = await readAs(query, member(ME, [EAM_RECEIVE_PERMISSION]), { subset: 'notification_settings' });
        expect(res.body.receivesEmergency).toBe(true);
    });

    it('a Client reads their own (no permission, feature or Client gate) and writes their own', async () => {
        world.store.tables.notification_preferences.push({ organization_id: ORG, user_id: U.client, push_work: null, push_about_me: false, push_ops_duty: null, push_org_business: null, push_trade: null, discord_work: null, discord_about_me: null, discord_ops_duty: null, discord_org_business: null, discord_trade: null, quiet_start: null, quiet_end: null });
        const read = await readAs(query, member(U.client), { subset: 'notification_settings' });
        expect(read.statusCode).toBe(200);
        expect((read.body.kinds as Array<{ category: string; push: boolean }>).find((k) => k.category === 'about_me')!.push).toBe(false);
        const write = await act(member(U.client), 'notifications:set_preferences', { preferences: { push_about_me: null } });
        expect(write.statusCode).toBe(200);
        expect(rowOf(ORG, U.client)).toMatchObject({ push_about_me: null });
        expect(rowOf(ORG, OTHER)).toMatchObject({ push_trade: true });
    });
});
