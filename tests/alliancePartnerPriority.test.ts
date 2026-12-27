// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Partner priority
// =============================================================================
// The REAL writer (lib/db/alliances/priority.ts markPartnerClient), the REAL filing doors (lib/db/requests.ts) and the REAL
// queue reads (lib/db.ts getRequestsState, getRequestsPage, getRequestDetail) on the two-org row store: ORG_A (us) grants
// ORG_B partner priority.
//   - a mark only on OUR OWN Client record, by the system Client ROLE ID, never a member (whatever its role is named), never
//     another org's user; only naming a partner WE grant the term to; null clears it; a refusal writes nothing;
//   - filing stamps partner_org_id while the client is marked and our grant is in force; never fails the filing;
//   - the queue marks a stamped row `partnerPriority` only while our grant is in force NOW (a dropped term stops it at
//     once), only for a request:dispatch viewer off the Client ROLE ID; the stamp itself never leaves;
//   - nothing of the partner's is read by the filing and the queue: no read anywhere in ORG_B's tenant. The mark reads
//     its public face only, to ask our Intelligence whether it is withheld from the dispatcher.

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/allianceWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/push.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/push.js')>()),
    sendPushToStaff: async () => undefined,
}));
vi.mock('../lib/db/duty.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty.js')>()),
    getDutyReading: async () => ({ mode: 'availability', onDutyCount: 0, unknown: true }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetAllianceWorld, world, ORG_A, ORG_B, ROLE, U } = await import('./fixtures/allianceWorld');
const { seedAlliance, PAIR } = await import('./fixtures/allianceTermsWorld');
const db = await import('../lib/db');
const { SecurityDenial } = await import('../lib/errors');
const { ServiceRequestStatus } = await import('../types');
const PRIO_TERM = 'c2c20000-0000-4000-8000-0000000000c2';
/** A member of ours on a custom role NAMED "Client" (not the system Client role). */
const NAMED_CLIENT = { role: 77, user: 110 };
const DISPATCHER = { id: U.aSender, roleId: ROLE.memberA, permissions: ['request:dispatch'] };

const table = (t: string) => world.store.tables[t];
const sr = (id: string, createdAt: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG_A, client_id: U.aClient, service_type: 'Rescue', location: 'Daymar', description: 'x', status: ServiceRequestStatus.Submitted,
    urgency: 'High', threat_level: 'None', created_at: createdAt, updated_at: createdAt, rated: false, door: 'client_home', queued_reason: null,
    partner_org_id: null, partner_stamped_at: null, ...over,
});

beforeEach(() => {
    resetAllianceWorld();
    seedAlliance();
    const t = world.store.tables;
    t.roles.push({ id: NAMED_CLIENT.role, organization_id: ORG_A, name: 'Client' });
    t.users.push({ id: NAMED_CLIENT.user, organization_id: ORG_A, role_id: NAMED_CLIENT.role, name: 'Pilot Vance', deleted_at: null, reputation: 50 });
    for (const u of t.users) { u.reputation = 50; u.rsi_handle = `h${String(u.id)}`; }
    t.alliance_terms.push({
        id: PRIO_TERM, organization_id: ORG_A, alliance_id: PAIR, partner_org_id: ORG_B, kind: 'partner_priority', body: null,
        ceiling: null, state: 'in_force', inherited: false, proposed_by: U.aSigner, proposed_at: '2026-10-20T00:00:00.000Z',
        decided_at: '2026-10-21T00:00:00.000Z', dropped_by_org: null, dropped_at: null,
    });
    t.alliance_partner_clients = [];
    t.service_requests = [];
    t.service_types = [{ id: 901, organization_id: ORG_A, name: 'Rescue', is_active: true }];
    t.status_history = [];
    t.request_responders = [];
});

describe('the queue: chipped and ordered by the stamp while our grant is in force now', () => {
    beforeEach(() => {
        table('service_requests').push(
            sr('SR-PRIO01', '2026-10-25T10:00:00.000Z', { partner_org_id: ORG_B, partner_stamped_at: '2026-10-25T10:00:00.000Z' }),
            sr('SR-PLAIN1', '2026-10-25T11:00:00.000Z', { client_id: NAMED_CLIENT.user }),
        );
    });
    const flagged = (rows: Array<{ id: string; partnerPriority?: true }>) => rows.filter((r) => r.partnerPriority === true).map((r) => r.id);

    it('a dispatcher reads the stamped request as Partner priority on the window, the page and the detail; the stamp never leaves', async () => {
        const window = await db.getRequestsState(ORG_A, DISPATCHER);
        expect(flagged(window.requests)).toEqual(['SR-PRIO01']);
        const page = await db.getRequestsPage(ORG_A, DISPATCHER, { before: '2026-10-26T00:00:00.000Z', beforeId: 'SR-ZZZZZZ' });
        expect(flagged(page.requests)).toEqual(['SR-PRIO01']);
        expect((await db.getRequestDetail(ORG_A, 'SR-PRIO01', DISPATCHER))?.partnerPriority).toBe(true);
        expect((await db.getRequestDetail(ORG_A, 'SR-PLAIN1', DISPATCHER))?.partnerPriority).toBeUndefined();
        expect(JSON.stringify(window)).not.toContain(ORG_B);
        expect(JSON.stringify(window)).not.toMatch(/partner_?org/i);
    });

    it('only a request:dispatch viewer off the Client ROLE ID: a board member without it, or a Client holding it, reads none', async () => {
        const boardOnly = { id: U.aSigner, roleId: ROLE.memberA, permissions: ['request:triage', 'request:accept'] };
        expect(flagged((await db.getRequestsState(ORG_A, boardOnly)).requests)).toEqual([]);
        const client = { id: U.aClient, roleId: ROLE.clientA, permissions: ['request:dispatch'] };
        expect(flagged((await db.getRequestsState(ORG_A, client)).requests)).toEqual([]);
        expect((await db.getRequestDetail(ORG_A, 'SR-PRIO01', client))?.partnerPriority).toBeUndefined();
    });

    it('a failed read of the terms serves the queue without it', async () => {
        world.store.fail = (c) => (c.table === 'alliance_terms' ? { code: 'XX000', message: 'down' } : null);
        const window = await db.getRequestsState(ORG_A, DISPATCHER);
        expect(window.requests.map((r) => r.id).sort()).toEqual(['SR-PLAIN1', 'SR-PRIO01']);
        expect(flagged(window.requests)).toEqual([]);
    });
});
