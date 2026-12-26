// @vitest-environment node
// Under "Direct lead only" a member's DIRECT LEAD is the nearest ACTIVE lead above them in the chain of command. The walk
// starts at their own unit, or, when they lead any unit in their own chain, at the unit above the highest one they lead; it
// passes over a unit with no lead, or whose lead has left, was deleted, is on the Client role by id or is not in the org; it
// is cycle-safe and strict as the chain walk is. A member in no unit, or with no active lead above, has none. A candidate is
// recused for the chain exactly when they are the subject's direct lead, or the subject is theirs. A lead's standing is read
// as caseAccess reads a departed viewer, plus a ban for good, strictly (lib/db/recusal.ts readLeadStanding): a failed read,
// or a Client role that cannot be placed, refuses. The whole chain never reads it, and its answers are the lane's
// (tests/recusalScopeCasework.test.ts and the frozen projection). Mutation-proved: with directSeatStrict counting every lead
// as active (the standing check taken out), the departed-lead tests here and in tests/review1211RecusalV3.test.ts turn red.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ roles: null as null | (() => Promise<unknown>) }));
vi.mock('../lib/db/common', async (o) => {
    const m = (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o());
    return { ...m, getSystemRoles: () => (h.roles ? h.roles() : m.getSystemRoles()) };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, UNIT, CASE, resetWorld, rows, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { readCaseAccessMany } = await import('../lib/db/peopleOpsReads/access');
const { readLeadStanding, RECUSAL_SETTINGS_KEY } = await import('../lib/db/recusal');
const { recusalReasons, chainLeadIds } = await import('../lib/recusal');

type Link = { id: number; parentUnitId: number | null; leaderId: number | null };
type Row = Record<string, unknown>;
type Ctx = import('../lib/recusal').RecusalContext;
const ctx = (subjectId: number, over: Partial<Ctx> = {}): Ctx => ({ subjectId, statementAuthorIds: [], namedIds: [], ...over });
/** Every lead on these units, active but for those in `gone`. */
const standing = (units: Link[], gone: number[] = []) =>
    new Map(units.filter((u) => u.leaderId !== null).map((u) => [u.leaderId as number, !gone.includes(u.leaderId as number)]));
const rel = (units: Link[], unitOf: Map<number, number | null>, scope: 'chain' | 'direct', gone: number[] = []) =>
    ({ units, unitOf, scope, leadStanding: standing(units, gone) });

/** The member's direct lead under `direct` (null for none), read off recusalReasons over everyone `unitOf` holds. */
function directLeadOf(member: number, units: Link[], unitOf: Map<number, number | null>, gone: number[] = []): number | null {
    const cands = [...unitOf.keys()].filter((c) => c !== member);
    const m = recusalReasons(ctx(member), cands, rel(units, unitOf, 'direct', gone));
    const over = cands.filter((c) => (m.get(c) ?? []).some((r) => r.code === 'commands_subject'));
    expect(over.length, `member ${member} has one direct lead at most`).toBeLessThanOrEqual(1);
    return over[0] ?? null;
}
/** The chain codes `cand` carries on a case about `subject`. */
const codes = (subject: number, cand: number, units: Link[], unitOf: Map<number, number | null>, scope: 'chain' | 'direct', gone: number[] = []) =>
    (recusalReasons(ctx(subject), [cand], rel(units, unitOf, scope, gone)).get(cand) ?? []).map((r) => r.code);

// wing(1) > squad(2) > team(3).
const layout = (wing: number | null, squad: number | null, team: number | null): Link[] => [
    { id: 1, parentUnitId: null, leaderId: wing }, { id: 2, parentUnitId: 1, leaderId: squad }, { id: 3, parentUnitId: 2, leaderId: team },
];

describe('the rule, pure: the nearest active lead above', () => {
    it('a vacant unit above is passed over, for a plain member and for a unit lead alike', () => {
        const units = layout(10, null, 30);
        const at = new Map<number, number | null>([[10, 1], [21, 2], [30, 3], [31, 3]]);
        expect(directLeadOf(21, units, at)).toBe(10);   // in the lead-less squad: the wing's lead
        expect(directLeadOf(30, units, at)).toBe(10);   // leads the team, squad vacant: the wing's lead
        expect(directLeadOf(31, units, at)).toBe(30);   // in the team: its lead
        expect(directLeadOf(10, units, at)).toBeNull(); // nobody above
        // Nobody only when no active lead sits anywhere above.
        expect(directLeadOf(30, layout(null, null, 30), new Map([[30, 3], [31, 3]]))).toBeNull();
    });

    it('a departed lead above is passed over: the live lead over them is the direct lead, both ways', () => {
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, null], [21, 2], [30, 3], [31, 3]]);
        // 20 leads the squad and has left (unit_id null; units.leader_id untouched).
        expect(directLeadOf(21, units, at, [20])).toBe(10);
        expect(directLeadOf(30, units, at, [20])).toBe(10);
        expect(directLeadOf(31, units, at, [20])).toBe(30);
        expect(codes(30, 10, units, at, 'direct', [20])).toEqual(['commands_subject']);
        expect(codes(10, 30, units, at, 'direct', [20])).toEqual(['commanded_by_subject']);
        expect(codes(21, 10, units, at, 'direct', [20])).toEqual(['commands_subject']);
        // The control: with 20 still a member, 20 is theirs and the wing's lead is free.
        expect(directLeadOf(21, units, at)).toBe(20);
        expect(directLeadOf(30, units, at)).toBe(20);
        expect(codes(30, 10, units, at, 'direct')).toEqual([]);
        // Every lead above gone: none.
        expect(directLeadOf(30, units, at, [20, 10])).toBeNull();
    });

    it('The case\'s own subject is never passed over; gone or banned, the members their units name stay out of their case', () => {
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, null], [21, 2], [30, 3], [31, 3]]);
        // 20 leads the squad and is gone. On 20's own case, 21 (in the squad) and 30 (leading the team under it) stay out.
        expect(codes(20, 21, units, at, 'direct', [20])).toEqual(['commanded_by_subject']);
        expect(codes(20, 30, units, at, 'direct', [20])).toEqual(['commanded_by_subject']);
        // 31 answers to 30, who is current: not led by 20.
        expect(codes(20, 31, units, at, 'direct', [20])).toEqual([]);
        // On anyone else's case 20 is passed over as before: the wing's lead is 21's direct lead, and 20 is nobody's.
        expect(directLeadOf(21, units, at, [20])).toBe(10);
        expect(codes(21, 20, units, at, 'direct', [20])).toEqual([]);
        expect(codes(10, 21, units, at, 'direct', [20])).toEqual(['commanded_by_subject']);
    });

    it('a member leading the unit they sit in answers to the lead over it', () => {
        const units = layout(10, 20, null);
        const at = new Map<number, number | null>([[10, 1], [20, 2], [22, 2]]);
        expect(directLeadOf(20, units, at)).toBe(10);
        expect(directLeadOf(22, units, at)).toBe(20);
        expect(codes(20, 10, units, at, 'direct')).toEqual(['commands_subject']);
        expect(codes(10, 20, units, at, 'direct')).toEqual(['commanded_by_subject']);
    });

    it('a lead placed below the unit they lead answers to the lead over that unit, never to their own subordinate', () => {
        // 20 leads the squad but sits in the team, which 30 leads.
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, 3], [30, 3]]);
        expect(directLeadOf(20, units, at)).toBe(10);
        expect(directLeadOf(30, units, at)).toBe(20);
        // On a case about 20: the wing's lead is recused (20's direct lead); 30 only as the one 20 directly leads.
        expect(codes(20, 10, units, at, 'direct')).toEqual(['commands_subject']);
        expect(codes(20, 30, units, at, 'direct')).toEqual(['commanded_by_subject']);
        // A lead placed BESIDE the unit they lead (a sibling) leads nothing in their own chain: the walk is their own chain,
        // so their direct lead is the sibling unit's lead, as placed.
        const sibling: Link[] = [...layout(10, 20, null), { id: 4, parentUnitId: 1, leaderId: 40 }];
        expect(directLeadOf(20, sibling, new Map([[10, 1], [20, 4], [40, 4]]))).toBe(40);
    });

    it('a member leading two units in their chain: the walk starts above the highest one', () => {
        // 20 leads the team and the squad, sits in the team: the wing's lead is theirs.
        expect(directLeadOf(20, layout(10, 20, 20), new Map([[10, 1], [20, 3]]))).toBe(10);
        // 20 leads the team and the wing, not the squad between (25 leads it): nobody above the wing, so none; and 25's is 20.
        const units = layout(20, 25, 20);
        const at = new Map<number, number | null>([[20, 3], [25, 2]]);
        expect(directLeadOf(20, units, at)).toBeNull();
        expect(directLeadOf(25, units, at)).toBe(20);
        expect(codes(20, 25, units, at, 'direct')).toEqual(['commanded_by_subject']);
    });

    it('cycle-safe: each walk ends at the first unit already walked', () => {
        const cycle: Link[] = [{ id: 4, parentUnitId: 5, leaderId: 40 }, { id: 5, parentUnitId: 4, leaderId: 50 }];
        const at = new Map<number, number | null>([[40, 4], [41, 4], [50, 5]]);
        expect(directLeadOf(40, cycle, at)).toBe(50);
        expect(directLeadOf(50, cycle, at)).toBe(40);
        expect(directLeadOf(41, cycle, at)).toBe(40);
        expect(codes(40, 50, cycle, at, 'direct')).toEqual(['commands_subject', 'commanded_by_subject']);
        // The other lead on the cycle gone: none for 40 (the walk does not come round again).
        expect(directLeadOf(40, cycle, at, [50])).toBeNull();
        // One member leading every unit on the cycle: none.
        const own: Link[] = [{ id: 4, parentUnitId: 5, leaderId: 40 }, { id: 5, parentUnitId: 4, leaderId: 40 }];
        expect(directLeadOf(40, own, new Map([[40, 4]]))).toBeNull();
    });

    it('no unit: no direct lead, and nobody is theirs', () => {
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [60, null]]);
        expect(directLeadOf(60, units, at)).toBeNull();
        for (const lead of [10, 20, 30]) {
            expect(codes(60, lead, units, at, 'direct')).toEqual([]);
            expect(codes(lead, 60, units, at, 'direct')).toEqual([]);
        }
    });

    it('the subject as a candidate is the subject alone; the parties and the case\'s relations recuse under direct', () => {
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [31, 3], [60, null], [61, null]]);
        const r = (cands: number[], over: Partial<Ctx>) => {
            const m = recusalReasons(ctx(31, over), cands, rel(units, at, 'direct'));
            return Object.fromEntries(cands.map((c) => [c, (m.get(c) ?? []).map((x) => x.code)]));
        };
        expect(r([31], {})).toEqual({ 31: ['subject'] });
        // Far up the chain or in no unit, a party or a relation stays out; 30, the direct lead, carries both.
        expect(r([10, 20, 60, 61, 30], { complainantId: 10, statementAuthorIds: [20], namedIds: [60], appealedDeciderId: 30, extra: [{ memberId: 61, reason: 'court' }] }))
            .toEqual({ 10: ['complainant'], 20: ['statement_author'], 60: ['named'], 61: ['extra'], 30: ['commands_subject', 'appealed_decider'] });
        // A departed direct lead who is also the complainant: still the complainant (no chain reason, the seat passed over).
        const m = recusalReasons(ctx(31, { complainantId: 30 }), [30, 20], rel(units, at, 'direct', [30]));
        expect(m.get(30)?.map((x) => x.code)).toEqual(['complainant']);
        expect(m.get(20)?.map((x) => x.code)).toEqual(['commands_subject']);
    });

    it('never wider than the whole chain, on every layout here', () => {
        const layouts: Array<[Link[], Map<number, number | null>, number[]]> = [
            [layout(10, null, 30), new Map([[10, 1], [21, 2], [30, 3], [31, 3]]), []],
            [layout(10, 20, 30), new Map([[10, 1], [20, null], [21, 2], [30, 3], [31, 3]]), [20]],
            [layout(10, 20, 30), new Map([[10, 1], [20, 3], [30, 3]]), []],
            [layout(20, 25, 20), new Map([[20, 3], [25, 2]]), []],
            [[{ id: 4, parentUnitId: 5, leaderId: 40 }, { id: 5, parentUnitId: 4, leaderId: 50 }], new Map([[40, 4], [41, 4], [50, 5]]), [50]],
        ];
        for (const [units, at, gone] of layouts) {
            const all = [...at.keys()];
            for (const subject of all) {
                const wide = recusalReasons(ctx(subject), all, rel(units, at, 'chain', gone));
                const narrow = recusalReasons(ctx(subject), all, rel(units, at, 'direct', gone));
                for (const c of all) {
                    const w = (wide.get(c) ?? []).map((x) => x.code);
                    for (const x of narrow.get(c) ?? []) expect(w, `${subject}/${c}`).toContain(x.code);
                }
            }
        }
    });

    it('strict: a lead the walk weighs whose standing was not read throws; the whole chain never needs it', () => {
        const units = layout(10, 20, 30);
        const at = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [31, 3]]);
        expect(() => recusalReasons(ctx(31), [10], { units, unitOf: at, scope: 'direct' })).toThrow(/standing of lead 30 was not read/);
        expect(() => recusalReasons(ctx(31), [10], { units, unitOf: at, scope: 'direct', leadStanding: new Map([[10, true]]) })).toThrow(/standing of lead 30/);
        expect(() => recusalReasons(ctx(31), [10], { units: [], unitOf: at, scope: 'direct', leadStanding: standing(units) })).toThrow(/was not read/);
        // The whole chain is the lane's, standing or none, a departed lead included.
        expect(recusalReasons(ctx(31), [10, 20, 30], { units, unitOf: at, scope: 'chain' })).toEqual(recusalReasons(ctx(31), [10, 20, 30], rel(units, at, 'chain', [20])));
        expect(codes(31, 20, units, at, 'chain', [20])).toEqual(['commands_subject']);
    });

    it('chainLeadIds: every lead on each member\'s chain, once; strict on an unread unit', () => {
        const units: Link[] = [...layout(10, 20, 30), { id: 4, parentUnitId: 5, leaderId: 40 }, { id: 5, parentUnitId: 4, leaderId: 50 }, { id: 6, parentUnitId: null, leaderId: 60 }];
        expect(chainLeadIds({ units, unitOf: new Map([[31, 3], [21, 2], [41, 4], [70, null]]) }).sort()).toEqual([10, 20, 30, 40, 50]);
        expect(() => chainLeadIds({ units: [], unitOf: new Map([[31, 3]]) })).toThrow(/was not read/);
    });
});

describe('the standing, read as caseAccess reads a departed viewer (readLeadStanding)', () => {
    beforeEach(() => { resetWorld(); h.roles = null; });
    const user = (id: number) => (W.db.tables.users as Row[]).find((u) => u.id === id)!;
    const standingReads = () => W.db.calls.filter((c) => c.table === 'users' && c.verb === 'select'
        && c.columns === 'id, role_id, departed_at, deleted_at' && c.preds.some((p) => p.op === 'in' && p.col === 'id')).length;

    it('a current member is in the org, not departed, not deleted, not on the Client role by id; no row is not a member', async () => {
        user(U.other).deleted_at = '2026-02-01T00:00:00.000Z';
        const got = await readLeadStanding(ORG, [U.lead, U.departed, U.other, U.client, U.foreign, 12345]);
        expect(Object.fromEntries(got)).toEqual({ [U.lead]: true, [U.departed]: false, [U.other]: false, [U.client]: false, [U.foreign]: false, 12345: false });
        expect(await readLeadStanding(ORG, [])).toEqual(new Map());
        expect(standingReads()).toBe(1);
    });

    it('Banned for good (un-lifted, no expiry) is not current; a lifted or temporary ban, or another org\'s, leaves them current', async () => {
        (W.db.tables.organization_bans as Row[]).push(
            { id: 1, organization_id: ORG, user_id: U.lead, lifted_at: null, expires_at: null },
            { id: 2, organization_id: ORG, user_id: U.other, lifted_at: '2026-02-01T00:00:00.000Z', expires_at: null },
            { id: 3, organization_id: ORG, user_id: U.worker, lifted_at: null, expires_at: '2099-01-01T00:00:00.000Z' },
            { id: 4, organization_id: 'elsewhere', user_id: U.subject, lifted_at: null, expires_at: null },
        );
        const got = await readLeadStanding(ORG, [U.lead, U.other, U.worker, U.subject]);
        expect(Object.fromEntries(got)).toEqual({ [U.lead]: false, [U.other]: true, [U.worker]: true, [U.subject]: true });
        // One bans read beside the one rows read, org-scoped, un-lifted and unexpiring only, user_id alone.
        const bans = W.db.calls.filter((c) => c.table === 'organization_bans' && c.verb === 'select');
        expect(bans).toHaveLength(1);
        expect(bans[0].columns).toBe('user_id');
        expect(bans[0].preds).toEqual(expect.arrayContaining([
            expect.objectContaining({ op: 'eq', col: 'organization_id', val: ORG }),
            expect.objectContaining({ op: 'is', col: 'lifted_at', val: null }),
            expect.objectContaining({ op: 'is', col: 'expires_at', val: null }),
        ]));
        expect(standingReads()).toBe(1);
    });

    it('a failed read, or a Client role that cannot be placed, throws: never drawn as gone or as active', async () => {
        W.db.fail = (c) => (c.table === 'users' && c.preds.some((p) => p.op === 'in') ? { code: '57014', message: 'timeout' } : null);
        await expect(readLeadStanding(ORG, [U.lead])).rejects.toThrow(/readLeadStanding: 57014/);
        W.db.fail = (c) => (c.table === 'organization_bans' ? { code: '57014', message: 'timeout' } : null);
        await expect(readLeadStanding(ORG, [U.lead])).rejects.toThrow(/readLeadStanding: 57014/);
        W.db.fail = () => null;
        h.roles = async () => ({ member: { id: 2, name: 'Member' } });
        await expect(readLeadStanding(ORG, [U.lead])).rejects.toThrow(/Client role could not be placed/);
        await expect(readLeadStanding('', [U.lead])).rejects.toThrow(/organizationId is required/);
    });
});

describe('the real reads (the case world: the subject sits in the squad, the lead in the wing above it)', () => {
    const lead = { userId: U.lead, permissions: ['hr:recruiter'] };
    const unit = (id: number) => (W.db.tables.units as Row[]).find((u) => u.id === id)!;
    const user = (id: number) => (W.db.tables.users as Row[]).find((u) => u.id === id)!;
    const setDirect = () => { (W.db.tables.settings ||= []).push({ organization_id: ORG, key: RECUSAL_SETTINGS_KEY, value: { scope: 'direct' } }); };
    const standingReads = () => W.db.calls.filter((c) => c.table === 'users' && c.preds.some((p) => p.op === 'in' && p.col === 'id')
        && c.columns === 'id, role_id, departed_at, deleted_at').length;
    beforeEach(() => {
        resetWorld();
        h.roles = null;
        unit(UNIT.wing).leader_id = U.lead;
    });

    it('a squad lead who left, was deleted, is a Client, is another org\'s or is banned for good: the wing lead is the subject\'s direct lead (withheld)', async () => {
        setDirect();
        for (const gone of [U.departed, U.client, U.foreign]) {
            unit(UNIT.squad).leader_id = gone;
            expect((await readCaseAccess(ORG, CASE.routine, lead))?.access, `squad lead ${gone}`).toMatchObject({ level: 'withheld', why: 'recused' });
            expect((await readCaseAccessMany(ORG, lead, rows('hr_applications', { id: CASE.routine }) as never)).get(CASE.routine)).toMatchObject({ level: 'withheld' });
        }
        unit(UNIT.squad).leader_id = U.other;
        user(U.other).deleted_at = '2026-02-01T00:00:00.000Z';
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        // Banned for good, their row and their lead seat untouched.
        user(U.other).deleted_at = null;
        (W.db.tables.organization_bans as Row[]).push({ id: 9, organization_id: ORG, user_id: U.other, lifted_at: null, expires_at: null });
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        expect((await readCaseAccessMany(ORG, lead, rows('hr_applications', { id: CASE.routine }) as never)).get(CASE.routine)).toMatchObject({ level: 'withheld' });
        (W.db.tables.organization_bans as Row[]).length = 0;
        // The squad's lead a current member: they are the direct lead, and the wing lead reads it in full.
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'full', why: 'caseworker' });
        expect((await readCaseAccessMany(ORG, lead, rows('hr_applications', { id: CASE.routine }) as never)).get(CASE.routine)).toMatchObject({ level: 'full' });
    });

    it('a lead placed below the unit they lead: the lead over it is recused, and so is the team lead under them', async () => {
        (W.db.tables.units as Row[]).push({ id: 102, organization_id: ORG, parent_unit_id: UNIT.squad, leader_id: U.worker });
        unit(UNIT.squad).leader_id = U.subject;
        user(U.subject).unit_id = 102;
        user(U.worker).unit_id = 102;
        setDirect();
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.viewer.recusal).toEqual([{ code: 'commands_subject', unitId: UNIT.wing }]);
        const team = await readCaseAccess(ORG, CASE.routine, { userId: U.worker, permissions: ['hr:recruiter'] });
        expect(team?.viewer.recusal).toEqual([{ code: 'commanded_by_subject', unitId: UNIT.squad }]);
        expect(team?.access).toMatchObject({ level: 'withheld', why: 'recused' });
    });

    it('the whole chain reads no standing; direct reads it once per recusal read, after the units', async () => {
        unit(UNIT.squad).leader_id = U.departed;
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        expect(standingReads()).toBe(0);
        setDirect();
        const from = W.db.calls.length;
        await readCaseAccess(ORG, CASE.routine, lead);
        expect(standingReads()).toBe(1);
        const calls = W.db.calls.slice(from);
        const units = calls.findIndex((c) => c.table === 'units');
        const read = calls.findIndex((c) => c.table === 'users' && c.columns === 'id, role_id, departed_at, deleted_at' && c.preds.some((p) => p.op === 'in'));
        expect(units).toBeGreaterThanOrEqual(0);
        expect(read).toBeGreaterThan(units);
    });

    it('a failed standing read refuses under direct: caseAccess, the bulk read and an opener throw; nothing is written', async () => {
        unit(UNIT.squad).leader_id = U.departed;
        setDirect();
        W.db.fail = (c) => (c.table === 'users' && c.columns === 'id, role_id, departed_at, deleted_at' && c.preds.some((p) => p.op === 'in')
            ? { code: 'XX000', message: 'down' } : null);
        await expect(readCaseAccess(ORG, CASE.routine, lead)).rejects.toThrow(/readLeadStanding/);
        await expect(readCaseAccessMany(ORG, lead, rows('hr_applications', { id: CASE.routine }) as never)).rejects.toThrow(/readLeadStanding/);
        const before = writesSoFar();
        await expect(C.openCase(ORG, lead, { kind: 'conduct', subjectUserId: U.subject, statement: 'What happened' })).rejects.toThrow();
        expect(writesSoFar()).toBe(before);
    });
});
