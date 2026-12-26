import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { makeGovDb } from './fixtures/govClockDb';
import {
    ORG, NOW, DAY, iso, M, JUDGES, HR_CASE, ORDER, OFFICE, justiceSeed, installOpenCase, firstPick, type OpenCaseLog,
} from './fixtures/justiceDb';

// =============================================================================
// The bench: drawn at random from the unconflicted judges, and recorded
// =============================================================================
// The pool is the live holders of the org's live judging offices, less the system Client ROLE ID, the departed, the
// actively banned and anyone away today. People Ops' recusalOf (STRICT) takes out every conflicted judge, the court's
// own relations riding ctx.extra (the referrer, the one putting the case, an order's office's holders, …). Fewer
// eligible than the bench needs is NO_BENCH: never a smaller bench, and NOTHING is written (a People Ops case stays with
// People Ops).

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    away: new Map<number, string>(),
    sendToCourt: null as unknown as Mock<(...args: unknown[]) => Promise<void>>,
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
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/hrCases', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/hrCases')>()),
    sendToCourt: (...args: unknown[]) => h.sendToCourt(...args),
}));
vi.mock('../lib/db/absences', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/absences')>()),
    readAwayUntil: async () => new Map(h.away),
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => false,
}));

const { referCase } = await import('../lib/db/government/justice/refer');
const { releaseBenchSeatsOfOffice } = await import('../lib/db/government/justice/bench');

let rpc: OpenCaseLog;
beforeEach(() => {
    h.db = makeGovDb(justiceSeed());
    rpc = installOpenCase(h.db);
    h.away = new Map();
    h.sendToCourt = vi.fn(async () => undefined);
});

const OFFICER = { id: M.officer, permissions: ['gov:view', 'hr:recruiter'] };
const FILER = { id: M.filer, permissions: ['gov:view'] };
const refer = (actor: { id: number; permissions: string[] }, input: Record<string, unknown>, rng = firstPick) =>
    referCase(ORG, actor, { inGame: true, allegation: 'Took the cargo and ran.', ...input }, { rng, now: new Date(NOW) })
        .then((r) => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e: e as Error & { clientCode?: string; httpStatus?: number } }));
const judgeCount = (n: number) => {
    // Keep the first n judges' seats live; end the rest.
    for (const s of h.db.tables.government_position_holders) {
        if (s.position_id === OFFICE.judging && !JUDGES.slice(0, n).includes(s.user_id as number)) s.ended_at = iso(NOW - DAY);
    }
};
const conflict = (judge: number) => { h.db.tables.units[0].leader_id = judge; }; // the judge leads the accused's unit
const draw = () => h.db.tables.government_case_draws[0];
const benchOf = () => h.db.tables.government_case_bench.map((b) => b.member_id).sort();
const nothingWritten = () => {
    expect(rpc.calls).toEqual([]);
    expect(h.db.tables.government_cases).toEqual([]);
    expect(h.db.tables.government_case_draws).toEqual([]);
    expect(h.db.tables.government_case_bench).toEqual([]);
};

describe('a conflict refuses the case with nothing written', () => {
    it('Court: the one judge leads the accused\'s unit: NO_BENCH, and the People Ops case stays with People Ops', async () => {
        h.db.tables.government_configs[0].justice_mode = 'court';
        judgeCount(1);
        conflict(M.j1);
        const out = await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE });
        expect(out.ok).toBe(false);
        if (!out.ok) {
            expect(out.e.clientCode).toBe('NO_BENCH');
            expect(out.e.httpStatus).toBe(409);
            expect(out.e.message).toBe('Not enough judges without a conflict to hear this case. It stays with People Ops.');
        }
        nothingWritten();
        expect(h.sendToCourt).not.toHaveBeenCalled();
        expect(h.db.tables.hr_applications[0].ladder_stage).toBe('reported');
    });

    it('the same judge without the conflict sits', async () => {
        h.db.tables.government_configs[0].justice_mode = 'court';
        judgeCount(1);
        expect((await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE })).ok).toBe(true);
        expect(benchOf()).toEqual([M.j1]);
    });
});

describe('never a smaller bench', () => {
    it('Tribunal with three judges, one conflicted: NO_BENCH, never a bench of two', async () => {
        judgeCount(3);
        conflict(M.j2);
        const out = await refer(FILER, { basis: 'party', targetUserId: M.accused });
        expect(out.ok).toBe(false);
        if (!out.ok) {
            expect(out.e.clientCode).toBe('NO_BENCH');
            expect(out.e.message).toBe("Not enough judges without a conflict to hear this case. It can't be heard.");
        }
        nothingWritten();
    });

    it('Tribunal with four judges, one conflicted: three sit, the draw records the eligible and the recused count only', async () => {
        judgeCount(4);
        conflict(M.j2);
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(benchOf()).toEqual([M.j1, M.j3, M.j4]);
        expect(draw()).toMatchObject({ eligible: [M.j1, M.j3, M.j4], drawn: [M.j1, M.j3, M.j4], recused_count: 1, reason: 'opening' });
    });

    it('the draw is random over the eligible ascending (the injected rng decides which three)', async () => {
        // Fisher-Yates over the ascending pool [51..55]: each pick swaps place i with place i + 2, so 53, 54, 55 come first.
        const picks = [2, 2, 2];
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused }, () => picks.shift() as number)).ok).toBe(true);
        expect(draw().eligible).toEqual(JUDGES);
        expect(benchOf()).toEqual([M.j3, M.j4, M.j5]);
    });
});

describe('the pool', () => {
    it('leaves out a Client (by role id), a departed judge, an actively banned judge and a judge away today', async () => {
        const u = (id: number) => h.db.tables.users.find((r) => r.id === id)!;
        u(M.j1).role_id = 1;
        u(M.j2).departed_at = iso(NOW - DAY);
        h.db.tables.organization_bans.push({ organization_id: ORG, user_id: M.j3, lifted_at: null, expires_at: iso(NOW + DAY) });
        h.away.set(M.j4, '2026-10-20');
        h.db.tables.government_configs[0].justice_mode = 'court';
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(draw().eligible).toEqual([M.j5]);
        expect(benchOf()).toEqual([M.j5]);
    });

    it('a lifted or expired ban leaves the judge in the pool', async () => {
        h.db.tables.organization_bans.push(
            { organization_id: ORG, user_id: M.j1, lifted_at: iso(NOW - DAY), expires_at: null },
            { organization_id: ORG, user_id: M.j2, lifted_at: null, expires_at: iso(NOW - DAY) },
        );
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(draw().eligible).toEqual(JUDGES);
    });

    it('a seat in an abolished judging office, or an office that cannot judge, is not in the pool', async () => {
        h.db.tables.government_position_holders.push({ id: 900, organization_id: ORG, position_id: OFFICE.abolished, user_id: M.senator, started_at: iso(NOW - DAY), ended_at: null, term_ends_at: null });
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(draw().eligible).toEqual(JUDGES);
    });
});

describe('the court\'s own relations (ctx.extra) keep a judge with a stake off the bench', () => {
    it('a judge who refers, and a judge who holds the challenged order\'s office, never sit', async () => {
        // j1 refers from a power seat; j2 sits in the ministry that issued the order.
        h.db.tables.government_position_holders.push(
            { id: 910, organization_id: ORG, position_id: OFFICE.senate, user_id: M.j1, started_at: iso(NOW - DAY), ended_at: null, term_ends_at: null },
            { id: 911, organization_id: ORG, position_id: OFFICE.ministry, user_id: M.j2, started_at: iso(NOW - DAY), ended_at: null, term_ends_at: null },
        );
        expect((await refer({ id: M.j1, permissions: ['gov:view'] }, { basis: 'seat', orderId: ORDER })).ok).toBe(true);
        expect(draw()).toMatchObject({ eligible: [M.j3, M.j4, M.j5], recused_count: 2 });
    });

    it('the complainant and the accused never sit (they are judges here, and parties)', async () => {
        expect((await refer({ id: M.j1, permissions: ['gov:view'] }, { basis: 'party', targetUserId: M.j2 })).ok).toBe(true);
        expect(draw().eligible).toEqual([M.j3, M.j4, M.j5]);
    });
});

describe('no permission lifts a recusal: \'s override and break glass are never read', () => {
    it('a conflicted judge holding the override and break glass, with both rows on the People Ops case, is still recused', async () => {
        h.db.tables.government_configs[0].justice_mode = 'court';
        judgeCount(1);
        conflict(M.j1);
        h.db.tables.hr_case_overrides.push({ id: 1, organization_id: ORG, case_id: HR_CASE, user_id: M.j1 });
        h.db.tables.hr_case_glass.push({ id: 1, organization_id: ORG, case_id: HR_CASE, actor_id: M.j1 });
        h.db.tables.hr_case_access.push({ organization_id: ORG, case_id: HR_CASE, user_id: M.j1, can_write: true, removed_at: null });
        const out = await refer(OFFICER, { basis: 'hr', hrCaseId: HR_CASE });
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.e.clientCode).toBe('NO_BENCH');
        nothingWritten();
        // Only the referrer's own access read touches those tables, and only for the referrer.
        const reads = h.db.calls.filter((c) => c.table === 'hr_case_overrides' || c.table === 'hr_case_glass');
        expect(reads.every((c) => c.preds.some((p) => (p.col === 'user_id' || p.col === 'actor_id') && p.val === M.officer))).toBe(true);
    });

    it('a party-basis bench reads no People Ops override or break-glass table at all', async () => {
        expect((await refer(FILER, { basis: 'party', targetUserId: M.accused })).ok).toBe(true);
        expect(h.db.calls.filter((c) => c.table === 'hr_case_overrides' || c.table === 'hr_case_glass')).toEqual([]);
    });
});

describe('an office that stops judging leaves the benches of the cases being heard', () => {
    it('the hearing\'s bench rows end seat_ended; a decided case\'s bench is left as it was', async () => {
        h.db.tables.government_cases.push(
            { id: 'c-hear', organization_id: ORG, state: 'hearing' },
            { id: 'c-done', organization_id: ORG, state: 'decided' },
        );
        h.db.tables.government_case_bench.push(
            { id: 'b1', organization_id: ORG, case_id: 'c-hear', member_id: M.j1, position_id: OFFICE.judging, left_at: null, left_reason: null },
            { id: 'b2', organization_id: ORG, case_id: 'c-done', member_id: M.j2, position_id: OFFICE.judging, left_at: null, left_reason: null },
            { id: 'b3', organization_id: ORG, case_id: 'c-hear', member_id: M.j3, position_id: OFFICE.senate, left_at: null, left_reason: null },
        );
        expect(await releaseBenchSeatsOfOffice(ORG, OFFICE.judging)).toEqual(['c-hear']);
        const row = (id: string) => h.db.tables.government_case_bench.find((b) => b.id === id)!;
        expect(row('b1')).toMatchObject({ left_reason: 'seat_ended' });
        expect(row('b1').left_at).not.toBeNull();
        expect(row('b2').left_at).toBeNull();
        expect(row('b3').left_at).toBeNull();
    });
});
