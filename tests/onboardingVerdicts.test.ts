// @vitest-environment node
// onboarding. A human starts an accepted track (the org's probation length from that day); a sponsor is assigned
// (resolving "Assign a sponsor"); the org's checklist is ticked by hr:manager or the track's sponsor; the probation ends
// in Confirm, Extend ONCE (the org's length), or Part ways, which departs the member in the same act for a holder of
// personnel:record_departure and otherwise owes the departure, and is put back when the departure act refuses. Here it is
// a double that answers as recordOrOweDeparture does, so the test proves what this writer hands it and what it does with
// the answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const D = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, refuse: null as Error | null }));
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/departure', async () => {
    const { W } = await import('./fixtures/peopleOpsCaseWorld');
    return {
        recordOrOweDeparture: async (org: string, memberId: number, actor: { id: number; permissions: string[] }, reason?: string) => {
            D.calls.push({ org, memberId, actor, reason });
            if (D.refuse) throw D.refuse;
            if (!actor.permissions.includes('personnel:record_departure')) return 'owed';
            const u = W.db.tables.users.find((r) => r.id === memberId);
            if (u) { u.departed_at = new Date().toISOString(); u.role_id = 1; }
            return 'recorded';
        },
    };
});

const { W, ORG, OTHER_ORG, U, resetWorld, refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const O = await import('../lib/db/hrOnboarding');
const { RenderableDenial } = await import('../lib/errors');
const { fullPermissionMap } = await import('../api/services');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = { fresh: uuid(801), started: uuid(802), foreign: uuid(809) } as const;
const ITEM = { kit: uuid(901), comms: uuid(902), gone: uuid(903), foreign: uuid(909) } as const;
const DAY = 86_400_000;
const MEMBER = U.subject;
const SPONSOR = U.worker;
const manager = { userId: U.owner, permissions: ['hr:manager'] };
const track = (id: string) => W.db.tables.hr_onboarding_tracks.find((r) => r.id === id) as Record<string, unknown>;
const ENDS = new Date(Date.now() + 10 * DAY).toISOString();
/** A custom role's tier is its grants' (request:dispatch reads tier 3, admin:access tier 4; Member is tier 2). */
const ROLE_OFFICER = 70;
const ROLE_ADMINISH = 71;
const setRole = (userId: number, roleId: number) => { W.db.tables.users.find((u) => u.id === userId)!.role_id = roleId; };

beforeEach(() => {
    resetWorld();
    D.calls = [];
    D.refuse = null;
    const t = W.db.tables;
    t.hr_settings = [{ organization_id: ORG, probation_days: 30, version: 0 }];
    t.hr_onboarding_tracks = [
        { id: T.fresh, organization_id: ORG, user_id: U.other, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: null, ends_at: null, sponsor_user_id: null, extended_at: null, verdict: null },
        { id: T.started, organization_id: ORG, user_id: MEMBER, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: SPONSOR, extended_at: null, verdict: null },
        { id: T.foreign, organization_id: OTHER_ORG, user_id: U.foreign, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS, sponsor_user_id: null, extended_at: null, verdict: null },
    ];
    t.hr_onboarding_checklist_items = [
        { id: ITEM.kit, organization_id: ORG, label: 'Kit issued', position: 1, archived_at: null },
        { id: ITEM.comms, organization_id: ORG, label: 'On comms', position: 2, archived_at: null },
        { id: ITEM.gone, organization_id: ORG, label: 'Old item', position: 3, archived_at: '2026-09-01T00:00:00.000Z' },
        { id: ITEM.foreign, organization_id: OTHER_ORG, label: 'Theirs', position: 1, archived_at: null },
    ];
    t.hr_onboarding_ticks = [];
    t.permissions = [{ id: 901, name: 'request:dispatch' }, { id: 902, name: 'admin:access' }];
    t.role_permissions = [{ role_id: ROLE_OFFICER, permission_id: 901 }, { role_id: ROLE_ADMINISH, permission_id: 902 }];
    // The manager sits above a Member, as People Ops' officers do.
    setRole(U.owner, ROLE_OFFICER);
});

const sponsorNeededResolves = (trackId: string) => W.resolves.filter((r) => r.source === 'hr_sponsor_needed' && r.sourceId === trackId);

describe('the map', () => {
    it('hr:manager runs onboarding; the tick is any session, checked in the writer', () => {
        expect(fullPermissionMap['hr:start_onboarding']).toBe('hr:manager');
        expect(fullPermissionMap['hr:assign_sponsor']).toBe('hr:manager');
        expect(fullPermissionMap['hr:probation_verdict']).toBe('hr:manager');
        expect(fullPermissionMap['hr:tick_checklist']).toBe('user:manage:self');
    });
});

describe('start, the sponsor, the checklist', () => {
    it('start: the org\'s probation length from today, once; refused without the permission, on your own track, in another org', async () => {
        const done = await O.startOnboarding(ORG, manager, { trackId: T.fresh });
        const t = track(T.fresh);
        expect(t.started_by).toBe(U.owner);
        expect(Date.parse(String(t.ends_at)) - Date.parse(String(t.started_at))).toBe(30 * DAY);
        expect(done.endsAt).toBe(t.ends_at);
        const before = writesSoFar();
        expect((await refusal(O.startOnboarding(ORG, manager, { trackId: T.fresh }))).clientCode).toBe('ONBOARDING_STARTED');
        expect((await refusal(O.startOnboarding(ORG, { userId: U.owner, permissions: ['hr:recruiter'] }, { trackId: T.fresh }))).httpStatus).toBe(403);
        expect((await refusal(O.startOnboarding(ORG, { userId: U.other, permissions: ['hr:manager'] }, { trackId: T.fresh }))).clientCode).toBe('ONBOARDING_OWN');
        expect((await refusal(O.startOnboarding(ORG, manager, { trackId: T.foreign }))).httpStatus).toBe(404);
        expect(writesSoFar()).toBe(before);
    });

    // A Member-tier manager who hires a Client makes a peer and starts the probation their hire opened; nobody starts the
    // probation of someone above them.
    it('A manager below the member is refused (403 in words, nothing written); a peer manager starts it', async () => {
        const before = writesSoFar();
        setRole(U.other, ROLE_ADMINISH);
        const above = await refusal(O.startOnboarding(ORG, manager, { trackId: T.fresh }));
        expect(above).toMatchObject({ httpStatus: 403, message: O.ONBOARDING_WORDS.above, clientCode: 'ONBOARDING_TIER' });
        expect(above.raw).toMatchObject({ auditEvent: 'authz.hr_onboarding.denied', outcome: 'denied' });
        expect(writesSoFar()).toBe(before);
        expect(track(T.fresh).started_at).toBeNull();
        setRole(U.owner, 2);
        setRole(U.other, 2);
        await O.startOnboarding(ORG, manager, { trackId: T.fresh });
        expect(track(T.fresh)).toMatchObject({ started_by: U.owner, started_at: expect.any(String) });
    });

    // The opener is judged at hr:open_track, the starter at Start. An officer above a Dispatcher-tier member opens their track;
    // a Member-tier manager can then neither start it nor decide it.
    it('A track an officer above opened is still not started, extended or ended by a manager below its member', async () => {
        const officer = { userId: U.owner, permissions: ['hr:manager'] };
        setRole(U.owner, ROLE_ADMINISH);
        setRole(U.other, ROLE_OFFICER);
        setRole(U.worker, 2);
        const low = { userId: U.worker, permissions: ['hr:manager', 'personnel:record_departure'] };
        W.db.tables.hr_onboarding_tracks = W.db.tables.hr_onboarding_tracks.filter((r) => r.id !== T.fresh);
        expect((await refusal(O.openTrack(ORG, low, { memberId: U.other }))).clientCode).toBe('ONBOARDING_TIER');
        const { trackId } = await O.openTrack(ORG, officer, { memberId: U.other });
        const opened = W.db.tables.hr_onboarding_tracks.find((r) => String(r.id) === trackId)!;
        opened.id = T.fresh;
        const before = writesSoFar();
        expect(await refusal(O.startOnboarding(ORG, low, { trackId: T.fresh }))).toMatchObject({ httpStatus: 403, clientCode: 'ONBOARDING_TIER' });
        Object.assign(opened, { started_at: '2026-10-02T00:00:00.000Z', ends_at: ENDS });
        for (const verdict of ['extend', 'part_ways', 'confirm']) {
            const r = await refusal(O.probationVerdict(ORG, low, { trackId: T.fresh, verdict, reason: 'Probe' }));
            expect(r).toMatchObject({ httpStatus: 403, message: O.ONBOARDING_WORDS.above, clientCode: 'ONBOARDING_TIER' });
        }
        expect(writesSoFar()).toBe(before);
        expect([opened.started_by ?? null, opened.extended_at ?? null, opened.verdict ?? null]).toEqual([null, null, null]);
        expect(D.calls).toEqual([]);
    });

    it('assign a sponsor: a live member, never a Client or the member; resolves "Assign a sponsor"; both told, generic', async () => {
        const before = writesSoFar();
        expect((await refusal(O.assignSponsor(ORG, manager, { trackId: T.fresh, sponsorUserId: U.client }))).httpStatus).toBe(400);
        expect((await refusal(O.assignSponsor(ORG, manager, { trackId: T.fresh, sponsorUserId: U.other }))).httpStatus).toBe(400);
        expect((await refusal(O.assignSponsor(ORG, manager, { trackId: T.fresh, sponsorUserId: U.foreign }))).raw).toBeInstanceOf(Error);
        expect(writesSoFar()).toBe(before);
        await O.assignSponsor(ORG, manager, { trackId: T.fresh, sponsorUserId: SPONSOR });
        expect(track(T.fresh)).toMatchObject({ sponsor_user_id: SPONSOR, sponsor_set_by: U.owner });
        expect(sponsorNeededResolves(T.fresh)).toHaveLength(1);
        const told = W.notices.map((n) => (n.to as { users: number[] }).users[0]).sort();
        expect(told).toEqual([SPONSOR, U.other].sort());
        expect(W.notices.every((n) => n.kind === 'fyi' && n.signal === 'none' && n.push === false)).toBe(true);
    });

    it('tick: hr:manager or the track\'s sponsor; anyone else ONE 404; an archived item refused; a second tick the same answer', async () => {
        await O.tickChecklist(ORG, { userId: SPONSOR, permissions: [] }, { trackId: T.started, itemId: ITEM.kit, ticked: true });
        await O.tickChecklist(ORG, manager, { trackId: T.started, itemId: ITEM.kit, ticked: true });
        expect(W.db.tables.hr_onboarding_ticks.filter((r) => r.track_id === T.started && r.item_id === ITEM.kit).length).toBeGreaterThanOrEqual(1);
        const before = writesSoFar();
        const stranger = await refusal(O.tickChecklist(ORG, { userId: U.glass, permissions: [] }, { trackId: T.started, itemId: ITEM.comms, ticked: true }));
        expect(stranger).toMatchObject({ httpStatus: 404, message: O.ONBOARDING_WORDS.notFound });
        expect((await refusal(O.tickChecklist(ORG, manager, { trackId: T.started, itemId: ITEM.gone, ticked: true }))).httpStatus).toBe(409);
        expect((await refusal(O.tickChecklist(ORG, manager, { trackId: T.started, itemId: ITEM.foreign, ticked: true }))).raw).toBeInstanceOf(Error);
        expect((await refusal(O.tickChecklist(ORG, { userId: MEMBER, permissions: ['hr:manager'] }, { trackId: T.started, itemId: ITEM.comms, ticked: true }))).clientCode).toBe('ONBOARDING_OWN');
        expect(writesSoFar()).toBe(before);
        await O.tickChecklist(ORG, manager, { trackId: T.started, itemId: ITEM.kit, ticked: false });
        expect(W.db.tables.hr_onboarding_ticks.filter((r) => r.track_id === T.started)).toEqual([]);
    });

    it('tick: a member who left, or is a Client again, is ticked by nobody (409 in words, nothing written), as every other act refuses', async () => {
        W.db.tables.hr_onboarding_ticks = [{ id: 'tick-1', organization_id: ORG, track_id: T.started, item_id: ITEM.kit, ticked_by: U.owner, ticked_at: '2026-10-03T00:00:00.000Z' }];
        const member = W.db.tables.users.find((u) => u.id === MEMBER)!;
        member.departed_at = '2026-10-05T00:00:00.000Z';
        const before = writesSoFar();
        for (const who of [manager, { userId: SPONSOR, permissions: [] as string[] }]) {
            for (const ticked of [true, false]) {
                const r = await refusal(O.tickChecklist(ORG, who, { trackId: T.started, itemId: ITEM.comms, ticked }));
                expect(r).toMatchObject({ httpStatus: 409, message: O.ONBOARDING_WORDS.memberLeft, clientCode: 'ONBOARDING_MEMBER_LEFT' });
                expect(r.raw).toMatchObject({ auditEvent: 'hr.onboarding.refused', outcome: 'refused' });
            }
        }
        member.departed_at = null;
        member.role_id = 1;
        expect((await refusal(O.tickChecklist(ORG, manager, { trackId: T.started, itemId: ITEM.kit, ticked: false }))).clientCode).toBe('ONBOARDING_MEMBER_LEFT');
        expect(writesSoFar()).toBe(before);
        expect(W.db.tables.hr_onboarding_ticks).toHaveLength(1);
        expect(W.broadcasts).toEqual([]);
    });
});

describe('the verdicts', () => {
    it('confirm: ends the track with its reason, resolves "Assign a sponsor", tells member and sponsor; nothing after it', async () => {
        const r = await O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'confirm', reason: 'A good first month' });
        expect(r).toEqual({ trackId: T.started, verdict: 'confirm' });
        expect(track(T.started)).toMatchObject({ verdict: 'confirm', verdict_by: U.owner, verdict_reason: 'A good first month' });
        expect(sponsorNeededResolves(T.started)).toHaveLength(1);
        expect(W.notices.map((n) => (n.to as { users: number[] }).users[0]).sort()).toEqual([MEMBER, SPONSOR].sort());
        expect((await refusal(O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'extend', reason: 'x' }))).clientCode).toBe('ONBOARDING_ENDED');
        expect(D.calls).toEqual([]);
    });

    it('extend ONCE: the end moves the org\'s length on, with its reason; a second extension is refused', async () => {
        const r = await O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'extend', reason: 'Missed two ops' });
        expect(Date.parse(String(r.endsAt)) - Date.parse(ENDS)).toBe(30 * DAY);
        expect(track(T.started)).toMatchObject({ verdict: null, extended_by: U.owner, extension_reason: 'Missed two ops', ends_at: r.endsAt });
        const before = writesSoFar();
        const again = await refusal(O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'extend', reason: 'Again' }));
        expect(again).toMatchObject({ httpStatus: 409, message: O.ONBOARDING_WORDS.extendedOnce });
        expect(writesSoFar()).toBe(before);
        await O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'confirm', reason: 'Came good' });
        expect(track(T.started).verdict).toBe('confirm');
    });

    it('A manager below the member is refused (nothing written, no departure)', async () => {
        setRole(MEMBER, ROLE_ADMINISH);
        const before = writesSoFar();
        for (const verdict of ['extend', 'confirm', 'part_ways']) {
            const r = await refusal(O.probationVerdict(ORG, manager, { trackId: T.started, verdict, reason: 'Missed two ops' }));
            expect(r).toMatchObject({ httpStatus: 403, message: O.ONBOARDING_WORDS.above, clientCode: 'ONBOARDING_TIER' });
        }
        expect(writesSoFar()).toBe(before);
        expect(track(T.started)).toMatchObject({ ends_at: ENDS, extended_at: null, verdict: null });
        expect(D.calls).toEqual([]);
        setRole(U.owner, 2);
        setRole(MEMBER, 2);
        await O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'extend', reason: 'Missed two ops' });
        expect(track(T.started)).toMatchObject({ extended_by: U.owner, verdict: null });
    });

    it('part ways WITH personnel:record_departure departs the member in the same act', async () => {
        const actor = { userId: U.owner, permissions: ['hr:manager', 'personnel:record_departure'] };
        const r = await O.probationVerdict(ORG, actor, { trackId: T.started, verdict: 'part_ways', reason: 'Not a fit' });
        expect(r).toEqual({ trackId: T.started, verdict: 'part_ways', departure: 'recorded' });
        expect(D.calls).toEqual([{ org: ORG, memberId: MEMBER, actor: { id: U.owner, permissions: actor.permissions }, reason: 'Not a fit' }]);
        expect(W.db.tables.users.find((u) => u.id === MEMBER)?.departed_at).toEqual(expect.any(String));
        expect(track(T.started).verdict).toBe('part_ways');
        expect(sponsorNeededResolves(T.started)).toHaveLength(1);
    });

    it('part ways WITHOUT it records the verdict and owes the departure', async () => {
        const r = await O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'part_ways', reason: 'Not a fit' });
        expect(r.departure).toBe('owed');
        expect(track(T.started).verdict).toBe('part_ways');
        expect(W.db.tables.users.find((u) => u.id === MEMBER)?.departed_at).toBeNull();
    });

    it('a departure act that refuses puts the verdict back: nothing is left half-decided', async () => {
        D.refuse = new RenderableDenial("You can't change the role of someone at or above your own tier.", { auditEvent: 't', clientCode: 'TIER', httpStatus: 403 });
        const r = await refusal(O.probationVerdict(ORG, { userId: U.owner, permissions: ['hr:manager', 'personnel:record_departure'] }, { trackId: T.started, verdict: 'part_ways', reason: 'Not a fit' }));
        expect(r.clientCode).toBe('TIER');
        expect(track(T.started)).toMatchObject({ verdict: null, verdict_at: null, verdict_by: null, verdict_reason: null });
        expect(sponsorNeededResolves(T.started)).toEqual([]);
    });

    it('a reason is required, a verdict is one of three, and an unstarted track takes none', async () => {
        const before = writesSoFar();
        expect((await refusal(O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'confirm', reason: ' ' }))).httpStatus).toBe(400);
        expect((await refusal(O.probationVerdict(ORG, manager, { trackId: T.started, verdict: 'demote', reason: 'x' }))).httpStatus).toBe(400);
        expect((await refusal(O.probationVerdict(ORG, manager, { trackId: T.fresh, verdict: 'confirm', reason: 'x' }))).clientCode).toBe('ONBOARDING_NOT_STARTED');
        expect(writesSoFar()).toBe(before);
    });
});
