import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type Row } from './fixtures/electionDb';
import { makeOfficeGrantsDb } from './fixtures/officeGrantsDb';

// =============================================================================
// certify: the grant arrives with the seat, and the clients of the members it seats and unseats are told
// =============================================================================
// certifyElection (lib/db/government/elections.ts) seats the winners and ends the incumbents in ONE atomic call
// (gov_certify_election, modelled all-or-none by tests/fixtures/electionDb.ts). An office that names a grantable
// permission then grants it to the winner on their next request (lib/db/officeGrants.ts resolveActingUser reads the seat
// certify wrote), and both the winner and the ended incumbent get an id-only user_update so their screens re-read.

const h = vi.hoisted(() => ({
    client: null as unknown as { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => Promise<unknown> },
    events: [] as Array<{ org: unknown; event: string; payload: Record<string, unknown> }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => h.client.from(t),
            rpc: (fn: string, args: Record<string, unknown>) => h.client.rpc(fn, args),
        },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async (org: unknown, event: string, payload: Record<string, unknown> = {}) => { h.events.push({ org, event, payload }); },
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: async () => ({ count: 10, saturated: false }),
    HolderLookupUnavailable: class extends Error {},
}));

const { certifyElection } = await import('../lib/db/government/elections');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { toUser } = await import('../lib/db/mappers');

const ORG = 'org-1';
const OFFICER = 7;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const member = (id: number): Row => ({ id, organization_id: ORG, role_id: 1, deleted_at: null });
const candidate = (id: number, userId: number, over: Row = {}): Row => ({
    id, organization_id: ORG, election_id: 42, user_id: userId, platform_statement: null,
    declared_at: iso(Date.now() - 3 * DAY), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null, ...over,
});
const office = (granted: string[]): Row => ({
    id: 7, organization_id: ORG, name: 'Chancellor', fill_method: 'Elected', max_holders: 1, term_length_days: 90, branch_id: null,
    archived_at: null, permissions_granted: granted,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_vote_legislation: false, can_propose_legislation: false,
});
const holder = (id: number, userId: number): Row => ({
    id, organization_id: ORG, position_id: 7, user_id: userId, election_id: null, appointed_by_id: null,
    started_at: iso(Date.now() - 100 * DAY), term_ends_at: null, ended_at: null, end_reason: null, created_at: iso(Date.now() - 100 * DAY),
});

function counted(granted: string[]) {
    const db = makeElectionDb({
        users: [member(OFFICER), member(101), member(102), member(103)],
        government_positions: [office(granted)],
        government_elections: [electionRow({ status: 'Counted', count_outcome: 'elected', counted_at: iso(Date.now() - HOUR) })],
        government_election_candidates: [candidate(1, 101, { is_winner: true }), candidate(2, 102)],
        government_position_holders: [holder(500, 103)],
    });
    h.client = db.client as typeof h.client;
    return db;
}

const actorOf = (id: number) => {
    const u = toUser({
        id, organization_id: ORG, role_id: 1, name: `M${id}`, discord_id: String(id), created_at: iso(0),
        role: { id: 1, name: 'Member', description: null, role_permissions: [{ permission: { name: 'gov:view' } }] },
    } as unknown as Parameters<typeof toUser>[0]);
    if (!u) throw new Error('toUser');
    return u;
};

const told = () => h.events.filter((e) => e.event === 'user_update').flatMap((e) => e.payload.userIds as number[]);

beforeEach(() => { h.events = []; });

describe('certify an office that names a grantable permission', () => {
    it('tells the winner and the incumbent it ended, id-only, and nobody else', async () => {
        counted(['intel:view']);
        await certifyElection(42, OFFICER, ORG);
        expect([...told()].sort()).toEqual([101, 103]);
        for (const e of h.events.filter((x) => x.event === 'user_update')) expect(Object.keys(e.payload)).toEqual(['userIds']);
    });

    it('the grant arrives with the seat: the winner resolves it on their next request, the incumbent loses it', async () => {
        const db = counted(['intel:view']);
        // Before: the incumbent holds it through the office, the winner does not.
        const reader = () => makeOfficeGrantsDb({
            office_grant_policy: [{ organization_id: ORG, grants_enabled: true, released: ['intel:view'], updated_at: '2026-10-01T00:00:00.000+00:00' }],
            government_positions: db.tables.government_positions,
            government_position_holders: db.tables.government_position_holders,
        });
        h.client = reader().client as typeof h.client;
        expect((await resolveActingUser(actorOf(101))).officePermissions).toEqual([]);
        expect((await resolveActingUser(actorOf(103))).officePermissions).toEqual(['intel:view']);

        h.client = db.client as typeof h.client;
        await certifyElection(42, OFFICER, ORG);

        h.client = reader().client as typeof h.client;
        const winner = await resolveActingUser(actorOf(101));
        expect(winner.permissions).toEqual(['gov:view', 'intel:view']);
        expect(winner.officePermissions).toEqual(['intel:view']);
        expect((await resolveActingUser(actorOf(103))).officePermissions).toEqual([]);
    });
});

describe('certify an office that names nothing', () => {
    it('tells nobody (no member\'s permissions changed)', async () => {
        counted([]);
        await certifyElection(42, OFFICER, ORG);
        expect(told()).toEqual([]);
    });
});

describe('the office is judged AFTER the seats are written', () => {
    it('an edit that gives the office a grantable name while certify runs still tells the winner and the ended incumbent', async () => {
        const db = counted([]);
        const client = db.client as typeof h.client;
        h.client = {
            from: (t: string) => client.from(t),
            rpc: async (fn: string, a: Record<string, unknown>) => {
                const out = await client.rpc(fn, a);
                // The edit commits as the seats do: the office read before the call named nothing.
                if (fn === 'gov_certify_election') db.tables.government_positions[0].permissions_granted = ['intel:view'];
                return out;
            },
        };
        await certifyElection(42, OFFICER, ORG);
        expect([...told()].sort()).toEqual([101, 103]);
    });
});
