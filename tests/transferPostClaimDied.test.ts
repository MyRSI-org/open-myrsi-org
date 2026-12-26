// The post claims the case (posted), moves the member, then marks the request Approved. A run that died between the claim and
// the move left the case posted with the member unmoved, for good. people_ops_daily now gives such a claim back
// (releaseStrandedTransferPosts): 15 minutes to 7 days old, the request still Pending, the member not in the target unit, no
// `transfer_posted` line and the post stage's notice still open; a compare-and-set on the claim as read. The case then posts
// as normal. Left as they are: a claim that may still be running, a move that landed, a finished post, another org's case,
// and anything a failed read could not judge. Over the sanctions world's row store (the real query chain), as
// tests/transferPostAlreadyMoved.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/sanctionsWorld')).mockCommon(await o()) as Record<string, unknown> & {
        supabase: { from: (t: string) => Record<string, unknown>; rpc: unknown };
    };
    const from = base.supabase.from;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const q = from(t) as { insert: (r: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({ ...(await o() as Record<string, unknown>), recordChanges: async () => undefined }));

const { W, ORG, OTHER_ORG, U, CASE, resetSanctionsWorld, tracker, upheld, manager } = await import('./fixtures/sanctionsWorld');
const { rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');

const UNIT = { wing: 100, squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (caseId: string) => rows('hr_transfer_requests', { case_id: caseId })[0];
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [...t.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
});

/** The post stage's owed notice to People Ops (the notifications module is a recorder here, so the row is laid by hand). */
const openStageNotice = (caseId: string, resolvedAt: string | null = null) => {
    W.db.tables.notifications.push({
        id: W.db.tables.notifications.length + 1, organization_id: ORG, source: T.TRANSFER_STAGE_SOURCE, source_id: caseId,
        kind: 'action', resolved_at: resolvedAt,
    });
};
const postedLines = (caseId: string) => rows('hr_application_logs', { application_id: caseId, action_type: 'transfer_posted' });

/** A sanction's transfer of the subject to Gamma, both leads answered: waiting on its post, its notice open. */
async function readyToPost(): Promise<string> {
    await C.recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'unit_transfer', params: { toUnitId: UNIT.gamma } }]));
    const caseId = tracker({ kind: 'unit_transfer' })[0].transfer_case_id as string;
    await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
    await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' });
    openStageNotice(caseId);
    return caseId;
}

/** A post that finished with its best-effort Approved write failing (and `alsoFail` too), then the member moved on. */
async function finishedThenMovedOn(alsoFail: (c: { table: string; verb: string; rows: Array<Record<string, unknown>> | null }) => boolean = () => false): Promise<string> {
    const caseId = await readyToPost();
    W.db.fail = (c) => ((c.table === 'hr_transfer_requests' && c.verb === 'update') || alsoFail(c) ? { code: '57014', message: 'canceled' } : null);
    await T.postTransfer(ORG, hr, caseId);
    W.db.fail = () => null;
    expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
    expect(caseOf(caseId).outcome).toBe('posted');
    expect(requestOf(caseId).status).toBe('Pending');
    // An hour later an officer moves the member on (or a later transfer posts).
    caseOf(caseId).decided_at = ago(60 * MIN);
    userOf(U.subject).unit_id = UNIT.wing;
    return caseId;
}

/** A sanction's transfer of the subject to Gamma, both leads answered, then a post that died after its claim. */
async function claimedThenDied(claimAgeMs: number): Promise<string> {
    const caseId = await readyToPost();
    Object.assign(caseOf(caseId), { outcome: 'posted', decided_by: U.owner, decided_at: ago(claimAgeMs) });
    return caseId;
}

describe('a transfer post that died after its claim', () => {
    it('is given back by people_ops_daily, and then posts as normal', async () => {
        const caseId = await claimedThenDied(60 * MIN);
        const unmoved = userOf(U.subject).unit_id;
        expect(unmoved).not.toBe(UNIT.gamma);
        const r = await T.releaseStrandedTransferPosts([ORG], NOW);
        expect(r).toMatchObject({ failed: false });
        expect(r.byOrg.get(ORG)).toBe(1);
        expect(caseOf(caseId)).toMatchObject({ outcome: null, decided_by: null, decided_at: null });
        expect(requestOf(caseId).status).toBe('Pending');
        // A second tick finds nothing to give back.
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        await T.postTransfer(ORG, hr, caseId);
        expect(caseOf(caseId)).toMatchObject({ outcome: 'posted', decided_by: U.owner });
        expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
        expect(requestOf(caseId).status).toBe('Approved');
        expect(tracker({ kind: 'unit_transfer' })[0].state).toBe('done');
    });

    it('a claim under 15 minutes old is left (its post may still be running)', async () => {
        const caseId = await claimedThenDied(5 * MIN);
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('a claim over 7 days old is left', async () => {
        const caseId = await claimedThenDied(8 * 24 * 60 * MIN);
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('a move that landed (the member in the target unit) is left posted', async () => {
        const caseId = await claimedThenDied(60 * MIN);
        userOf(U.subject).unit_id = UNIT.gamma;
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('a finished post (its request Approved) is left, wherever the member is now', async () => {
        const caseId = await claimedThenDied(60 * MIN);
        requestOf(caseId).status = 'Approved';
        userOf(U.subject).unit_id = UNIT.wing;
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('only the orgs it is handed are touched', async () => {
        const caseId = await claimedThenDied(60 * MIN);
        expect((await T.releaseStrandedTransferPosts([OTHER_ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('A FINISHED post whose Approved write failed is never given back after the member moves on', async () => {
        const caseId = await finishedThenMovedOn();
        expect(postedLines(caseId)).toHaveLength(1);
        expect(tracker({ kind: 'unit_transfer' })[0].state).toBe('done');
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('Its posted line alone keeps it, even with its stage notice left open', async () => {
        const caseId = await finishedThenMovedOn();
        expect(rows('notifications', { source_id: caseId, resolved_at: null })).toHaveLength(1);
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('Its closed stage notice alone keeps it, even with its posted line never written', async () => {
        const caseId = await finishedThenMovedOn((c) => c.table === 'hr_application_logs' && c.verb === 'insert' && c.rows?.[0]?.action_type === 'transfer_posted');
        expect(postedLines(caseId)).toHaveLength(0);
        // The post closed its notice (the recorder here took the resolve; the row is closed by hand to match).
        expect((W as unknown as { resolves: Array<Record<string, unknown>> }).resolves.some((r) => r.sourceId === caseId)).toBe(true);
        W.db.tables.notifications.forEach((n) => { if (n.source_id === caseId) n.resolved_at = ago(59 * MIN); });
        expect((await T.releaseStrandedTransferPosts([ORG], NOW)).byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it.each(['hr_application_logs', 'notifications'])('a read of %s that fails gives nothing back and says it failed', async (table) => {
        const caseId = await claimedThenDied(60 * MIN);
        W.db.fail = (c) => (c.table === table && c.verb === 'select' ? { code: '57014', message: 'canceled' } : null);
        const r = await T.releaseStrandedTransferPosts([ORG], NOW);
        W.db.fail = () => null;
        expect(r).toMatchObject({ failed: true });
        expect(r.byOrg.size).toBe(0);
        expect(caseOf(caseId).outcome).toBe('posted');
    });

    it('a read that fails gives nothing back and says it failed', async () => {
        const caseId = await claimedThenDied(60 * MIN);
        W.db.fail = (c) => (c.table === 'hr_transfer_requests' && c.verb === 'select' ? { code: '57014', message: 'canceled' } : null);
        const r = await T.releaseStrandedTransferPosts([ORG], NOW);
        expect(r.failed).toBe(true);
        expect(caseOf(caseId).outcome).toBe('posted');
    });
});
