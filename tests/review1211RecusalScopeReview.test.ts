// @vitest-environment node
// Review 1211 (correctness + screens): probes behind the review's findings on the recusal scope.
//   1. Justice's `hr` referral door (lib/db/government/justice/refer.ts resolveHr) refuses a recused officer
//      through People Ops' readCaseAccess (`read.viewer.recusal.length > 0`), so the door now follows People Ops'
//      scope: under Direct lead only a lead two units above the subject passes it; under the whole chain they are
//      refused. It is that officer's casework act.
//   2. FIXED: the console's lines said "Only the lead of the member's own unit stays out of their cases", but under
//      Direct lead only a member of the unit the subject leads stays out too. Each line now carries both halves.
//   3. tests/caseCourtRefGovOff.test.ts ("the switch unreadable") fails every `settings` read; the scope read now refuses the
//      whole case file there. A failure of the Government switch's row alone still answers with no court reference; a
//      failure of the scope's row alone refuses the file (strict, as asked). The suite test needs its injection narrowed.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/supabaseServer.js', async () => {
    const { W } = await import('./fixtures/peopleOpsCaseWorld');
    return {
        supabase: { from: (t: string) => W.db.client.from(t), rpc: (fn: string, args: Record<string, unknown>) => W.db.client.rpc(fn, args) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, UNIT, CASE, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { RECUSAL_SETTINGS_KEY } = await import('../lib/db/recusal');
const { recusalReasons } = await import('../lib/recusal');
const { RECUSAL_SCOPE_WORDS } = await import('../lib/recusalWords');
const { cache } = await import('../lib/cache');

type Row = Record<string, unknown>;
const lead = { userId: U.lead, permissions: ['hr:recruiter'] };
const setScope = (scope: string) => { (W.db.tables.settings ||= []).push({ organization_id: ORG, key: RECUSAL_SETTINGS_KEY, value: { scope } }); };
/** The lead heads the WING, above the subject's squad, which another current member leads (the subject's direct lead). */
function leadAboveTheSquad(): void {
    const units = W.db.tables.units as Row[];
    units.find((u) => u.id === UNIT.wing)!.leader_id = U.lead;
    units.find((u) => u.id === UNIT.squad)!.leader_id = U.other;
}
/** resolveHr's own refusal test (refer.ts: full, writable, not by an override, and `read.viewer.recusal.length > 0` refuses). */
const referDoorRefuses = (read: Awaited<ReturnType<typeof readCaseAccess>>): boolean =>
    !read || read.access.level !== 'full' || !read.access.canWrite || read.access.why === 'override' || read.viewer.recusal.length > 0;

beforeEach(() => { resetWorld(); cache.clear(); leadAboveTheSquad(); });

describe('1. the court referral door follows People Ops\' scope (not only the casework)', () => {
    it('whole chain: the wing lead is recused, so resolveHr refuses them NOT_A_REFERRER', async () => {
        const read = await readCaseAccess(ORG, CASE.routine, lead);
        expect(read?.viewer.recusal.map((r) => r.code)).toEqual(['commands_subject']);
        expect(referDoorRefuses(read)).toBe(true);
    });

    it('direct lead only: the same wing lead reads it full and writable with no recusal, so resolveHr lets them refer it', async () => {
        setScope('direct');
        const read = await readCaseAccess(ORG, CASE.routine, lead);
        expect(read?.access).toMatchObject({ level: 'full', canWrite: true, why: 'caseworker' });
        expect(read?.viewer.recusal).toEqual([]);
        expect(referDoorRefuses(read)).toBe(false);
    });
});

describe('2. (fixed) each scope line says both halves: the lead over them and the members under them', () => {
    it('under direct, a member of the unit the subject leads is recused from the subject\'s case', () => {
        const units = [{ id: 1, parentUnitId: null, leaderId: 20 }, { id: 2, parentUnitId: 1, leaderId: 30 }];
        const unitOf = new Map<number, number | null>([[20, 2], [30, 2], [31, 1]]);
        // The subject (20) leads unit 1; member 31 sits in unit 1: recused under direct as under the whole chain.
        const m = recusalReasons({ subjectId: 20, statementAuthorIds: [], namedIds: [] }, [31, 30], { units, unitOf, scope: 'direct', leadStanding: new Map([[20, true], [30, true]]) });
        expect(m.get(31)?.map((r) => r.code)).toEqual(['commanded_by_subject']);
        // 30 sits in the unit they lead, under the subject's: the subject is 30's direct lead. The subject sits in 30's unit
        // but leads the unit above it, so their own walk starts above that: 30 is not theirs.
        expect(m.get(30)?.map((r) => r.code)).toEqual(['commanded_by_subject']);
        // What the page tells the admin choosing it: both halves, never "only the lead".
        expect(RECUSAL_SCOPE_WORDS.direct.detail).toBe("Only a member's direct lead, and anyone they directly lead, stay out of their cases.");
        expect(RECUSAL_SCOPE_WORDS.chain.detail).toBe('Every lead above a member, and everyone under them, stays out of their cases.');
        for (const w of Object.values(RECUSAL_SCOPE_WORDS)) expect(w.detail).toMatch(/lead.*, and .*(under|lead)/);
    });
});

describe('3. a failed settings read: the Government switch\'s row versus the scope\'s row', () => {
    const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
    const keyOf = (call: { preds: Array<{ op: string; col: string; val: unknown }> }) => call.preds.find((p) => p.op === 'eq' && p.col === 'key')?.val;
    beforeEach(() => {
        W.db.tables.government_cases = [{ id: 'gc-1', organization_id: ORG, hr_case_id: CASE.court, ref_year: 2026, ref_seq: 4 }];
        (W.db.tables as Record<string, unknown[]>).settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } }];
    });

    it('only the Government switch\'s row unreadable: the file reads, with no court reference', async () => {
        const before = W.db.fail;
        W.db.fail = (call) => (call.table === 'settings' && keyOf(call as never) === 'governmentsConfig'
            ? { code: '57014', message: 'canceling statement due to statement timeout' } : before(call));
        const a = await readPeopleCase(ORG, owner, CASE.court);
        expect(a?.view).toBe('full');
        expect(a?.view === 'full' ? a.courtRef : 'x').toBeNull();
    });

    it('only the scope\'s row unreadable: the file refuses (strict, never a guessed scope)', async () => {
        const before = W.db.fail;
        W.db.fail = (call) => (call.table === 'settings' && keyOf(call as never) === RECUSAL_SETTINGS_KEY
            ? { code: '57014', message: 'canceling statement due to statement timeout' } : before(call));
        await expect(readPeopleCase(ORG, owner, CASE.court)).rejects.toThrow(/readRecusalScope/);
    });
});
