import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';
import type { ResolveInput } from '../lib/db/notifications';

// =============================================================================
// Abolishing an office or a branch, and resigning a seat
// =============================================================================
// gov:delete_position / gov:delete_branch DELETE what was never used and otherwise ARCHIVE (history kept, "Abolished"),
// refused IN WORDS while live: an office with a live seat is 409 OFFICE_IN_USE, a branch with a live office 409
// BRANCH_IN_USE ("move or abolish its offices first"), an office whose election is at the vote or the count 409
// OFFICE_BUSY. An abolished office's contests not yet at the vote are cancelled and their owed work closed. Another
// org's id is the one 404. gov:resign_office ends the caller's OWN live seat as `resigned`.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    resolves: [] as ResolveInput[],
    broadcasts: [] as Array<{ event: string; payload: unknown }>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async (_org: string, event: string, payload: unknown) => { h.broadcasts.push({ event, payload }); }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));

const { deleteGovernmentPosition, deleteGovernmentBranch, resignOffice } = await import('../lib/db/government/abolish');
const { createElection } = await import('../lib/db/government/elections');
const { getGovernmentState } = await import('../lib/db/government/structure');
const { RenderableDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const ADMIN = { id: 7, permissions: ['gov:view', 'gov:admin'] };

const office = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, name: `Office ${id}`, branch_id: 50, archived_at: null, archived_by_id: null, ...over });

beforeEach(() => {
    h.resolves = [];
    h.broadcasts = [];
    h.db = makeGovDb({
        government_branches: [
            { id: 50, organization_id: ORG, name: 'Cabinet', archived_at: null },
            { id: 51, organization_id: ORG, name: 'Empty', archived_at: null },
            { id: 52, organization_id: ORG, name: 'Old', archived_at: null },
            { id: 60, organization_id: OTHER, name: 'Theirs', archived_at: null },
        ],
        government_positions: [
            office(1),                                   // never used
            office(2),                                   // held once (an ended seat)
            office(3),                                   // a live seat
            office(4),                                   // an election at the vote
            office(5),                                   // a Candidacy contest and a Draft one
            office(6, { branch_id: 52, archived_at: iso(NOW - DAY) }),
            office(9, { organization_id: OTHER, branch_id: 60 }),
        ],
        government_position_holders: [
            { id: 21, organization_id: ORG, position_id: 2, user_id: 101, ended_at: iso(NOW - DAY), term_ends_at: null },
            { id: 22, organization_id: ORG, position_id: 3, user_id: 102, ended_at: null, term_ends_at: null },
            { id: 23, organization_id: ORG, position_id: 5, user_id: 103, ended_at: null, term_ends_at: iso(NOW - DAY) },   // lapsed: not live
            { id: 24, organization_id: ORG, position_id: 3, user_id: 103, ended_at: null, term_ends_at: null },
        ],
        government_elections: [
            { id: 40, organization_id: ORG, position_id: 4, status: 'Voting' },
            { id: 41, organization_id: ORG, position_id: 5, status: 'Candidacy' },
            { id: 42, organization_id: ORG, position_id: 5, status: 'Draft' },
            { id: 43, organization_id: ORG, position_id: 5, status: 'Concluded' },
        ],
        government_legislation: [], government_legislation_votes: [], government_orders: [], government_motions: [],
    });
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
const pos = (id: number) => h.db.tables.government_positions.find((p) => p.id === id);

describe('an office', () => {
    it('never used: deleted outright', async () => {
        expect(await deleteGovernmentPosition(1, ORG, ADMIN)).toEqual({ outcome: 'deleted', cancelledElections: [] });
        expect(pos(1)).toBeUndefined();
        expect(h.broadcasts).toEqual([{ event: 'government_update', payload: { kind: 'structure', id: 1 } }]);
    });

    it('used once (a seat\'s history, a bill, a vote, an order, a motion): abolished, its history kept', async () => {
        expect(await deleteGovernmentPosition(2, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [] });
        expect(pos(2)).toMatchObject({ archived_by_id: 7 });
        expect(pos(2)?.archived_at).not.toBeNull();
        expect(h.db.tables.government_position_holders.find((s) => s.id === 21)).toBeDefined();
        // Each other kind of use keeps an office, too.
        const uses: Array<[string, Row]> = [
            ['government_legislation', { id: 1, organization_id: ORG, sponsor_position_id: 1 }],
            ['government_legislation_votes', { id: 1, organization_id: ORG, position_id: 1 }],
            ['government_orders', { id: 'o1', organization_id: ORG, issuer_position_id: 1 }],
            ['government_orders', { id: 'o2', organization_id: ORG, revoked_by_position_id: 1 }],
            ['government_motions', { id: 1, organization_id: ORG, restricted_to_position_ids: [8, 1] }],
            ['government_elections', { id: 99, organization_id: ORG, position_id: 1, status: 'Void' }],
        ];
        for (const [table, row] of uses) {
            const saved = h.db.tables[table];
            h.db.tables[table] = [row];
            h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.id !== 1).concat([office(1)]);
            expect((await deleteGovernmentPosition(1, ORG, ADMIN)).outcome, table).toBe('archived');
            h.db.tables[table] = saved;
        }
    });

    it('with a live seat: refused in words (409 OFFICE_IN_USE), nothing written', async () => {
        const e = await refusal(deleteGovernmentPosition(3, ORG, ADMIN));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'OFFICE_IN_USE', httpStatus: 409 });
        expect(pos(3)?.archived_at).toBeNull();
        expect(h.db.writes()).toEqual([]);
    });

    it('a lapsed seat is not live: the office is abolished', async () => {
        const res = await deleteGovernmentPosition(5, ORG, ADMIN);
        expect(res.outcome).toBe('archived');
    });

    it('with an election at the vote or the count: refused in words (409 OFFICE_BUSY)', async () => {
        const e = await refusal(deleteGovernmentPosition(4, ORG, ADMIN));
        expect(e).toMatchObject({ clientCode: 'OFFICE_BUSY', httpStatus: 409 });
        expect(String((e as Error).message)).toMatch(/Conclude, cancel or certify it first/);
        expect(pos(4)?.archived_at).toBeNull();
    });

    it('abolished: its contests not yet at the vote are cancelled, and every open action about them closed', async () => {
        expect(await deleteGovernmentPosition(5, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [41, 42] });
        const e = (id: number) => h.db.tables.government_elections.find((x) => x.id === id);
        expect(e(41)).toMatchObject({ status: 'Cancelled', conclusion_reason: 'Office abolished', ended_by: 'user:7' });
        expect(e(42)).toMatchObject({ status: 'Cancelled' });
        expect(e(43)).toMatchObject({ status: 'Concluded' });
        // Each contest: its owed votes end as a vote ends (the signal names its whole audience, never the non-voters),
        // then the officers' work.
        const cancelledBy = { by: 'system', reason: 'cancelled' };
        expect(h.resolves.map((r) => [r.sourceId, r.scope, r.resolvedBy, r.types, r.signal])).toEqual([
            ['election:41', 'group', cancelledBy, ['election_voting_open'], 'audience'],
            ['election:41', 'group', cancelledBy, ['election_flag', 'election_certify'], undefined],
            ['election:42', 'group', cancelledBy, ['election_voting_open'], 'audience'],
            ['election:42', 'group', cancelledBy, ['election_flag', 'election_certify'], undefined],
        ]);
    });

    it('an office already abolished stays abolished (no second write)', async () => {
        expect(await deleteGovernmentPosition(6, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [] });
        expect(h.db.writes()).toEqual([]);
    });

    it('another org\'s office and a missing one are ONE 404 in words; nothing is read past the office', async () => {
        for (const id of [9, 999]) {
            const e = await refusal(deleteGovernmentPosition(id, ORG, ADMIN));
            expect(e).toMatchObject({ clientCode: 'OFFICE_NOT_FOUND', httpStatus: 404, message: 'That office no longer exists.' });
        }
        expect(pos(9)?.archived_at).toBeNull();
    });

    it('a seat that raced the check lands on the database\'s words (022\'s office_in_use)', async () => {
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'update' ? { code: 'P0001', message: 'office_in_use' } : null);
        const e = await refusal(deleteGovernmentPosition(2, ORG, ADMIN));
        expect(e).toMatchObject({ clientCode: 'OFFICE_IN_USE', httpStatus: 409 });
    });
});

// The abolition is all or nothing, and holds the restructure's candidate rule.
describe('an office: archive first, then the rest', () => {
    const election = (id: number) => h.db.tables.government_elections.find((x) => x.id === id);

    it('a refused archive (a seat raced it) leaves its contests untouched and their work open: nothing was written', async () => {
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'update' ? { code: 'P0001', message: 'office_in_use' } : null);
        const e = await refusal(deleteGovernmentPosition(5, ORG, ADMIN));
        expect(e).toMatchObject({ clientCode: 'OFFICE_IN_USE', httpStatus: 409 });
        expect(election(41)).toMatchObject({ status: 'Candidacy' });
        expect(election(42)).toMatchObject({ status: 'Draft' });
        expect(pos(5)?.archived_at).toBeNull();
        expect(h.resolves).toEqual([]);
        expect(h.db.writes('government_elections')).toEqual([]);
    });

    it('an administrator standing in a contest it would cancel is refused in words (409 OFFICE_CANDIDATE), nothing written', async () => {
        h.db.tables.government_election_candidates = [{ id: 1, organization_id: ORG, election_id: 41, user_id: 7, withdrawn_at: null }];
        const e = await refusal(deleteGovernmentPosition(5, ORG, ADMIN));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'OFFICE_CANDIDATE', httpStatus: 409, message: 'You stand in an election for this office. Withdraw from it first, or ask another administrator.' });
        expect(h.db.writes()).toEqual([]);
    });

    it('a withdrawn candidacy, another member\'s, or another org\'s row does not refuse it', async () => {
        h.db.tables.government_election_candidates = [
            { id: 1, organization_id: ORG, election_id: 41, user_id: 7, withdrawn_at: iso(NOW - DAY) },
            { id: 2, organization_id: ORG, election_id: 41, user_id: 101, withdrawn_at: null },
            { id: 3, organization_id: OTHER, election_id: 41, user_id: 7, withdrawn_at: null },
        ];
        expect(await deleteGovernmentPosition(5, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [41, 42] });
    });

    it('a contest that reached the vote while it was archived puts the office back and refuses (409 OFFICE_BUSY)', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_positions' && call.verb === 'update' && call.patch?.archived_at) election(41)!.status = 'Voting';
        };
        const e = await refusal(deleteGovernmentPosition(5, ORG, ADMIN));
        expect(e).toMatchObject({ clientCode: 'OFFICE_BUSY', httpStatus: 409 });
        expect(pos(5)).toMatchObject({ archived_at: null, archived_by_id: null });
        expect(election(42)).toMatchObject({ status: 'Draft' });
        expect(h.resolves).toEqual([]);
    });

    it('a contest that reached the vote after that check is cancelled with the office, and its work closed', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_elections' && call.verb === 'update' && call.preds.some((p) => p.col === 'id' && p.val === 41)) election(42)!.status = 'Voting';
        };
        expect(await deleteGovernmentPosition(5, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [41, 42] });
        expect(election(42)).toMatchObject({ status: 'Cancelled' });
        expect([...new Set(h.resolves.map((r) => r.sourceId))]).toEqual(['election:41', 'election:42']);
    });

    it('asked again for an office already abolished, the contests that were not cancelled are finished', async () => {
        h.db.tables.government_elections.push({ id: 44, organization_id: ORG, position_id: 6, status: 'Candidacy' });
        expect(await deleteGovernmentPosition(6, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [44] });
        expect(election(44)).toMatchObject({ status: 'Cancelled', conclusion_reason: 'Office abolished' });
        expect([...new Set(h.resolves.map((r) => r.sourceId))]).toEqual(['election:44']);
    });

    it('never used: anything that lands before the delete keeps it (archived, never cascaded away; a contest is cancelled)', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_positions' && call.verb === 'update' && call.patch?.archived_at) {
                h.db.tables.government_elections.push({ id: 99, organization_id: ORG, position_id: 1, status: 'Draft' });
            }
        };
        const res = await deleteGovernmentPosition(1, ORG, ADMIN);
        expect(res.outcome).toBe('archived');
        expect(pos(1)?.archived_at).not.toBeNull();
        // Read again once archived: a contest that landed is cancelled with the office, never left live on it.
        expect(res.cancelledElections).toEqual([99]);
        expect(election(99)).toMatchObject({ status: 'Cancelled' });
        expect(h.db.writes('government_positions').map((c) => c.verb)).toEqual(['update']);
    });

    it('never used, but the check could not be read: kept, abolished (never a guess that deletes)', async () => {
        h.db.fail = (call) => (call.table === 'government_position_holders' && call.verb === 'select' && call.head && call.preds.every((p) => p.col !== 'ended_at')
            ? { code: 'PGRST000', message: 'down' } : null);
        const res = await deleteGovernmentPosition(1, ORG, ADMIN);
        expect(res.outcome).toBe('archived');
        expect(pos(1)?.archived_at).not.toBeNull();
    });

    it('the delete names the archive\'s own instant: an office the write did not archive is not deleted', async () => {
        await deleteGovernmentPosition(1, ORG, ADMIN);
        const del = h.db.writes('government_positions').find((c) => c.verb === 'delete');
        expect(del?.preds).toEqual(expect.arrayContaining([
            { op: 'eq', col: 'id', val: 1 }, { op: 'eq', col: 'organization_id', val: ORG }, expect.objectContaining({ op: 'eq', col: 'archived_at' }),
        ]));
    });
});

describe('a branch', () => {
    it('never held an office, but one lands in it before the delete: kept, abolished (its office keeps its branch)', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_branches' && call.verb === 'update') h.db.tables.government_positions.push(office(70, { branch_id: 51, archived_at: iso(NOW) }));
        };
        expect(await deleteGovernmentBranch(51, ORG)).toEqual({ outcome: 'archived', cancelledElections: [] });
        expect(h.db.tables.government_branches.find((b) => b.id === 51)?.archived_at).not.toBeNull();
        expect(pos(70)?.branch_id).toBe(51);
    });

    it('with a live office: refused in words (409 BRANCH_IN_USE: move or abolish its offices first)', async () => {
        const e = await refusal(deleteGovernmentBranch(50, ORG));
        expect(e).toMatchObject({ clientCode: 'BRANCH_IN_USE', httpStatus: 409 });
        expect(String((e as Error).message)).toBe('This branch still has offices. Move or abolish its offices first.');
    });

    it('that never held an office: deleted', async () => {
        expect(await deleteGovernmentBranch(51, ORG)).toEqual({ outcome: 'deleted', cancelledElections: [] });
        expect(h.db.tables.government_branches.find((b) => b.id === 51)).toBeUndefined();
    });

    it('whose offices are all abolished: abolished itself, its offices still pointing at it', async () => {
        expect(await deleteGovernmentBranch(52, ORG)).toEqual({ outcome: 'archived', cancelledElections: [] });
        expect(h.db.tables.government_branches.find((b) => b.id === 52)?.archived_at).not.toBeNull();
        expect(pos(6)?.branch_id).toBe(52);
    });

    it('another org\'s branch is the one 404', async () => {
        const e = await refusal(deleteGovernmentBranch(60, ORG));
        expect(e).toMatchObject({ clientCode: 'BRANCH_NOT_FOUND', httpStatus: 404 });
    });
});

describe('resigning: your own live seat, as resigned', () => {
    it('ends the caller\'s own seat and nobody else\'s', async () => {
        expect(await resignOffice(ORG, { id: 102, permissions: ['gov:view'] }, 3)).toEqual({ positionId: 3 });
        const s = (id: number) => h.db.tables.government_position_holders.find((x) => x.id === id);
        expect(s(22)).toMatchObject({ end_reason: 'resigned' });
        expect(s(22)?.ended_at).not.toBeNull();
        expect(s(24)?.ended_at).toBeNull();
        expect(h.broadcasts).toEqual([{ event: 'government_update', payload: { kind: 'structure', id: 3 } }]);
    });

    it('no live seat of yours there (none, a lapsed one, another org\'s office): one 404 in words, nothing written', async () => {
        for (const [who, office] of [[101, 3], [103, 5], [102, 9], [102, 'x']] as const) {
            const e = await refusal(resignOffice(ORG, { id: who, permissions: ['gov:view'] }, office));
            expect(e).toMatchObject({ clientCode: 'SEAT_GONE', httpStatus: 404, message: 'You do not hold that office.' });
        }
        expect(h.db.tables.government_position_holders.filter((s) => s.end_reason === 'resigned')).toEqual([]);
    });
});

describe('the v15 bundle lists only the live structure (its shape unchanged)', () => {
    it('an abolished office or branch is not listed as structure', async () => {
        await deleteGovernmentPosition(2, ORG, ADMIN);
        await deleteGovernmentBranch(52, ORG);
        const state = await getGovernmentState(ORG);
        expect(state.governmentPositions.map((p) => p.id)).toEqual(expect.not.arrayContaining([2, 6]));
        expect(state.governmentPositions.map((p) => p.id)).toEqual(expect.arrayContaining([1, 3]));
        expect(state.governmentBranches.map((b) => b.id)).not.toContain(52);
    });
});

// ── A contest called while its office is abolished ──────────────────────────
// 022 refuses a seat in an abolished office, but nothing in the database refuses an ELECTION: createElection checks the
// office before its insert, and gov:delete_position read the contests before its archive. So each side reads again past
// the other: the abolition reads the contests again once archived (cancelling one called meanwhile), and the create reads
// the office again after its insert (taking its own Draft back once the office is abolished or gone). Whatever the order,
// no live contest is left on an abolished office, and none is cascaded away under a create that said it worked.

describe('a contest called while its office is abolished', () => {
    const election = (id: number) => h.db.tables.government_elections.find((x) => x.id === id);
    const OFFICER = { id: 8, permissions: ['gov:view', 'gov:electoral_officer'] };
    const callFor = (positionId: number) => createElection({ title: 'Chair', positionId } as never, ORG, OFFICER);

    it('called after the abolition\'s first read: read again once archived, and cancelled with the rest', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_positions' && call.verb === 'update' && call.patch?.archived_at) {
                h.db.tables.government_elections.push({ id: 99, organization_id: ORG, position_id: 5, status: 'Draft' });
            }
        };
        expect(await deleteGovernmentPosition(5, ORG, ADMIN)).toEqual({ outcome: 'archived', cancelledElections: [41, 42, 99] });
        expect(election(99)).toMatchObject({ status: 'Cancelled', conclusion_reason: 'Office abolished' });
        expect([...new Set(h.resolves.map((r) => r.sourceId))]).toEqual(['election:41', 'election:42', 'election:99']);
    });

    it('one the administrator stands in, called meanwhile: refused in words (409 OFFICE_CANDIDATE), the office put back', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_positions' && call.verb === 'update' && call.patch?.archived_at) {
                h.db.tables.government_elections.push({ id: 99, organization_id: ORG, position_id: 5, status: 'Candidacy' });
                h.db.tables.government_election_candidates = [{ id: 1, organization_id: ORG, election_id: 99, user_id: 7, withdrawn_at: null }];
            }
        };
        const e = await refusal(deleteGovernmentPosition(5, ORG, ADMIN));
        expect(e).toMatchObject({ clientCode: 'OFFICE_CANDIDATE', httpStatus: 409 });
        expect(pos(5)).toMatchObject({ archived_at: null, archived_by_id: null });
        expect(h.db.tables.government_elections.filter((x) => x.position_id === 5).map((x) => [x.id, x.status])).toEqual([
            [41, 'Candidacy'], [42, 'Draft'], [43, 'Concluded'], [99, 'Candidacy'],
        ]);
        expect(h.resolves).toEqual([]);
    });

    it('the second read fails: the office is put back and nothing is cancelled', async () => {
        let archived = false;
        h.db.after = (call) => { if (call.table === 'government_positions' && call.verb === 'update' && call.patch?.archived_at) archived = true; };
        h.db.fail = (call) => (archived && call.table === 'government_elections' && call.verb === 'select'
            && call.preds.some((p) => p.op === 'in' && p.col === 'status' && (p.val as string[]).includes('Draft'))
            ? { code: 'PGRST000', message: 'down' } : null);
        expect(await refusal(deleteGovernmentPosition(5, ORG, ADMIN))).toBeInstanceOf(Error);
        expect(pos(5)?.archived_at).toBeNull();
        expect(election(41)).toMatchObject({ status: 'Candidacy' });
        expect(h.resolves).toEqual([]);
    });

    it('the create: the office abolished between its check and its insert: refused in words, its own Draft taken back', async () => {
        Object.assign(pos(1)!, { fill_method: 'Elected', max_holders: 1, permissions_granted: [] });
        h.db.after = (call) => {
            if (call.table === 'government_elections' && call.verb === 'insert') pos(1)!.archived_at = iso(NOW);
        };
        const e = await refusal(callFor(1));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'OFFICE_ARCHIVED', httpStatus: 409, message: 'This office was abolished. Nobody can be seated in it.' });
        expect(h.db.tables.government_elections.filter((x) => x.position_id === 1)).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('the create: the office deleted (never used) between its check and its insert: refused, nothing left behind', async () => {
        Object.assign(pos(1)!, { fill_method: 'Elected', max_holders: 1, permissions_granted: [] });
        h.db.after = (call) => {
            if (call.table === 'government_elections' && call.verb === 'insert') {
                h.db.tables.government_positions = h.db.tables.government_positions.filter((p) => p.id !== 1);
            }
        };
        const e = await refusal(callFor(1));
        expect(e).toMatchObject({ clientCode: 'OFFICE_ARCHIVED', httpStatus: 409 });
        expect(h.db.tables.government_elections.filter((x) => x.position_id === 1)).toEqual([]);
    });

    it('the create on a live office stands (and reads the office again after its insert)', async () => {
        Object.assign(pos(1)!, { fill_method: 'Elected', max_holders: 1, permissions_granted: [] });
        const made = await callFor(1);
        expect(made).toMatchObject({ status: 'Draft' });
        expect(h.db.tables.government_elections.filter((x) => x.position_id === 1)).toHaveLength(1);
        const inserted = h.db.calls.findIndex((c) => c.table === 'government_elections' && c.verb === 'insert');
        expect(h.db.calls.slice(inserted + 1).some((c) => c.table === 'government_positions' && c.verb === 'select')).toBe(true);
    });
});
