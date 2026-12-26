import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, iso, justiceSeed, installOpenCase, firstPick, OFFICE } from './fixtures/justiceDb';
import { makeInbox, type Inbox } from './fixtures/justiceInbox';

// =============================================================================
// The court's notices: each owed row with every path that resolves it, all of them quiet
// =============================================================================
// Opened (fyi, the parties less the one who brought it); your answer is due (the accused, pushed); your turn (the turn's
// holder); asked to be the advocate (the named member); a turn's time passed; judgment due (the bench). Each action row
// closes on every path the plan names: a statement in the turn, the bench proceeding past it, accept, decline, renamed, a
// judge leaving the bench, the case withdrawn or ended. Every write and every resolve sends no signal; the words are
// generic and link to the case.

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
const { addStatement, proceedPastTurn, nameAdvocate, answerAdvocacy } = await import('../lib/db/government/justice/hearing');
const { withdrawCase, onMemberGone } = await import('../lib/db/government/justice/lifecycle');
const { releaseBenchSeatsOf } = await import('../lib/db/government/justice/bench');
const { noticeProceedDue, CASE_NOTICE_TYPES: T } = await import('../lib/db/government/notices');

const HOUR = 3_600_000;
const member = (id: number) => ({ id, permissions: ['gov:view'] });
const ALLEGATION = 'Took the cargo and ran.';

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
    h.inbox = makeInbox();
});

async function openCourtDispute(): Promise<string> {
    h.db.tables.government_configs[0].justice_mode = 'court';
    return (await referCase(ORG, member(M.filer), {
        basis: 'party', targetUserId: M.accused, inGame: true, allegation: ALLEGATION,
    }, { rng: firstPick, now: new Date(NOW) })).caseId;
}
const say = (who: number, caseId: string, ms: number) => addStatement(ORG, member(who), { caseId, body: 'A statement.' }, { now: new Date(ms) });
const resolvedBy = (type: string, userId: number) => h.inbox.rows.filter((r) => r.type === type && r.userId === userId).map((r) => r.resolvedBy);

describe("each owed row is written with every path that resolves it, and nothing signals", () => {
    it('opening: the accused is told (never the one who brought it), and the one putting the case owes', async () => {
        const caseId = await openCourtDispute();
        expect(h.inbox.of(T.opened).map((r) => [r.userId, r.kind, r.category, r.push])).toEqual([[M.accused, 'fyi', 'about_me', true]]);
        expect(h.inbox.open(T.turn).map((r) => [r.userId, r.category, r.push])).toEqual([[M.filer, 'about_me', false]]);
        for (const r of h.inbox.rows) {
            expect(r.link).toBe(`?view=government&page=cases&case=${caseId}`);
            expect(r.sourceId).toBe(`case:${caseId}`);
            expect(`${r.title} ${r.body}`).not.toContain('cargo');
        }
    });

    it("a statement closes the turn's rows; the accused's answer is owed (pushed), then the reply, then (as the bench's turn opens) the judgment", async () => {
        const caseId = await openCourtDispute();
        await say(M.filer, caseId, NOW + HOUR);
        expect(resolvedBy(T.turn, M.filer)).toEqual([`user:${M.filer}`]);
        expect(h.inbox.open(T.answerDue).map((r) => [r.userId, r.push])).toEqual([[M.accused, true]]);
        await say(M.accused, caseId, NOW + 2 * HOUR);
        expect(resolvedBy(T.answerDue, M.accused)).toEqual([`user:${M.accused}`]);
        expect(h.inbox.open(T.turn).map((r) => r.userId)).toEqual([M.filer]);   // the reply
        await say(M.filer, caseId, NOW + 3 * HOUR);
        // The bench's own turn opening is when the judgment is due.
        expect(h.inbox.open(T.judgmentDue).map((r) => [r.userId, r.category])).toEqual([[M.j1, 'work']]);
        await say(M.j1, caseId, NOW + 4 * HOUR);
        expect(h.inbox.of(T.judgmentDue)).toHaveLength(1);                     // the bench speaking raises no second one
    });

    it('a turn whose time passed: the bench owes proceed-or-wait, closed by proceeding past it (or by the answer)', async () => {
        const caseId = await openCourtDispute();
        await say(M.filer, caseId, NOW + HOUR);
        await noticeProceedDue(ORG, caseId, [M.j1]);
        expect(h.inbox.open(T.proceedDue).map((r) => [r.userId, r.category])).toEqual([[M.j1, 'work']]);
        await proceedPastTurn(ORG, member(M.j1), { caseId, reason: 'No answer came.' }, { now: new Date(NOW + 100 * HOUR) });
        expect(resolvedBy(T.proceedDue, M.j1)).toEqual([`user:${M.j1}`]);
        expect(resolvedBy(T.answerDue, M.accused)).toEqual([`user:${M.j1}`]);

        // The answer closes it too.
        const other = await openCourtDisputeAgainst(M.complainant);
        await addStatement(ORG, member(M.officer2), { caseId: other, body: 'A statement.' }, { now: new Date(NOW + HOUR) });
        await noticeProceedDue(ORG, other, [M.j1]);
        await addStatement(ORG, member(M.complainant), { caseId: other, body: 'My answer.' }, { now: new Date(NOW + 200 * HOUR) });
        expect(h.inbox.open(T.proceedDue)).toEqual([]);
    });

    it('the advocate: asked; a new name closes the old ask (renamed); accept or decline closes their own', async () => {
        const caseId = await openCourtDispute();
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer, answersForMe: true });
        expect(h.inbox.open(T.advocateAsked).map((r) => [r.userId, r.category])).toEqual([[M.officer, 'about_me']]);
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer2 });
        expect(resolvedBy(T.advocateAsked, M.officer)).toEqual(['system:renamed']);
        await answerAdvocacy(ORG, member(M.officer2), { caseId, accept: false });
        expect(resolvedBy(T.advocateAsked, M.officer2)).toEqual([`user:${M.officer2}`]);
        // Asked and nobody accepted: the bench may ask someone; they accept.
        await nameAdvocate(ORG, member(M.j1), { caseId, memberId: M.senator });
        await answerAdvocacy(ORG, member(M.senator), { caseId, accept: true });
        expect(resolvedBy(T.advocateAsked, M.senator)).toEqual([`user:${M.senator}`]);
    });

    it("a judge leaving the bench closes their judgment row; the judge drawn in their place owes it", async () => {
        const caseId = await openCourtDispute();
        for (const [who, ms] of [[M.filer, 1], [M.accused, 2], [M.filer, 3], [M.j1, 4]] as const) await say(who, caseId, NOW + ms * HOUR);
        expect(h.inbox.open(T.judgmentDue).map((r) => r.userId)).toEqual([M.j1]);
        Object.assign(rowsWhere(h.db, 'government_position_holders', { user_id: M.j1, position_id: OFFICE.judging })[0], { ended_at: iso(NOW + 5 * HOUR) });
        await releaseBenchSeatsOf(ORG, [M.j1], 'seat_ended', { rng: firstPick, now: new Date(NOW + 6 * HOUR) });
        expect(resolvedBy(T.judgmentDue, M.j1)).toEqual(['system:withdrawn']);
        expect(h.inbox.open(T.judgmentDue).map((r) => r.userId)).toEqual([M.j2]);
    });

    it('the case withdrawn closes every owed row (system:withdrawn); the member gone closes them (system:closed)', async () => {
        const caseId = await openCourtDispute();
        await say(M.filer, caseId, NOW + HOUR);
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer });
        expect(h.inbox.open().length).toBe(2);
        await withdrawCase(ORG, member(M.filer), { caseId, reason: 'We settled it.' });
        expect(h.inbox.open()).toEqual([]);
        expect(new Set(h.inbox.rows.filter((r) => r.kind === 'action').map((r) => r.resolvedBy))).toEqual(new Set([`user:${M.filer}`, 'system:withdrawn']));

        const other = await openCourtDisputeAgainst(M.complainant);
        expect(h.inbox.open().length).toBe(1);
        await onMemberGone(ORG, M.complainant);
        expect(h.inbox.open()).toEqual([]);
        expect(h.inbox.rows.filter((r) => r.sourceId === `case:${other}` && r.kind === 'action').map((r) => r.resolvedBy)).toEqual(['system:closed']);
    });

    it('every write and every resolve is quiet: no signal names who is in a case', async () => {
        const caseId = await openCourtDispute();
        await say(M.filer, caseId, NOW + HOUR);
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer });
        await answerAdvocacy(ORG, member(M.officer), { caseId, accept: true });
        await noticeProceedDue(ORG, caseId, [M.j1]);
        await withdrawCase(ORG, member(M.filer), { caseId, reason: 'We settled it.' });
        expect(h.inbox.signals.length).toBeGreaterThan(6);
        expect(new Set(h.inbox.signals)).toEqual(new Set(['none']));
    });
});

async function openCourtDisputeAgainst(accused: number): Promise<string> {
    h.db.tables.government_configs[0].justice_mode = 'court';
    return (await referCase(ORG, member(M.officer2), {
        basis: 'party', targetUserId: accused, inGame: true, allegation: ALLEGATION,
    }, { rng: firstPick, now: new Date(NOW) })).caseId;
}
