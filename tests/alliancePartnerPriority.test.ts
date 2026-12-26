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
const priority = await import('../lib/db/alliances/priority');
const requests = await import('../lib/db/requests');
const db = await import('../lib/db');
const terms = await import('../lib/db/alliances/terms');
const { readAlliancePartners } = await import('../lib/db/alliances/reads/partners');
const { SecurityDenial } = await import('../lib/errors');
const { ServiceRequestStatus } = await import('../types');

/** The reader of the picker (no Intelligence subject on file here; alliancePartnersWithheld covers a withheld partner). */
const V = { id: 101, permissions: ['request:dispatch'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
const PRIO_TERM = 'c2c20000-0000-4000-8000-0000000000c2';
/** A member of ours on a custom role NAMED "Client" (not the system Client role). */
const NAMED_CLIENT = { role: 77, user: 110 };
const DISPATCHER = { id: U.aSender, roleId: ROLE.memberA, permissions: ['request:dispatch'] };

const table = (t: string) => world.store.tables[t];
const marks = () => table('alliance_partner_clients');
const mark = (client: unknown, partner: unknown = ORG_B, actor: number = U.aSender) => priority.markPartnerClient(ORG_A, client, partner, actor);
const ourTerm = () => table('alliance_terms').find((r) => r.id === PRIO_TERM)!;
const file = (clientId: number = U.aClient) => requests.createServiceRequest(
    { serviceType: 'Rescue', location: 'Daymar', description: 'Stranded', urgency: 'High' as never, threatLevel: 'None' as never }, clientId, ORG_A, 'client_home');
const stored = (id: string) => table('service_requests').find((r) => r.id === id)!;
/** Every read or write made in ORG_B's tenant (a row of theirs by organization_id). */
const theirs = () => world.store.calls.filter((c) => c.preds.some((p) => p.col === 'organization_id'
    && (p.val === ORG_B || (Array.isArray(p.val) && (p.val as unknown[]).includes(ORG_B)))) || c.ors.some((o) => o.includes(ORG_B) && !/org_[ab]_id/.test(o)));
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

describe('the mark: only on our own Client record, only for a partner we grant the term', () => {
    it('marks our Client as flying with the partner, and null clears it', async () => {
        expect(await mark(U.aClient)).toEqual({ clientUserId: U.aClient, partnerOrgId: ORG_B });
        expect(marks()).toEqual([expect.objectContaining({ organization_id: ORG_A, user_id: U.aClient, partner_org_id: ORG_B, marked_by: U.aSender })]);
        expect(await mark(U.aClient, null)).toEqual({ clientUserId: U.aClient, partnerOrgId: null });
        expect(marks()).toEqual([]);
    });

    it('never a member: by the system Client ROLE ID, so a role merely named Client is a member; nothing written', async () => {
        for (const member of [U.aSender, NAMED_CLIENT.user]) {
            await expect(mark(member), String(member)).rejects.toMatchObject({ clientCode: 'CLIENT_ONLY', httpStatus: 409 });
        }
        expect(marks()).toEqual([]);
    });

    it('never another org’s user, nor a malformed id: the cross-org denial, nothing written', async () => {
        for (const target of [U.bClient, 'abc', 0, -4, 1.5, null]) {
            const e = await mark(target).then(() => null, (x: unknown) => x);
            expect(e, String(target)).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied', message: priority.PRIORITY_WORDS.NOT_OURS });
        }
        expect(marks()).toEqual([]);
    });

    it('a departed client is refused in words', async () => {
        table('users').find((u) => u.id === U.aClient)!.deleted_at = '2026-10-01T00:00:00.000Z';
        await expect(mark(U.aClient)).rejects.toMatchObject({ clientCode: 'CLIENT_GONE', httpStatus: 409 });
        expect(marks()).toEqual([]);
    });

    it('only a partner WE grant the term to: their grant to us, a dropped term, another kind, our own org or a bad id are refused', async () => {
        const refuse = async (partner: unknown, code: string, status: number) => {
            await expect(priority.markPartnerClient(ORG_A, U.aClient, partner, U.aSender), String(partner)).rejects.toMatchObject({ clientCode: code, httpStatus: status });
            expect(marks()).toEqual([]);
        };
        Object.assign(ourTerm(), { organization_id: ORG_B, partner_org_id: ORG_A });
        await refuse(ORG_B, 'TERM_NOT_IN_FORCE', 403);
        Object.assign(ourTerm(), { organization_id: ORG_A, partner_org_id: ORG_B, kind: 'kit_on_request' });
        await refuse(ORG_B, 'TERM_NOT_IN_FORCE', 403);
        Object.assign(ourTerm(), { kind: 'partner_priority', state: 'dropped' });
        await refuse(ORG_B, 'TERM_NOT_IN_FORCE', 403);
        await refuse(ORG_A, 'RECORD_GONE', 404);
        await refuse('not-a-uuid', 'RECORD_GONE', 404);
        await refuse(undefined, 'RECORD_GONE', 404);
    });
});

describe('filing stamps the mark while our grant is in force', () => {
    it('a marked Client’s request is stamped with the partner at filing', async () => {
        await mark(U.aClient);
        const filed = await file();
        expect(stored(filed.id)).toMatchObject({ partner_org_id: ORG_B, partner_stamped_at: expect.any(String) });
        // The stamp never rides the filing’s answer to the client.
        expect(JSON.stringify(filed)).not.toContain(ORG_B);
    });

    it('unmarked, the term dropped since the mark, or the client since made a member: filed unstamped', async () => {
        const unmarked = await file();
        expect(stored(unmarked.id).partner_org_id ?? null).toBeNull();
        table('service_requests').length = 0;

        await mark(U.aClient);
        await terms.dropTerm(ORG_A, PRIO_TERM, U.aSigner);
        expect(ourTerm().state).toBe('dropped');
        const dropped = await file();
        expect(stored(dropped.id).partner_org_id ?? null).toBeNull();
        table('service_requests').length = 0;

        ourTerm().state = 'in_force';
        table('users').find((u) => u.id === U.aClient)!.role_id = ROLE.memberA;
        const promoted = await file();
        expect(stored(promoted.id).partner_org_id ?? null).toBeNull();
    });

    it('a failed read of the mark files the request unstamped, never refused', async () => {
        await mark(U.aClient);
        world.store.fail = (c) => (c.table === 'alliance_partner_clients' ? { code: 'XX000', message: 'down' } : null);
        const filed = await file();
        expect(stored(filed.id)).toMatchObject({ client_id: U.aClient });
        expect(stored(filed.id).partner_org_id ?? null).toBeNull();
    });

    it('the ad-hoc door stamps a registered client by the same rule', async () => {
        await mark(U.aClient);
        const filed = await requests.createAdHocServiceRequest(
            { serviceType: 'Rescue', location: 'Daymar', description: 'Walk-in', unregisteredClientRsiHandle: `h${U.aClient}` }, U.aSender, ORG_A);
        expect(stored(filed.id)).toMatchObject({ client_id: U.aClient, partner_org_id: ORG_B });
    });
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

    it('a dropped term stops it at once: the stamp stays, the next read orders and chips nothing', async () => {
        expect(flagged((await db.getRequestsState(ORG_A, DISPATCHER)).requests)).toEqual(['SR-PRIO01']);
        await terms.dropTerm(ORG_A, PRIO_TERM, U.aSigner);
        expect(stored('SR-PRIO01').partner_org_id).toBe(ORG_B);
        expect(flagged((await db.getRequestsState(ORG_A, DISPATCHER)).requests)).toEqual([]);
        expect((await db.getRequestDetail(ORG_A, 'SR-PRIO01', DISPATCHER))?.partnerPriority).toBeUndefined();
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

describe('the picker: alliance_partners?for=priority', () => {
    it('lists the partners we grant priority to now, and one client’s mark with whether it counts now', async () => {
        const none = await readAlliancePartners(ORG_A, V, 'priority', { client: U.aClient });
        expect(none.partners.map((p) => p.orgId)).toEqual([ORG_B]);
        expect(none.fliesWith).toBeNull();
        await mark(U.aClient);
        expect((await readAlliancePartners(ORG_A, V, 'priority', { client: U.aClient })).fliesWith).toEqual({ orgId: ORG_B, inForce: true });
        expect(await readAlliancePartners(ORG_A, V, 'priority')).not.toHaveProperty('fliesWith');
        await terms.dropTerm(ORG_A, PRIO_TERM, U.aSigner);
        const dropped = await readAlliancePartners(ORG_A, V, 'priority', { client: U.aClient });
        expect(dropped.partners).toEqual([]);
        expect(dropped.fliesWith).toEqual({ orgId: ORG_B, inForce: false });
    });

    it('their grant to us lists nobody; a user of theirs reads as unmarked (our tenant only)', async () => {
        world.store.tables.alliance_partner_clients.push({ organization_id: ORG_B, user_id: U.bClient, partner_org_id: ORG_A, marked_by: null, marked_at: 'x' });
        Object.assign(ourTerm(), { organization_id: ORG_B, partner_org_id: ORG_A });
        const answer = await readAlliancePartners(ORG_A, V, 'priority', { client: U.bClient });
        expect(answer.partners).toEqual([]);
        expect(answer.fliesWith).toBeNull();
    });
});

describe('nothing of the partner’s is read', () => {
    it('the filing and the queue read nothing in the partner’s tenant; the mark reads only its public face', async () => {
        world.store.calls.length = 0;
        await mark(U.aClient);
        // The mark asks our Intelligence whether the partner is withheld from the dispatcher, by the words a subject is filed
        // under: the partner's public face (its directory name and code, its org's name) and nothing else of theirs.
        expect(theirs().length).toBeGreaterThan(0);
        expect([...new Set(theirs().map((c) => c.table))].sort()).toEqual(['org_directory_profiles']);
        expect(theirs().map((c) => c.verb)).toEqual(theirs().map(() => 'select'));
        world.store.calls.length = 0;
        const filed = await file();
        await db.getRequestsState(ORG_A, DISPATCHER);
        await db.getRequestDetail(ORG_A, filed.id, DISPATCHER);
        await mark(U.aClient, null);
        expect(world.store.calls.length).toBeGreaterThan(0);
        expect(theirs()).toEqual([]);
        expect(world.store.calls.map((c) => c.table)).not.toContain('org_directory_profiles');
        // Our own org's row alone, for the request tabs' counts: never the partner's.
        const orgRows = world.store.calls.filter((c) => c.table === 'organizations');
        expect(orgRows.map((c) => c.preds.filter((p) => p.col === 'id').map((p) => p.val))).toEqual(orgRows.map(() => [ORG_A]));
        // Nothing is written in their tenant or told to anyone there.
        expect(world.store.writes().filter((c) => (c.rows ?? []).some((r) => r.organization_id === ORG_B))).toEqual([]);
        expect(world.notifies).toEqual([]);
    });
});
