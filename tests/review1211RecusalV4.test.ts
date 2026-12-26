// Each FINDING probe passes while its finding stands; each HOLD probe passes while the property holds. Nothing here fixes
// anything.
//
//   A lead banned for good keeps their users row (departed_at unset, their role, their unit) and
//         units.leader_id names them still (lib/db/bans.ts createBan, api/actions/bans.ts: "banned for good is gone").
//         readLeadStanding now reads their un-lifted, unexpiring ban in the same wave and counts them gone, so under
//         Direct the live lead over them is the direct lead (withheld). A lifted or temporary ban (a lockout) leaves them
//         current. The walk that asks whether the subject leads a candidate never weighs the subject's own standing, so a
//         squad lead who left (or is banned; a ban appeal's appellant always is) still leads, on their own case, the
//         members units.leader_id says they lead. Proved here on the real register. HOLD Byte-identity under Direct for
//         every other viewer (the frozen matrix); the covered row's keys; Direct never wider than the whole chain, at
//         most one direct lead, the two directions agreeing (the subject read as current on their own case), parties
//         always out (seeded fuzz); a banned lead's own ban appeal stays out of the squad they lead.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, UNIT, CASE, NOW, W, SUBJECT_NAME, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const M = await import('./fixtures/recusalProjectionMatrix');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readAllInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { readLeadStanding } = await import('../lib/db/recusal');
const { filterActivelyBanned } = await import('../lib/db/bans');
const { openCaseHandle } = await import('../lib/caseHandle');
const { recusalReasons, recusedWhyOf } = await import('../lib/recusal');
const { RECUSED_WHY } = await import('../lib/recusalWords');

const TEAM = 102;
const SQUAD2 = 103;
const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
type Row = Record<string, unknown>;
type Link = { id: number; parentUnitId: number | null; leaderId: number | null };
type Ctx = import('../lib/recusal').RecusalContext;
const unit = (id: number) => (W.db.tables.units as Row[]).find((u) => u.id === id)!;
const user = (id: number) => (W.db.tables.users as Row[]).find((u) => u.id === id)!;
const placeIn = (member: number, unitId: number | null) => { user(member).unit_id = unitId; };
const setScope = (scope: string) => { W.db.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }]; };
const rowOf = async (who: { userId: number; permissions: string[] }, caseId: string) => {
    const p = await readCaseworkPage(ORG, who, base, NOW);
    return p.rows.find((r) => (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', (r as { handle: string }).handle) : (r as { id: string }).id) === caseId) as Row | undefined;
};
/** What departure leaves (lib/db/departure.ts): departed, on the Client role, in no unit; units.leader_id untouched. */
const depart = (member: number) => { Object.assign(user(member), { departed_at: new Date(NOW - 86_400_000).toISOString(), role_id: 1, unit_id: null }); };
/** What a ban for good leaves (lib/db/bans.ts createBan; api/actions/bans.ts): one un-lifted, unexpiring ban row, and the
 *  member's users row and units.leader_id exactly as they were (no departure stamped, no role or unit moved). */
const banForGood = (member: number) => {
    (W.db.tables.organization_bans as Row[]).push({
        id: 800 + member, organization_id: ORG, user_id: member, banned_by: U.owner, lifted_at: null, expires_at: null,
        reason: 'Gone for good', created_at: new Date(NOW - 86_400_000).toISOString(),
    });
};
const ctx = (subjectId: number, over: Partial<Ctx> = {}): Ctx => ({ subjectId, statementAuthorIds: [], namedIds: [], ...over });

beforeEach(() => {
    resetWorld();
    // wing(100) > squad(101) > team(102).
    (W.db.tables.units as Row[]).push({ id: TEAM, organization_id: ORG, parent_unit_id: UNIT.squad, leader_id: null });
});

describe('A lead banned for good is gone, so the live lead over them is the direct lead under Direct', () => {
    it('real reads: the wing lead is withheld from the squad member\'s conduct case, as with a lead who left', async () => {
        unit(UNIT.wing).leader_id = U.lead;           // the wing lead (sits in the wing)
        unit(UNIT.squad).leader_id = U.other;         // the subject's squad lead ...
        placeIn(U.other, UNIT.squad);
        banForGood(U.other);                          // ... banned for good: the row and the lead seat as they were
        const boss = actor(U.lead, ['hr:recruiter']);

        // The codebase's own rule says they are banned (the bench and permission holders drop them) ...
        expect([...await filterActivelyBanned(ORG, [U.other, U.lead])]).toEqual([U.other]);
        // ... and the standing the Direct walk reads now agrees: not a current member.
        expect(Object.fromEntries(await readLeadStanding(ORG, [U.other, U.lead]))).toEqual({ [U.other]: false, [U.lead]: true });

        // Whole chain: the wing lead is withheld.
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        // Direct: the banned squad lead is passed over, so the wing lead is the subject's direct lead: withheld, nobody named.
        setScope('direct');
        const row = await rowOf(boss, CASE.overdue);
        expect(row).toMatchObject({ withheld: true });
        expect(JSON.stringify(row)).not.toContain(SUBJECT_NAME);
        // ... and the writers' gate agrees (give, claim, reassign and the court door read readCaseAccess).
        expect((await readCaseAccess(ORG, CASE.overdue, boss))?.access).toMatchObject({ level: 'withheld', why: 'recused' });

        // The same lead DEPARTED instead is passed over the same way.
        depart(U.other);
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
    });

    it('real reads: a lifted ban, or a temporary one (a lockout: the seat waits for them), leaves the squad lead the direct lead', async () => {
        unit(UNIT.wing).leader_id = U.lead;
        unit(UNIT.squad).leader_id = U.other;
        placeIn(U.other, UNIT.squad);
        banForGood(U.other);
        const ban = (W.db.tables.organization_bans as Row[]).find((b) => b.user_id === U.other)!;
        const boss = actor(U.lead, ['hr:recruiter']);
        setScope('direct');
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        ban.lifted_at = new Date(NOW - 3_600_000).toISOString();
        expect(Object.fromEntries(await readLeadStanding(ORG, [U.other]))).toEqual({ [U.other]: true });
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: false, level: 'full' });
        ban.lifted_at = null;
        ban.expires_at = new Date(Date.now() + 7 * 86_400_000).toISOString();
        expect(Object.fromEntries(await readLeadStanding(ORG, [U.other]))).toEqual({ [U.other]: true });
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: false, level: 'full' });
    });

    it('a failed bans read refuses: never drawn as banned or as not', async () => {
        W.db.fail = (c: { table: string }) => (c.table === 'organization_bans' ? { code: '57014', message: 'timeout' } : null);
        await expect(readLeadStanding(ORG, [U.other])).rejects.toThrow(/readLeadStanding: 57014/);
        W.db.fail = () => null;
    });
});

describe('The walk never passes over the case\'s own subject', () => {
    it('pure: a departed subject still leads the squad that names them, on their own case, under both scopes', () => {
        // wing(100, no lead) > squad(101, lead 20); 30 is a plain member of the squad; 20 is the subject.
        const units: Link[] = [{ id: 100, parentUnitId: null, leaderId: null }, { id: 101, parentUnitId: 100, leaderId: 20 }];
        const unitOf = new Map<number, number | null>([[20, null], [30, 101]]);   // 20 left: unit_id cleared
        const rel = (scope: 'chain' | 'direct', subjectCurrent: boolean) => ({ units, unitOf, scope, leadStanding: new Map([[20, subjectCurrent]]) });
        for (const [scope, current] of [['chain', false], ['direct', true], ['direct', false]] as const) {
            expect(recusalReasons(ctx(20), [30], rel(scope, current)).get(30), `${scope}/${current}`).toEqual([{ code: 'commanded_by_subject', unitId: 101 }]);
        }
        // Only the subject is kept: on a case about 30, the departed 20 is passed over and 30 has no direct lead.
        expect(recusalReasons(ctx(30), [20], rel('direct', false)).get(20)).toEqual([]);
    });

    it('real reads: a squad member stays out of the open conduct case about their squad lead after that lead has left', async () => {
        unit(UNIT.squad).leader_id = U.subject;       // the subject leads the squad ...
        placeIn(U.lead, UNIT.squad);                  // ... and U.lead is a member of it (wing and team have no lead)
        depart(U.subject);                            // the subject leaves; units.leader_id still names them
        const report = actor(U.lead, ['hr:recruiter']);
        // Whole chain: withheld (the subject leads the viewer's unit).
        expect(await rowOf(report, CASE.overdue)).toMatchObject({ withheld: true });
        // Direct: withheld too, nobody named; the writers' gate agrees.
        setScope('direct');
        const row = await rowOf(report, CASE.overdue);
        expect(row).toMatchObject({ withheld: true });
        expect(JSON.stringify(row)).not.toContain(SUBJECT_NAME);
        expect((await readCaseAccess(ORG, CASE.overdue, report))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
    });

    it('real reads: the same for a team lead under that squad', async () => {
        unit(UNIT.squad).leader_id = U.subject;
        unit(TEAM).leader_id = U.lead;
        placeIn(U.lead, TEAM);
        depart(U.subject);
        const report = actor(U.lead, ['hr:recruiter']);
        expect(await rowOf(report, CASE.overdue)).toMatchObject({ withheld: true });
        setScope('direct');
        expect(await rowOf(report, CASE.overdue)).toMatchObject({ withheld: true });
    });
});

describe('HOLD: on a banned lead\'s own ban appeal, the members they lead stay recused under Direct', () => {
    it('real reads: the appellant leads the squad; a squad member is withheld from the appeal under both scopes', async () => {
        // The world's appeal (CASE.appeal) is the subject's, on ban 7.
        unit(UNIT.squad).leader_id = U.subject;
        placeIn(U.lead, UNIT.squad);
        const member = actor(U.lead, ['hr:recruiter']);
        // The appellant is banned for good (ban 7: un-lifted, no expiry), so their standing reads gone ...
        expect(Object.fromEntries(await readLeadStanding(ORG, [U.subject]))).toEqual({ [U.subject]: false });
        expect(await rowOf(member, CASE.appeal)).toMatchObject({ withheld: true });
        setScope('direct');
        // ... and still the member they lead stays out of their appeal: the subject is never passed over on their own case.
        expect(await rowOf(member, CASE.appeal)).toMatchObject({ withheld: true });
        expect((await readCaseAccess(ORG, CASE.appeal, member))?.viewer.recusal).toEqual([{ code: 'commanded_by_subject', unitId: UNIT.squad }]);
    });
});

describe('A lead placed BESIDE the unit they lead', () => {
    it('real reads: under Direct the peer squad lead is recused and the wing lead over both reads the case in full', async () => {
        // wing(100, lead U.lead) > squad(101, lead U.other) and squad2(103, lead U.subject); the subject sits in squad 101.
        (W.db.tables.units as Row[]).push({ id: SQUAD2, organization_id: ORG, parent_unit_id: UNIT.wing, leader_id: U.subject });
        unit(UNIT.wing).leader_id = U.lead;
        unit(UNIT.squad).leader_id = U.other;
        placeIn(U.other, UNIT.squad);
        const boss = actor(U.lead, ['hr:recruiter']);
        const peer = actor(U.other, ['hr:recruiter']);
        expect(await rowOf(boss, CASE.overdue)).toMatchObject({ withheld: true });
        expect(await rowOf(peer, CASE.overdue)).toMatchObject({ withheld: true });
        setScope('direct');
        const row = await rowOf(boss, CASE.overdue);
        expect(row).toMatchObject({ withheld: false, level: 'full' });
        expect(JSON.stringify(row)).toContain(SUBJECT_NAME);
        expect(await rowOf(peer, CASE.overdue)).toMatchObject({ withheld: true });
    });

    it('pure, PRE-EXISTING under both scopes: a lead placed in NO unit has nobody over them, the wing lead included', () => {
        // wing(1, lead 10) > squad(2, lead 20); 20 leads the squad and sits in no unit (picking a lead never moves them).
        const units: Link[] = [{ id: 1, parentUnitId: null, leaderId: 10 }, { id: 2, parentUnitId: 1, leaderId: 20 }];
        const unitOf = new Map<number, number | null>([[10, 1], [20, null], [21, 2]]);
        const rel = (scope: 'chain' | 'direct') => ({ units, unitOf, scope, leadStanding: new Map([[10, true], [20, true]]) });
        for (const scope of ['chain', 'direct'] as const) {
            expect(recusalReasons(ctx(20), [10], rel(scope)).get(10), scope).toEqual([]);
            // ... while the squad's member is recused from 20's case as the one 20 leads.
            expect(recusalReasons(ctx(20), [21], rel(scope)).get(21)?.map((x) => x.code), scope).toEqual(['commanded_by_subject']);
        }
    });
});

describe('Under Direct, `chain` fits exactly one member for a viewer who leads no unit', () => {
    it('pure: the only subjects on whose cases a plain member carries `chain` are their direct lead', () => {
        // wing(1, lead 10) > squad(2, lead 20) > team(3, lead 30), and a sibling team(4, lead 40) under the squad.
        const units: Link[] = [
            { id: 1, parentUnitId: null, leaderId: 10 }, { id: 2, parentUnitId: 1, leaderId: 20 },
            { id: 3, parentUnitId: 2, leaderId: 30 }, { id: 4, parentUnitId: 2, leaderId: 40 },
        ];
        const unitOf = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [40, 4], [31, 3], [32, 3], [41, 4], [50, null]]);
        const rel = { units, unitOf, scope: 'direct' as const, leadStanding: new Map([[10, true], [20, true], [30, true], [40, true]]) };
        const viewer = 31;   // a plain member of team 3
        const fits = [...unitOf.keys()].filter((s) => s !== viewer
            && recusedWhyOf(recusalReasons(ctx(s), [viewer], rel).get(viewer) ?? []).includes('chain'));
        expect(fits).toEqual([30]);
    });
});

describe('HOLD: who hidden, why shown, under Direct', () => {
    const reads = { readCaseworkPage, readAllInterviewRows, readPeopleCase } as unknown as import('./fixtures/recusalProjectionMatrix').MatrixReads;
    const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'recusalProjectionBefore.json'), 'utf8')) as Record<string, unknown>;

    it('every other viewer\'s answer under Direct is the frozen answer, byte for byte, with no `recusal` key', async () => {
        // The matrix world's only lead heads the subject's squad, so Direct recuses exactly as the whole chain does there.
        (W.db.tables.units as Row[]).splice((W.db.tables.units as Row[]).findIndex((u) => u.id === TEAM), 1);
        M.addProjectionRows();
        setScope('direct');
        for (const name of Object.keys(M.OTHER_VIEWERS)) {
            const now = JSON.stringify(await M.answersOf(M.OTHER_VIEWERS[name], reads));
            expect(now, name).toBe(JSON.stringify(BEFORE[name]));
            expect(now, name).not.toContain('"recusal"');
        }
    });

    it('the covered row under Direct: five keys, `recusal` exactly kind, ladderStage, referred and why, why in the vocabulary', async () => {
        (W.db.tables.units as Row[]).splice((W.db.tables.units as Row[]).findIndex((u) => u.id === TEAM), 1);
        M.addProjectionRows();
        setScope('direct');
        const covered = actor(U.lead, ['hr:recruiter', M.OVERRIDE]);
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        const lifted = p.rows.filter((r) => r.withheld && 'recusal' in r) as unknown as Array<Row & { recusal: Row }>;
        expect(lifted.length).toBeGreaterThan(0);
        for (const r of lifted) {
            expect(Object.keys(r)).toEqual(['handle', 'withheld', 'sensitivity', 'createdAt', 'recusal']);
            expect(Object.keys(r.recusal)).toEqual(['kind', 'ladderStage', 'referred', 'why']);
            for (const w of r.recusal.why as string[]) expect(RECUSED_WHY as readonly string[]).toContain(w);
            expect(r.recusal.why).toEqual(['chain']);
        }
        // No direction, unit or member word anywhere on the lifted rows (the handles, random by design, taken out first).
        const wire = JSON.stringify(lifted).replace(/h1_[A-Za-z0-9_-]+/g, '<handle>');
        expect(wire).not.toMatch(/lead|unit|above|under|your|their|Member/i);
    });
});

describe('HOLD: the Direct walk, seeded fuzz over trees, placements and standings', () => {
    const rng = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

    it('never wider than the whole chain; one direct lead at most, active and not the subject; both directions agree; parties out', () => {
        const r = rng(1211);
        const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
        for (let world = 0; world < 1500; world++) {
            const members = [1, 2, 3, 4, 5, 6, 7, 8];
            const units: Link[] = [];
            const n = 1 + Math.floor(r() * 6);
            for (let i = 0; i < n; i++) {
                units.push({ id: 100 + i, parentUnitId: i === 0 || r() < 0.2 ? null : 100 + Math.floor(r() * i), leaderId: r() < 0.75 ? pick(members) : null });
            }
            const unitOf = new Map<number, number | null>(members.map((m) => [m, r() < 0.15 ? null : pick(units).id]));
            const leadStanding = new Map<number, boolean>(members.map((m) => [m, r() < 0.75]));
            const rel = (scope: 'chain' | 'direct') => ({ units, unitOf, scope, leadStanding });
            for (const s of members) {
                const c = ctx(s, { complainantId: pick(members) });
                const wide = recusalReasons(c, members, rel('chain'));
                const narrow = recusalReasons(c, members, rel('direct'));
                const leads = members.filter((m) => (narrow.get(m) ?? []).some((x) => x.code === 'commands_subject'));
                expect(leads.length).toBeLessThanOrEqual(1);
                for (const l of leads) { expect(l).not.toBe(s); expect(leadStanding.get(l)).toBe(true); }
                for (const m of members) {
                    const w = (wide.get(m) ?? []).map((x) => x.code);
                    const d = (narrow.get(m) ?? []).map((x) => x.code);
                    for (const x of d) expect(w).toContain(x);
                    if (m === s) expect(d).toContain('subject');
                    if (m === c.complainantId) expect(d).toContain('complainant');
                    // m is led by s on s's case exactly when s, read as current, is m's direct lead on m's case; with s
                    // current, the plain mirror.
                    const ledBy = d.includes('commanded_by_subject');
                    const sCurrent = { units, unitOf, scope: 'direct' as const, leadStanding: new Map(leadStanding).set(s, true) };
                    const mirror = m !== s && (recusalReasons(ctx(m), [s], sCurrent).get(s) ?? []).some((x) => x.code === 'commands_subject');
                    if (m !== s) expect(ledBy).toBe(mirror);
                    if (m !== s && leadStanding.get(s) === true) {
                        expect(ledBy).toBe((recusalReasons(ctx(m), [s], rel('direct')).get(s) ?? []).some((x) => x.code === 'commands_subject'));
                    }
                }
            }
        }
    });
});
