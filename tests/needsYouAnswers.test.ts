// @vitest-environment node
// people_needs_you answers exactly as it did before its reads were overlapped and bulked: every viewer kind of
// tests/fixtures/needsYouWorld.ts seedAnswerWorld (a lead with and without the override, a member with and without it, a ban
// reader, a departed member and a Client), under the chain and the direct recusal scope, the page's read and Home's, at two
// sizes of owed work. Each answer is compared with the one main's reader gave at 9049a20 over the same world (recorded in
// tests/fixtures/needsYouAnswers.json: a digest of the whole answer and a summary to read): deep-equal, with each sealed
// handle opened for its viewer (a handle is sealed with a fresh IV, so it is compared by what it stands for, its kind and
// value). NEEDS_YOU_RECORD=1 records the file again (only ever from the reader the answers must equal).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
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

const FIXTURE = new URL('./fixtures/needsYouAnswers.json', import.meta.url);
const KINDS = ['case', 'interview', 'appeal', 'casework-cursor', 'interviews-cursor', 'appeals-cursor', 'member-casework-cursor', 'recruitment-cursor'] as const;

/** Every sealed handle opened for its viewer: `«kind:value»` (or `«unopened»`, which no answer may carry). */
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

/** Key order as written (the reader builds its objects in a fixed order), so the digest also holds the shape. */
const digestOf = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex');

type Answer = Awaited<ReturnType<typeof readNeedsYou>>;
function summaryOf(a: Answer): Record<string, unknown> {
    const owed = a.owed.rows;
    return {
        owed: owed.length,
        transfer: owed.filter((r) => r.transfer).length,
        comments: owed.filter((r) => r.transfer?.losingComments).length,
        opensCase: owed.filter((r) => r.opensCase).length,
        sponsor: owed.filter((r) => r.sponsor).length,
        sponsorMembers: owed.filter((r) => r.sponsor?.applicant.memberId).length,
        grants: owed.filter((r) => r.clearanceGrant).length,
        grantLevels: owed.filter((r) => r.clearanceGrant?.level).length,
        grantsHeld: owed.filter((r) => r.clearanceGrant?.held).length,
        grantsMay: owed.filter((r) => r.clearanceGrant?.mayGrant).length,
        recused: owed.filter((r) => r.recused).length,
        override: owed.filter((r) => r.recused?.override).length,
        interviews: a.interviews.rows.length,
        seatRecused: a.interviews.rows.filter((r) => r.withheld).length,
        mayWrite: a.interviews.rows.filter((r) => !r.withheld && r.mayWrite).length,
        owned: a.owned?.rows.length ?? null,
        unclaimed: a.unclaimed?.rows.length ?? null,
        month: a.month,
    };
}

interface Scenario { name: string; viewer: number; perms: readonly string[]; scope: 'chain' | 'direct'; owed: number; marks: boolean }
const SCENARIOS: Scenario[] = [];
for (const scope of ['chain', 'direct'] as const) {
    for (const [who, viewer, perms] of W.ANSWER_VIEWERS) SCENARIOS.push({ name: `${who}/${scope}/2`, viewer, perms, scope, owed: 2, marks: true });
    SCENARIOS.push({ name: `lead/${scope}/2/home`, viewer: W.LEAD, perms: W.LEAD_PERMS, scope, owed: 2, marks: false });
    for (const [who, viewer, perms] of W.ANSWER_VIEWERS.slice(0, 4)) SCENARIOS.push({ name: `${who}/${scope}/7`, viewer, perms, scope, owed: 7, marks: true });
}

const recording = process.env.NEEDS_YOU_RECORD === '1';
const recorded: Record<string, { digest: string; summary: Record<string, unknown> }> = recording ? {} : JSON.parse(readFileSync(FIXTURE, 'utf8'));

describe('people_needs_you answers as main did (9049a20), viewer by viewer', () => {
    beforeAll(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(W.NOW);
    });
    afterAll(() => {
        vi.useRealTimers();
        if (recording) writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 1)}\n`);
    });

    it('covers at least 16 scenarios', () => {
        expect(SCENARIOS.length).toBeGreaterThanOrEqual(16);
        if (!recording) expect(Object.keys(recorded).sort()).toEqual(SCENARIOS.map((s) => s.name).sort());
    });

    for (const s of SCENARIOS) {
        it(s.name, async () => {
            cache.clear();
            W.seedAnswerWorld(h.fake, { scope: s.scope, owed: s.owed });
            const answer = await readNeedsYou(W.ORG, { userId: s.viewer, permissions: [...s.perms] }, W.NOW, { marks: s.marks });
            const plain = normalised(answer, { organizationId: W.ORG, userId: s.viewer });
            expect(JSON.stringify(plain)).not.toContain('«unopened»');
            const got = { digest: digestOf(plain), summary: summaryOf(answer) };
            if (recording) {
                recorded[s.name] = got;
                return;
            }
            expect(got.summary).toEqual(recorded[s.name].summary);
            expect(got.digest).toBe(recorded[s.name].digest);
        });
    }

    it('reaches every branch the answers can take', () => {
        const all = Object.values(recording ? recorded : recorded).map((r) => r.summary);
        const some = (k: string) => all.some((x) => typeof x[k] === 'number' && (x[k] as number) > 0);
        for (const k of ['transfer', 'comments', 'opensCase', 'sponsor', 'sponsorMembers', 'grants', 'grantLevels', 'grantsHeld', 'grantsMay', 'recused', 'override', 'interviews', 'seatRecused', 'mayWrite', 'owned', 'unclaimed']) {
            expect(some(k), k).toBe(true);
        }
        // A recused row with no Override to offer (a Sealed case, or no override held) as well as one with it.
        expect(all.some((x) => (x.recused as number) > (x.override as number))).toBe(true);
    });
});
