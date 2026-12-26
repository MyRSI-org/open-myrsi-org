import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type GovDb } from './fixtures/govClockDb';
import { ORG, NOW, M, CLIENT_ROLE, MEMBER_ROLE, justiceSeed, installOpenCase, firstPick } from './fixtures/justiceDb';
import { makeInbox, type Inbox } from './fixtures/justiceInbox';

// =============================================================================
// A judge moved to the system Client ROLE ID leaves every bench
// =============================================================================
// A Client sits on no bench (the judgment's bench gate reads one `seat_ended`), but a role move used to release nothing, so
// a case whose judge became a Client stalled until its next enter or sign. onMemberMadeClient (called from every wire that
// moves a member to the Client role; their wiring is tests/justiceBenchClientWires.test.ts) takes them off every bench of a
// case still being heard, `seat_ended`, redraws each case, and writes ONE audit line of ids. The role is read by its ROLE ID
// here, never taken on the caller's word: a member not on the Client role keeps the bench.

const h = vi.hoisted(() => ({
    db: null as unknown as GovDb,
    inbox: null as unknown as Inbox,
    audits: [] as Array<Record<string, unknown>>,
    clientRole: 1 as number | null,
    govOn: true,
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
        getSystemRoles: async () => (h.clientRole === null ? {} : { client: { id: h.clientRole, name: 'Client' } }),
        isGovernmentEnabled: async () => h.govOn,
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
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/audit')>()),
    securityAudit: (fields: Record<string, unknown>) => { h.audits.push(fields); },
}));

const { referCase } = await import('../lib/db/government/justice/refer');
const { onMemberMadeClient } = await import('../lib/db/government/justice/lifecycle');
const { reopenJusticeWork } = await import('../lib/db/government/justice/switch');

const opts = { rng: firstPick, now: new Date(NOW) };

beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    installOpenCase(h.db);
    h.inbox = makeInbox();
    h.audits = [];
    h.clientRole = CLIENT_ROLE;
    h.govOn = true;
});

const dispute = async () => (await referCase(ORG, { id: M.filer, permissions: ['gov:view'] }, {
    basis: 'party', targetUserId: M.accused, inGame: true, allegation: 'Took the cargo and ran.',
}, opts)).caseId;
const bench = (id: string) => rowsWhere(h.db, 'government_case_bench', { case_id: id });
const live = (id: string) => bench(id).filter((b) => b.left_at == null).map((b) => b.member_id).sort();
const roleOf = (id: number, roleId: number) => { h.db.tables.users.find((u) => u.id === id)!.role_id = roleId; };

describe('a judge moved to the Client role', () => {
    it('leaves the bench (seat_ended), the case is redrawn, and one audit line of ids is written', async () => {
        const caseId = await dispute();
        expect(live(caseId)).toEqual([M.j1, M.j2, M.j3]);
        roleOf(M.j2, CLIENT_ROLE);
        await onMemberMadeClient(ORG, M.j2, opts);
        expect(bench(caseId).find((b) => b.member_id === M.j2)!.left_reason).toBe('seat_ended');
        expect(live(caseId)).toEqual([M.j1, M.j3, M.j4]);
        expect(rowsWhere(h.db, 'government_case_draws', { case_id: caseId }).map((d) => [d.draw_no, d.reason])).toEqual([[1, 'opening'], [2, 'seat_ended']]);
        expect(rowsWhere(h.db, 'government_cases', { id: caseId })[0].state).toBe('hearing');
        expect(h.audits).toEqual([{ event: 'government.bench.client_released', outcome: 'released', organizationId: ORG, userId: M.j2, caseIds: [caseId], caseCount: 1 }]);
    });

    it('a member not on the Client role keeps the bench, whatever the caller said: nothing written, no audit line', async () => {
        const caseId = await dispute();
        roleOf(M.j2, MEMBER_ROLE);
        await onMemberMadeClient(ORG, M.j2, opts);
        expect(live(caseId)).toEqual([M.j1, M.j2, M.j3]);
        expect(h.audits).toEqual([]);
    });

    it('a Client role that cannot be placed releases nothing and never throws (the bench gate still refuses a Client)', async () => {
        const caseId = await dispute();
        roleOf(M.j2, CLIENT_ROLE);
        h.clientRole = null;
        await expect(onMemberMadeClient(ORG, M.j2, opts)).resolves.toBeUndefined();
        expect(live(caseId)).toEqual([M.j1, M.j2, M.j3]);
        expect(h.audits).toEqual([]);
    });

    it("a Client who sits on no bench: nothing written, no audit line", async () => {
        await dispute();
        roleOf(M.officer, CLIENT_ROLE);
        await onMemberMadeClient(ORG, M.officer, opts);
        expect(h.audits).toEqual([]);
    });
});

// Government switched off pauses every hearing and closes the court's owed work. A judge moved to the Client role then still
// leaves and the case is still redrawn, but the new judge is owed nothing until the resume, whose reopenJusticeWork tells
// whoever sits on the bench then.
describe('a judge moved to the Client role while the hearing is paused', () => {
    const owed = () => h.inbox.rows.filter((r) => r.kind === 'action' && r.resolvedBy === null).map((r) => [r.userId, r.type]);
    const allHeard = async () => {
        const caseId = await dispute();
        rowsWhere(h.db, 'government_cases', { id: caseId })[0].turn = 99;
        h.inbox.rows.length = 0;
        return caseId;
    };

    it('heard and not paused: the judge drawn in is owed the judgment', async () => {
        const caseId = await allHeard();
        roleOf(M.j2, CLIENT_ROLE);
        await onMemberMadeClient(ORG, M.j2, opts);
        expect(live(caseId)).toEqual([M.j1, M.j3, M.j4]);
        expect(owed()).toEqual([[M.j4, 'case_judgment_due']]);
    });

    it('paused (Government off): the bench is redrawn but nobody is owed anything; the resume tells the bench as it stands', async () => {
        const caseId = await allHeard();
        const row = rowsWhere(h.db, 'government_cases', { id: caseId })[0];
        row.paused_at = new Date(NOW - 3_600_000).toISOString();
        h.govOn = false;
        roleOf(M.j2, CLIENT_ROLE);
        await onMemberMadeClient(ORG, M.j2, opts);
        expect(live(caseId)).toEqual([M.j1, M.j3, M.j4]);
        expect(rowsWhere(h.db, 'government_case_draws', { case_id: caseId }).map((d) => d.reason)).toEqual(['opening', 'seat_ended']);
        expect(owed()).toEqual([]);
        // Government on again: the resume clears the pause, then the reopen tells the current bench.
        row.paused_at = null;
        h.govOn = true;
        await reopenJusticeWork(ORG);
        expect(owed().filter(([, type]) => type === 'case_judgment_due').map(([id]) => id).sort()).toEqual([M.j1, M.j3, M.j4]);
    });
});
