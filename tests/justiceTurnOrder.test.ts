import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, ALLY_ORG, NOW, DAY, M, iso, justiceSeed, installOpenCase, firstPick } from './fixtures/justiceDb';
import { makeInbox, type Inbox } from './fixtures/justiceInbox';

// =============================================================================
// The hearing's turns
// =============================================================================
// Only the turn's holder speaks, and out of turn is refused in words saying whose turn it is, with nothing written. A
// statement ends its turn and opens the next for at least 72 hours (the accused's answer from the end of a recorded away).
// A due is never a timeout: nothing moves a turn by itself and the holder may still speak late; only the live bench moves
// past a turn, after its due, as a proceed statement it signs.

const h = vi.hoisted(() => ({
    db: null as unknown as GovDb,
    inbox: null as unknown as Inbox,
    away: new Map<number, string>(),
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
    readAwayUntil: async () => h.away,
}));

const { referCase } = await import('../lib/db/government/justice/refer');
const { addStatement, proceedPastTurn, editStatement, callMember, nameAdvocate, answerAdvocacy, setHearingClosed } = await import('../lib/db/government/justice/hearing');

const HOUR = 3_600_000;
const member = (id: number, permissions: string[] = ['gov:view']) => ({ id, permissions });
const at = (ms: number) => ({ now: new Date(ms) });
type Refusal = { clientCode?: string; httpStatus?: number; message: string };
const refusal = async (p: Promise<unknown>): Promise<Refusal> => {
    try {
        await p;
    } catch (e) {
        return e as Refusal;
    }
    throw new Error('expected a refusal');
};

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
    h.inbox = makeInbox();
    h.away = new Map();
});

/** A member dispute the filer brings against the accused, in this mode; the bench is the lowest eligible judges. */
async function openDispute(mode: 'court' | 'tribunal'): Promise<string> {
    h.db.tables.government_configs[0].justice_mode = mode;
    const opened = await referCase(ORG, member(M.filer), {
        basis: 'party', targetUserId: M.accused, inGame: true, allegation: 'Took the cargo and ran.',
    }, { rng: firstPick, now: new Date(NOW) });
    return opened.caseId;
}
const theCase = (id: string) => rowsWhere(h.db, 'government_cases', { id })[0];
const statements = (caseId: string) => rowsWhere(h.db, 'government_case_statements', { case_id: caseId });
const say = (who: number, caseId: string, body: string, ms: number) => addStatement(ORG, member(who), { caseId, body }, at(ms));

describe('only the turn holder speaks', () => {
    it('out of turn is refused in words saying whose turn it is, and writes nothing', async () => {
        const caseId = await openDispute('court');
        for (const who of [M.accused, M.j1, M.senator]) {
            const r = await refusal(say(who, caseId, 'My side.', NOW + HOUR));
            expect(r.clientCode).toBe('NOT_YOUR_TURN');
            expect(r.httpStatus).toBe(409);
            expect(r.message).toBe("It's not your turn. Waiting on: the one putting the case.");
        }
        expect(statements(caseId)).toHaveLength(0);
        expect(theCase(caseId).turn).toBe(1);

        const out = await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        expect(out.turn).toBe(1);
        expect(statements(caseId)).toEqual([expect.objectContaining({ author_id: M.filer, role: 'case', turn: 1, body: 'They took the cargo.' })]);
        expect(theCase(caseId).turn).toBe(2);
        // The putter's turn is over: the member's answer is awaited.
        expect((await refusal(say(M.filer, caseId, 'And another thing.', NOW + 2 * HOUR))).message).toBe("It's not your turn. Waiting on: the member's answer.");
    });

    it('two statements in one turn at once: one lands, the other is out of turn', async () => {
        const caseId = await openDispute('court');
        const results = await Promise.allSettled([say(M.filer, caseId, 'First.', NOW + HOUR), say(M.filer, caseId, 'Second.', NOW + HOUR)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason as Refusal).clientCode).toBe('NOT_YOUR_TURN');
        expect(statements(caseId)).toHaveLength(1);
        expect(theCase(caseId).turn).toBe(2);
    });

    it("the accused's advocate answers for them only once accepted and asked to; a Tribunal has none", async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer, answersForMe: true });
        expect((await refusal(say(M.officer, caseId, 'For the member.', NOW + 2 * HOUR))).clientCode).toBe('NOT_YOUR_TURN');
        await answerAdvocacy(ORG, member(M.officer), { caseId, accept: true });
        await say(M.officer, caseId, 'For the member.', NOW + 2 * HOUR);
        expect(statements(caseId)[1]).toEqual(expect.objectContaining({ author_id: M.officer, role: 'advocate', turn: 2 }));

        const tribunal = await openTribunalOnAnother();
        expect((await refusal(nameAdvocate(ORG, member(M.officer2), { caseId: tribunal, memberId: M.officer }))).clientCode).toBe('NO_ADVOCATE');
    });

    it("a call adds the called member's turn; one call, never a judge, and only before the answer is in", async () => {
        const caseId = await openDispute('tribunal');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        expect((await refusal(callMember(ORG, member(M.filer), { caseId, memberId: M.complainant }))).clientCode).toBe('NOT_ACCUSED');
        expect((await refusal(callMember(ORG, member(M.accused), { caseId, memberId: M.j1 }))).clientCode).toBe('CANT_BE_NAMED');
        await callMember(ORG, member(M.accused), { caseId, memberId: M.complainant });
        expect((await refusal(callMember(ORG, member(M.accused), { caseId, memberId: M.officer }))).clientCode).toBe('ALREADY_CALLED');
        await say(M.accused, caseId, 'I was not there.', NOW + 2 * HOUR);
        expect((await refusal(say(M.accused, caseId, 'Again.', NOW + 3 * HOUR))).message).toBe("It's not your turn. Waiting on: the member called.");
        await say(M.complainant, caseId, 'They were there.', NOW + 3 * HOUR);
        expect(statements(caseId).map((s) => [s.author_id, s.role, s.turn])).toEqual([
            [M.filer, 'case', 1], [M.accused, 'member', 2], [M.complainant, 'called', 3],
        ]);
        expect(theCase(caseId).turn).toBe(4);
        expect((await refusal(say(M.j1, caseId, 'A question.', NOW + 4 * HOUR))).message).toBe("It's not your turn. Waiting on: the judgment.");

        // Once the answer is in, it is too late to call anyone.
        const other = await openTribunalOnAnother();
        await say(M.officer2, other, 'They blocked the hangar.', NOW + HOUR);
        await say(M.complainant, other, 'I did not.', NOW + 2 * HOUR);
        expect((await refusal(callMember(ORG, member(M.complainant), { caseId: other, memberId: M.officer }))).clientCode).toBe('ANSWER_GIVEN');
        expect(theCase(other).called_id).toBeNull();
    });
});

/** A second hearing (a Tribunal) about another member, brought by officer2 against filer. */
async function openTribunalOnAnother(): Promise<string> {
    h.db.tables.government_configs[0].justice_mode = 'tribunal';
    const opened = await referCase(ORG, member(M.officer2), {
        basis: 'party', targetUserId: M.complainant, inGame: true, allegation: 'Blocked the hangar.',
    }, { rng: firstPick, now: new Date(NOW) });
    return opened.caseId;
}

describe('each turn lasts at least 72 hours', () => {
    it("the next turn is due 72 hours after it opens, and the accused's answer clock with it", async () => {
        const caseId = await openDispute('court');
        expect(theCase(caseId).turn_due_at).toBe(iso(NOW + 72 * HOUR)); // gov_open_case's (the fixture models 029)
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        expect(theCase(caseId).turn_due_at).toBe(iso(NOW + HOUR + 72 * HOUR));
        expect(theCase(caseId).answer_due_at).toBe(iso(NOW + HOUR + 72 * HOUR));
        await say(M.accused, caseId, 'I was not there.', NOW + 5 * HOUR);
        expect(theCase(caseId).turn_due_at).toBe(iso(NOW + 5 * HOUR + 72 * HOUR));
        // The reply's turn moves the turn clock only; the answer clock stays the answer's.
        expect(theCase(caseId).answer_due_at).toBe(iso(NOW + HOUR + 72 * HOUR));
    });

    it("the accused's answer starts after a recorded away ends, never before delivery", async () => {
        h.away = new Map([[M.accused, '2026-10-25']]);
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        expect(theCase(caseId).turn_due_at).toBe('2026-10-29T00:00:00.000Z');
        // An away that ended before delivery does not shorten the window.
        h.away = new Map([[M.accused, '2026-10-01']]);
        const other = await openTribunalOnAnother();
        await say(M.officer2, other, 'They blocked it.', NOW + HOUR);
        expect(theCase(other).turn_due_at).toBe(iso(NOW + HOUR + 72 * HOUR));
    });
});

describe('the bench proceeds past a turn, attributed, and never a timeout', () => {
    it('before the due the bench is refused; after it, a proceed statement signed by the judge moves the hearing on', async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        const due = NOW + HOUR + 72 * HOUR;
        const early = await refusal(proceedPastTurn(ORG, member(M.j1), { caseId, reason: 'No answer came.' }, at(due - 1)));
        expect([early.clientCode, early.httpStatus]).toEqual(['TURN_OPEN', 409]);
        const notBench = await refusal(proceedPastTurn(ORG, member(M.filer), { caseId, reason: 'Move on.' }, at(due + 1)));
        expect([notBench.clientCode, notBench.httpStatus]).toEqual(['NOT_BENCH', 403]);
        expect(statements(caseId)).toHaveLength(1);

        await proceedPastTurn(ORG, member(M.j1), { caseId, reason: 'No answer came.' }, at(due + 1));
        expect(statements(caseId)[1]).toEqual(expect.objectContaining({ author_id: M.j1, role: 'proceed', turn: 2, body: 'No answer came.' }));
        expect(theCase(caseId).turn).toBe(3);
        expect(theCase(caseId).turn_due_at).toBe(iso(due + 1 + 72 * HOUR));
    });

    it('long past the due nothing has moved, and the holder may still speak', async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        const late = NOW + 10 * DAY;
        expect(theCase(caseId).turn).toBe(2);
        await say(M.accused, caseId, 'Late, but here.', late);
        expect(statements(caseId)[1]).toEqual(expect.objectContaining({ author_id: M.accused, role: 'member', turn: 2 }));
        expect(theCase(caseId).turn).toBe(3);
    });
});

describe('a statement, and who may touch the case', () => {
    it('its author may change its text for 15 minutes; nobody else ever', async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        // The row store numbers its rows; 029 gives a statement a uuid and stamps created_at.
        const statementId = '77777777-7777-4777-8777-777777777777';
        Object.assign(statements(caseId)[0], { id: statementId, created_at: iso(NOW + HOUR) });
        await editStatement(ORG, member(M.filer), { statementId, body: 'They took all the cargo.' }, at(NOW + HOUR + 14 * 60_000));
        expect(statements(caseId)[0].body).toBe('They took all the cargo.');
        const late = await refusal(editStatement(ORG, member(M.filer), { statementId, body: 'Again.' }, at(NOW + HOUR + 16 * 60_000)));
        expect(late.clientCode).toBe('EDIT_WINDOW');
        const other = await refusal(editStatement(ORG, member(M.accused), { statementId, body: 'Not mine.' }, at(NOW + HOUR + 60_000)));
        expect([other.clientCode, other.httpStatus]).toEqual(['CASE_GONE', 404]);
        expect(statements(caseId)[0].body).toBe('They took all the cargo.');
    });

    it('a missing, foreign or closed-to-you case is ONE 404', async () => {
        const caseId = await openDispute('court');
        h.db.tables.government_cases.push({ ...theCase(caseId), id: '99999999-9999-4999-8999-999999999999', organization_id: ALLY_ORG, subject_key: 'member:1' });
        await setHearingClosed(ORG, member(M.accused), { caseId, closed: true });
        const answers = await Promise.all([
            refusal(say(M.senator, caseId, 'Hello.', NOW + HOUR)),                                     // gov:view, closed hearing
            refusal(say(M.senator, '99999999-9999-4999-8999-999999999999', 'Hello.', NOW + HOUR)), // another org's
            refusal(say(M.senator, '88888888-8888-4888-8888-888888888888', 'Hello.', NOW + HOUR)), // none
            refusal(say(M.titled, 'not-a-case', 'Hello.', NOW + HOUR)),
        ]);
        for (const a of answers) expect([a.clientCode, a.httpStatus, a.message]).toEqual(['CASE_GONE', 404, 'That case is no longer available.']);
        // Only the accused holds the hearing switch.
        expect((await refusal(setHearingClosed(ORG, member(M.filer), { caseId, closed: false }))).clientCode).toBe('NOT_ACCUSED');
        expect(theCase(caseId).hearing_closed).toBe(true);
    });
});

// The sweep: a proceed's reason keeps its cap when edited, and the advocate's answer and the hearing switch land only on a
// case still being heard and not paused, as every other hearing writer's guarded update does.
describe('the writers hold the case as they read it', () => {
    /** The next update of the case finds it paused (Government switched off between the read and the write). */
    const pauseBeforeTheWrite = (caseId: string) => {
        const from = h.db.client.from.bind(h.db.client);
        h.db.client.from = ((t: string) => {
            const b = from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
            if (t !== 'government_cases') return b;
            const update = b.update;
            b.update = (patch: unknown) => { theCase(caseId).paused_at = iso(NOW); return update(patch); };
            return b;
        }) as typeof h.db.client.from;
    };

    it("a proceed's reason is edited within its own 500, never a statement's 8,000", async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        const due = NOW + HOUR + 72 * HOUR;
        await proceedPastTurn(ORG, member(M.j1), { caseId, reason: 'No answer came.' }, at(due + 1));
        const statementId = '66666666-6666-4666-8666-666666666666';
        Object.assign(statements(caseId)[1], { id: statementId, created_at: iso(due + 1) });
        const long = await refusal(editStatement(ORG, member(M.j1), { statementId, body: 'x'.repeat(501) }, at(due + 60_000)));
        expect([long.clientCode, long.httpStatus]).toEqual(['BAD_REASON', 400]);
        expect(statements(caseId)[1].body).toBe('No answer came.');
        await editStatement(ORG, member(M.j1), { statementId, body: 'No answer came in 72 hours.' }, at(due + 60_000));
        expect(statements(caseId)[1].body).toBe('No answer came in 72 hours.');
    });

    it("the advocate's answer is refused in words when the case is paused under it, and nothing is written", async () => {
        const caseId = await openDispute('court');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        await nameAdvocate(ORG, member(M.accused), { caseId, memberId: M.officer, answersForMe: true });
        pauseBeforeTheWrite(caseId);
        const paused = await refusal(answerAdvocacy(ORG, member(M.officer), { caseId, accept: true }));
        expect(paused.clientCode).toBe('JUSTICE_PAUSED');
        expect(theCase(caseId).advocate_state).toBe('asked');
    });

    it('the hearing switch is refused in words when the case is paused under it, and nothing is written', async () => {
        const caseId = await openDispute('court');
        pauseBeforeTheWrite(caseId);
        const paused = await refusal(setHearingClosed(ORG, member(M.accused), { caseId, closed: true }));
        expect(paused.clientCode).toBe('JUSTICE_PAUSED');
        expect(theCase(caseId).hearing_closed).toBe(false);
    });
});

// The sweep: a call that lands under the accused's answer (read before the call, written after it) never moves the hearing on
// a plan without the called member's turn: the move is keyed on the member called as read, and the answer is read again once
// and lands on the plan with the call.
describe('a call racing the answer', () => {
    it("the answer lands on the plan with the call: the called member's turn opens with its due and they are told", async () => {
        const caseId = await openDispute('tribunal');
        await say(M.filer, caseId, 'They took the cargo.', NOW + HOUR);
        const from = h.db.client.from.bind(h.db.client);
        let landed = false;
        h.db.client.from = ((t: string) => {
            const b = from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
            if (t !== 'government_cases' || landed) return b;
            const update = b.update;
            // The call lands between the answer's read and its move.
            b.update = (patch: unknown) => { landed = true; theCase(caseId).called_id = M.officer; return update(patch); };
            return b;
        }) as typeof h.db.client.from;
        await say(M.accused, caseId, 'I paid for it.', NOW + 2 * HOUR);
        const c = theCase(caseId);
        expect(c.turn).toBe(3);
        expect(c.turn_due_at).not.toBeNull();
        expect(h.inbox.rows.filter((r) => r.userId === M.officer).map((r) => r.type)).toContain('case_turn');
        expect(statements(caseId).filter((s) => s.author_id === M.accused)).toHaveLength(1);
    });
});
