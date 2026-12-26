import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// The repeal reason, on the writers
// =============================================================================
// The direct repeal (gov:repeal_legislation) keeps its required reason on the act. A repeal by a passed bill leaves it
// NULL (the bill is the reason). EVERY write that puts an act back in force clears the reason with repealed_at (023's
// CHECK refuses a reason on an act in force). The take-back after ACT_NOT_MARKED undoes only the bill's own decision and
// leaves the act it names as it was. A write that only clears the reason goes again without it, and the direct repeal
// refuses in words with nothing written.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));

const legislation = await import('../lib/db/government/legislation');
const { REPEAL_CLEARED } = await import('../lib/db/government/repealReason');
const { RenderableDenial } = await import('../lib/errors');
const { GOV_REASON_MAX } = await import('../lib/governmentClock');
const { EXPORT_COLUMNS } = await import('../lib/db/exportColumns');

// The fake database has no CHECKs, so the file's own is parsed (its bound, the blank test, the repealed_at tie) and every
// test in this file ends by asking it of every government_legislation row.
const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const ORG = 'org-1';
const SENATOR = 101;
const PRESIDENT = 102;
const bill = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Act ${id}`, status: 'Passed', author_id: SENATOR, parent_legislation_id: null, parent_action: null,
    repealed_at: null, repealed_by_legislation_id: null, repeal_reason: null, ...over,
});

beforeEach(() => {
    h.db = makeGovDb({
        users: [{ id: SENATOR, organization_id: ORG }, { id: PRESIDENT, organization_id: ORG }],
        government_positions: [
            { id: 1, organization_id: ORG, name: 'Senate', archived_at: null, can_propose_legislation: true, can_vote_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false },
            { id: 2, organization_id: ORG, name: 'President', archived_at: null, can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: true, can_call_elections: false, can_issue_orders: false },
        ],
        government_position_holders: [
            { id: 11, organization_id: ORG, position_id: 1, user_id: SENATOR, ended_at: null, term_ends_at: null },
            { id: 12, organization_id: ORG, position_id: 2, user_id: PRESIDENT, ended_at: null, term_ends_at: null },
        ],
        government_legislation: [bill(1), bill(4)],
        government_legislation_votes: [],
    });
});

afterEach(() => {
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
const row = (id: number) => h.db.tables.government_legislation.find((b) => b.id === id) as Row;
const stampVotes = () => { for (const v of h.db.tables.government_legislation_votes) v.cast_at ??= new Date(Date.now() - 1000).toISOString(); };

async function passBill(data: Record<string, unknown>): Promise<number> {
    const created = await legislation.createLegislation({ title: 'A bill', body: '', userId: SENATOR, ...data } as never, ORG);
    const id = Number(created?.id);
    row(id).status = 'Voting';
    await legislation.castLegislationVote(id, SENATOR, 1, 'for', ORG);
    stampVotes();
    expect(await legislation.concludeLegislationVote(id, ORG)).toMatchObject({ status: 'Passed' });
    return id;
}

/** Every UPDATE of a bill that puts an act back in force (repealed_at cleared): what it wrote. */
const restorations = () => h.db.writes('government_legislation')
    .filter((c) => c.verb === 'update' && c.patch && 'repealed_at' in c.patch && c.patch.repealed_at === null)
    .map((c) => c.patch as Row);

describe('the direct repeal keeps its reason', () => {
    it('stores the reason, trimmed, on the act it took out of force', async () => {
        await legislation.repealLegislation(1, null, ORG, '  The lane is quiet now.  ');
        expect(row(1)).toMatchObject({ status: 'Repealed', repeal_reason: 'The lane is quiet now.', repealed_by_legislation_id: null });
        expect(typeof row(1).repealed_at).toBe('string');
    });

    it('with the repealing act named, the reason is kept beside it', async () => {
        await legislation.repealLegislation(1, 4, ORG, 'Replaced by the new act.');
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: 4, repeal_reason: 'Replaced by the new act.' });
    });

    it('a repeal by a passed bill carries no reason of its own (the bill is the reason)', async () => {
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id, repeal_reason: null });
        const write = h.db.writes('government_legislation').find((c) => c.verb === 'update' && c.patch?.status === 'Repealed');
        expect(write?.patch).toMatchObject({ repeal_reason: null });
    });
});

describe('every path that puts an act back in force clears the reason with repealed_at', () => {
    it('a veto that undoes a repeal by its act clears the reason a direct repeal recorded under that act', async () => {
        // The repealing bill passes (repealing act 1), and gov:manage had also recorded a reason for it under that act.
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        row(1).repeal_reason = 'Recorded by hand.';
        expect(await legislation.vetoLegislation(id, PRESIDENT, 'Too soon.', ORG)).toMatchObject({ status: 'Vetoed' });
        expect(row(1)).toMatchObject({ status: 'Passed', repealed_at: null, repealed_by_legislation_id: null, repeal_reason: null });
        expect(restorations().length).toBeGreaterThan(0);
    });

    it('no write ever clears repealed_at and keeps the reason (the shape every restoration takes)', async () => {
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        await legislation.vetoLegislation(id, PRESIDENT, 'No.', ORG);
        for (const patch of restorations()) expect(patch).toMatchObject(REPEAL_CLEARED);
        expect(REPEAL_CLEARED).toEqual({ repealed_at: null, repealed_by_legislation_id: null, repeal_reason: null });
    });

    it('the take-back after ACT_NOT_MARKED undoes only the bill\'s own decision: the act and its reason stay as they were', async () => {
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        row(1).repeal_reason = 'Recorded by hand.';
        h.db.fail = (call) => (call.table === 'government_legislation' && call.verb === 'update'
            && call.preds.some((p) => p.col === 'id' && p.val === 1) ? { code: 'PGRST000', message: 'down' } : null);
        const e = await refusal(legislation.vetoLegislation(id, PRESIDENT, 'No.', ORG));
        expect(e).toMatchObject({ clientCode: 'ACT_NOT_MARKED' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id, repeal_reason: 'Recorded by hand.' });
        expect(row(id)).toMatchObject({ status: 'Passed', vetoed_at: null });
        // The bill's own take-back never names repealed_at (it is not an act's restoration).
        const takeBack = h.db.writes('government_legislation').filter((c) => c.verb === 'update' && c.preds.some((p) => p.col === 'id' && p.val === id) && c.patch?.status === 'Passed' && c.patch.vetoed_at === null);
        expect(takeBack.length).toBe(1);
        expect(takeBack[0].patch).not.toHaveProperty('repealed_at');
    });
});

describe('A veto needs a reason', () => {
    it('the reason is kept on the bill, trimmed', async () => {
        const id = await passBill({});
        expect(await legislation.vetoLegislation(id, PRESIDENT, '  Too soon.  ', ORG)).toMatchObject({ status: 'Vetoed' });
        expect(row(id)).toMatchObject({ status: 'Vetoed', veto_reason: 'Too soon.', vetoed_by_id: PRESIDENT });
    });

    it('a reason of exactly the bound is kept', async () => {
        const id = await passBill({});
        const reason = 'r'.repeat(GOV_REASON_MAX);
        await legislation.vetoLegislation(id, PRESIDENT, reason, ORG);
        expect(row(id)).toMatchObject({ status: 'Vetoed', veto_reason: reason });
    });

    it('none, a blank one or one past the bound is refused in words (400), the bill still Passed, nothing written', async () => {
        const id = await passBill({});
        const writesBefore = h.db.writes('government_legislation').length;
        for (const reason of ['', '   ', undefined, 'r'.repeat(GOV_REASON_MAX + 1)]) {
            const e = await refusal(legislation.vetoLegislation(id, PRESIDENT, reason, ORG));
            expect(e).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ httpStatus: 400, clientCode: reason && reason.length > GOV_REASON_MAX ? 'REASON_TOO_LONG' : 'REASON_REQUIRED' });
            expect(e?.message).toBe(reason && reason.length > GOV_REASON_MAX ? legislation.VETO_WORDS.reasonTooLong : legislation.VETO_WORDS.reason);
        }
        expect(row(id).status).toBe('Passed');
        expect(row(id).veto_reason ?? null).toBeNull();
        expect(h.db.writes('government_legislation').length).toBe(writesBefore);
    });
});

describe('the writer agree on the reason (the CHECK is the last word, the writer refuses first, in words)', () => {

    it('the column is exported and typed (Row, Insert, Update) as genTypes writes it', () => {
        expect(EXPORT_COLUMNS.government_legislation.split(', ')).toContain('repeal_reason');
        const types = read('lib/database.types.ts');
        expect(types.match(/ {10}repeal_reason: string \| null\n {10}repealed_at: string \| null\n/g)).toHaveLength(1);
        expect(types.match(/ {10}repeal_reason\?: string \| null\n {10}repealed_at\?: string \| null\n/g)).toHaveLength(2);
    });
});

describe('a database (the column missing)', () => {
    const missing = { code: 'PGRST204', message: "Could not find the 'repeal_reason' column of 'government_legislation' in the schema cache" };
    const noColumn = () => {
        h.db.fail = (call) => (call.table === 'government_legislation' && call.verb === 'update' && call.patch && 'repeal_reason' in call.patch ? missing : null);
    };

    it('the direct repeal refuses in words (503) and writes nothing', async () => {
        noColumn();
        const before = { ...row(1) };
        const e = await refusal(legislation.repealLegislation(1, null, ORG, 'Obsolete.'));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'REPEAL_NOT_RECORDED', httpStatus: 503, message: legislation.REPEAL_NOT_RECORDED_WORDS });
        expect(row(1)).toEqual(before);
    });

    it('a repeal by a passed bill and a veto\'s restoration still go through, written without the column', async () => {
        noColumn();
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id });
        expect(await legislation.vetoLegislation(id, PRESIDENT, 'No.', ORG)).toMatchObject({ status: 'Vetoed' });
        expect(row(1)).toMatchObject({ status: 'Passed', repealed_at: null, repealed_by_legislation_id: null });
    });

    it('any other failure of a restoration is not mistaken for the missing column: the veto is taken back', async () => {
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        h.db.fail = (call) => (call.table === 'government_legislation' && call.verb === 'update'
            && call.preds.some((p) => p.col === 'id' && p.val === 1) ? { code: '42703', message: 'column "something_else" does not exist' } : null);
        expect(await refusal(legislation.vetoLegislation(id, PRESIDENT, 'No.', ORG))).toMatchObject({ clientCode: 'ACT_NOT_MARKED' });
        expect(row(1)).toMatchObject({ status: 'Repealed' });
    });
});
