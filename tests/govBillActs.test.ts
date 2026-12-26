import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// Amend and repeal by act, and the direct repeal
// =============================================================================
// A bill that names a parent amends or repeals an act IN FORCE (Passed or Amended), and says which (none given reads as
// amends). When it PASSES it marks the parent: Amended, or Repealed by this act. A veto of that bill puts the parent back
// (a repeal by this act; an amendment when no other passed bill amends it). gov:repeal_legislation keeps its direct path:
// an act in force leaves force with a required reason and an optional repealing act of this org (never itself); anything
// else is a 409 in words, never a silent no-op.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb, resolves: [] as Array<{ sourceId?: string }> }));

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
    resolveNotifications: async (input: { sourceId?: string }) => { h.resolves.push(input); return 0; },
}));

const legislation = await import('../lib/db/government/legislation');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OTHER = 'org-2';
const SENATOR = 101;
const PRESIDENT = 102;
const bill = (id: number, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Act ${id}`, status: 'Passed', author_id: SENATOR, parent_legislation_id: null, parent_action: null,
    repealed_at: null, repealed_by_legislation_id: null, ...over,
});

beforeEach(() => {
    h.resolves = [];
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
        government_legislation: [
            bill(1),                                                     // an act in force
            bill(2, { status: 'Debate' }),                               // a bill in passage (not an act)
            bill(3, { status: 'Repealed' }),
            bill(4),                                                     // another act in force (a repealing act)
            bill(5, { status: 'Vetoed' }),                               // not in force
            bill(9, { organization_id: OTHER }),
        ],
        government_legislation_votes: [],
    });
});

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
const row = (id: number) => h.db.tables.government_legislation.find((b) => b.id === id) as Row;
/** The database stamps a vote's cast_at (DEFAULT now()); the fake does it here, a moment before the conclusion seals. */
const stampVotes = () => { for (const v of h.db.tables.government_legislation_votes) v.cast_at ??= new Date(Date.now() - 1000).toISOString(); };

async function passBill(data: Record<string, unknown>): Promise<number> {
    const created = await legislation.createLegislation({ title: 'Amending act', body: '', userId: SENATOR, ...data } as never, ORG);
    const id = Number(created?.id);
    row(id).status = 'Voting';
    await legislation.castLegislationVote(id, SENATOR, 1, 'for', ORG);
    stampVotes();
    expect(await legislation.concludeLegislationVote(id, ORG)).toMatchObject({ status: 'Passed' });
    return id;
}

describe('a bill that names a parent', () => {
    it('amends an act in force when it passes (no action given reads as amends)', async () => {
        const id = await passBill({ parentLegislationId: 1 });
        expect(row(id).parent_action).toBe('amends');
        expect(row(1).status).toBe('Amended');
    });

    it('repeals an act in force when it passes: Repealed, by this act', async () => {
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id });
        expect(row(1).repealed_at).not.toBeNull();
    });

    it('an amended act can be amended again, or repealed', async () => {
        await passBill({ parentLegislationId: 1 });
        const id = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id });
    });

    it('a parent that is not this org\'s (a row the create guard would refuse) is never touched when the bill passes', async () => {
        h.db.tables.government_legislation.push(bill(20, { status: 'Voting', parent_legislation_id: 9, parent_action: 'repeals' }));
        await legislation.castLegislationVote(20, SENATOR, 1, 'for', ORG);
        stampVotes();
        expect(await legislation.concludeLegislationVote(20, ORG)).toMatchObject({ status: 'Passed' });
        expect(h.db.tables.government_legislation.find((b) => b.id === 9)).toMatchObject({ status: 'Passed', repealed_by_legislation_id: null });
    });

    it('names only an act in force, of this org, with a known action: refused in words otherwise, nothing written', async () => {
        for (const [data, expected] of [
            [{ parentLegislationId: 2 }, 'PARENT_NOT_IN_FORCE'],
            [{ parentLegislationId: 3 }, 'PARENT_NOT_IN_FORCE'],
            [{ parentLegislationId: 1, parentAction: 'replaces' }, 'PARENT_ACTION_UNKNOWN'],
            [{ parentAction: 'repeals' }, 'PARENT_REQUIRED'],
        ] as const) {
            const e = await refusal(legislation.createLegislation({ title: 'x', body: '', userId: SENATOR, ...data } as never, ORG));
            expect(e, JSON.stringify(data)).toBeInstanceOf(RenderableDenial);
            expect(e).toMatchObject({ clientCode: expected, httpStatus: 409 });
        }
        const foreign = await refusal(legislation.createLegislation({ title: 'x', body: '', userId: SENATOR, parentLegislationId: 9 } as never, ORG));
        expect(foreign).toBeInstanceOf(SecurityDenial);
        expect(h.db.writes('government_legislation')).toEqual([]);
    });

    it('a failed bill marks nothing', async () => {
        const created = await legislation.createLegislation({ title: 'x', body: '', userId: SENATOR, parentLegislationId: 1, parentAction: 'repeals' } as never, ORG);
        const id = Number(created?.id);
        row(id).status = 'Voting';
        await legislation.castLegislationVote(id, SENATOR, 1, 'against', ORG);
        stampVotes();
        expect(await legislation.concludeLegislationVote(id, ORG)).toMatchObject({ status: 'Failed' });
        expect(row(1).status).toBe('Passed');
    });

    it('a veto puts the parent back: the repeal by this act undone; the amendment undone when no other passed bill amends it', async () => {
        const repealer = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(await legislation.vetoLegislation(repealer, PRESIDENT, 'No.', ORG)).toMatchObject({ status: 'Vetoed' });
        expect(row(1)).toMatchObject({ status: 'Passed', repealed_by_legislation_id: null, repealed_at: null });

        const a1 = await passBill({ parentLegislationId: 1 });
        const a2 = await passBill({ parentLegislationId: 1 });
        await legislation.vetoLegislation(a2, PRESIDENT, 'No.', ORG);
        expect(row(1).status).toBe('Amended');   // a1 still amends it
        await legislation.vetoLegislation(a1, PRESIDENT, 'No.', ORG);
        expect(row(1).status).toBe('Passed');
    });

    it('a veto of a bill that is not Passed changes nothing and tells nobody (null)', async () => {
        expect(await legislation.vetoLegislation(2, PRESIDENT, 'No.', ORG)).toBeNull();
        expect(row(2).status).toBe('Debate');
    });

    it('a vetoed repeal of an AMENDED act puts it back as Amended while a bill in force still amends it', async () => {
        await passBill({ parentLegislationId: 1 });
        expect(row(1).status).toBe('Amended');
        const repealer = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        expect(row(1).status).toBe('Repealed');
        await legislation.vetoLegislation(repealer, PRESIDENT, 'No.', ORG);
        expect(row(1)).toMatchObject({ status: 'Amended', repealed_by_legislation_id: null, repealed_at: null });
    });

    it('an amending bill that has itself since been amended is still in force: it keeps the act Amended', async () => {
        const a1 = await passBill({ parentLegislationId: 1 });
        await passBill({ parentLegislationId: a1 });          // a1 is now Amended, and still in force
        expect(row(a1).status).toBe('Amended');
        const a2 = await passBill({ parentLegislationId: 1 });
        await legislation.vetoLegislation(a2, PRESIDENT, 'No.', ORG);
        expect(row(1).status).toBe('Amended');
        const repealer = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        await legislation.vetoLegislation(repealer, PRESIDENT, 'No.', ORG);
        expect(row(1).status).toBe('Amended');
    });
});

// The bill's decision and its mark on the act are one decision: when the mark cannot be written, the decision is taken
// back and the officer is told in words, so the statute book never says more (or less) than happened.
describe('a decision whose act cannot be marked is taken back', () => {
    const failActWrites = (parentId: number) => {
        h.db.fail = (call) => (call.table === 'government_legislation' && call.verb === 'update'
            && call.preds.some((p) => p.col === 'id' && p.val === parentId) ? { code: 'PGRST000', message: 'down' } : null);
    };

    it('a passed repeal whose act cannot be marked: refused in words, the bill back in Voting, the act still in force', async () => {
        const created = await legislation.createLegislation({ title: 'Repealing act', body: '', userId: SENATOR, parentLegislationId: 1, parentAction: 'repeals' } as never, ORG);
        const id = Number(created?.id);
        row(id).status = 'Voting';
        await legislation.castLegislationVote(id, SENATOR, 1, 'for', ORG);
        stampVotes();
        h.resolves = [];
        failActWrites(1);
        const e = await refusal(legislation.concludeLegislationVote(id, ORG));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'ACT_NOT_MARKED', httpStatus: 503, message: 'The act this bill names could not be updated, so nothing was decided. Try again.' });
        expect(row(id)).toMatchObject({ status: 'Voting', passed_at: null, voting_end: null });
        expect(row(1).status).toBe('Passed');
        // The vote is still open, so nobody's owed vote was closed.
        expect(h.resolves).toEqual([]);
        // Once the act can be written, the same conclusion goes through.
        h.db.fail = () => null;
        expect(await legislation.concludeLegislationVote(id, ORG)).toMatchObject({ status: 'Passed' });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: id });
    });

    it('a veto whose act cannot be put back: refused in words, the bill still Passed, the act still Repealed by it', async () => {
        const repealer = await passBill({ parentLegislationId: 1, parentAction: 'repeals' });
        failActWrites(1);
        const e = await refusal(legislation.vetoLegislation(repealer, PRESIDENT, 'No.', ORG));
        expect(e).toMatchObject({ clientCode: 'ACT_NOT_MARKED', httpStatus: 503 });
        expect(row(repealer)).toMatchObject({ status: 'Passed', vetoed_at: null, vetoed_by_id: null, veto_reason: null });
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: repealer });
    });
});

describe('the direct repeal (gov:repeal_legislation)', () => {
    it('takes an act in force out of force, with the repealing act when named', async () => {
        expect(await legislation.repealLegislation(1, null, ORG, 'Superseded by the new charter.')).toMatchObject({ id: 1, status: 'Repealed' });
        expect(row(1).repealed_by_legislation_id).toBeNull();
    });

    it('an amended act is in force too', async () => {
        row(1).status = 'Amended';
        await legislation.repealLegislation(1, 4, ORG, 'Replaced.');
        expect(row(1)).toMatchObject({ status: 'Repealed', repealed_by_legislation_id: 4 });
    });

    it('the repealing act, when named, is an act in force: a bill in passage or a vetoed one is refused in words', async () => {
        for (const repealer of [2, 3, 5]) {
            expect(await refusal(legislation.repealLegislation(1, repealer, ORG, 'Replaced.'))).toMatchObject({
                clientCode: 'REPEALER_NOT_IN_FORCE', httpStatus: 409, message: 'The repealing act must be an act in force.',
            });
        }
        expect(row(1).status).toBe('Passed');
        expect(h.db.writes('government_legislation')).toEqual([]);
    });

    it('a reason is required, and refused (never cut) past 500: a bad request (400), as for a revoke', async () => {
        for (const reason of [undefined, '', '  ']) {
            expect(await refusal(legislation.repealLegislation(1, null, ORG, reason))).toMatchObject({ clientCode: 'REASON_REQUIRED', httpStatus: 400, message: 'Give a reason for repealing it.' });
        }
        expect(await refusal(legislation.repealLegislation(1, null, ORG, 'x'.repeat(501)))).toMatchObject({ clientCode: 'REASON_TOO_LONG', httpStatus: 400 });
        expect(row(1).status).toBe('Passed');
    });

    it('a bill not in force is a 409 in words; an act cannot repeal itself; another org\'s act is a cross-org denial', async () => {
        expect(await refusal(legislation.repealLegislation(2, null, ORG, 'x'))).toMatchObject({ clientCode: 'NOT_IN_FORCE', httpStatus: 409, message: 'Only an act in force can be repealed.' });
        expect(await refusal(legislation.repealLegislation(3, null, ORG, 'x'))).toMatchObject({ clientCode: 'NOT_IN_FORCE' });
        expect(await refusal(legislation.repealLegislation(1, 1, ORG, 'x'))).toMatchObject({ clientCode: 'REPEAL_SELF' });
        expect(await refusal(legislation.repealLegislation(9, null, ORG, 'x'))).toBeInstanceOf(SecurityDenial);
        expect(await refusal(legislation.repealLegislation(1, 9, ORG, 'x'))).toBeInstanceOf(SecurityDenial);
        expect(row(1).status).toBe('Passed');
        expect(h.db.tables.government_legislation.find((b) => b.id === 9)?.status).toBe('Passed');
    });
});

// Drop bindDocMediaToSaver (or the LEGISLATION_MEDIA folder) from createLegislation, updateLegislation or createMotion, and a
// picture of ours copied from a page the author could read (another member's upload, a wiki page's) is kept, then signed for
// every reader of the bill.
describe('A bill and a motion keep only their own pictures', () => {
    const key = (folder: string, uploader: number | null, n: number) => `org/${ORG}/${folder}/${uploader === null ? '' : `${uploader}-`}aaaaaaaa-0000-4000-8000-00000000000${n}.webp`;
    // The editor sends each picture as its signed address (the sanitiser drops a bare key); the row stores the key.
    const signed = (k: string) => `https://proj.supabase.co/storage/v1/object/sign/org-media/${k}?token=t`;
    const doc = (srcs: string[]) => ({ type: 'doc', content: srcs.map((src) => ({ type: 'image', attrs: { src: signed(src) } })) });
    const srcsOf = (d: unknown) => ((d as { content?: Array<{ attrs: { src: string } }> })?.content ?? []).map((n) => n.attrs.src);
    const MINE = key('legislation', SENATOR, 1);
    const MINE_TOO = key('legislation', SENATOR, 2);
    const COPIED = [key('legislation', PRESIDENT, 3), key('legislation', null, 4), key('wiki', SENATOR, 5), key('government', SENATOR, 6)];

    it("a bill's author keeps their own uploads; another's, an unnamed one and another folder's are dropped; an edit keeps the bill's own", async () => {
        const created = await legislation.createLegislation({ title: 'Pictured act', body: doc([MINE, MINE_TOO, ...COPIED]), userId: SENATOR } as never, ORG);
        const id = Number(created?.id);
        expect(srcsOf(row(id).body)).toEqual([MINE, MINE_TOO]);
        row(id).status = 'Draft';
        row(id).author_id = SENATOR;
        // The bill's own key stays though another member uploaded it once it is on the bill; a new copied one is dropped.
        row(id).body = { type: 'doc', content: [MINE, COPIED[0]].map((src) => ({ type: 'image', attrs: { src } })) };
        await legislation.updateLegislation(id, { body: doc([MINE, COPIED[0], COPIED[1]]) } as never, ORG, SENATOR);
        expect(srcsOf(row(id).body)).toEqual([MINE, COPIED[0]]);
    });

    it("a motion's mover keeps their own upload and nothing copied", async () => {
        h.db.tables.government_motions = [];
        await legislation.createMotion({ title: 'Pictured motion', description: doc([MINE, ...COPIED]) } as never, ORG, { id: SENATOR, permissions: ['gov:manage'] });
        expect(srcsOf(h.db.tables.government_motions[0].description)).toEqual([MINE]);
    });
});
