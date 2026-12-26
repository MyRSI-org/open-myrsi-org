// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';

// =============================================================================
// The org's answer (lib/db/support/triage.ts)
// =============================================================================
// The six support:triage_* writers over the fake of PostgREST and 046's CHECKs (tests/fixtures/supportDb.ts). Every refusal
// writes nothing: the row as it was, no event. The dispatcher's half (support:triage, the Client role id) is
// tests/supportTriageDispatch.test.ts.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, world, reports, events, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const { triageMove, triageAnswer, triageDecline, triageMerge, TRIAGE_WORDS } = await import('../lib/db/support/triage');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { BadRequest } = await import('../api/actions/badRequest');

type Row = Record<string, unknown>;
const T0 = Date.parse('2026-11-09T12:00:00.000Z');
const FILED = new Date(T0 - 3_600_000).toISOString();
const NOW = new Date(T0).toISOString();
const ADMIN = { id: 31, permissions: ['support:triage', 'request:dispatch', 'org:places:view'] };

const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };

function seedReport(over: Row = {}): Row {
    const row: Row = {
        id: randomUUID(), organization_id: ORG, kind: 'bug', reporter_id: 11, portal_user_id: null, screen: 'dispatch', words: 'Refuse is greyed out',
        what_instead: null, blocking: false, envelope: { console: ['GET /api/query 500'] }, frame_path: null, frame_bytes: null, frame_sent: false,
        frame_deleted_at: null, lane: 'app', state: 'with_org', state_words: null, credit_ok: false, fingerprint: 'bug:0000000000000001',
        witness_count: 1, merged_into: null, thread_id: null, origin: 'org', escalated_at: null, escalated_by: null, question: null, answer: null,
        answered_at: null, valve_offered_at: null, billing_kind: null, billing_invoices: [], checklist: null, last_moved_at: FILED, closed_at: null,
        created_at: FILED, ...over,
    };
    world.tables.support_reports.push(row);
    return row;
}
const snapshot = () => JSON.stringify([reports(), events()]);
const id = (r: Row) => r.id as string;

/** Each write, aimed at one report (a merge's target is a fresh open report of the org). */
const WRITES: ReadonlyArray<readonly [string, (r: Row) => Promise<unknown>]> = [
    ['move', (r) => triageMove(ORG, ADMIN, id(r), r.lane === 'ours' ? 'app' : 'ours')],
    ['answer', (r) => triageAnswer(ORG, ADMIN, id(r), 'Use the Refuse button on the request itself.')],
    ['decline', (r) => triageDecline(ORG, ADMIN, id(r), 'Not something we will change.')],
    ['merge', (r) => triageMerge(ORG, ADMIN, id(r), id(seedReport({ kind: r.kind, lane: r.lane })))],
];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    resetSupportWorld();
    seedUser({ id: 11, roleName: 'Responder' });
    seedUser({ id: 12, roleName: 'Responder' });
    seedUser({ id: 31, roleName: 'Admin', roleId: 1 });
    seedUser({ id: 41, org: OTHER_ORG, roleName: 'Admin', roleId: 1 });
});
afterEach(() => { vi.useRealTimers(); });

describe('the report is the org\'s (assertReportInOrg)', () => {
    it('another org\'s report: every write is a SecurityDenial authz.cross_org.denied, nothing written', async () => {
        for (const [name, write] of WRITES) {
            const theirs = seedReport({ organization_id: OTHER_ORG, reporter_id: 41 });
            const before = snapshot();
            const e = await caught(write(theirs));
            expect(e, name).toBeInstanceOf(SecurityDenial);
            expect((e as InstanceType<typeof SecurityDenial>).auditEvent, name).toBe('authz.cross_org.denied');
            expect((e as Error).message).toBe(TRIAGE_WORDS.notFound);
            // A merge's fresh target was seeded by the write itself; nothing else moved.
            if (name !== 'merge') expect(snapshot(), name).toBe(before);
            expect(events(), name).toEqual([]);
        }
    });

    it('a billing ask of this org is never the org\'s: every write refused the same way', async () => {
        for (const [name, write] of WRITES) {
            const billing = seedReport({ kind: 'billing', reporter_id: null, portal_user_id: randomUUID(), billing_kind: 'charge', lane: null, fingerprint: null });
            const e = await caught(write(billing));
            expect(e, name).toBeInstanceOf(SecurityDenial);
            expect((e as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
            expect(billing.state).toBe('with_org');
            expect(events()).toEqual([]);
        }
    });

    it('a merge into another org\'s report is a SecurityDenial and moves nothing', async () => {
        const ours = seedReport();
        const theirs = seedReport({ organization_id: OTHER_ORG, reporter_id: 41 });
        const before = snapshot();
        const e = await caught(triageMerge(ORG, ADMIN, id(ours), id(theirs)));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect((e as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.cross_org.denied');
        expect(snapshot()).toBe(before);
    });
});

describe('escalation is one way', () => {
    it('an escalated report refuses every org write in the words "This report is no longer with your org now."', async () => {
        for (const [name, write] of WRITES) {
            const sent = seedReport({ state: 'with_platform', escalated_at: FILED, escalated_by: 31, kind: name === 'endorse' ? 'ask' : 'bug', lane: name === 'endorse' ? 'ask' : 'app' });
            const before = JSON.stringify(sent);
            const e = await caught(write(sent));
            expect(e, name).toBeInstanceOf(RenderableDenial);
            expect((e as Error).message, name).toBe('This report is no longer with your org now.');
            expect(JSON.stringify(sent), name).toBe(before);
            expect(events(), name).toEqual([]);
        }
    });

    it('an escalated report is never a merge target either', async () => {
        const open = seedReport();
        const sent = seedReport({ state: 'with_platform', escalated_at: FILED, escalated_by: 31 });
        const before = snapshot();
        const e = await caught(triageMerge(ORG, ADMIN, id(open), id(sent)));
        expect((e as Error).message).toBe(TRIAGE_WORDS.mergeIntoEscalated);
        expect(snapshot()).toBe(before);
    });

    it('a closed report and a merged one refuse in their own words', async () => {
        const closed = seedReport({ state: 'answered', state_words: 'Done', closed_at: FILED });
        expect(((await caught(triageAnswer(ORG, ADMIN, id(closed), 'Again'))) as Error).message).toBe(TRIAGE_WORDS.closed);
        const root = seedReport();
        const child = seedReport({ merged_into: root.id });
        expect(((await caught(triageAnswer(ORG, ADMIN, id(child), 'Again'))) as Error).message).toBe(TRIAGE_WORDS.merged);
        expect(events()).toEqual([]);
    });
});

describe('terminal words are required, at most 1,000', () => {
    for (const [name, write, state] of [
        ['answer', triageAnswer, 'answered'],
        ['decline', triageDecline, 'declined'],
    ] as const) {
        it(`${name}: blank or 1,001 characters refused with nothing written; 1,000 closes it with its words and one event`, async () => {
            const r = seedReport();
            for (const words of [undefined, '', '   \n  ', 'x'.repeat(1001)]) {
                const before = snapshot();
                const e = await caught(write(ORG, ADMIN, id(r), words));
                expect(e).toBeInstanceOf(BadRequest);
                expect(snapshot()).toBe(before);
            }
            const words = 'y'.repeat(1000);
            await write(ORG, ADMIN, id(r), words);
            expect(r).toMatchObject({ state, state_words: words, closed_at: NOW, last_moved_at: NOW });
            expect(events()).toEqual([expect.objectContaining({ report_id: r.id, act: state, actor: 'member', actor_user_id: 31, words })]);
        });
    }
});

describe('merge: one org, one kind, neither escalated, never itself, never a cycle', () => {
    it('into itself is refused', async () => {
        const r = seedReport();
        expect(await caught(triageMerge(ORG, ADMIN, id(r), id(r)))).toBeInstanceOf(BadRequest);
    });

    it('a fault into an ask is refused; into a merged report is refused', async () => {
        const bug = seedReport();
        const ask = seedReport({ kind: 'ask', lane: 'ask' });
        expect(((await caught(triageMerge(ORG, ADMIN, id(bug), id(ask)))) as Error).message).toBe(TRIAGE_WORDS.mergeKind);
        const root = seedReport();
        const child = seedReport({ merged_into: root.id });
        expect(((await caught(triageMerge(ORG, ADMIN, id(bug), id(child)))) as Error).message).toBe(TRIAGE_WORDS.mergeIntoMerged);
        expect(events()).toEqual([]);
    });

    it('lands with one event, and the merged report\'s own merged reports follow it, so no chain and no cycle', async () => {
        const a = seedReport();
        const a1 = seedReport({ merged_into: null });
        const b = seedReport();
        await triageMerge(ORG, ADMIN, id(a1), id(a));
        expect(a1.merged_into).toBe(a.id);
        await triageMerge(ORG, ADMIN, id(a), id(b));
        expect(a).toMatchObject({ merged_into: b.id, last_moved_at: NOW, state: 'with_org' });
        expect(a1.merged_into).toBe(b.id);
        expect(b.merged_into).toBeNull();
        // b into a would now be into a merged report: refused, never a cycle.
        expect(((await caught(triageMerge(ORG, ADMIN, id(b), id(a)))) as Error).message).toBe(TRIAGE_WORDS.mergeIntoMerged);
        expect(events().map((e) => [e.report_id, e.act])).toEqual([[a1.id, 'merged'], [a.id, 'merged']]);
    });
});

describe('move: a lane follows the kind', () => {
    it('a fault between Ours to answer and Looks like the app, with one event; an ask, the ask lane, the same lane and nonsense refused', async () => {
        const bug = seedReport({ lane: 'app' });
        await triageMove(ORG, ADMIN, id(bug), 'ours');
        expect(bug).toMatchObject({ lane: 'ours', last_moved_at: NOW, state: 'with_org' });
        expect(events()).toEqual([expect.objectContaining({ report_id: bug.id, act: 'moved', words: null })]);
        expect(((await caught(triageMove(ORG, ADMIN, id(bug), 'ours'))) as Error).message).toBe(TRIAGE_WORDS.laneSame);
        expect(((await caught(triageMove(ORG, ADMIN, id(bug), 'ask'))) as Error).message).toBe(TRIAGE_WORDS.laneFault);
        const ask = seedReport({ kind: 'ask', lane: 'ask' });
        expect(((await caught(triageMove(ORG, ADMIN, id(ask), 'ours'))) as Error).message).toBe(TRIAGE_WORDS.laneAsk);
        expect(await caught(triageMove(ORG, ADMIN, id(bug), 'billing'))).toBeInstanceOf(BadRequest);
        expect(events()).toHaveLength(1);
    });
});

describe('the claim', () => {
    it('two triagers answering at once land one answer; the other reads why', async () => {
        const r = seedReport();
        const [one, two] = await Promise.allSettled([
            triageAnswer(ORG, ADMIN, id(r), 'First'),
            triageDecline(ORG, { id: 12 }, id(r), 'Second'),
        ]);
        const outcomes = [one.status, two.status].sort();
        expect(outcomes).toEqual(['fulfilled', 'rejected']);
        const lost = (one.status === 'rejected' ? one.reason : (two as PromiseRejectedResult).reason) as Error;
        expect(lost.message).toBe(TRIAGE_WORDS.changed);
        expect(events()).toHaveLength(1);
    });

    it('an event that fails puts the row back', async () => {
        const r = seedReport();
        world.faults['support_report_events:insert'] = { code: '08006', message: 'gone' };
        expect(await caught(triageAnswer(ORG, ADMIN, id(r), 'Words'))).toBeInstanceOf(Error);
        expect(r).toMatchObject({ state: 'with_org', state_words: null, closed_at: null, last_moved_at: FILED });
        expect(events()).toEqual([]);
    });
});
