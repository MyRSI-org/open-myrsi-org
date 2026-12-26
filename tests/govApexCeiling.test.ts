import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// The apex ceiling covers every seat that carries power
// =============================================================================
// From v16.0 a seat IS authority (lib/db/government/seatAuthority.ts): a live seat that can vote votes on bills, one that
// can propose proposes. So hand-seating anybody into such a seat is a grant of power, and the ceiling (only gov:admin
// hand-seats or unseats it) now covers vote, propose, veto, call, issue, an Elected office, and a seat that NAMES a
// permission an office could grant (not on the never-grantable list, not retired), judged on the names alone: never on the
// org's released list or its switch, because those can change after the seat is filled, and a release must never turn a
// seat a Dispatcher filled into a grant gov:admin never made. A Dispatcher (gov:manage, a seeded default) can then seat
// anyone, themselves included, only into a seat that confers a title. Each fixture office trips EXACTLY ONE arm, so
// dropping any arm turns its test red (the mutation proof, scratchpad m09-s1/mutants-apex.mjs).

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, admin: { id: 4, name: 'Admin' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const { appointPositionHolder } = await import('../lib/db/government/internal');
const { removePositionHolder } = await import('../lib/db/government/structure');
const { createElection } = await import('../lib/db/government/elections');
const { SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const DISPATCHER = { id: 50, permissions: ['gov:view', 'gov:participate', 'gov:manage', 'gov:electoral_officer', 'admin:access'] };
// On the system Admin role (by id), so the delegation rule (a seat may not give what the appointer's role lacks) never
// decides here: this file is the ceiling's.
const GOV_ADMIN = { id: 51, roleId: 4, permissions: ['gov:view', 'gov:manage', 'gov:admin'] };
const MEMBER_ID = 52;

const office = (id: number, over: Row): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, fill_method: 'Appointed', max_holders: 5, term_length_days: null, archived_at: null,
    permissions_granted: [], can_vote_legislation: false, can_propose_legislation: false, can_veto_legislation: false,
    can_call_elections: false, can_issue_orders: false, can_judge: false, ...over,
});
// One arm each.
const O = {
    title: office(1, {}),
    vote: office(2, { can_vote_legislation: true }),
    propose: office(3, { can_propose_legislation: true }),
    veto: office(4, { can_veto_legislation: true }),
    call: office(5, { can_call_elections: true }),
    issue: office(6, { can_issue_orders: true }),
    elected: office(7, { fill_method: 'Elected' }),
    grantsReleased: office(8, { permissions_granted: ['fleet:view'] }),
    grantsUnreleased: office(9, { permissions_granted: ['wiki:view'] }),
    grantsRetired: office(10, { permissions_granted: ['gov:elected_official'] }),
    grantsDenylisted: office(11, { permissions_granted: ['gov:manage'] }),
    // A seat that can judge sits on the bench that decides cases.
    judge: office(12, { can_judge: true }),
};

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: Object.values(O).map((o) => ({ ...o })),
        government_position_holders: [],
        government_elections: [],
        users: [DISPATCHER.id, GOV_ADMIN.id, MEMBER_ID].map((id) => ({ id, organization_id: ORG, role_id: 2, deleted_at: null })),
        organization_bans: [],
        // The org released fleet:view for offices and nothing else. The ceiling never reads it (an unreleased name counts).
        office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['fleet:view'] }],
    });
});

const appoint = (positionId: number, target: number, actor: { id: number; roleId?: number; permissions: string[] }) =>
    appointPositionHolder({ positionId, userId: target, appointedById: actor.id }, ORG, actor).then(() => null, (e: unknown) => e);
const seated = (positionId: number) => rowsWhere(h.db, 'government_position_holders', { position_id: positionId });

const POWER_SEATS: Array<[string, Row]> = [
    ['can vote', O.vote], ['can propose', O.propose], ['can veto', O.veto], ['can call elections', O.call],
    ['can issue orders', O.issue], ['can judge cases', O.judge], ['is Elected', O.elected], ['names a released permission', O.grantsReleased],
    ['names a permission the org has not released (yet)', O.grantsUnreleased],
];

describe('a Dispatcher cannot seat anyone, themselves included, into a seat that carries power', () => {
    it.each(POWER_SEATS)('a seat that %s: refused for someone else and for self, nothing written', async (_label, o) => {
        for (const target of [MEMBER_ID, DISPATCHER.id]) {
            const err = await appoint(o.id as number, target, DISPATCHER);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.apex_office.denied');
            expect((err as Error).message).toBe('Only a government administrator may seat or unseat an office that carries power.');
        }
        expect(seated(o.id as number)).toEqual([]);
    });

    it.each(POWER_SEATS)('a seat that %s: gov:admin seats', async (_label, o) => {
        expect(await appoint(o.id as number, MEMBER_ID, GOV_ADMIN)).toBeNull();
        expect(seated(o.id as number)).toHaveLength(1);
    });

    it.each([
        ['a title and nothing else', O.title],
        ['names only a retired permission', O.grantsRetired],
        ['names only a never-grantable permission', O.grantsDenylisted],
    ])('a seat that %s: the Dispatcher seats anyone, themselves included', async (_label, o) => {
        expect(await appoint(o.id as number, MEMBER_ID, DISPATCHER)).toBeNull();
        expect(await appoint(o.id as number, DISPATCHER.id, DISPATCHER)).toBeNull();
        expect(seated(o.id as number)).toHaveLength(2);
    });

    // The sequence the ceiling closes. A Dispatcher seats themselves into an office naming a permission the org has not
    // released; a later release (and the switch) would then make that seat a grant gov:admin never made. Refused up front.
    it('a Dispatcher cannot seat themselves into an office naming an unreleased permission, so a later release grants nothing', async () => {
        const err = await appoint(O.grantsUnreleased.id as number, DISPATCHER.id, DISPATCHER);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.apex_office.denied');
        expect(seated(O.grantsUnreleased.id as number)).toEqual([]);
        // The release lands afterwards: still no seat, so nothing to grant.
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['fleet:view', 'wiki:view'] }];
        expect(seated(O.grantsUnreleased.id as number)).toEqual([]);
    });

    it('the ceiling never reads the released list or the switch: what the office names decides', async () => {
        await appoint(O.title.id as number, MEMBER_ID, DISPATCHER);
        await appoint(O.vote.id as number, MEMBER_ID, GOV_ADMIN);
        await appoint(O.grantsUnreleased.id as number, MEMBER_ID, DISPATCHER);
        await appoint(O.grantsRetired.id as number, MEMBER_ID, DISPATCHER);
        await appoint(O.grantsDenylisted.id as number, MEMBER_ID, DISPATCHER);
        expect(h.db.calls.filter((c) => c.table === 'office_grant_policy')).toEqual([]);
    });

    it('a refusal is a 403 in words the dispatcher forwards (never a 500)', async () => {
        const err = await appoint(O.vote.id as number, MEMBER_ID, DISPATCHER);
        expect((err as Error).name).toBe('RenderableDenial');
        expect((err as { httpStatus?: number }).httpStatus).toBe(403);
        expect((err as { clientCode?: string }).clientCode).toBe('APEX_OFFICE');
    });
});

describe('the eviction half: unseating', () => {
    it.each(POWER_SEATS)('a seat that %s: the Dispatcher cannot unseat its holder; gov:admin can', async (_label, o) => {
        h.db.tables.government_position_holders.push({ id: 900, organization_id: ORG, position_id: o.id, user_id: MEMBER_ID, started_at: new Date(Date.now() - 1000).toISOString(), ended_at: null, term_ends_at: null });
        const err = await removePositionHolder(900, 'removed', ORG, DISPATCHER).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(rowsWhere(h.db, 'government_position_holders', { id: 900 })[0].ended_at).toBeNull();
        await removePositionHolder(900, 'removed', ORG, GOV_ADMIN);
        expect(rowsWhere(h.db, 'government_position_holders', { id: 900 })[0].end_reason).toBe('removed');
    });

    it('a title seat: the Dispatcher unseats its holder', async () => {
        h.db.tables.government_position_holders.push({ id: 901, organization_id: ORG, position_id: O.title.id, user_id: MEMBER_ID, started_at: new Date(Date.now() - 1000).toISOString(), ended_at: null, term_ends_at: null });
        await removePositionHolder(901, 'removed', ORG, DISPATCHER);
        expect(rowsWhere(h.db, 'government_position_holders', { id: 901 })[0].end_reason).toBe('removed');
    });
});

describe('the electorate fills only an Elected seat once a seat carries power', () => {
    const officer = { id: DISPATCHER.id, permissions: DISPATCHER.permissions };
    it.each([['can vote', O.vote], ['can propose', O.propose], ['names a permission', O.grantsUnreleased]])(
        'an Appointed seat that %s cannot be put to an election', async (_label, o) => {
            const err = await createElection({ title: 'x', positionId: o.id as number }, ORG, officer).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.apex_office.denied');
            expect(h.db.writes('government_elections')).toEqual([]);
        },
    );
    it('a title seat may still be put to an informal ballot', async () => {
        await createElection({ title: 'x', positionId: O.title.id as number }, ORG, officer);
        expect(h.db.writes('government_elections')).toHaveLength(1);
    });
});
