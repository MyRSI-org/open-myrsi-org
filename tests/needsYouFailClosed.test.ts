// @vitest-environment node
// people_needs_you under a failed read, now that its bands and owed facts are read side by side: for every viewer kind of
// tests/fixtures/needsYouWorld.ts seedAnswerWorld, under the chain and the direct recusal scope, every read of one table
// failing at a time, the read refuses (throws) or answers exactly what it answers with nothing failing: a failure never reads
// as an empty band, a missing fact or a lighter judgement. Every table the read touches is failed in turn, but the system
// roles: a failed roles read places no Client role, so every viewer reads as a Client (fail closed, lib/db/caseAccess.ts
// readMemberStanding), as on main. And it refuses on exactly the tables main (9049a20) refused on, viewer by viewer (recorded
// below from main's reader over the same world): reading side by side and in bulk neither adds a refusal nor drops one (the
// owed rows' judgement still reads the recusal of every case main read it for). Two reads started early count only where main
// counted them: the transfer requests (read beside the open transfers) once a transfer is open, and the levels owed and the
// writer's ceiling (read beside the members) once a member is in the org.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: { from: (t: string) => h.fake.supabase.from(t), rpc: async () => ({ data: null, error: null }) } };
});

const { cache } = await import('../lib/cache');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { openCaseHandle } = await import('../lib/caseHandle');
const W = await import('./fixtures/needsYouWorld');

const KINDS = ['case', 'interview', 'appeal', 'casework-cursor', 'interviews-cursor', 'appeals-cursor', 'member-casework-cursor', 'recruitment-cursor'] as const;

/** Every sealed handle opened for its viewer (a handle is sealed with a fresh IV, so it is compared by what it stands for). */
function normalised(value: unknown, viewer: { organizationId: string; userId: number }): unknown {
    if (typeof value === 'string' && value.startsWith('h1_')) {
        for (const kind of KINDS) {
            const opened = openCaseHandle(viewer, kind, value);
            if (opened !== null) return `«${kind}:${opened}»`;
        }
        return '«unopened»';
    }
    if (Array.isArray(value)) return value.map((v) => normalised(v, viewer));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, normalised(v, viewer)]));
    }
    return value;
}

/** The tables whose failed reads refused main's answer (9049a20), by viewer kind; the same under the chain and the direct scope. */
const MAIN_REFUSED_ON: Record<string, readonly string[]> = (() => {
    const core = ['hr_applications', 'hr_interview_panel', 'hr_interviews', 'hr_transfer_requests', 'notifications', 'organization_ban_appeals', 'units', 'users'];
    const caseReader = [...core, 'hr_application_logs', 'hr_case_access', 'hr_case_glass', 'hr_case_overrides', 'hr_job_postings', 'organization_bans', 'settings'];
    return {
        lead: [...caseReader, 'security_clearances'], 'lead+override': [...caseReader, 'security_clearances'],
        member: caseReader, 'member+override': caseReader, banner: caseReader,
        departed: [...core, 'security_clearances'], client: [...core, 'security_clearances'],
    };
})();

/** Every read of `table` fails (more reads than any one answer makes). */
const failAll = (table: string): void => { for (let n = 1; n <= 500; n++) h.fake.failOn(table, n); };

type Outcome = { threw: true } | { threw: false; answer: unknown };
async function outcome(viewer: number, perms: readonly string[]): Promise<Outcome> {
    try {
        const a = await readNeedsYou(W.ORG, { userId: viewer, permissions: [...perms] }, W.NOW);
        return { threw: false, answer: normalised(a, { organizationId: W.ORG, userId: viewer }) };
    } catch {
        return { threw: true };
    }
}

describe('people_needs_you under a failed read: refused, or the answer itself', () => {
    beforeAll(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(W.NOW);
    });
    afterAll(() => { vi.useRealTimers(); });

    for (const scope of ['chain', 'direct'] as const) {
        for (const [who, viewer, perms] of W.ANSWER_VIEWERS) {
            it(`${scope}, ${who}: every table failed in turn`, async () => {
                cache.clear();
                W.seedAnswerWorld(h.fake, { scope, owed: 2 });
                h.fake.calls.length = 0;
                const truth = await outcome(viewer, perms);
                expect(truth.threw).toBe(false);
                const tables = [...new Set(h.fake.calls.map((c) => c.table))].filter((t) => t !== 'roles').sort();
                expect(tables.length).toBeGreaterThan(3);
                const refused: string[] = [];
                for (const table of tables) {
                    cache.clear();
                    W.seedAnswerWorld(h.fake, { scope, owed: 2 });
                    failAll(table);
                    const got = await outcome(viewer, perms);
                    if (got.threw) { refused.push(table); continue; }
                    expect(got, table).toEqual(truth);
                }
                expect(refused).toEqual([...MAIN_REFUSED_ON[who]].sort());
            });
        }
    }

    it('a failed transfer request read refuses nothing while none of the owed transfers is open (as main)', async () => {
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        for (const c of h.fake.tables.hr_applications) if (c.kind === 'transfer') c.outcome = 'declined';
        const truth = await outcome(W.LEAD, W.LEAD_PERMS);
        expect(truth.threw).toBe(false);
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        for (const c of h.fake.tables.hr_applications) if (c.kind === 'transfer') c.outcome = 'declined';
        failAll('hr_transfer_requests');
        expect(await outcome(W.LEAD, W.LEAD_PERMS)).toEqual(truth);
    });

    it('the levels owed and the writer\'s ceiling, read beside the members, never count without a member (as main)', async () => {
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        const truth = await outcome(W.LEAD, W.LEAD_PERMS);
        expect(truth.threw).toBe(false);
        // Every grant owed names a member who is not in the org: the levels' reads fail, and nothing is refused.
        const noMembers = (): void => {
            for (const n of h.fake.tables.notifications) if (n.source === 'clearance_grant') n.source_id = String(90000 + Number(n.id));
        };
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        noMembers();
        const without = await outcome(W.LEAD, W.LEAD_PERMS);
        expect(without.threw).toBe(false);
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        noMembers();
        failAll('security_clearances');
        expect(await outcome(W.LEAD, W.LEAD_PERMS)).toEqual(without);
    });
});
