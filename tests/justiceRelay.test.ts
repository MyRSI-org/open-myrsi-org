// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The court's relay (lib/db/government/justice/relay.ts)
// =============================================================================
// `government_update` on the STAFF channel: `{ kind: 'case', id }` for a write to an open hearing, `{ kind: 'case' }` with
// NO id for a closed one (a gov:view holder outside a closed hearing never learns its id), `{ kind: 'judgment', id }` on
// entry, appeal and every action answered, again without the id when its hearing was closed. The client's relay keeps
// both kinds (lib/governmentRealtime.ts), so a forged payload's other fields never reach a page.

const casts = vi.hoisted(() => [] as Array<{ event: string; payload: Record<string, unknown> }>);

vi.mock('../lib/db/common', async (o) => ({
    ...(await import('./fixtures/judgmentWorld')).mockCommon(await o()),
    broadcastToOrg: (_org: string, event: string, payload: Record<string, unknown>) => { casts.push({ event, payload }); return Promise.resolve(); },
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const { J, ORG, NOW, M, BODY, resetJudgmentWorld, seedCase, caseRow, judge, tracker } = await import('./fixtures/judgmentWorld');
const { addStatement, setHearingClosed } = await import('../lib/db/government/justice/hearing');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { answerSanctionAction } = await import('../lib/db/sanctions');
const { governmentUpdateDetail, GOVERNMENT_UPDATE_KINDS } = await import('../lib/governmentRealtime');

const gov = () => casts.filter((c) => c.event === 'government_update').map((c) => c.payload);
const at = { now: new Date(NOW), rng: () => 0 };

beforeEach(() => {
    resetJudgmentWorld();
    casts.length = 0;
});

describe('a write to a hearing', () => {
    it("an open hearing's statement relays the case's id; a closed one's relays the kind alone", async () => {
        const open = seedCase({ mode: 'tribunal', turn: 2 });
        await addStatement(ORG, judge(M.accused), { caseId: open, body: 'I did not take it.' }, at);
        expect(gov()).toEqual([{ kind: 'case', id: open }]);

        casts.length = 0;
        const closed = seedCase({ mode: 'tribunal', turn: 2 });
        caseRow(closed).hearing_closed = true;
        await addStatement(ORG, judge(M.accused), { caseId: closed, body: 'I did not take it.' }, at);
        expect(gov()).toEqual([{ kind: 'case' }]);
    });

    it('closing the hearing relays no id from that write on', async () => {
        const caseId = seedCase({ mode: 'tribunal', turn: 2 });
        await setHearingClosed(ORG, judge(M.accused), { caseId, closed: true });
        expect(gov()).toEqual([{ kind: 'case' }]);
    });
});

describe('a judgment', () => {
    it("its entry relays the case and the judgment by id; a closed hearing's by kind alone", async () => {
        const open = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId: open, finding: 'not_proven', body: BODY }, at);
        expect(gov()).toEqual([{ kind: 'case', id: open }, { kind: 'judgment', id: r.judgmentId }]);

        casts.length = 0;
        const closed = seedCase({ mode: 'court' });
        caseRow(closed).hearing_closed = true;
        await enterJudgment(ORG, judge(M.j1), { caseId: closed, finding: 'not_proven', body: BODY }, at);
        expect(gov()).toEqual([{ kind: 'case' }, { kind: 'judgment' }]);
    });

    it("an action answered at its desk relays the judgment (no id for a closed hearing)", async () => {
        const caseId = seedCase({ mode: 'court', kind: 'contested_conduct', otherPartyId: null });
        caseRow(caseId).hearing_closed = true;
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'org_removal' }] }, at);
        const owed = tracker({ judgment_id: r.judgmentId, state: 'owed' })[0];
        expect(owed).toBeDefined();
        casts.length = 0;
        await answerSanctionAction(ORG, owed.id as string, M.officer, 'done');
        expect(gov()).toEqual([{ kind: 'judgment' }]);
        expect(J.db.tables.sanction_actions.find((s) => s.id === owed.id)?.state).toBe('done');
    });
});

describe("the client's relay keeps the court's kinds", () => {
    it('case and judgment pass with a uuid, and without one as the kind alone', () => {
        expect(GOVERNMENT_UPDATE_KINDS).toEqual(expect.arrayContaining(['case', 'judgment']));
        const id = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
        expect(governmentUpdateDetail({ kind: 'case', id: id.toUpperCase(), name: 'x' })).toEqual({ kind: 'case', id });
        expect(governmentUpdateDetail({ kind: 'judgment' })).toEqual({ kind: 'judgment' });
    });
});
