// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// An open transfer whose stage is owed to a unit lead who then leaves the org. The departure re-raises every open stage
// of the units they lead (lib/db/transfers.ts reraiseTransferStagesForLead): the lead's notice is closed and People Ops
// (hr:manager) is told the stage is theirs, since a lead who left counts as no lead. A departing member who leads nothing
// moves nothing; a re-raise whose read fails never stops the departure and logs its code alone. The real departure and
// the real transfer flow, over the departure world's row store.
// =============================================================================

const logs = vi.hoisted(() => ({ lines: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }> }));
vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const rec = (): import('../lib/log').Logger => ({
        debug: () => undefined, info: () => undefined,
        warn: (msg, fields) => { logs.lines.push({ level: 'warn', msg, fields }); },
        error: (msg, fields) => { logs.lines.push({ level: 'error', msg, fields }); },
        child: () => rec(),
    });
    return { ...actual, log: rec() };
});
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        broadcastToOrg: (org: unknown, event: string, payload: unknown) => { w.world.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
        // People Ops is on in this world (the routing's override tier asks the switch; the world holds no organizations row).
        isModuleOn: async () => true,
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
// The owed-work routing (lib/db/owedRouting.ts) reads the desk's holders: the world's, as its notify resolves them.
vi.mock('../lib/db/permissionHolders.js', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    const real = await importOriginal<typeof import('../lib/db/permissionHolders')>();
    return {
        ...real,
        usersHoldingPermission: async (_org: string, permission: string) => ({ ids: [...(w.world.holders[permission] ?? [])], saturated: false }),
        // The owed-work routing asks each Override holder whether they open People Ops (hr:view) from the same holders.
        userHoldsPermission: async (org: string, userId: number, permission: string, opts?: Record<string, unknown>) => {
            const ids = w.world.holders[permission];
            return ids ? ids.includes(userId) : real.userHoldsPermission(org, userId, permission, opts as never);
        },
    };
});
vi.mock('../lib/db/government/internal', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/internal')>()),
    vacateAllPositions: (await import('./fixtures/departureWorld')).effect('vacateAllPositions'),
}));
vi.mock('../lib/db/government/notices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    releaseBillVotesOf: (await import('./fixtures/departureWorld')).effect('releaseBillVotesOf'),
}));
vi.mock('../lib/db/government/justice/lifecycle', async () => ({
    onMemberGone: (await import('./fixtures/departureWorld')).effect('onMemberGone'),
}));
vi.mock('../lib/db/fleetBookings', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/fleetBookings')>()),
    cancelOwnerHullBookings: (await import('./fixtures/departureWorld')).effect('cancelOwnerHullBookings'),
}));
vi.mock('../lib/db/duty', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty')>()),
    endShift: (await import('./fixtures/departureWorld')).effect('endShift'),
}));
vi.mock('../lib/db/blueprints', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/blueprints')>()),
    withdrawCraftingOffers: (await import('./fixtures/departureWorld')).effect('withdrawCraftingOffers'),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: (await import('./fixtures/departureWorld')).effect('updateOrgMemberCount'),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world, openOwed } = await import('./fixtures/departureWorld');
const { recordDeparture } = await import('../lib/db/departure');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { OWED_ROUTE_WORDS } = await import('../lib/db/owedRouting');
const { owedRowLink } = await import('../components/views/peopleOps/needsYou/needsYouModel');

let n = 0;
let ORG = '';
const ADMIN = 133;
const LEAD = 111; // the squad's lead, who leaves
const MOVER = 122; // the member asking to move out of the squad
const HR_MANAGER = 211;
const CASE = '00000000-0000-4000-8000-0000000000f1';
const SECRET_WORDS = 'relation "units" column leader_id is secret';

const stageNotices = () => world.notifies.filter((x) => x.source === 'hr_transfer_stage');
const stageResolves = () => world.resolves.filter((x) => x.source === 'hr_transfer_stage');

beforeEach(() => {
    ORG = `org-lead-left-${++n}`;
    const store = resetWorld(ORG);
    logs.lines = [];
    user(MOVER).unit_id = 5;
    store.tables.units = [
        { id: 5, organization_id: ORG, leader_id: LEAD, name: 'Squad' },
        { id: 6, organization_id: ORG, leader_id: null, name: 'Gamma' },
    ];
    store.tables.user_hr_position_history = [];
    store.tables.member_record_events = [];
    store.tables.hr_onboarding_tracks = [];
    // The transfer waits on its losing stage, owed to the squad's lead.
    store.tables.hr_applications = [{ id: CASE, organization_id: ORG, kind: 'transfer', outcome: null, subject_user_id: MOVER }];
    store.tables.hr_transfer_requests = [{
        id: '00000000-0000-4000-8000-0000000000e1', organization_id: ORG, case_id: CASE, user_id: MOVER, current_unit_id: 5,
        target_unit_id: 6, losing_answer: null, gaining_answer: null, status: 'Pending', created_at: '2026-10-01T00:00:00.000Z',
    }];
    store.tables.notifications.push({
        id: 9001, organization_id: ORG, user_id: LEAD, type: 'hr_transfer_stage', kind: 'action', category: 'work',
        source: 'hr_transfer_stage', source_id: CASE, resolved_at: null,
    });
    world.holders = { 'hr:manager': [HR_MANAGER, ADMIN] };
});

describe('a transfer stage owed to a lead who leaves', () => {
    it('the lead\'s notice is closed and People Ops is told the stage is theirs', async () => {
        await recordDeparture(ORG, LEAD, ADMIN);
        expect(typeof user(LEAD).departed_at).toBe('string');
        expect(stageResolves()).toEqual([expect.objectContaining({ sourceId: CASE, resolvedBy: { by: 'system', reason: 'lead_changed' }, signal: 'none' })]);
        expect(openOwed('hr_transfer_stage', CASE).map((r) => r.user_id)).toEqual([HR_MANAGER, ADMIN]);
        // Both managers are free of the case (owed to those who can post it), so it goes to them by id.
        expect(stageNotices()).toEqual([expect.objectContaining({ sourceId: CASE, to: { users: [HR_MANAGER, ADMIN] }, kind: 'action' })]);
        // They act now: no override mark, so the bell opens the case they read.
        expect(stageNotices()[0]).not.toHaveProperty('metadata');
    });

    it('every manager recused: owed to the Override holder alone, marked, and the bell opens it on Action required (its case reads withheld to them)', async () => {
        world.store.tables.hr_applications[0].sensitivity = 'routine';
        // Both managers are named on the case: recused (a named member, never a party, so the Override lifts it).
        world.store.tables.hr_application_logs = [{
            id: 'log-1', organization_id: ORG, application_id: CASE, user_id: ADMIN, action_type: 'note', message: 'Named.',
            entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: [HR_MANAGER, ADMIN], created_at: '2026-10-01T00:00:00.000Z',
        }];
        world.holders = { 'hr:manager': [HR_MANAGER, ADMIN], 'hr:case:override_recusal': [ADMIN], 'hr:view': [ADMIN] };
        await recordDeparture(ORG, LEAD, ADMIN);
        const caseLink = `?view=people-ops&case=${CASE}`;
        expect(stageNotices()).toEqual([expect.objectContaining({
            to: { users: [ADMIN] }, body: OWED_ROUTE_WORDS.override, link: caseLink, metadata: { owedTier: 'override' },
        })]);
        // The case its own link opens reads withheld to them (the ONE 404 by raw id), so the bell and Home's rail open Action required,
        // where the row is judged recused with the Override's handle (judgeOwedCases: the case link keeps it judged).
        const access = await readCaseAccess(ORG, CASE, { userId: ADMIN, permissions: ['hr:manager', 'hr:view', 'hr:case:override_recusal'] });
        expect(access?.access).toEqual({ level: 'withheld', canWrite: false, why: 'recused' });
        expect(access?.recusedWhy?.length).toBeGreaterThan(0);
        const row = stageNotices()[0];
        expect(owedRowLink({ source: row.source, sourceId: row.sourceId, link: row.link ?? null, metadata: row.metadata })).toBe('?view=people-ops&page=needs-you');
        // The tier that acts now carries no mark: its link opens the case they read.
        expect(owedRowLink({ source: row.source, sourceId: row.sourceId, link: caseLink })).toBe(caseLink);
    });

    // Nobody holds the Override, so the stage goes to every manager, told nobody can act yet. Its case reads withheld to each of
    // them, so the row is marked: the bell opens Action required where People Ops is theirs (the row there says they are recused),
    // and never the case ("That case wasn't found.") where it is not.
    it('every manager recused and none holds the Override: all of them told nobody can yet, and the bell never opens the case', async () => {
        world.store.tables.hr_applications[0].sensitivity = 'routine';
        world.store.tables.hr_application_logs = [{
            id: 'log-1', organization_id: ORG, application_id: CASE, user_id: ADMIN, action_type: 'note', message: 'Named.',
            entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: [HR_MANAGER, ADMIN], created_at: '2026-10-01T00:00:00.000Z',
        }];
        world.holders = { 'hr:manager': [HR_MANAGER, ADMIN], 'hr:case:override_recusal': [], 'hr:view': [HR_MANAGER, ADMIN] };
        await recordDeparture(ORG, LEAD, ADMIN);
        const caseLink = `?view=people-ops&case=${CASE}`;
        expect(stageNotices()).toEqual([expect.objectContaining({
            to: { permission: 'hr:manager' }, body: OWED_ROUTE_WORDS.nobody, link: caseLink, metadata: { owedTier: 'nobody' },
        })]);
        expect((await readCaseAccess(ORG, CASE, { userId: HR_MANAGER, permissions: ['hr:manager', 'hr:view'] }))?.access.level).toBe('withheld');
        const row = stageNotices()[0];
        const stored = { source: row.source, sourceId: row.sourceId, link: row.link ?? null, metadata: row.metadata };
        expect(owedRowLink(stored, { needsYou: true })).toBe('?view=people-ops&page=needs-you');
        expect(owedRowLink(stored, { needsYou: false })).toBeNull();
        expect(owedRowLink(stored)).toBeNull();
    });

    it('a departing member who leads nothing moves no stage', async () => {
        world.store.tables.units[0].leader_id = 121;
        user(LEAD).unit_id = 5;
        await recordDeparture(ORG, LEAD, ADMIN);
        expect(stageResolves()).toEqual([]);
        expect(stageNotices()).toEqual([]);
        expect(openOwed('hr_transfer_stage', CASE).map((r) => r.user_id)).toEqual([LEAD]);
    });

    it('a re-raise whose read fails: the departure still completes, and one line names the code alone', async () => {
        world.store.fail = (c) => (c.table === 'units' && c.preds.some((p) => p.col === 'leader_id')
            ? { code: '57014', message: SECRET_WORDS } : null);
        await recordDeparture(ORG, LEAD, ADMIN);
        expect(typeof user(LEAD).departed_at).toBe('string');
        expect(stageResolves()).toEqual([]);
        const line = logs.lines.filter((l) => /re-raise their transfers/.test(l.msg));
        expect(line).toEqual([{ level: 'warn', msg: expect.any(String), fields: { organizationId: ORG, code: '57014' } }]);
        expect(JSON.stringify(logs.lines)).not.toContain(SECRET_WORDS);
    });
});
