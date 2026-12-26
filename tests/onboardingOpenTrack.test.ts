// @vitest-environment node
// Onboarding opened by hand (hr:open_track, lib/db/hrOnboarding.ts openTrack) for a member already here (promoted from Client,
// raised by Discord sync); the member in the org (else the ONE 404); never yourself, a Client by the system Client ROLE ID, a
// member who left or a deleted account; one open track a member (028's partial index; 409 in words, read first and held by the
// index on a race); accepted now, no case, not started; the id-less hr_update { kind.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, OTHER_ORG, U, resetWorld, refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const O = await import('../lib/db/hrOnboarding');
const { hrActions } = await import('../api/actions/hr');
const { fullPermissionMap } = await import('../api/services');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

const manager = { userId: U.owner, permissions: ['hr:manager'] };
const tracks = () => W.db.tables.hr_onboarding_tracks;
const open = (memberId: unknown, actor: { userId: number; permissions: string[] } = manager) => O.openTrack(ORG, actor, { memberId });

/** A custom role's tier is its grants' (request:dispatch reads tier 3, admin:access tier 4; Member is tier 2). */
const ROLE_OFFICER = 70;
const ROLE_ADMINISH = 71;
const setRole = (userId: number, roleId: number) => { W.db.tables.users.find((u) => u.id === userId)!.role_id = roleId; };

beforeEach(() => {
    resetWorld();
    W.db.tables.hr_onboarding_tracks = [];
    W.db.tables.permissions = [{ id: 901, name: 'request:dispatch' }, { id: 902, name: 'admin:access' }];
    W.db.tables.role_permissions = [{ role_id: ROLE_OFFICER, permission_id: 901 }, { role_id: ROLE_ADMINISH, permission_id: 902 }];
    // The manager sits above a Member, as People Ops' officers do.
    setRole(U.owner, ROLE_OFFICER);
});

describe('the map', () => {
    it('hr:open_track is hr:manager, as the start is', () => {
        expect(fullPermissionMap['hr:open_track']).toBe('hr:manager');
    });
});

describe('opening a track by hand', () => {
    it('a member gets an accepted, not started track with no case, and People Ops is signalled', async () => {
        const before = Date.now();
        const { trackId } = await (hrActions['hr:open_track'] as (p: unknown) => Promise<{ trackId: string }>)({
            organizationId: ORG, user: { id: U.owner, permissions: ['hr:manager'] }, memberId: U.other,
        });
        expect(tracks()).toHaveLength(1);
        const t = tracks()[0];
        expect(String(t.id)).toBe(trackId);
        expect(t).toMatchObject({ organization_id: ORG, user_id: U.other, case_id: null });
        expect(t.started_at ?? null).toBeNull();
        expect(Date.parse(String(t.accepted_at))).toBeGreaterThanOrEqual(before - 1000);
        expect(W.broadcasts).toEqual([{ org: ORG, event: 'hr_update', payload: { kind: 'onboarding' } }]);
    });

    it('hr:admin satisfies it through the ladder', async () => {
        await open(U.other, { userId: U.owner, permissions: ['hr:admin'] });
        expect(tracks()).toHaveLength(1);
    });
});

describe('refused in words, nothing written', () => {
    const refusedWith = async (p: Promise<unknown>, message: string, httpStatus: number) => {
        const before = writesSoFar();
        expect(await refusal(p)).toMatchObject({ message, httpStatus });
        expect(writesSoFar()).toBe(before);
        expect(tracks()).toHaveLength(0);
        expect(W.broadcasts).toEqual([]);
    };

    it('without hr:manager (hr:recruiter is not enough)', async () => {
        await refusedWith(open(U.other, { userId: U.owner, permissions: ['hr:recruiter'] }), O.ONBOARDING_WORDS.noPermission, 403);
    });
    it('yourself', async () => {
        await refusedWith(open(U.owner), O.ONBOARDING_WORDS.ownTrack, 403);
    });
    it('a Client, by the Client role id', async () => {
        await refusedWith(open(U.client), O.ONBOARDING_WORDS.clientNotOnboarded, 409);
    });
    it('a member on no set at all', async () => {
        W.db.tables.users.find((u) => u.id === U.other)!.role_id = null;
        await refusedWith(open(U.other), O.ONBOARDING_WORDS.clientNotOnboarded, 409);
    });
    it('a member who left', async () => {
        await refusedWith(open(U.departed), O.ONBOARDING_WORDS.memberLeft, 409);
    });
    it('a deleted account', async () => {
        W.db.tables.users.find((u) => u.id === U.other)!.deleted_at = '2026-10-10T00:00:00.000Z';
        await refusedWith(open(U.other), O.ONBOARDING_WORDS.memberLeft, 409);
    });
    it("another org's member and a member who is not there are the ONE 404, alike", async () => {
        await refusedWith(open(U.foreign), RECORD_GONE_WORDS, 404);
        await refusedWith(open(98765), RECORD_GONE_WORDS, 404);
        await refusedWith(open('20'), RECORD_GONE_WORDS, 404);
    });
    it('A peer is not put on probation (403 in words, its own code and audit event)', async () => {
        setRole(U.owner, 2);
        const before = writesSoFar();
        const r = await refusal(open(U.other));
        expect(r).toMatchObject({ message: O.ONBOARDING_WORDS.atOrAbove, httpStatus: 403, clientCode: 'ONBOARDING_TIER' });
        expect(r.raw).toMatchObject({ auditEvent: 'authz.hr_onboarding.denied', outcome: 'denied' });
        expect(writesSoFar()).toBe(before);
        expect(tracks()).toHaveLength(0);
        expect(W.broadcasts).toEqual([]);
    });
    it('Nor a member above the actor (an admin-tier role), through the dispatcher\'s handler too', async () => {
        setRole(U.other, ROLE_ADMINISH);
        await refusedWith(open(U.other), O.ONBOARDING_WORDS.atOrAbove, 403);
        const viaAction = (hrActions['hr:open_track'] as (p: unknown) => Promise<unknown>)({
            organizationId: ORG, user: { id: U.owner, permissions: ['hr:manager'] }, memberId: U.other,
        });
        await refusedWith(viaAction, O.ONBOARDING_WORDS.atOrAbove, 403);
    });
    it('A member below the actor still opens (the rule takes nothing else away)', async () => {
        setRole(U.owner, ROLE_ADMINISH);
        setRole(U.other, ROLE_OFFICER);
        await open(U.other);
        expect(tracks()).toHaveLength(1);
    });
    it('a member with an open track: one open track a member', async () => {
        W.db.tables.hr_onboarding_tracks = [{ id: 'open-1', organization_id: ORG, user_id: U.other, case_id: null, accepted_at: '2026-10-01T00:00:00.000Z', started_at: null, verdict: null }];
        const before = writesSoFar();
        expect(await refusal(open(U.other))).toMatchObject({ message: O.ONBOARDING_WORDS.alreadyOpen, httpStatus: 409 });
        expect(writesSoFar()).toBe(before);
        expect(tracks()).toHaveLength(1);
    });
    it('a decided track does not stop a new one', async () => {
        W.db.tables.hr_onboarding_tracks = [{ id: 'done-1', organization_id: ORG, user_id: U.other, case_id: null, accepted_at: '2026-01-01T00:00:00.000Z', started_at: '2026-01-02T00:00:00.000Z', verdict: 'confirm' }];
        await open(U.other);
        expect(tracks()).toHaveLength(2);
    });
    it("a track another org's member holds does not count", async () => {
        W.db.tables.hr_onboarding_tracks = [{ id: 'theirs', organization_id: OTHER_ORG, user_id: U.other, case_id: null, accepted_at: '2026-01-01T00:00:00.000Z', started_at: null, verdict: null }];
        await open(U.other);
        expect(tracks().filter((t) => t.organization_id === ORG)).toHaveLength(1);
    });
    it('a track opened between the read and the write: the index refuses it, 409 in words', async () => {
        W.db.fail = (c) => (c.table === 'hr_onboarding_tracks' && c.verb === 'insert' ? { code: '23505', message: 'duplicate key value violates unique constraint "hr_onboarding_tracks_one_open"' } : null);
        expect(await refusal(open(U.other))).toMatchObject({ message: O.ONBOARDING_WORDS.alreadyOpen, httpStatus: 409 });
        expect(W.broadcasts).toEqual([]);
    });
});
