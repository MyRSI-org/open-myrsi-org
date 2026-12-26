// The member cap under concurrency. An org one seat under its limit, two recruiters accepting two Clients' applications at
// the same moment: both accepts read the cached count (canAddMember, limit-1) and both pass it, so the cap has to hold at
// the promote. promoteUserToMember goes through org_promote_client_capped, which counts live and writes the role under the
// org's member-cap lock (the fake below serializes per org as the lock does): exactly one promotes; the other is
// MEMBER_CAP_EXCEEDED, so its decision is put back and the recruiter hears the cap with its numbers. A failed rpc never
// promotes. Behavioural: the real accept and the real promote over the recruitment world, only the rpc faked
// (tests/fixtures/cappedPromoteRpc.ts, 032's semantics).
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/recruitmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/recruitmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/organizations', async (o) => ({
    ...(await import('./fixtures/recruitmentWorld')).mockOrganizations(await o()),
    // The tier and the over-cap grace after a promote: not this test's (the rpc refreshes member_count itself).
    updateOrgMemberCount: async () => undefined,
}));
vi.mock('../lib/db/vacancies', async (o) => (await import('./fixtures/recruitmentWorld')).mockVacancies(await o()));
vi.mock('../lib/discord', async (o) => ({ ...(await o<typeof import('../lib/discord')>()), pushDiscordRolesForUser: () => Promise.resolve() }));

const { W, ORG, U, ROLE, A, R, resetRecruitment, application, theCase } = await import('./fixtures/recruitmentWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { cappedPromoteRpc } = await import('./fixtures/cappedPromoteRpc');
const { acceptApplication, RECRUITMENT_WORDS } = await import('../lib/db/hrRecruitment');
const { promoteUserToMember } = await import('../lib/db/users');
const { PROMOTE_UNSAVED_WORDS } = await import('../lib/db/organizations');

const CASE1 = '00000000-0000-4000-8000-000000000611';
const CASE2 = '00000000-0000-4000-8000-000000000612';
const recruiter = { userId: U.owner, permissions: ['hr:recruiter'] };
const TIER = 'mc-cap-test';

let calls: Record<string, unknown>[] = [];
let failRpc: { code: string; message: string } | null = null;
let LIMIT = 0;
const counted = () => W.db.tables.users.filter((u) => u.organization_id === ORG && !u.deleted_at && u.role_id !== ROLE.client).length;
const roleOf = (id: number) => W.db.tables.users.find((u) => u.id === id)?.role_id;

beforeEach(() => {
    resetRecruitment();
    calls = [];
    failRpc = null;
    const t = W.db.tables;
    t.roles.push({ id: ROLE.client, organization_id: ORG, name: 'Client', is_system: true }, { id: ROLE.member, organization_id: ORG, name: 'Member', is_system: true });
    LIMIT = counted() + 1; // one seat left
    t.organizations = [{ id: ORG, pricing_tier: TIER, subscription_status: 'active', tier_override: null, member_count: LIMIT - 1 }];
    t.pricing_tiers = [{ tier_name: TIER, is_active: true, min_members: 0, max_members: LIMIT }];
    // The read-side check (the cached count) says one seat is left, to both accepts.
    R.cap = { allowed: true, currentCount: LIMIT - 1, limit: LIMIT, tier: TIER };
    W.db.rpc = cappedPromoteRpc(() => W.db.tables, { calls, fail: () => failRpc });
});

const settle = (p: Promise<unknown>) => p.then((value) => ({ value, error: null as unknown }), (error: unknown) => ({ value: null, error }));

describe('two hires at limit-1, at the same moment (032)', () => {
    it('exactly one promotes; the other is refused at the cap and its decision is put back', async () => {
        application(CASE1, A.client);
        application(CASE2, A.client2);
        const [one, two] = await Promise.all([
            settle(acceptApplication(ORG, recruiter, { caseId: CASE1 })),
            settle(acceptApplication(ORG, { userId: U.worker, permissions: ['hr:recruiter'] }, { caseId: CASE2 })),
        ]);
        const results = [one, two];
        const won = results.filter((r) => r.error === null);
        const lost = results.filter((r) => r.error !== null);
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect((won[0].value as { promoted: boolean }).promoted).toBe(true);

        const r = await refusal(Promise.reject(lost[0].error));
        expect(r).toMatchObject({ httpStatus: 409, clientCode: 'HIRE_AT_CAP', message: RECRUITMENT_WORDS.atCap(LIMIT, LIMIT) });
        expect((r.raw as { clientData?: unknown }).clientData).toMatchObject({ currentCount: LIMIT, limit: LIMIT });

        // One Client is a member, one is still a Client; the org is AT its limit, never over it.
        const roles = [roleOf(A.client), roleOf(A.client2)].sort();
        expect(roles).toEqual([ROLE.client, ROLE.member].sort());
        expect(counted()).toBe(LIMIT);
        expect(W.db.tables.organizations[0].member_count).toBe(LIMIT);
        // The loser's decision is put back; the winner's stands.
        const loserCase = roleOf(A.client) === ROLE.client ? CASE1 : CASE2;
        const winnerCase = loserCase === CASE1 ? CASE2 : CASE1;
        expect(theCase(loserCase)).toMatchObject({ outcome: null, decided_by: null, decided_at: null });
        expect(theCase(winnerCase).outcome).toBe('accepted');
        // Both promotes asked the rpc with the tier's limit.
        expect(calls.map((c) => c.p_limit)).toEqual([LIMIT, LIMIT]);
        expect(calls.every((c) => c.p_org === ORG && c.p_client_role === ROLE.client && c.p_member_role === ROLE.member)).toBe(true);
    });

    it('with a seat for each, both promote', async () => {
        W.db.tables.pricing_tiers[0].tier_name = `${TIER}-roomy`;
        W.db.tables.organizations[0].pricing_tier = `${TIER}-roomy`;
        W.db.tables.pricing_tiers[0].max_members = LIMIT + 1;
        application(CASE1, A.client);
        application(CASE2, A.client2);
        const [one, two] = await Promise.all([
            acceptApplication(ORG, recruiter, { caseId: CASE1 }),
            acceptApplication(ORG, { userId: U.worker, permissions: ['hr:recruiter'] }, { caseId: CASE2 }),
        ]);
        expect([one.promoted, two.promoted]).toEqual([true, true]);
        expect(counted()).toBe(LIMIT + 1);
    });
});

describe('the promote refuses rather than guess', () => {
    it('a failed rpc promotes nobody: the decision is put back and the failure is said', async () => {
        application(CASE1, A.client);
        failRpc = { code: '42883', message: 'function public.org_promote_client_capped does not exist' };
        const r = await refusal(acceptApplication(ORG, recruiter, { caseId: CASE1 }));
        expect(r.message).toBe(PROMOTE_UNSAVED_WORDS);
        expect(roleOf(A.client)).toBe(ROLE.client);
        expect(theCase(CASE1)).toMatchObject({ outcome: null, decided_by: null });
    });

    it('a refused promote leaves the cached count at the live count, not behind it (054)', async () => {
        W.db.tables.users.find((u) => u.id === A.client2)!.role_id = ROLE.member; // the last seat taken by a path that did not recount
        expect(W.db.tables.organizations[0].member_count).toBe(LIMIT - 1);
        await promoteUserToMember(A.client, ORG).catch((e: Error) => e);
        expect(roleOf(A.client)).toBe(ROLE.client);
        expect(W.db.tables.organizations[0].member_count).toBe(counted());
        expect(counted()).toBe(LIMIT);
    });

    it('at the cap the refusal keeps canAddMember\'s shape (the console and the case file read it)', async () => {
        W.db.tables.users.find((u) => u.id === A.client2)!.role_id = ROLE.member; // the last seat taken meanwhile
        const err = await promoteUserToMember(A.client, ORG).catch((e: Error) => e);
        expect(err).toBeInstanceOf(Error);
        const message = (err as Error).message;
        expect(message.startsWith('MEMBER_CAP_EXCEEDED:')).toBe(true);
        expect(JSON.parse(message.slice(message.indexOf('{')))).toMatchObject({
            allowed: false, reason: 'tier_limit_reached', currentCount: LIMIT, limit: LIMIT, tier: TIER, subscriptionStatus: 'active',
        });
        expect(roleOf(A.client)).toBe(ROLE.client);
    });

    it('a paid tier whose subscription is not usable refuses before the rpc, unless tier_override is set', async () => {
        const org = W.db.tables.organizations[0];
        org.subscription_status = 'canceled';
        const err = await promoteUserToMember(A.client, ORG).catch((e: Error) => e);
        expect((err as Error).message).toMatch(/^MEMBER_CAP_EXCEEDED:.*"reason":"subscription_inactive"/);
        expect(calls).toEqual([]);
        expect(roleOf(A.client)).toBe(ROLE.client);

        org.tier_override = true;
        await promoteUserToMember(A.client, ORG);
        expect(roleOf(A.client)).toBe(ROLE.member);
        expect(calls).toHaveLength(1);
    });
});
