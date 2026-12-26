import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, iso, justiceSeed, installOpenCase, firstPick, OFFICE } from './fixtures/justiceDb';
import { makeInbox, type Inbox } from './fixtures/justiceInbox';

// =============================================================================
// A judge whose seat ends is replaced by a recorded redraw
// =============================================================================
// A judge whose bench seat is no longer live leaves the bench (`seat_ended`), and the case draws the missing seat from the
// pool less recusal as the hearing stands now, less the parties and everyone who ever sat on it; the draw is recorded with
// its reason. A seat still live keeps its judge. With nobody left nothing is drawn and the case is still heard (the 30-day
// lapse protects the accused). Driven through the hook and through a real seat-end site (resigning the seat).

const h = vi.hoisted(() => ({
    db: null as unknown as GovDb,
    inbox: null as unknown as Inbox,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => h.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: () => Promise.resolve(),
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
        isGovernmentEnabled: async () => true,
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: (i: never) => h.inbox.notify(i),
    resolveNotifications: (i: never) => h.inbox.resolve(i),
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: async () => undefined,
    returnFromCourt: async () => undefined,
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map<number, string>(),
}));

const { referCase } = await import('../lib/db/government/justice/refer');
const { callMember } = await import('../lib/db/government/justice/hearing');
const { releaseBenchSeatsOf } = await import('../lib/db/government/justice/bench');
const { resignOffice } = await import('../lib/db/government/abolish');

const HOUR = 3_600_000;
const member = (id: number) => ({ id, permissions: ['gov:view'] });
const later = { rng: firstPick, now: new Date(NOW + 2 * HOUR) };

let caseId: string;
beforeEach(async () => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
    h.inbox = makeInbox();
    // A Tribunal hears the filer's dispute against the accused: j1, j2 and j3 sit (the lowest eligible).
    caseId = (await referCase(ORG, member(M.filer), {
        basis: 'party', targetUserId: M.accused, inGame: true, allegation: 'Took the cargo and ran.',
    }, { rng: firstPick, now: new Date(NOW) })).caseId;
});

const endSeat = (userId: number) => {
    for (const s of rowsWhere(h.db, 'government_position_holders', { user_id: userId, position_id: OFFICE.judging })) {
        Object.assign(s, { ended_at: iso(NOW + HOUR), end_reason: 'resigned' });
    }
};
const liveBench = () => rowsWhere(h.db, 'government_case_bench', { case_id: caseId }).filter((b) => b.left_at == null)
    .map((b) => b.member_id).sort();
const draws = () => rowsWhere(h.db, 'government_case_draws', { case_id: caseId });

describe('a judge whose seat ended is replaced by a recorded redraw', () => {
    it('the judge leaves (seat_ended), and draw 2 seats the next eligible judge by their own seat', async () => {
        expect(liveBench()).toEqual([M.j1, M.j2, M.j3]);
        endSeat(M.j2);
        expect(await releaseBenchSeatsOf(ORG, [M.j2], 'seat_ended', later)).toEqual([caseId]);
        const left = rowsWhere(h.db, 'government_case_bench', { case_id: caseId, member_id: M.j2 })[0];
        expect([left.left_reason, left.left_at]).toEqual(['seat_ended', iso(NOW + 2 * HOUR)]);
        expect(draws().map((d) => [d.draw_no, d.reason, d.eligible, d.drawn])).toEqual([
            [1, 'opening', [M.j1, M.j2, M.j3, M.j4, M.j5], [M.j1, M.j2, M.j3]],
            [2, 'seat_ended', [M.j4, M.j5], [M.j4]],
        ]);
        expect(liveBench()).toEqual([M.j1, M.j3, M.j4]);
        const seated = rowsWhere(h.db, 'government_case_bench', { case_id: caseId, member_id: M.j4 })[0];
        expect([seated.position_id, seated.holder_id, seated.draw_id]).toEqual([OFFICE.judging, 104, draws()[1].id]);
    });

    it('a judge whose seat is still live keeps it: nothing leaves, nothing is drawn', async () => {
        expect(await releaseBenchSeatsOf(ORG, [M.j1, M.j2], 'seat_ended', later)).toEqual([]);
        expect(liveBench()).toEqual([M.j1, M.j2, M.j3]);
        expect(draws()).toHaveLength(1);
    });

    it('the redraw keeps out whoever the hearing has related to the case since it opened (the member called)', async () => {
        await callMember(ORG, member(M.accused), { caseId, memberId: M.j4 });
        endSeat(M.j2);
        await releaseBenchSeatsOf(ORG, [M.j2], 'seat_ended', later);
        expect(draws()[1]).toEqual(expect.objectContaining({ eligible: [M.j5], drawn: [M.j5], reason: 'seat_ended' }));
        expect(liveBench()).toEqual([M.j1, M.j3, M.j5]);
    });

    it('nobody left to draw: no draw is recorded and the case is still heard, a judge short', async () => {
        endSeat(M.j2);
        endSeat(M.j4);
        endSeat(M.j5);
        await releaseBenchSeatsOf(ORG, [M.j2, M.j4, M.j5], 'seat_ended', later);
        expect(draws()).toHaveLength(1);
        expect(liveBench()).toEqual([M.j1, M.j3]);
        expect(rowsWhere(h.db, 'government_cases', { id: caseId })[0].state).toBe('hearing');
    });

    it('a judge who leaves a case never comes back to it, even with a seat again', async () => {
        endSeat(M.j2);
        await releaseBenchSeatsOf(ORG, [M.j2], 'seat_ended', later);
        h.db.tables.government_position_holders.push({ id: 120, organization_id: ORG, position_id: OFFICE.judging, user_id: M.j2, started_at: iso(NOW + 3 * HOUR), ended_at: null, term_ends_at: null });
        endSeat(M.j4);
        await releaseBenchSeatsOf(ORG, [M.j4], 'seat_ended', { rng: firstPick, now: new Date(NOW + 4 * HOUR) });
        expect(draws()[2]).toEqual(expect.objectContaining({ draw_no: 3, eligible: [M.j5], drawn: [M.j5] }));
    });

    it('through a real seat-end site: a judge who resigns the seat is replaced', async () => {
        await resignOffice(ORG, member(M.j3), OFFICE.judging);
        // The site draws with crypto.randomInt: one of the two eligible judges takes the seat.
        const redraw = draws()[1];
        expect(redraw).toEqual(expect.objectContaining({ reason: 'seat_ended', eligible: [M.j4, M.j5] }));
        expect(redraw.drawn).toHaveLength(1);
        expect(liveBench()).toEqual([M.j1, M.j2, (redraw.drawn as number[])[0]]);
    });
});

// The sweep: a judge drawn onto a Tribunal whose draft is up for signature owes a signature on it, told as that
// (case_sign_due), never a judgment of their own (case_judgment_due).
describe('a judge drawn onto a draft up for signature', () => {
    const JUDGMENT = '55555555-5555-4555-8555-555555555555';
    const toldTo = (userId: number) => h.inbox.rows.filter((r) => r.userId === userId).map((r) => r.type);

    it('is told the signature is due, not the judgment', async () => {
        const c = rowsWhere(h.db, 'government_cases', { id: caseId })[0];
        expect(c.mode).toBe('tribunal');
        c.turn = 99;
        (h.db.tables.government_judgments ??= []).push({ id: JUDGMENT, organization_id: ORG, case_id: caseId, version: 1, state: 'draft' });
        (h.db.tables.government_judgment_signatures ??= []).push({ id: 'sig-1', organization_id: ORG, judgment_id: JUDGMENT, version: 1, member_id: M.j1, kind: 'sign' });
        endSeat(M.j2);
        await releaseBenchSeatsOf(ORG, [M.j2], 'seat_ended', later);
        expect(liveBench()).toEqual([M.j1, M.j3, M.j4]);
        expect(toldTo(M.j4)).toContain('case_sign_due');
        expect(toldTo(M.j4)).not.toContain('case_judgment_due');
    });

    it('with no draft yet, the judgment is due from them as before', async () => {
        rowsWhere(h.db, 'government_cases', { id: caseId })[0].turn = 99;
        endSeat(M.j2);
        await releaseBenchSeatsOf(ORG, [M.j2], 'seat_ended', later);
        expect(toldTo(M.j4)).toContain('case_judgment_due');
        expect(toldTo(M.j4)).not.toContain('case_sign_due');
    });
});
