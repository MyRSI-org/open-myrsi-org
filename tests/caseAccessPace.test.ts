import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// People Ops' case access at a search's pace. The screens and the writers read the reads that may go together at once
// (unchanged); a search passes SEQUENCED and holds one statement at a time. Through the REAL readers against the generic
// PostgREST evaluator, for six viewers (a caseworker, one on an access list, one who broke glass, a ban reader, a break-glass
// holder, a caseworker holding the recusal override), over cases that reach every rule (Restricted, Sealed, recused by a log
// line, a statement, an appealed decider, an override, a referral, a case about the viewer).
//   - the same answers either way: readCaseScope, readCaseAccessMany (every case's level, write and why), readMyRequests;
//   - SEQUENCED holds one statement at a time, where the screens' pace holds several (so the option is what changes it).
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } } }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { readCaseAccessMany, readCaseScope } from '../lib/db/peopleOpsReads/access';
import { readMyRequests } from '../lib/db/peopleOpsReads/myRequests';
import { SEQUENCED } from '../lib/db/readPace';
import type { CaseAuthRow } from '../lib/db/caseAccess';
import { baseWorld, fakeOf, ORG, NOW, AT, uuid, caseRow, caseLogRow, ownApplication, type World } from './fixtures/searchWorld';
import { watchStatements } from './helpers/statementWatch';

beforeEach(() => { cache.clear(); });

const BASE = ['user:manage:self', 'hr:view'];
const ACTORS = {
    caseworker: { userId: 11, permissions: [...BASE, 'hr:recruiter'] },
    listed: { userId: 10, permissions: BASE },
    glass: { userId: 12, permissions: [...BASE, 'hr:case:break_glass'] },
    // The same glass row, the permission since lost: the parity holds and the case reads as none.
    glassLapsed: { userId: 12, permissions: BASE },
    banReader: { userId: 20, permissions: [...BASE, 'admin:user:ban'] },
    referral: { userId: 20, permissions: [...BASE, 'hr:case:break_glass'] },
    overrider: { userId: 11, permissions: [...BASE, 'hr:recruiter', 'hr:case:override_recusal'] },
} as const;

/** The base world's cases and more: an access list, break glass, an override, a statement, a ban appeal, a referral. */
function world(): World & { extra: Record<string, Array<Record<string, unknown>>> } {
    const w = baseWorld();
    w.cases.push(
        caseRow(uuid(2111), 80, { kind: 'ban_appeal', ban_id: 900, subject_user_id: 20 }),
        caseRow(uuid(2112), 81, { outcome: 'referred_command', subject_user_id: 10 }),
        caseRow(uuid(2113), 82, { subject_user_id: 12 }),
        caseRow(uuid(2114), 83, { sensitivity: 'restricted', subject_user_id: 20 }),
        ownApplication(uuid(2115), 84, 10, 'Mina Tran', uuid(2201), { outcome: 'accepted', decided_at: AT(90) }),
    );
    w.caseLogs.push(
        { ...caseLogRow(uuid(2302), uuid(2113), []), named_user_ids: null, statement_by_user_id: 11 },
        caseLogRow(uuid(2303), uuid(2114), [10]),
    );
    return {
        ...w,
        extra: {
            hr_case_access: [{ id: 1, organization_id: ORG, case_id: uuid(2114), user_id: 10, can_write: false, removed_at: null }, { id: 2, organization_id: ORG, case_id: uuid(2102), user_id: 10, can_write: true, removed_at: null }],
            hr_case_glass: [{ id: 1, organization_id: ORG, case_id: uuid(2103), actor_id: 12 }],
            hr_case_overrides: [{ id: 1, organization_id: ORG, case_id: uuid(2104), user_id: 11 }],
            organization_bans: [{ id: 900, organization_id: ORG, banned_by: 11 }],
        },
    };
}

async function at<T>(read: () => Promise<T>): Promise<{ answer: T; most: number }> {
    const w = world();
    const fake = fakeOf(w);
    Object.assign(fake.state.tables, w.extra);
    const watch = watchStatements(fake.client);
    h.fake = fake;
    cache.clear();
    const answer = await read();
    return { answer, most: watch.most() };
}

const orgCases = (): CaseAuthRow[] => world().cases.filter((c) => c.organization_id === ORG) as unknown as CaseAuthRow[];

describe("People Ops' case access at a search's pace", () => {
    for (const [name, actor] of Object.entries(ACTORS)) {
        it(`${name}: the same scope and the same access to every case, one statement at a time`, async () => {
            const scope = await at(() => readCaseScope(ORG, actor));
            const scopeSeq = await at(() => readCaseScope(ORG, actor, SEQUENCED));
            expect(scopeSeq.answer).toEqual(scope.answer);
            expect(scopeSeq.most).toBe(1);
            const many = await at(() => readCaseAccessMany(ORG, actor, orgCases()));
            const manySeq = await at(() => readCaseAccessMany(ORG, actor, orgCases(), undefined, SEQUENCED));
            expect([...manySeq.answer].sort()).toEqual([...many.answer].sort());
            expect(manySeq.most).toBe(1);
        });
    }

    it('the viewers really differ (the parity is over different answers), and the screens hold several statements at once', async () => {
        const levels = async (actor: { userId: number; permissions: readonly string[] }) =>
            Object.fromEntries([...(await at(() => readCaseAccessMany(ORG, actor, orgCases()))).answer].map(([id, a]) => [id, `${a.level}:${a.why}`]));
        const caseworker = await levels(ACTORS.caseworker);
        expect(caseworker[uuid(2101)]).toBe('full:caseworker');
        expect(caseworker[uuid(2102)]).toBe('row:restricted');
        expect(caseworker[uuid(2103)]).toBe('withheld:sealed');
        expect(caseworker[uuid(2104)]).toBe('withheld:recused');
        expect(caseworker[uuid(2105)]).toBe('none:subject');
        expect(caseworker[uuid(2111)]).toBe('withheld:recused');
        expect(caseworker[uuid(2113)]).toBe('withheld:recused');
        const listed = await levels(ACTORS.listed);
        expect(listed[uuid(2102)]).toBe('full:access_list');
        expect(listed[uuid(2114)]).toBe('withheld:recused');
        expect((await levels(ACTORS.glass))[uuid(2103)]).toBe('full:break_glass');
        expect((await levels(ACTORS.glassLapsed))[uuid(2103)]).toBe('none:no_access');
        expect((await levels(ACTORS.referral))[uuid(2112)]).toBe('full:referral');
        expect((await levels(ACTORS.overrider))[uuid(2104)]).toBe('full:override');
        expect((await at(() => readCaseAccessMany(ORG, ACTORS.caseworker, orgCases()))).most).toBeGreaterThan(1);
    });

    it("a member's own requests: the same rows either way, one statement at a time", async () => {
        const screens = await at(() => readMyRequests(ORG, 10, NOW));
        const search = await at(() => readMyRequests(ORG, 10, NOW, SEQUENCED));
        expect(search.answer).toEqual(screens.answer);
        expect(search.answer.open.map((r) => [r.id, r.title])).toEqual([[uuid(2107), 'Kestrel pilot · Flight']]);
        expect(search.most).toBe(1);
        expect(screens.most).toBeGreaterThan(1);
    });
});
