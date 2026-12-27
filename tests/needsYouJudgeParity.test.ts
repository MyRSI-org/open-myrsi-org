// @vitest-environment node
// The bulk reads people_needs_you now makes give what the one-at-a-time reads they replace give, over
// tests/fixtures/needsYouWorld.ts seedAnswerWorld under the chain and the direct recusal scope, for every viewer kind.
//   - the owed rows' judgement (needsYou.ts judgeOwedCases, readCaseAccessDetailed over the cases' rows read at once) equals
//     caseAccess read one case at a time (lib/db/caseAccess.ts readCaseAccess) on every case of the world: the access level,
//     why, and recusedWhy only where overrideWouldLift says so (a subject or an applicant reads no recusal);
//   - every owed row on a case (a referral, an appeal through its case, People Ops' transfer row linking `case=`) carries
//     `recused` exactly where its case reads withheld for recusal one at a time, with the Override's handle exactly where
//     recusedWhy is set, and the handle opens to the case id alone (never the recusal's source);
//   - an interview seat's two decisions from one read (access.ts readSeatAccess) equal two readCaseAccessMany calls, seated
//     and unseated;
//   - an owed row whose case's subject is no member of the org refuses the band exactly where readCaseAccess refuses that case
//     alone, whether the viewer reaches the case or not (the judgement reads every case's recusal, as readCaseAccess does);
//   - the owed clearance grants' levels (vetting.ts owedGrantLevelsOf) equal owedGrantLevelOf member by member, and the
//     members' standing (caseAccess.ts readMembersStanding) equals readMemberStanding member by member.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: { from: (t: string) => h.fake.supabase.from(t), rpc: async () => ({ data: null, error: null }) } };
});

const { cache } = await import('../lib/cache');
const { readCaseAccess, readCaseAuthRows, readMemberStanding, readMembersStanding } = await import('../lib/db/caseAccess');
const { readCaseAccessDetailed, readCaseAccessMany, readSeatAccess } = await import('../lib/db/peopleOpsReads/access');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { owedGrantLevelOf, owedGrantLevelsOf } = await import('../lib/db/vetting');
const { openCaseHandle } = await import('../lib/caseHandle');
const W = await import('./fixtures/needsYouWorld');

const VIEWERS: ReadonlyArray<readonly [string, number, readonly string[]]> = [
    ...W.ANSWER_VIEWERS,
    // A member with every reader path and the override who is the subject of cases in the world (their own read none).
    ['subject+override', 110, W.OVERRIDE_PERMS],
];

const allCaseIds = (): string[] => h.fake.tables.hr_applications.map((r) => String(r.id));

describe('Action required: the bulk reads equal the reads one at a time', () => {
    beforeAll(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(W.NOW);
    });
    afterAll(() => { vi.useRealTimers(); });

    for (const scope of ['chain', 'direct'] as const) {
        for (const [who, userId, perms] of VIEWERS) {
            const actor = { userId, permissions: [...perms] };

            it(`${scope}, ${who}: every case decided in bulk as readCaseAccess decides it alone`, async () => {
                cache.clear();
                W.seedAnswerWorld(h.fake, { scope, owed: 7 });
                const ids = allCaseIds();
                const rows = await readCaseAuthRows(W.ORG, ids);
                expect(rows.length).toBe(ids.length);
                const bulk = await readCaseAccessDetailed(W.ORG, actor, rows, readMemberStanding(W.ORG, userId));
                let recused = 0;
                for (const id of ids) {
                    const one = await readCaseAccess(W.ORG, id, actor);
                    expect(one, id).not.toBeNull();
                    expect(bulk.access.get(id), id).toEqual(one?.access);
                    expect(bulk.recusedWhy.get(id), id).toEqual(one?.recusedWhy);
                    if (one?.access.why === 'recused') recused++;
                }
                // The world reaches recusal for every viewer who reads cases at all.
                if (who.startsWith('lead') || who.startsWith('member')) expect(recused).toBeGreaterThan(0);
            });

            it(`${scope}, ${who}: each owed row on a case is judged as its case reads alone, its handle the case alone`, async () => {
                cache.clear();
                W.seedAnswerWorld(h.fake, { scope, owed: 7 });
                const answer = await readNeedsYou(W.ORG, actor, W.NOW);
                const viewer = { organizationId: W.ORG, userId };
                const appealCase = new Map(h.fake.tables.organization_ban_appeals.map((a) => [String(a.id), String(a.case_id)]));
                let judged = 0;
                for (const r of answer.owed.rows) {
                    const onCase = r.source === 'hr_case_referral' || r.source === 'ban'
                        || (r.source === 'hr_transfer_stage' && (r.link ?? '').includes('case=') && r.transfer === undefined);
                    if (!onCase) {
                        expect(r.recused, `${r.source} ${r.sourceId}`).toBeUndefined();
                        continue;
                    }
                    judged++;
                    const caseId = r.source === 'ban' ? appealCase.get(r.sourceId as string) as string : r.sourceId as string;
                    const one = await readCaseAccess(W.ORG, caseId, actor);
                    if (one?.access.level !== 'withheld' || one.access.why !== 'recused') {
                        expect(r.recused, `${r.source} ${caseId}`).toBeUndefined();
                        continue;
                    }
                    expect(Object.keys(r.recused ?? {})).toEqual(['override']);
                    if (one.recusedWhy === undefined) {
                        expect(r.recused?.override).toBeNull();
                    } else {
                        expect(openCaseHandle(viewer, 'case', r.recused?.override)).toBe(caseId);
                    }
                }
                // Every viewer but the subject (who is owed nothing) has rows on cases.
                if (answer.owed.rows.length > 0) expect(judged).toBeGreaterThan(0);
            });

            it(`${scope}, ${who}: an interview seat's two decisions from one read equal two reads`, async () => {
                cache.clear();
                W.seedAnswerWorld(h.fake, { scope, owed: 7 });
                const rows = await readCaseAuthRows(W.ORG, allCaseIds());
                const both = await readSeatAccess(W.ORG, actor, rows);
                const seated = await readCaseAccessMany(W.ORG, actor, rows, undefined, undefined, new Set(rows.map((r) => r.id)));
                expect([...both.seat.entries()]).toEqual([...seated.entries()]);
                const readable = new Set(rows.filter((r) => { const a = seated.get(r.id); return a?.level === 'full' && a.canWrite; }).map((r) => r.id));
                const unseated = await readCaseAccessMany(W.ORG, actor, rows.filter((r) => readable.has(r.id)));
                expect([...both.unseated(readable).entries()]).toEqual([...unseated.entries()]);
                // And over every row unseated, not only the readable ones.
                const all = new Set(rows.map((r) => r.id));
                expect([...both.unseated(all).entries()]).toEqual([...(await readCaseAccessMany(W.ORG, actor, rows)).entries()]);
            });
        }
    }

    // Every viewer owed rows (the subject+override viewer is owed none).
    for (const [who, userId, perms] of W.ANSWER_VIEWERS) {
        for (const source of ['hr_case_referral', 'ban', 'hr_transfer_stage'] as const) {
            it(`${who}, ${source}: an owed row whose case's subject left the org refuses the band exactly where readCaseAccess refuses its case`, async () => {
                const actor = { userId, permissions: [...perms] };
                const seed = (): string | null => {
                    cache.clear();
                    W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
                    const t = h.fake.tables;
                    // The first row of this source owed to this viewer on a case (People Ops' stage row links it): its case's
                    // subject is no member of the org, whether the viewer reaches the case or not.
                    const n = t.notifications.find((r) => r.user_id === userId && r.source === source && (source !== 'hr_transfer_stage' || String(r.link).includes('case=')));
                    if (!n) return null;
                    const caseId = source === 'ban' ? String(t.organization_ban_appeals.find((a) => String(a.id) === n.source_id)?.case_id) : String(n.source_id);
                    for (const c of t.hr_applications) if (String(c.id) === caseId) { c.subject_user_id = 99999; c.linked_user_id = null; }
                    return caseId;
                };
                const caseId = seed();
                expect(caseId).not.toBeNull();
                const refusedAlone = await readCaseAccess(W.ORG, caseId as string, actor).then(() => false, () => true);
                seed();
                const refused = await readNeedsYou(W.ORG, actor, W.NOW).then(() => false, () => true);
                expect(refused).toBe(refusedAlone);
            });
        }
    }

    it('the owed grants\' levels in bulk equal owedGrantLevelOf member by member', async () => {
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 7 });
        const ids = [...Array.from({ length: 16 }, (_, i) => 138 + i), 9999];
        const bulk = await owedGrantLevelsOf(W.ORG, ids);
        let levels = 0;
        for (const id of ids) {
            const one = await owedGrantLevelOf(W.ORG, id);
            expect(bulk.get(id)?.level ?? null, String(id)).toEqual(one);
            if (one) levels++;
        }
        expect(levels).toBeGreaterThan(3);
        expect(bulk.size).toBe(ids.length);
    });

    it("the members' standing in bulk equals readMemberStanding member by member", async () => {
        cache.clear();
        W.seedAnswerWorld(h.fake, { scope: 'chain', owed: 2 });
        const ids = [W.LEAD, W.MEMBER, W.DEPARTED, W.CLIENT, 4, 131, 9999];
        const bulk = await readMembersStanding(W.ORG, ids);
        for (const id of ids) expect(bulk.get(id), String(id)).toEqual(await readMemberStanding(W.ORG, id));
        expect(new Set([...bulk.values()].map((s) => JSON.stringify(s))).size).toBeGreaterThanOrEqual(3);
    });
});
