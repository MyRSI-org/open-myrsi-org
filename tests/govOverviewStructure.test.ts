import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovReadsDb, type GovReadsDb } from './fixtures/govReadsDb';
import { govWorld, ORG, OTHER, VIEWER, AUTHOR, SENATOR, SENATOR_2, ago, ahead } from './fixtures/govReadsWorld';

// =============================================================================
// The reads the Overview, the office record and the member record's Posts held draw, over the row-store fake.
//   - gov_overview's `structure` block: the government (or a confident none, only from a read that succeeded), its live
//     branches and offices, each office's live seats and whether it is a seat with power; a read that fails is
//     `unavailable`, never "no government".
//   - each election waiting on an officer says whether THIS viewer stands in it (never another's candidacy, never a ballot).
//   - gov_office: the empty chairs dated, the apex flag and which named grants are in force, decided here.
//   - gov_member_seats: a member's live seats in live offices only; ONE null for an id that is not a member here.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govReadsDb').GovReadsDb,
    // The delegation rule's two reads (lib/db/officeDelegation.ts), by role id: what each role holds, what is released.
    roleHolds: {} as Record<number, string[]>,
    released: [] as string[],
    delegationFail: false,
    delegationAsked: 0,
}));

vi.mock('../lib/db/officeDelegation', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        namesActorRoleLacks: async (_org: string, actor: { roleId?: number | null } | undefined, names: readonly string[]) => {
            h.delegationAsked += 1;
            if (h.delegationFail) throw new Error('could not check your role');
            const held = h.roleHolds[actor?.roleId ?? 0] ?? [];
            return names.filter((n) => !held.includes(n));
        },
        readReleasedNamesStrict: async () => h.released,
    };
});

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' } }),
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/permissionHolders', () => ({ usersHoldingPermission: async () => ({ count: 4, saturated: false }) }));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(), resolveNotifications: vi.fn(async () => 0) }));

const { readGovOverview, readStructure } = await import('../lib/db/government/reads/overview');
const { readOfficeRecord } = await import('../lib/db/government/reads/office');
const { readMemberSeats } = await import('../lib/db/government/reads/seats');

const viewer = (id: number) => ({ id, permissions: ['gov:view', 'gov:participate', 'gov:electoral_officer'] });
const failOn = (db: GovReadsDb, table: string) => { db.fail = (c) => (c.table === table ? { code: '57014', message: 'canceling statement' } : null); };

function world() {
    const w = govWorld();
    w.government_configs = [
        { id: 'g1', organization_id: ORG, name: 'The Republic', description: 'Of the stars', government_type: 'democratic_republic', created_at: ago(300) },
        { id: 'g9', organization_id: OTHER, name: 'Theirs', description: null, government_type: 'custom', created_at: ago(10) },
    ];
    // A branch abolished with an office still in it: neither is structure.
    w.government_branches.push({ id: 3, organization_id: ORG, name: 'Old Court', branch_type: 'Judicial', archived_at: ago(20) });
    w.government_positions.push({ id: 40, organization_id: ORG, branch_id: 3, name: 'Judge', description: null, fill_method: 'Appointed', term_length_days: null, max_holders: 1, created_at: ago(100), archived_at: null, sort_order: 0, can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [] });
    // A title with no power and no branch (a Dispatcher may seat into it), held by the second senator.
    w.government_positions.push({ id: 50, organization_id: ORG, branch_id: null, name: 'Herald', description: null, fill_method: 'Appointed', term_length_days: null, max_holders: 2, created_at: ago(100), archived_at: null, sort_order: 0, can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [], icon: 'fa-solid fa-bullhorn' });
    w.government_position_holders.push(
        { id: 110, organization_id: ORG, position_id: 50, user_id: SENATOR_2, appointed_by_id: AUTHOR, election_id: null, started_at: ago(5), term_ends_at: null, ended_at: null, end_reason: null },
        // A seat in the abolished office (30) and one in the abolished branch's office (40): neither is a post held.
        { id: 111, organization_id: ORG, position_id: 30, user_id: SENATOR, appointed_by_id: AUTHOR, election_id: null, started_at: ago(60), term_ends_at: null, ended_at: null, end_reason: null },
        { id: 112, organization_id: ORG, position_id: 40, user_id: SENATOR, appointed_by_id: AUTHOR, election_id: null, started_at: ago(60), term_ends_at: null, ended_at: null, end_reason: null },
    );
    // The senator stands in the count waiting on an officer.
    w.government_election_candidates.push({ id: 31, organization_id: ORG, election_id: 3, user_id: SENATOR, platform_statement: null, declared_at: ago(6), withdrawn_at: null, is_winner: true, vote_count: 2, vote_percentage: '100' });
    return w;
}

beforeEach(() => {
    h.db = makeGovReadsDb(world());
    h.roleHolds = {};
    h.released = [];
    h.delegationFail = false;
    h.delegationAsked = 0;
});

describe('gov_overview: the structure', () => {
    it('the government, its live branches and offices, each office\'s live seats and whether it carries power', async () => {
        const o = await readGovOverview(ORG, viewer(VIEWER));
        expect(o.structure.state).toBe('ok');
        if (o.structure.state !== 'ok') throw new Error('unreachable');
        const s = o.structure.data;
        expect(s.government).toEqual({ name: 'The Republic', description: 'Of the stars', type: 'democratic_republic', foundedAt: ago(300) });
        expect(s.branches.map((b) => [b.id, b.name, b.branchType])).toEqual([[1, 'Senate', 'Legislative'], [2, 'Executive', 'Executive']]);
        const senate = s.branches[0].offices;
        expect(senate.map((x) => [x.id, x.name, x.fillMethod, x.maxHolders, x.apex])).toEqual([[10, 'Senator', 'Elected', 3, true]]);
        // Each office's seat powers, as the seat checks read them (the console's offices say them in words).
        expect(senate[0].powers).toEqual({ propose: true, vote: true, veto: false, call: false, issue: false, judge: false });
        expect(s.unbranched[0].powers).toEqual({ propose: false, vote: false, veto: false, call: false, issue: false, judge: false });
        // Live seats only: the lapsed seat (105) and the ended ones are not in the chair.
        expect(senate[0].holders.map((x) => [x.holderId, x.person?.id, x.termEndsAt])).toEqual([[100, SENATOR, ahead(10)], [101, SENATOR_2, null]]);
        // The abolished office (30) and the office in the abolished branch (40) are history, not structure.
        expect(s.branches[1].offices.map((x) => x.id)).toEqual([20]);
        expect(s.branches[1].offices[0].holders).toEqual([]);
        expect(s.unbranched.map((x) => [x.id, x.apex, x.icon, x.holders.map((y) => y.holderId)])).toEqual([[50, false, 'fa-solid fa-bullhorn', [110]]]);
        // A person is the allowlisted shape, never a user row.
        expect(Object.keys(senate[0].holders[0].person ?? {}).sort()).toEqual(['avatarUrl', 'id', 'name']);
    });

    it('no government: a confident none only from a read that succeeded', async () => {
        h.db.tables.government_configs = [];
        const none = await readStructure(ORG, new Date().toISOString());
        expect(none.government).toBeNull();
        // A failed read is unavailable, never "no government" (the founding wizard must not open over a live one).
        failOn(h.db, 'government_configs');
        const o = await readGovOverview(ORG, viewer(VIEWER));
        expect(o.structure).toEqual({ state: 'unavailable' });
        expect(o.vacancies.state).toBe('ok');
        failOn(h.db, 'government_branches');
        expect((await readGovOverview(ORG)).structure).toEqual({ state: 'unavailable' });
    });

    it('every structure query is scoped to the org and lists explicit columns', async () => {
        await readStructure(ORG, new Date().toISOString());
        const calls = h.db.calls.filter((c) => ['government_configs', 'government_branches', 'government_positions', 'government_position_holders', 'users'].includes(c.table));
        expect(calls.length).toBeGreaterThan(0);
        for (const c of calls) {
            expect(c.filters, c.table).toContain(`eq:organization_id=${ORG}`);
            expect(c.columns ?? '', c.table).not.toMatch(/\*/);
        }
        await expect(readStructure('', new Date().toISOString())).rejects.toThrow(/organizationId is required/);
    });

    it('each count waiting on an officer says whether THIS viewer stands in it; without a viewer it says nothing', async () => {
        const standing = await readGovOverview(ORG, viewer(SENATOR));
        expect(standing.elections.state === 'ok' && standing.elections.data.awaitingCertification.rows.map((r) => [r.id, r.viewerStands])).toEqual([[3, true]]);
        const other = await readGovOverview(ORG, viewer(VIEWER));
        expect(other.elections.state === 'ok' && other.elections.data.awaitingCertification.rows.map((r) => [r.id, r.viewerStands])).toEqual([[3, false]]);
        const bare = await readGovOverview(ORG);
        expect(bare.elections.state === 'ok' && bare.elections.data.awaitingCertification.rows[0]).not.toHaveProperty('viewerStands');
        // Only the viewer's own candidate rows are asked for.
        const asked = h.db.calls.filter((c) => c.table === 'government_election_candidates');
        expect(asked.every((c) => c.filters.some((f) => f.startsWith('eq:user_id=')))).toBe(true);
    });

    it('standing is the certify gate\'s rule: withdrawn before the polls closed stands no more; withdrawn at or after still stands', async () => {
        const senate2 = h.db.tables.government_elections.find((e) => e.id === 3) as Record<string, unknown>;
        const cand = h.db.tables.government_election_candidates.find((c) => c.id === 31) as Record<string, unknown>;
        // Withdrew two days before the polls closed (ago(1)): the gate lets them certify, so the verb is theirs.
        cand.withdrawn_at = ago(3);
        const before = await readGovOverview(ORG, viewer(SENATOR));
        expect(before.elections.state === 'ok' && before.elections.data.awaitingCertification.rows.map((r) => [r.id, r.viewerStands])).toEqual([[3, false]]);
        // Withdrew after the polls closed: that raced the close, the count saw them standing.
        cand.withdrawn_at = ago(0.5);
        const after = await readGovOverview(ORG, viewer(SENATOR));
        expect(after.elections.state === 'ok' && after.elections.data.awaitingCertification.rows.map((r) => [r.id, r.viewerStands])).toEqual([[3, true]]);
        // No close on record: only the standing count.
        senate2.polls_closed_at = null;
        cand.withdrawn_at = ago(0.5);
        const unclosed = await readGovOverview(ORG, viewer(SENATOR));
        expect(unclosed.elections.state === 'ok' && unclosed.elections.data.awaitingCertification.rows[0].viewerStands).toBe(false);
    });
});

describe('hand seating: the delegation rule, per viewer', () => {
    const manager = (roleId: number) => ({ id: VIEWER, roleId, permissions: ['gov:view', 'gov:manage'] });
    const offices = (s: Awaited<ReturnType<typeof readStructure>>) => new Map([...s.branches.flatMap((b) => b.offices), ...s.unbranched].map((o) => [o.id, o.mayHandSeat]));

    it('an office that gives a released permission the viewer\'s ROLE lacks refuses them; one that names nothing asks nothing', async () => {
        h.released = ['wiki:edit'];
        const lacks = offices(await readStructure(ORG, new Date().toISOString(), manager(2)));
        // The Senator names wiki:edit (released, the role lacks it); the President and the Herald name nothing grantable.
        expect([lacks.get(10), lacks.get(20), lacks.get(50)]).toEqual([false, true, true]);
        h.roleHolds = { 2: ['wiki:edit'] };
        expect(offices(await readStructure(ORG, new Date().toISOString(), manager(2))).get(10)).toBe(true);
        // A name the org has not released gives nothing, so it refuses nobody.
        h.roleHolds = {};
        h.released = [];
        expect(offices(await readStructure(ORG, new Date().toISOString(), manager(2))).get(10)).toBe(true);
    });

    it('the office record says the same, and an abolished office seats nobody', async () => {
        h.released = ['wiki:edit'];
        expect((await readOfficeRecord(ORG, manager(2), 10))?.mayHandSeat).toBe(false);
        h.roleHolds = { 2: ['wiki:edit'] };
        expect((await readOfficeRecord(ORG, manager(2), 10))?.mayHandSeat).toBe(true);
        expect((await readOfficeRecord(ORG, manager(2), 30))?.mayHandSeat).toBe(false);
    });

    it('a viewer without gov:manage is not asked about (no read); a failed read is not known (null), never a guessed no', async () => {
        h.released = ['wiki:edit'];
        const citizen = offices(await readStructure(ORG, new Date().toISOString(), viewer(VIEWER)));
        expect(citizen.get(10)).toBeNull();
        expect(h.delegationAsked).toBe(0);
        h.delegationFail = true;
        const s = await readGovOverview(ORG, manager(2));
        expect(s.structure.state).toBe('ok');
        if (s.structure.state !== 'ok') throw new Error('unreachable');
        expect(offices(s.structure.data).get(10)).toBeNull();
        expect((await readOfficeRecord(ORG, manager(2), 10))?.mayHandSeat).toBeNull();
    });
});

describe('gov_office: what draws', () => {
    it('grants in force are decided on the server: off without a policy, the released names with one, unavailable on a failed read', async () => {
        const off = await readOfficeRecord(ORG, viewer(VIEWER), 10);
        expect(off?.carries.grants).toEqual({ state: 'ok', data: { on: false, inForce: [] } });
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['wiki:edit', 'fleet:view'], updated_at: ago(1) }];
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
        const on = await readOfficeRecord(ORG, viewer(VIEWER), 10);
        expect(on?.carries.grants).toEqual({ state: 'ok', data: { on: true, inForce: ['wiki:edit'] } });
        // Government off: nothing is in force, whatever the policy says.
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: false } }];
        expect((await readOfficeRecord(ORG, viewer(VIEWER), 10))?.carries.grants).toEqual({ state: 'ok', data: { on: false, inForce: [] } });
        failOn(h.db, 'office_grant_policy');
        const failed = await readOfficeRecord(ORG, viewer(VIEWER), 10);
        expect(failed?.carries.grants).toEqual({ state: 'unavailable' });
        expect(failed?.holders.state).toBe('ok');
    });

    it('an ABOLISHED office confers nothing, whatever it names and whatever is released (the resolver skips it)', async () => {
        const chancellor = h.db.tables.government_positions.find((o) => o.id === 30) as Record<string, unknown>;
        chancellor.permissions_granted = ['wiki:edit'];
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['wiki:edit'], updated_at: ago(1) }];
        h.db.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
        const abolished = await readOfficeRecord(ORG, viewer(VIEWER), 30);
        expect(abolished?.office.state).toBe('abolished');
        expect(abolished?.carries.namedGrants).toEqual(['wiki:edit']);
        expect(abolished?.carries.grants).toEqual({ state: 'ok', data: { on: true, inForce: [] } });
        // The same name on a live office is in force.
        expect((await readOfficeRecord(ORG, viewer(VIEWER), 10))?.carries.grants).toEqual({ state: 'ok', data: { on: true, inForce: ['wiki:edit'] } });
    });

    it('each named permission carries its catalogue words (the platform list, by name); a failed read is unavailable', async () => {
        h.db.tables.permissions = [{ id: 1, name: 'wiki:edit', description: 'Edits the wiki', category: 'wiki' }, { id: 2, name: 'fleet:view', description: 'Sees the fleet', category: 'fleet' }];
        const senator = await readOfficeRecord(ORG, viewer(VIEWER), 10);
        expect(senator?.carries.grantLabels).toEqual({ state: 'ok', data: { 'wiki:edit': 'Edits the wiki' } });
        failOn(h.db, 'permissions');
        expect((await readOfficeRecord(ORG, viewer(VIEWER), 10))?.carries.grantLabels).toEqual({ state: 'unavailable' });
    });

    it('a title with no power is not a seat with power; the empty chairs are dated, or unavailable when the history cannot be read', async () => {
        const herald = await readOfficeRecord(ORG, viewer(VIEWER), 50);
        expect(herald?.carries.apex).toBe(false);
        expect(herald?.office.icon).toBe('fa-solid fa-bullhorn');
        expect(herald?.emptySince).toEqual({ state: 'ok', data: [ago(100)] });
        h.db.fail = (c) => (c.table === 'government_position_holders' && !c.filters.some((f) => f.startsWith('is:ended_at')) && !c.filters.some((f) => f.startsWith('notnull:ended_at')) ? { code: '57014', message: 'x' } : null);
        const president = await readOfficeRecord(ORG, viewer(VIEWER), 20);
        expect(president?.emptySince).toEqual({ state: 'unavailable' });
    });
});

describe('gov_member_seats: Posts held', () => {
    it('a member\'s live seats in live offices only (not past its term, not in an abolished office or branch)', async () => {
        const senator = await readMemberSeats(ORG, SENATOR);
        expect(senator?.seats.map((s) => [s.holderId, s.office, s.branchName, s.termEndsAt])).toEqual([
            [100, { id: 10, name: 'Senator', abolished: false }, 'Senate', ahead(10)],
        ]);
        const second = await readMemberSeats(ORG, SENATOR_2);
        expect(second?.seats.map((s) => [s.holderId, s.office.name, s.branchName])).toEqual([[101, 'Senator', 'Senate'], [110, 'Herald', null]]);
        // The viewer's seat ran past its recorded term two days ago: not held.
        expect(await readMemberSeats(ORG, VIEWER)).toEqual({ seats: [] });
    });

    it('ONE null for an id that is not a member of this org; a failed read throws, never an empty list', async () => {
        expect(await readMemberSeats(ORG, 900)).toBeNull();
        expect(await readMemberSeats(ORG, 12345)).toBeNull();
        expect(await readMemberSeats(ORG, 0)).toBeNull();
        failOn(h.db, 'government_position_holders');
        await expect(readMemberSeats(ORG, SENATOR)).rejects.toThrow();
        await expect(readMemberSeats('', SENATOR)).rejects.toThrow(/organizationId is required/);
    });
});
