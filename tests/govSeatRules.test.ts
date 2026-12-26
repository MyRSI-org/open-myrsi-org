import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeElectionDb, electionRow, iso, type ElectionDb, type Row, type Call } from './fixtures/electionDb';
import type { NotifyInput, ResolveInput } from '../lib/db/notifications';

// =============================================================================
// The seat rules are the database's; the server says them in words (409)
// =============================================================================
// 022's three triggers refuse (P0001): office_full, already_holds, one_seat_per_chamber (legislative branches only),
// office_archived on a seat; office_over_size, one_seat_per_chamber (a move) and office_in_use on an office;
// branch_in_use and one_seat_per_chamber on a branch. They are proved on PGlite (Postgres 18) in the lane's SQL harness,
// which also shows the per-member advisory lock held by a seating. What is pinned HERE is the server's half:
//   - appoint, certify and the office / branch updates map each refusal to a RenderableDenial (409, its code, words);
//   - two appointments of one member that both pass the server's reads land as one seat and one 409 (the trigger,
//     modelled below exactly as 022 decides, is what refuses the second);
//   - certify pre-checks the chamber and the abolished office BEFORE the call, in both orders against a hand seating,
//     and still maps the trigger's refusal when a seating races past the pre-check;
//   - the winners are seated in id order (two certifications lock the same people in the same order).

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/electionDb').ElectionDb,
    notices: [] as Array<import('../lib/db/notifications').NotifyInput>,
    resolves: [] as Array<import('../lib/db/notifications').ResolveInput>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => h.db.client.from(t),
            rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args),
        },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async () => undefined),
        getSystemRoles: async () => ({ client: { id: 3, name: 'Client' }, member: { id: 1, name: 'Member' } }),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: NotifyInput) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: ResolveInput) => { h.resolves.push(input); return 0; }),
}));

const { appointPositionHolder, seatRuleOf } = await import('../lib/db/government/internal');
const { certifyElection } = await import('../lib/db/government/elections');
const { updateGovernmentPosition, updateGovernmentBranch, createGovernmentPosition } = await import('../lib/db/government/structure');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OFFICER = 7;
const ADMIN = { id: OFFICER, permissions: ['gov:view', 'gov:manage', 'gov:admin', 'gov:electoral_officer'] };
const DAY = 86_400_000;

const member = (id: number): Row => ({ id, organization_id: ORG, role_id: 1, deleted_at: null });
const office = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, branch_id: null, fill_method: 'Appointed', max_holders: 1, term_length_days: 90, archived_at: null,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, can_vote_legislation: false, can_propose_legislation: false,
    permissions_granted: [], ...over,
});
const LEG = 20;
const EXE = 21;

/**
 * 022's holder trigger, as it decides (proved on PGlite): a live row is refused when the office is abolished, the member
 * already holds it, it is full, or the member holds another live seat in the same legislative branch. Rows are looked at
 * as they stand when the insert lands — which is what the advisory lock guarantees in Postgres for two seatings of one
 * person: the second sees the first.
 */
function seatTrigger(call: Call): { code: string; message: string } | null {
    if (call.table !== 'government_position_holders' || call.verb !== 'insert') return null;
    const t = h.db.tables;
    const now = Date.now();
    const live = (x: Row) => x.ended_at == null && (x.term_ends_at == null || Date.parse(String(x.term_ends_at)) > now);
    for (const r of call.rows ?? []) {
        if (!live(r)) continue;
        const pos = (t.government_positions ?? []).find((p) => p.id === r.position_id && p.organization_id === r.organization_id);
        if (!pos) return { code: 'P0001', message: 'office_not_found' };
        const branch = (t.government_branches ?? []).find((b) => b.id === pos.branch_id);
        if (pos.archived_at != null || branch?.archived_at != null) return { code: 'P0001', message: 'office_archived' };
        const seats = (t.government_position_holders ?? []).filter(live);
        if (seats.some((x) => x.position_id === r.position_id && x.user_id === r.user_id)) return { code: 'P0001', message: 'already_holds' };
        if (seats.filter((x) => x.position_id === r.position_id).length + 1 > Number(pos.max_holders)) return { code: 'P0001', message: 'office_full' };
        if (branch?.branch_type === 'Legislative' && seats.some((x) => x.user_id === r.user_id && x.position_id !== r.position_id
            && (t.government_positions ?? []).find((p) => p.id === x.position_id)?.branch_id === pos.branch_id)) {
            return { code: 'P0001', message: 'one_seat_per_chamber' };
        }
    }
    return null;
}

function seed(tables: Record<string, Row[]> = {}): ElectionDb {
    h.db = makeElectionDb({
        users: [member(OFFICER), member(101), member(102), member(103)],
        government_branches: [
            { id: LEG, organization_id: ORG, name: 'Senate', branch_type: 'Legislative', archived_at: null },
            { id: EXE, organization_id: ORG, name: 'Cabinet', branch_type: 'Executive', archived_at: null },
        ],
        government_positions: [
            office(1, { branch_id: LEG, max_holders: 3 }),
            office(2, { branch_id: LEG, max_holders: 3 }),
            office(3, { branch_id: EXE }),
            office(4, { branch_id: EXE }),
            office(5, { branch_id: LEG, fill_method: 'Elected', max_holders: 2 }),
        ],
        government_position_holders: [],
        ...tables,
    });
    h.db.fail = seatTrigger;
    return h.db;
}
beforeEach(() => { h.notices = []; h.resolves = []; seed(); });

const appoint = (positionId: number, userId: number) =>
    appointPositionHolder({ positionId, userId, appointedById: OFFICER }, ORG, ADMIN).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
const liveSeatsOf = (userId: number) => h.db.tables.government_position_holders.filter((x) => x.user_id === userId && x.ended_at == null);
const rpcCalls = () => h.db.calls.filter((c) => c.verb === 'rpc');

describe('the refusals are known, and said in words as a 409', () => {
    it('seatRuleOf reads only a P0001 carrying one of the rule names', () => {
        expect(seatRuleOf({ code: 'P0001', message: 'office_full' })).toBe('office_full');
        expect(seatRuleOf({ code: 'P0001', message: 'polls_closed' })).toBeNull();
        expect(seatRuleOf({ code: '23505', message: 'office_full' })).toBeNull();
        expect(seatRuleOf(null)).toBeNull();
    });

    it.each([
        ['office_full', 'OFFICE_FULL', 'This office is full. End a term or remove a holder first.'],
        ['one_seat_per_chamber', 'ONE_SEAT_PER_CHAMBER', 'They already hold a seat in this chamber. A member holds one seat in each chamber.'],
        ['office_archived', 'OFFICE_ARCHIVED', 'This office was abolished. Nobody can be seated in it.'],
        ['already_holds', 'ALREADY_HOLDS', 'They already hold this office.'],
    ])('appoint: the trigger\'s %s is a 409 %s', async (rule, code, words) => {
        h.db.fail = (call) => (call.table === 'government_position_holders' && call.verb === 'insert' ? { code: 'P0001', message: rule } : null);
        const err = await appoint(3, 101);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err?.clientCode).toBe(code);
        expect(err?.httpStatus).toBe(409);
        expect(err?.message).toBe(words);
    });

    it('appoint: an abolished office and a full one are said before the write', async () => {
        h.db.tables.government_positions.find((p) => p.id === 3)!.archived_at = iso(Date.now() - DAY);
        expect((await appoint(3, 101))?.clientCode).toBe('OFFICE_ARCHIVED');
        expect(await appoint(4, 101)).toBeNull();
        expect((await appoint(4, 102))?.clientCode).toBe('OFFICE_FULL');
        expect((await appoint(4, 101))?.clientCode).toBe('ALREADY_HOLDS');
        expect(h.db.writes('government_position_holders')).toHaveLength(1);
    });

    it.each([
        ['office_over_size', 'OFFICE_OVER_SIZE', { maxHolders: 0 }],
        ['one_seat_per_chamber', 'ONE_SEAT_PER_CHAMBER', { branchId: LEG }],
        ['office_in_use', 'OFFICE_IN_USE', { maxHolders: 2 }],
    ])('the office update: %s is a 409 %s', async (rule, code, updates) => {
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'update' ? { code: 'P0001', message: rule } : null);
        const err = await updateGovernmentPosition(3, updates, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err?.clientCode).toBe(code);
        expect(err?.httpStatus).toBe(409);
    });

    it('the branch update: making a chamber legislative over a double seat is a 409', async () => {
        h.db.fail = (call) => (call.table === 'government_branches' && call.verb === 'update' ? { code: 'P0001', message: 'one_seat_per_chamber' } : null);
        const err = await updateGovernmentBranch(EXE, { branchType: 'Legislative' as never }, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
        expect(err?.clientCode).toBe('ONE_SEAT_PER_CHAMBER');
    });

    it('an office moved into a branch of another org is refused before the write', async () => {
        h.db.tables.government_branches.push({ id: 99, organization_id: 'org-2', name: 'Theirs', branch_type: 'Executive' });
        const err = await updateGovernmentPosition(3, { branchId: 99 }, ORG).then(() => null, (e: unknown) => e as Error);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes('government_positions')).toEqual([]);
    });

    // The create twin of the move above. government_positions.branch_id is not an org-composite key, so the assert is
    // the boundary (022's insert trigger refuses it too.
    it('a NEW office in a branch of another org is refused before the insert, audited as the one 404', async () => {
        h.db.tables.government_branches.push({ id: 99, organization_id: 'org-2', name: 'Theirs', branch_type: 'Executive' });
        const err = await createGovernmentPosition({ name: 'Envoy', branchId: 99 }, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof SecurityDenial>);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err?.auditEvent).toBe('authz.not_found.denied');
        expect(h.db.writes('government_positions')).toEqual([]);
        expect(h.db.tables.government_positions.some((p) => p.name === 'Envoy')).toBe(false);
    });

    it.each([
        ['branch_archived', 'BRANCH_ARCHIVED', 'That branch was abolished. Choose a live branch.'],
        ['branch_not_found', 'BRANCH_NOT_FOUND', 'That branch no longer exists.'],
    ])('a new office the database refuses (%s) is a 409 %s in words', async (rule, code, words) => {
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'insert' ? { code: 'P0001', message: rule } : null);
        const err = await createGovernmentPosition({ name: 'Envoy', branchId: EXE }, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err?.clientCode).toBe(code);
        expect(err?.httpStatus).toBe(409);
        expect(err?.message).toBe(words);
    });

    it('a cut below the live seats says so without telling anyone to shrink an office they are growing', async () => {
        h.db.fail = (call) => (call.table === 'government_positions' && call.verb === 'update' ? { code: 'P0001', message: 'office_over_size' } : null);
        const err = await updateGovernmentPosition(3, { maxHolders: 1 }, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
        expect(err?.message).toBe('That is fewer seats than this office has holders. End some of their seats first.');
    });
});

describe('two appointments of one member', () => {
    it('to two offices of one legislative chamber, at once: one seat, one 409 in words', async () => {
        const [a, b] = await Promise.all([appoint(1, 101), appoint(2, 101)]);
        expect([a, b].filter((x) => x === null)).toHaveLength(1);
        const refused = (a ?? b)!;
        expect(refused.clientCode).toBe('ONE_SEAT_PER_CHAMBER');
        expect(refused.httpStatus).toBe(409);
        expect(liveSeatsOf(101)).toHaveLength(1);
    });

    it('to one office, at once: one seat, one 409', async () => {
        const results = await Promise.all([appoint(1, 102), appoint(1, 102)]);
        expect(results.filter((x) => x === null)).toHaveLength(1);
        expect(results.find((x) => x !== null)?.clientCode).toBe('ALREADY_HOLDS');
        expect(liveSeatsOf(102)).toHaveLength(1);
    });

    it('to two offices of one EXECUTIVE branch: both seats (one seat per chamber is legislative only)', async () => {
        expect(await Promise.all([appoint(3, 103), appoint(4, 103)])).toEqual([null, null]);
        expect(liveSeatsOf(103)).toHaveLength(2);
    });
});

describe('certify against the seat rules, in both orders', () => {
    const counted = (positionId: number, winners: number[]) => {
        h.db.tables.government_elections = [electionRow({ status: 'Counted', position_id: positionId, polls_closed_at: iso(Date.now() - DAY) })];
        h.db.tables.government_election_candidates = winners.map((u, i) => ({
            id: 300 + i, organization_id: ORG, election_id: 42, user_id: u, is_winner: true, withdrawn_at: null,
        }));
    };
    const certify = () => certifyElection(42, OFFICER, ORG).then(() => null, (e: unknown) => e as InstanceType<typeof RenderableDenial>);

    it('hand-seated first: the certify that would give a second chamber seat is refused BEFORE the call, in the officer\'s words', async () => {
        expect(await appoint(1, 101)).toBeNull();
        counted(5, [101]);
        const err = await certify();
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err?.clientCode).toBe('ONE_SEAT_PER_CHAMBER');
        expect(err?.message).toBe('A winner already holds another seat in this chamber. Void it with a reason, or end that seat first.');
        expect(rpcCalls()).toEqual([]);
        expect(h.db.tables.government_elections[0].status).toBe('Counted');
        expect(liveSeatsOf(101)).toHaveLength(1);
    });

    it('certified first: the hand seating into another chamber office is the 409', async () => {
        counted(5, [101]);
        expect(await certify()).toBeNull();
        expect(liveSeatsOf(101).map((s) => s.position_id)).toEqual([5]);
        expect((await appoint(1, 101))?.clientCode).toBe('ONE_SEAT_PER_CHAMBER');
        expect(liveSeatsOf(101)).toHaveLength(1);
    });

    it('a seating that races past the pre-check: the function\'s refusal is said in the same words (409)', async () => {
        counted(5, [101]);
        h.db.fail = (call) => (call.verb === 'rpc' && call.table === 'gov_certify_election' ? { code: 'P0001', message: 'one_seat_per_chamber' } : null);
        const err = await certify();
        expect(err?.clientCode).toBe('ONE_SEAT_PER_CHAMBER');
        expect(err?.httpStatus).toBe(409);
        expect(h.resolves).toEqual([]);
    });

    // Certify ends the seats it replaces before it seats the winners, so a full office or a winner already seated there
    // can only be a race: the officer is told to reload, never to void a good result.
    it.each(['office_full', 'already_holds'])('a race the function meets (%s) says reload, not void', async (rule) => {
        counted(5, [101]);
        h.db.fail = (call) => (call.verb === 'rpc' && call.table === 'gov_certify_election' ? { code: 'P0001', message: rule } : null);
        const err = await certify();
        expect(err?.httpStatus).toBe(409);
        expect(err?.message).toBe('The office changed while you certified it. Reload and try again.');
    });

    it('an abolished office is refused before the call', async () => {
        counted(5, [101]);
        h.db.tables.government_positions.find((p) => p.id === 5)!.archived_at = iso(Date.now() - DAY);
        const err = await certify();
        expect(err?.clientCode).toBe('OFFICE_ARCHIVED');
        expect(err?.message).toBe('This office was abolished. Void it with a reason.');
        expect(rpcCalls()).toEqual([]);
    });

    it('the winners are handed over in id order', async () => {
        counted(5, [103, 101]);
        expect(await certify()).toBeNull();
        expect(rpcCalls()[0].patch?.p_winner_user_ids).toEqual([101, 103]);
    });
});
