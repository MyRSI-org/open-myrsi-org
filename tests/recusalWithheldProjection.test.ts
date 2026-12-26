// A member who HOLDS hr:case:override_recusal and is recused from a case for reasons the override lifts sees its withheld
// row with who hidden and why shown: the kind, the stage (as rows draw it) and the reasons in member words, never a name,
// a member, a unit or the case id (the handle stays). The server projects it for that viewer only. EVERY other viewer's
// answer is byte-identical to before: the frozen answers in tests/fixtures/recusalProjectionBefore.json were captured by
// the same matrix (tests/fixtures/recusalProjectionMatrix.ts) on the tree before the change. Mutation-proved (lane
// report): with overrideWouldLift's permission check removed, the byte-identical rows for the recused viewer without the
// override turn red. The chain of command is ONE reason, `chain`, whichever way it runs; mutation-proved: with
// commanded_by_subject worded apart from commands_subject in recusedWhyOf, "the same words whichever way" turns red.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, SECRET, SUBJECT_NAME, UNIT, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const M = await import('./fixtures/recusalProjectionMatrix');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readAllInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { openCaseHandle } = await import('../lib/caseHandle');
const { caseRefOf } = await import('../lib/sanctions');
const { RECUSED_WHY, RECUSED_WHY_WORDS } = await import('../lib/recusalWords');

const reads = { readCaseworkPage, readAllInterviewRows, readPeopleCase } as unknown as import('./fixtures/recusalProjectionMatrix').MatrixReads;
const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'recusalProjectionBefore.json'), 'utf8')) as Record<string, unknown>;
const covered = actor(U.lead, ['hr:recruiter', M.OVERRIDE]);
const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };

beforeEach(() => { resetWorld(); M.addProjectionRows(); });

/** The answer with every `recusal` key taken out (what the covered viewer read before). */
const withoutRecusal = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === 'recusal' ? undefined : x)));
const setScope = (scope: unknown) => { (W.db.tables.settings ||= []).push({ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope } }); };
const caseOf = (who: { userId: number }) => (r: { withheld: boolean; id?: string; handle?: string }) =>
    (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', r.handle) : r.id);

describe('every other viewer: byte-identical to before', () => {
    for (const name of Object.keys(M.OTHER_VIEWERS)) {
        it(`${name}: the register, the interviews and every file read, byte for byte`, async () => {
            const now = await M.answersOf(M.OTHER_VIEWERS[name], reads);
            expect(BEFORE[name]).toBeDefined();
            expect(JSON.stringify(now)).toBe(JSON.stringify(BEFORE[name]));
            expect(JSON.stringify(now)).not.toContain('"recusal"');
        });
    }

    it('the covered viewer reads exactly the old answer plus `recusal` on the rows the override would lift', async () => {
        const now = await M.answersOf(covered, reads);
        expect(JSON.stringify(withoutRecusal(now))).toBe(JSON.stringify(BEFORE.coveredLead));
    });
});

describe('the covered viewer (recused, holding the override, the override would lift it)', () => {
    it('the register: kind, stage and why on each lifted row; the Sealed row stays plain; no name, id or reference', async () => {
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        const by = new Map(p.rows.map((r) => [caseOf(covered)(r), r]));
        const why = ['chain'];
        expect(by.get(CASE.overdue)).toEqual({
            handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'routine', createdAt: expect.any(String),
            recusal: { kind: 'conduct', ladderStage: 'reported', referred: false, why },
        });
        expect(by.get(CASE.restricted)).toMatchObject({ withheld: true, recusal: { kind: 'conduct', ladderStage: 'reported', referred: false, why } });
        expect(by.get(CASE.appeal)).toMatchObject({ withheld: true, recusal: { kind: 'ban_appeal', ladderStage: 'submitted', referred: false, why } });
        expect(by.get(M.SUBJECT_APP)).toMatchObject({ withheld: true, recusal: { kind: 'application', ladderStage: null, referred: false, why } });
        // Withheld by its tier whatever the override does: the plain row, four keys.
        expect(Object.keys(by.get(CASE.sealed) as object).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
        const wire = JSON.stringify(p.rows.filter((r) => r.withheld));
        for (const word of [SUBJECT_NAME, 'Member Twenty', 'handle20', SECRET, 'Why I want in', '"subject', '"ownerId', '"unitId', '"id"']) {
            expect(wire).not.toContain(word);
        }
        for (const id of [CASE.overdue, CASE.restricted, CASE.appeal, M.SUBJECT_APP]) {
            for (const t of [id, id.replace(/-/g, ''), caseRefOf(id)]) expect(wire).not.toContain(t);
        }
        // The count and the meta are the register's as before: every row in place.
        expect(p.meta?.returned).toBe(p.rows.length);
    });

    it('a referred case says so (the stage words read referred_command and nothing else of the outcome)', async () => {
        W.db.tables.hr_applications.find((r) => r.id === CASE.overdue)!.outcome = 'referred_command';
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        const row = p.rows.find((r) => caseOf(covered)(r) === CASE.overdue) as { recusal?: { referred: boolean } };
        expect(row.recusal?.referred).toBe(true);
        expect(JSON.stringify(row)).not.toContain('referred_command');
    });

    it('the withheld file (by its handle) carries the same facts for Override; by id it is still the ONE null', async () => {
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        const row = p.rows.find((r) => caseOf(covered)(r) === CASE.overdue) as { handle: string };
        const file = await readPeopleCase(ORG, covered, CASE.overdue, null, NOW, 'handle');
        expect(file).toEqual({
            view: 'withheld',
            caseRow: {
                handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'routine', createdAt: expect.any(String),
                recusal: { kind: 'conduct', ladderStage: 'reported', referred: false, why: ['chain'] },
            },
        });
        expect(JSON.stringify(file)).not.toContain(CASE.overdue);
        expect(row.handle).not.toBe((file as { caseRow: { handle: string } }).caseRow.handle);
        expect(await readPeopleCase(ORG, covered, CASE.overdue, null, NOW, 'id')).toBeNull();
        const sealed = await readPeopleCase(ORG, covered, CASE.sealed, null, NOW, 'handle') as { caseRow: object };
        expect(Object.keys(sealed.caseRow).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
    });

    it('interviews: the lifted case\'s withheld slot says why (no kind, no name); a Sealed case\'s slot stays plain', async () => {
        const page = await readAllInterviewRows(ORG, covered, {});
        const byId = new Map(page.rows.map((r) => [openCaseHandle({ organizationId: ORG, userId: U.lead }, 'interview', (r as { handle: string }).handle), r]));
        expect(byId.get(M.IV_SUBJECT)).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, scheduledAt: '2026-10-20T10:00:00.000Z', recusal: { why: ['chain'] } });
        expect(byId.get(M.IV_SEALED)).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, scheduledAt: '2026-10-19T10:00:00.000Z' });
        const wire = JSON.stringify(page);
        for (const t of [M.IV_SUBJECT, M.SUBJECT_APP, 'Member Twenty', 'handle20']) expect(wire).not.toContain(t);
    });

    it('a party who also leads the subject is never told why (the override never lifts a party)', async () => {
        const lead = W.db.tables.hr_applications.find((r) => r.id === CASE.overdue)!;
        lead.complainant_user_id = U.lead;
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        const row = p.rows.find((r) => caseOf(covered)(r) === CASE.overdue) as object;
        expect(Object.keys(row).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
    });
});

describe('the words, by relation (never a unit, never who, never which way)', () => {
    const readWhy = async (who: { userId: number; permissions: string[] }) => {
        const p = await readCaseworkPage(ORG, who, base, NOW);
        return (p.rows.find((r) => caseOf(who)(r) === CASE.overdue) as { recusal?: { why: string[] } }).recusal?.why ?? null;
    };
    const units = () => W.db.tables.units as Array<{ id: number; leader_id: number | null }>;
    const unitOfMember = (id: number, unit: number | null) => { W.db.tables.users.find((u) => u.id === id)!.unit_id = unit; };

    it('a lead over the subject: "in their chain of command", one unit up or two; under Direct lead only, free while the squad has a current lead', async () => {
        // The world: the lead heads the subject's own squad.
        expect(await readWhy(covered)).toEqual(['chain']);
        units().find((u) => u.id === UNIT.squad)!.leader_id = null;
        units().find((u) => u.id === UNIT.wing)!.leader_id = U.lead;
        expect(await readWhy(covered)).toEqual(['chain']);
        // Direct lead only: the squad led by a current member (the subject's direct lead), the wing's lead reads it in full ...
        units().find((u) => u.id === UNIT.squad)!.leader_id = U.panellist;
        setScope('direct');
        const p = await readCaseworkPage(ORG, covered, base, NOW);
        expect(p.rows.find((r) => caseOf(covered)(r) === CASE.overdue)).toMatchObject({ withheld: false, level: 'full' });
        // ... and once that lead has left the wing's lead is the direct lead again.
        units().find((u) => u.id === UNIT.squad)!.leader_id = M.DEPARTED;
        expect(await readWhy(covered)).toEqual(['chain']);
    });

    it('the same words whichever way the chain runs: the subject leads the viewer\'s unit, or one above it', async () => {
        const worker = actor(U.worker, ['hr:recruiter', M.OVERRIDE]);
        units().find((u) => u.id === UNIT.squad)!.leader_id = U.subject;
        unitOfMember(U.worker, UNIT.squad);
        expect(await readWhy(worker)).toEqual(['chain']);
        units().find((u) => u.id === UNIT.squad)!.leader_id = null;
        units().find((u) => u.id === UNIT.wing)!.leader_id = U.subject;
        expect(await readWhy(worker)).toEqual(['chain']);
        // Under Direct lead only too: the subject is the worker's direct lead (the squad between them has no lead).
        setScope('direct');
        expect(await readWhy(worker)).toEqual(['chain']);
    });

    it('named in it: the other named member reads "you\'re named in it"', async () => {
        // The overdue case's statement names U.other, who holds casework and the override.
        expect(await readWhy(actor(U.other, ['hr:recruiter', M.OVERRIDE]))).toEqual(['named']);
    });

    it('every reason key has member words, none naming a unit or a member, none saying which way a chain runs', () => {
        expect([...RECUSED_WHY]).toEqual(['chain', 'named', 'gave_statement', 'appealed_decision', 'other']);
        expect(RECUSED_WHY_WORDS.chain).toBe("You're recused: you're in their chain of command");
        for (const k of RECUSED_WHY) {
            expect(RECUSED_WHY_WORDS[k]).toMatch(/^You're recused/);
            expect(RECUSED_WHY_WORDS[k]).not.toMatch(/[—]|\d/);
            expect(RECUSED_WHY_WORDS[k]).not.toMatch(/\b(lead|leads|unit|above|under|below)\b/i);
        }
    });
});
