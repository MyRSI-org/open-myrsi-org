// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Recording a departure (lib/db/departure.ts recordDeparture, contract item 12)
// =============================================================================
// Claim-first on departed_at IS NULL: the three columns stamped, the member on the system Client ROLE ID, their unit
// ended; then each effect through the site that already owns it (Government seats and bill votes, hull bookings,
// voice leases, duty, crafting offers, the member count), their position holdings closed as history rows, one
// `departure` line, the unit lead and hr:manager told. NO anonymising: that is deletion's. A failed effect never undoes
// the claim; a second call claims nothing and runs nothing again.

import { capturedCutSignals } from './helpers/commsCutCapture';

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/common')>()),
        broadcastToOrg: (org: unknown, event: string, payload: unknown) => { w.world.broadcasts.push({ org, event, payload }); return Promise.resolve(); },
    };
});
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/government/internal', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/internal')>()),
    vacateAllPositions: (await import('./fixtures/departureWorld')).effect('vacateAllPositions'),
}));
vi.mock('../lib/db/government/notices', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/government/notices')>()),
    releaseBillVotesOf: (await import('./fixtures/departureWorld')).effect('releaseBillVotesOf'),
}));
// The court's member-gone end (its behaviour is tests/justiceMemberGone.test.ts; here, that a departure runs it).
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
// The request crews' leave, loaded on use (run for real in tests/requestAsk.test.ts).
vi.mock('../lib/db/requests', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/requests')>()),
    leaveRequestCrewsOnDemote: (await import('./fixtures/departureWorld')).effect('leaveRequestCrewsOnDemote'),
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

const { resetWorld, user, world, called, openOwed } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { recordDeparture, DEPARTURE_WORDS, DEPARTURE_END_REASON } = await import('../lib/db/departure');
const { oweDeparture, MEMBER_DEPARTURE_SOURCE } = await import('../lib/db/departureNotices');
const { CASE_RELEASED_MESSAGE } = await import('../lib/db/hrCases');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');

let n = 0;
let ORG = '';
const ADMIN = 133;
const MEMBER = 111;
const LEAD = 121;
const HR_MANAGER = 211;
const EARLIER = '2026-05-01T00:00:00.000Z';

beforeEach(() => {
    ORG = `org-depart-${++n}`;
    const store = resetWorld(ORG);
    Object.assign(user(MEMBER), {
        unit_id: 5, rank_id: 7, rsi_handle: 'KellVaro', avatar_url: 'https://cdn.example/kell.png', is_duty: true,
        voice_channel_name: 'radio-ops', name: 'Kell', discord_id: '998877661111',
    });
    store.tables.units = [{ id: 5, organization_id: ORG, leader_id: LEAD }];
    store.tables.user_hr_position_history = [
        { id: 1, organization_id: ORG, user_id: MEMBER, position_id: 61, position_label: 'Pilot', ended_at: null, end_reason: null },
        { id: 2, organization_id: ORG, user_id: MEMBER, position_id: 62, position_label: 'Medic', ended_at: null, end_reason: null },
        { id: 3, organization_id: ORG, user_id: MEMBER, position_id: 63, position_label: 'Scout', ended_at: EARLIER, end_reason: 'unassigned' },
        { id: 4, organization_id: ORG, user_id: LEAD, position_id: 61, position_label: 'Pilot', ended_at: null, end_reason: null },
    ];
    store.tables.member_record_events = [];
    store.tables.hr_onboarding_tracks = [];
    world.holders = { 'hr:manager': [HR_MANAGER, ADMIN] };
});

describe('the claim', () => {
    it('stamps the three columns, moves the member to the Client role and ends their unit', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN, '  Moved to another org  ');
        expect(user(MEMBER)).toMatchObject({
            departed_by_id: ADMIN, departed_reason: 'Moved to another org', role_id: ROLE.client, unit_id: null,
            is_duty: false, voice_channel_name: null,
        });
        expect(typeof user(MEMBER).departed_at).toBe('string');
    });

    it('never anonymises: name, handle, Discord id, picture and rank stay; the row is not deleted', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(user(MEMBER)).toMatchObject({
            name: 'Kell', rsi_handle: 'KellVaro', discord_id: '998877661111', avatar_url: 'https://cdn.example/kell.png', rank_id: 7, deleted_at: null,
        });
    });

    it('a second call claims nothing and runs nothing again (409 in words)', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        const effects = world.effects.length;
        const lines = world.store.tables.member_record_events.length;
        const err = await recordDeparture(ORG, MEMBER, ADMIN).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.already);
        expect(world.effects.length).toBe(effects);
        expect(world.store.tables.member_record_events.length).toBe(lines);
    });

    it('two at once: exactly one claims', async () => {
        const results = await Promise.allSettled([recordDeparture(ORG, MEMBER, ADMIN), recordDeparture(ORG, MEMBER, ADMIN)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(called('vacateAllPositions')).toHaveLength(1);
    });
});

describe('the effects, each through its own site', () => {
    it('Government seats (the generic org_left), bill votes, bookings, leases, duty, crafting and the count', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(called('vacateAllPositions')).toEqual([[MEMBER, ORG, 'org_left']]);
        expect(called('releaseBillVotesOf')).toEqual([[ORG, [MEMBER]]]);
        expect(called('cancelOwnerHullBookings')).toEqual([[ORG, MEMBER]]);
        // Off every net they no longer hold, through the door (tests/commsCutSites.test.ts holds the door to the cut).
        expect(capturedCutSignals()).toEqual([{ kind: 'cut', org: ORG, ids: [MEMBER], reason: 'departure' }]);
        expect(called('endShift')).toEqual([[{ organizationId: ORG, userId: MEMBER }]]);
        // The claim made them a Client: off the leads and crews of the org's open requests, once.
        expect(called('leaveRequestCrewsOnDemote')).toEqual([[ORG, MEMBER]]);
        expect(called('withdrawCraftingOffers')).toEqual([[MEMBER, ORG]]);
        expect(called('updateOrgMemberCount')).toEqual([[ORG]]);
        // Their open court cases end and the benches they sat on redraw, once.
        expect(called('onMemberGone')).toEqual([[ORG, MEMBER]]);
    });

    it("answers the member's owed clearance review and owed grant (nobody reviews a former member's clearance)", async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        const got = world.resolves.filter((r) => r.source === 'clearance_review' || r.source === 'clearance_grant');
        expect(got.map((r) => [r.source, r.sourceId, r.resolvedBy])).toEqual([
            ['clearance_review', String(MEMBER), { by: 'system', reason: 'member_left' }],
            ['clearance_grant', String(MEMBER), { by: 'system', reason: 'member_left' }],
        ]);
    });

    it("closes the member's open holdings as history rows; an ended one and another member's stay as they were", async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        const rows = world.store.tables.user_hr_position_history;
        const byId = (id: number) => rows.find((r) => r.id === id) as Record<string, unknown>;
        expect(rows).toHaveLength(4);
        for (const id of [1, 2]) {
            expect(byId(id)).toMatchObject({ position_id: id === 1 ? 61 : 62, end_reason: DEPARTURE_END_REASON });
            expect(typeof byId(id).ended_at).toBe('string');
        }
        expect(byId(3)).toMatchObject({ ended_at: EARLIER, end_reason: 'unassigned' });
        expect(byId(4)).toMatchObject({ ended_at: null, end_reason: null });
    });

    it('writes one departure line naming who recorded it, never the reason', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN, 'Moved on');
        expect(world.store.tables.member_record_events).toEqual([expect.objectContaining({
            organization_id: ORG, user_id: MEMBER, kind: 'departure', from_label: null, to_label: null, actor_user_id: ADMIN, source: 'admin',
        })]);
    });

    it('tells hr:manager (its whole audience on the signal) and the unit lead, never the member or the actor', async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        const told = world.notifies.filter((x) => x.type === 'member_departed');
        expect(told).toHaveLength(2);
        expect(told[0]).toMatchObject({ kind: 'fyi', category: 'work', to: { permission: 'hr:manager' }, signal: 'audience', signalAudience: { permission: 'hr:manager' }, push: false });
        expect(told[1]).toMatchObject({ kind: 'fyi', to: { users: [LEAD] } });
        for (const x of told) expect(x.excludeUserIds).toEqual([MEMBER, ADMIN]);
        const recipients = world.store.tables.notifications.filter((r) => r.type === 'member_departed').map((r) => r.user_id).sort();
        expect(recipients).toEqual([LEAD, HR_MANAGER].sort());
    });

    it("signals the member's tab and the roster by id only", async () => {
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(world.broadcasts).toContainEqual({ org: ORG, event: 'user_update', payload: { userId: MEMBER } });
    });

    it('releases the open cases they own to nobody (one internal line and the signal each); a decided case and another owner\'s stay', async () => {
        world.store.tables.hr_applications = [
            { id: 'case-open', organization_id: ORG, assigned_recruiter_id: MEMBER, outcome: null, sensitivity: 'routine', claimed_at: EARLIER },
            { id: 'case-referred', organization_id: ORG, assigned_recruiter_id: MEMBER, outcome: 'referred_command', sensitivity: 'restricted', claimed_at: EARLIER },
            { id: 'case-decided', organization_id: ORG, assigned_recruiter_id: MEMBER, outcome: 'hired', sensitivity: 'routine', claimed_at: EARLIER },
            { id: 'case-lead', organization_id: ORG, assigned_recruiter_id: LEAD, outcome: null, sensitivity: 'routine', claimed_at: EARLIER },
            { id: 'case-other-org', organization_id: 'org-elsewhere', assigned_recruiter_id: MEMBER, outcome: null, sensitivity: 'routine', claimed_at: EARLIER },
        ];
        world.store.tables.hr_application_logs = [];
        await recordDeparture(ORG, MEMBER, ADMIN);
        const owner = (id: string) => (world.store.tables.hr_applications.find((r) => r.id === id) as Record<string, unknown>);
        expect(owner('case-open')).toMatchObject({ assigned_recruiter_id: null, claimed_at: null });
        expect(owner('case-referred')).toMatchObject({ assigned_recruiter_id: null, claimed_at: null });
        expect(owner('case-decided').assigned_recruiter_id).toBe(MEMBER);
        expect(owner('case-lead').assigned_recruiter_id).toBe(LEAD);
        expect(owner('case-other-org').assigned_recruiter_id).toBe(MEMBER);
        expect(world.store.tables.hr_application_logs.map((l) => [l.application_id, l.action_type, l.internal, l.user_id, l.message])).toEqual([
            ['case-open', 'released', true, null, CASE_RELEASED_MESSAGE],
            ['case-referred', 'released', true, null, CASE_RELEASED_MESSAGE],
        ]);
        // No case's change names its case on the channel (a Routine case is withheld from its recused readers too).
        expect(world.broadcasts).toContainEqual({ org: ORG, event: 'hr_update', payload: { kind: 'case' } });
        expect(JSON.stringify(world.broadcasts)).not.toContain('case-open');
    });

    it('a failed effect is logged and never undoes the departure; the rest still run', async () => {
        world.failing.add('vacateAllPositions');
        await recordDeparture(ORG, MEMBER, ADMIN);
        expect(user(MEMBER).role_id).toBe(ROLE.client);
        expect(capturedCutSignals()).toHaveLength(1);
        expect(world.store.tables.member_record_events).toHaveLength(1);
    });
});

describe('refused in words, nothing written', () => {
    const untouched = () => {
        expect(user(MEMBER)).toMatchObject({ role_id: ROLE.member, departed_at: null, unit_id: 5 });
        expect(world.effects).toEqual([]);
    };
    it('your own departure', async () => {
        const err = await recordDeparture(ORG, ADMIN, ADMIN).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.self);
        expect(user(ADMIN).departed_at).toBeNull();
    });
    it('a reason over 500 characters (refused, never cut)', async () => {
        const err = await recordDeparture(ORG, MEMBER, ADMIN, 'x'.repeat(501)).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.reason);
        untouched();
    });
    it('a Client: there is no membership to end', async () => {
        const err = await recordDeparture(ORG, 101, ADMIN).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.client);
        expect(user(101).departed_at).toBeNull();
    });
    it('a member demoted to Client before it was recorded: the owed departure is answered, never left open', async () => {
        world.holders['personnel:record_departure'] = [ADMIN];
        await oweDeparture(ORG, MEMBER);
        expect(openOwed(MEMBER_DEPARTURE_SOURCE, String(MEMBER))).toHaveLength(1);
        user(MEMBER).role_id = ROLE.client;
        const err = await recordDeparture(ORG, MEMBER, ADMIN).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.client);
        expect(openOwed(MEMBER_DEPARTURE_SOURCE, String(MEMBER))).toHaveLength(0);
        expect(user(MEMBER).departed_at).toBeNull();
    });
    it('a deleted account', async () => {
        user(MEMBER).deleted_at = EARLIER;
        const err = await recordDeparture(ORG, MEMBER, ADMIN).catch((e: unknown) => e);
        expect((err as Error).message).toBe(DEPARTURE_WORDS.deleted);
        expect(user(MEMBER).departed_at).toBeNull();
    });
    it("another org's member is a SecurityDenial", async () => {
        await expect(recordDeparture(ORG, 901, ADMIN)).rejects.toBeInstanceOf(SecurityDenial);
        untouched();
    });
});
