// @vitest-environment node
// The org's chain-of-command recusal scope (Admin console › People › Onboarding and cases). "Whole chain" (the default) or "Direct
// lead only". It governs People Ops casework wherever case recusal is decided: caseAccess, the bulk reads (the register, Action
// required), give and claim, the open-case refusal, the interview seats (vetting's opener in tests/caseOpenVetting.test.ts, a ban
// appeal in tests/banAppealCase.test.ts), and a tripwire: no People Ops file reaches Justice's unscoped recusalOf. The read is
// STRICT (a failed read refuses, as the recusal read does) and fails to the stricter rule (no row, or any value but 'direct', is
// the whole chain). Parties and the case's own relations recuse under both. Justice's recusalOf never reads it. The write is
// hr:update_settings (hr:admin), validated, org-scoped, audited once and signalled. Mutation-proved (lane report): with
// recusalScopeOf answering 'direct' for an unknown value, "an unknown value is the whole chain" turns red. The Direct-lead rule's
// own matrix is tests/recusalDirectLead.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, OTHER_ORG, U, UNIT, CASE, resetWorld, refusal, rows, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { readCaseAccessMany } = await import('../lib/db/peopleOpsReads/access');
const { recusalOf, caseRecusalOf, readRecusalScope, RECUSAL_SETTINGS_KEY } = await import('../lib/db/recusal');
const { assertSeatsMayWork } = await import('../lib/db/hrInterviews');
const S = await import('../lib/db/peopleOpsSetup');
const { readPeopleOpsSetup } = await import('../lib/db/peopleOpsReads/setup');
const { recusalReasons } = await import('../lib/recusal');
const { recusalScopeOf } = await import('../lib/recusalWords');
const { fullPermissionMap } = await import('../api/services');

type Row = Record<string, unknown>;
const lead = { userId: U.lead, permissions: ['hr:recruiter'] };
const admin = { userId: U.owner, permissions: ['hr:admin'] };

/**
 * The lead heads the WING, above the subject's squad, which another current member leads (the subject's direct lead):
 * recused under the whole chain, not under direct.
 */
function leadAboveTheSquad(): void {
    const units = W.db.tables.units as Row[];
    units.find((u) => u.id === UNIT.wing)!.leader_id = U.lead;
    units.find((u) => u.id === UNIT.squad)!.leader_id = U.other;
}
const setScope = (value: unknown, org = ORG) => {
    const list = (W.db.tables.settings ||= []);
    list.push({ organization_id: org, key: RECUSAL_SETTINGS_KEY, value });
};
const settingsReads = () => W.db.calls.filter((c) => c.table === 'settings' && c.verb === 'select').length;

/** govClockDb has no upsert: the `settings` table's, replacing the org's row for the key, counted as a write. */
function withSettingsUpsert(): void {
    const from = W.db.client.from;
    W.db.client.from = (table: string) => {
        const b = from(table) as Record<string, unknown>;
        if (table === 'settings') {
            b.upsert = async (row: Row) => {
                const list = (W.db.tables.settings ||= []);
                W.db.calls.push({ table: 'settings', verb: 'insert', columns: null, head: false, preds: [], ors: [], patch: row, rows: [row], limit: null, range: null } as never);
                const i = list.findIndex((r) => r.organization_id === row.organization_id && r.key === row.key);
                if (i >= 0) list[i] = { ...row }; else list.push({ ...row });
                return { data: null, error: null };
            };
        }
        return b as never;
    };
}

beforeEach(() => { resetWorld(); leadAboveTheSquad(); });

describe('the pure scope matrix', () => {
    // wing(1) > squad(2) > team(3); a cycle x(4) <-> y(5); `none` in no unit.
    const units = [
        { id: 1, parentUnitId: null, leaderId: 10 },
        { id: 2, parentUnitId: 1, leaderId: 20 },
        { id: 3, parentUnitId: 2, leaderId: 30 },
        { id: 4, parentUnitId: 5, leaderId: 40 },
        { id: 5, parentUnitId: 4, leaderId: 50 },
    ];
    const unitOf = new Map<number, number | null>([[10, 1], [20, 2], [30, 3], [31, 3], [40, 4], [50, 5], [60, null], [61, null]]);
    /** Every lead on these units a current member. */
    const live = (us: ReadonlyArray<{ leaderId: number | null }>) => new Map(us.flatMap((u) => (u.leaderId === null ? [] : [[u.leaderId, true] as const])));
    const codes = (scope: unknown, subjectId: number, cands: number[], extra: Partial<Parameters<typeof recusalReasons>[0]> = {}) => {
        const m = recusalReasons({ subjectId, statementAuthorIds: [], namedIds: [], ...extra }, cands, { units, unitOf, scope: scope as never, leadStanding: live(units) });
        return Object.fromEntries(cands.map((c) => [c, (m.get(c) ?? []).map((r) => r.code)]));
    };

    it('whole chain: every lead up the subject\'s chain, and the subject over the candidate\'s chain', () => {
        expect(codes('chain', 31, [30, 20, 10, 60])).toEqual({ 30: ['commands_subject'], 20: ['commands_subject'], 10: ['commands_subject'], 60: [] });
        expect(codes('chain', 20, [31, 30, 10])).toEqual({ 31: ['commanded_by_subject'], 30: ['commanded_by_subject'], 10: ['commands_subject'] });
    });

    it('direct: only the subject\'s direct lead, and the subject only over a candidate whose direct lead they are', () => {
        expect(codes('direct', 31, [30, 20, 10])).toEqual({ 30: ['commands_subject'], 20: [], 10: [] });
        expect(codes('direct', 30, [31])).toEqual({ 31: ['commanded_by_subject'] });
        // A unit lead placed in the unit they lead: their direct lead is the lead over them. The subject (20) leads the
        // squad they sit in: the wing's lead (10) is theirs; the team's lead (30), placed in the team they lead, is 20's
        // directly; the team's member (31) is not (30 is theirs).
        expect(codes('direct', 20, [31, 30, 10])).toEqual({ 31: [], 30: ['commanded_by_subject'], 10: ['commands_subject'] });
        expect(codes('chain', 20, [31, 30, 10])).toEqual({ 31: ['commanded_by_subject'], 30: ['commanded_by_subject'], 10: ['commands_subject'] });
    });

    it('direct: a vacant unit is passed over, for a plain member as for a unit lead', () => {
        // wing(1, 10) > squad(2, no lead) > team(3, 30 leads it and sits in it).
        type Link = { id: number; parentUnitId: number | null; leaderId: number | null };
        const vacant: Link[] = [{ id: 1, parentUnitId: null, leaderId: 10 }, { id: 2, parentUnitId: 1, leaderId: null }, { id: 3, parentUnitId: 2, leaderId: 30 }];
        const at = new Map<number, number | null>([[10, 1], [21, 2], [30, 3], [31, 3]]);
        const m = (subjectId: number, cands: number[], units = vacant) => {
            const r = recusalReasons({ subjectId, statementAuthorIds: [], namedIds: [] }, cands, { units, unitOf: at, scope: 'direct', leadStanding: live(units) });
            return Object.fromEntries(cands.map((c) => [c, (r.get(c) ?? []).map((x) => [x.code, x.unitId])]));
        };
        // 21 sits in the lead-less squad and leads nothing: the nearest lead above is the wing's (10), recused both ways.
        expect(m(21, [10, 30])).toEqual({ 10: [['commands_subject', 1]], 30: [] });
        // 30 leads the team they sit in; the squad above has no lead, so 30's direct lead is the wing's (10), both ways.
        expect(m(30, [10, 21, 31])).toEqual({ 10: [['commands_subject', 1]], 21: [], 31: [['commanded_by_subject', 3]] });
        // A case about the wing's lead (10): 21 (lead-less squad) and 30 (the team's lead) are theirs directly; 31 is 30's.
        expect(m(10, [21, 31, 30])).toEqual({ 21: [['commanded_by_subject', 1]], 31: [], 30: [['commanded_by_subject', 1]] });
        // Nobody only when no active lead sits anywhere above: with the wing vacant too, 30 has no direct lead.
        const bare = [{ id: 1, parentUnitId: null, leaderId: null }, ...vacant.slice(1)];
        expect(m(30, [10, 21, 31], bare)).toEqual({ 10: [], 21: [], 31: [['commanded_by_subject', 3]] });
        // Under the whole chain all of them are recused.
        const chain = recusalReasons({ subjectId: 10, statementAuthorIds: [], namedIds: [] }, [21, 31, 30], { units: vacant, unitOf: at, scope: 'chain' });
        expect([21, 31, 30].map((c) => (chain.get(c) ?? []).map((r) => r.code))).toEqual([['commanded_by_subject'], ['commanded_by_subject'], ['commanded_by_subject']]);
        // And never wider than the chain on this layout either.
        const all = [10, 21, 30, 31];
        for (const subjectId of all) {
            const ctx = { subjectId, statementAuthorIds: [], namedIds: [] };
            const wide = recusalReasons(ctx, all, { units: vacant, unitOf: at, scope: 'chain' });
            const narrow = recusalReasons(ctx, all, { units: vacant, unitOf: at, scope: 'direct', leadStanding: live(vacant) });
            for (const c of all) for (const r of narrow.get(c) ?? []) expect(wide.get(c), `${subjectId}/${c}`).toContainEqual(r);
        }
    });

    it('direct is never wider than the chain: its reasons are the chain\'s, for every subject and candidate here', () => {
        const all = [10, 20, 30, 31, 40, 50, 60, 61];
        for (const subjectId of all) {
            const ctx = { subjectId, statementAuthorIds: [], namedIds: [] };
            const chain = recusalReasons(ctx, all, { units, unitOf, scope: 'chain' });
            const direct = recusalReasons(ctx, all, { units, unitOf, scope: 'direct', leadStanding: live(units) });
            for (const c of all) for (const r of direct.get(c) ?? []) expect(chain.get(c), `${subjectId}/${c}`).toContainEqual(r);
        }
    });

    it('missing, unknown or mistyped is the whole chain (the stricter rule)', () => {
        for (const s of [undefined, null, 'Direct', 'DIRECT', 'none', 1, {}]) {
            expect(recusalScopeOf(s)).toBe('chain');
            expect(codes(s, 31, [10])).toEqual({ 10: ['commands_subject'] });
        }
        expect(recusalScopeOf('direct')).toBe('direct');
    });

    it('the case\'s own relations recuse under both', () => {
        for (const scope of ['chain', 'direct']) {
            const m = codes(scope, 31, [60, 61, 10, 30], { complainantId: 60, statementAuthorIds: [61], namedIds: [10], appealedDeciderId: 30, extra: [{ memberId: 61, reason: 'court' }] });
            expect(m[60]).toEqual(['complainant']);
            expect(m[61]).toEqual(['statement_author', 'extra']);
            expect(m[10]).toContain('named');
            expect(m[30]).toEqual(['commands_subject', 'appealed_decider']);
            expect(codes(scope, 31, [31])[31]).toEqual(['subject']);
        }
    });

    it('cycle-safe under both; members in no unit recuse nobody by the chain', () => {
        for (const scope of ['chain', 'direct']) {
            // 40 and 50 each lead the unit they sit in, each unit above the other: each is the other's direct lead too.
            expect(codes(scope, 40, [50])).toEqual({ 50: ['commands_subject', 'commanded_by_subject'] });
            expect(codes(scope, 60, [61, 10])).toEqual({ 61: [], 10: [] });
            expect(codes(scope, 10, [60])).toEqual({ 60: [] });
        }
    });

    it('strict under both: an unread unit throws, never "not recused"', () => {
        const thin = { units: [], unitOf, scope: 'direct' as const, leadStanding: live(units) };
        expect(() => recusalReasons({ subjectId: 31, statementAuthorIds: [], namedIds: [] }, [30], thin)).toThrow(/was not read/);
    });
});

describe('the strict read', () => {
    it('no row, an unknown value, a value that is not an object: the whole chain', async () => {
        expect(await readRecusalScope(ORG)).toBe('chain');
        setScope({ scope: 'sideways' });
        expect(await readRecusalScope(ORG)).toBe('chain');
        W.db.tables.settings = [];
        setScope('direct');
        expect(await readRecusalScope(ORG)).toBe('chain');
        W.db.tables.settings = [];
        setScope({ scope: 'direct' });
        expect(await readRecusalScope(ORG)).toBe('direct');
    });

    it('another org\'s choice is not this org\'s', async () => {
        setScope({ scope: 'direct' }, OTHER_ORG);
        expect(await readRecusalScope(ORG)).toBe('chain');
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
    });

    it('a failed settings read refuses: caseAccess, the bulk read, an opener and a seat throw; nothing is granted', async () => {
        setScope({ scope: 'direct' });
        W.db.fail = (c) => (c.table === 'settings' ? { code: 'XX000', message: 'down' } : null);
        await expect(readRecusalScope(ORG)).rejects.toThrow();
        await expect(readCaseAccess(ORG, CASE.routine, lead)).rejects.toThrow();
        await expect(readCaseAccessMany(ORG, lead, rows('hr_applications', { id: CASE.routine }) as never)).rejects.toThrow();
        await expect(assertSeatsMayWork('t', ORG, CASE.routine, { lead: U.lead })).rejects.toThrow();
        const before = writesSoFar();
        await expect(C.openCase(ORG, lead, { kind: 'conduct', subjectUserId: U.subject, statement: 'What happened' })).rejects.toThrow();
        expect(writesSoFar()).toBe(before);
    });

    it('read once per recusal read, with the units', async () => {
        await readCaseAccess(ORG, CASE.routine, lead);
        expect(settingsReads()).toBe(1);
    });
});

describe('every People Ops path honours the scope', () => {
    it('caseAccess: withheld (recused) under the whole chain, full under direct', async () => {
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        setScope({ scope: 'direct' });
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toMatchObject({ level: 'full', why: 'caseworker' });
    });

    it('the bulk read (the register, Action required): the same answer', async () => {
        const routine = rows('hr_applications', { id: CASE.routine }) as never;
        expect((await readCaseAccessMany(ORG, lead, routine)).get(CASE.routine)).toMatchObject({ level: 'withheld', why: 'recused' });
        setScope({ scope: 'direct' });
        expect((await readCaseAccessMany(ORG, lead, routine)).get(CASE.routine)).toMatchObject({ level: 'full' });
    });

    it('parties stay recused under direct: the complainant, and a member named on the case', async () => {
        setScope({ scope: 'direct' });
        const complainant = { userId: U.complainant, permissions: ['hr:recruiter', 'hr:case:override_recusal'] };
        expect((await readCaseAccess(ORG, CASE.routine, complainant))?.access).toMatchObject({ level: 'withheld', why: 'party' });
        (W.db.tables.hr_application_logs as Row[])[0].named_user_ids = [U.worker];
        expect((await readCaseAccess(ORG, CASE.routine, { userId: U.worker, permissions: ['hr:recruiter'] }))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
    });

    it('claim: refused under the whole chain, taken under direct', async () => {
        (W.db.tables.hr_applications as Row[]).find((r) => r.id === CASE.routine)!.assigned_recruiter_id = null;
        const before = writesSoFar();
        await refusal(C.claimCase(ORG, CASE.routine, lead));
        expect(writesSoFar()).toBe(before);
        setScope({ scope: 'direct' });
        await C.claimCase(ORG, CASE.routine, lead);
        expect(rows('hr_applications', { id: CASE.routine })[0].assigned_recruiter_id).toBe(U.lead);
    });

    it('give: "They can\'t be given this case" under the whole chain, given under direct', async () => {
        const giver = { userId: U.worker, permissions: ['hr:manager'] };
        const r = await refusal(C.reassignCase(ORG, CASE.routine, giver, U.lead));
        expect(r.httpStatus).toBe(409);
        setScope({ scope: 'direct' });
        await C.reassignCase(ORG, CASE.routine, giver, U.lead);
        expect(rows('hr_applications', { id: CASE.routine })[0].assigned_recruiter_id).toBe(U.lead);
    });

    it('open case: the recused opener is refused under the whole chain, opens under direct', async () => {
        const input = { kind: 'conduct', subjectUserId: U.subject, statement: 'What happened' };
        const r = await refusal(C.openCase(ORG, lead, input));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.openerRecused });
        setScope({ scope: 'direct' });
        const made = await C.openCase(ORG, lead, input);
        expect(made).toMatchObject({ caseId: expect.any(String) });
    });

    it('an interview seat: refused under the whole chain, seated under direct', async () => {
        expect((await refusal(assertSeatsMayWork('t', ORG, CASE.routine, { lead: U.lead }))).httpStatus).toBe(409);
        setScope({ scope: 'direct' });
        await expect(assertSeatsMayWork('t', ORG, CASE.routine, { lead: U.lead })).resolves.toBeUndefined();
    });

    it('Justice keeps the whole chain: recusalOf never reads the scope; caseRecusalOf does', async () => {
        setScope({ scope: 'direct' });
        const ctx = { subjectId: U.subject, statementAuthorIds: [], namedIds: [] };
        const before = settingsReads();
        expect((await recusalOf(ORG, ctx, [U.lead])).get(U.lead)?.map((r) => r.code)).toEqual(['commands_subject']);
        expect(settingsReads()).toBe(before);
        expect((await caseRecusalOf(ORG, ctx, [U.lead])).get(U.lead)).toEqual([]);
        expect(settingsReads()).toBe(before + 1);
    });
});

describe('the setting: hr:update_settings recusalScope', () => {
    beforeEach(() => {
        W.db.tables.hr_settings = [{ organization_id: ORG, sponsorship_mode: 'not_required', decline_cooldown_days: 0, openings_model: 'named', probation_days: 30, case_sla_days: 7, version: 4 }];
        withSettingsUpsert();
    });
    // Direct lead only asks for the permission that lifts a recusal beside the page's own.
    const mayLift = { userId: U.owner, permissions: ['hr:admin', 'hr:case:override_recusal'] };
    const stored = (org = ORG) => (W.db.tables.settings ?? []).filter((r) => r.organization_id === org && r.key === RECUSAL_SETTINGS_KEY);

    it('is the page\'s action, hr:admin', () => {
        expect(fullPermissionMap['hr:update_settings']).toBe('hr:admin');
    });

    it('writes the org\'s row on the version read, audits once with the field, and signals every open case list', async () => {
        setScope({ scope: 'chain' }, OTHER_ORG);
        expect(await S.updatePeopleOpsSettings(ORG, mayLift, { baseVersion: 4, recusalScope: 'direct' })).toEqual({ version: 5 });
        expect(stored()).toEqual([{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope: 'direct' } }]);
        expect(stored(OTHER_ORG)).toEqual([{ organization_id: OTHER_ORG, key: 'peopleOpsRecusal', value: { scope: 'chain' } }]);
        expect(W.db.tables.hr_settings[0].version).toBe(5);
        expect(W.audits).toEqual([expect.objectContaining({ event: 'hr.settings.updated', organizationId: ORG, actorUserId: U.owner, changed: ['recusal_scope'], recusalScope: 'direct', version: 5 })]);
        expect(W.broadcasts).toEqual([{ org: ORG, event: 'hr_update', payload: { kind: 'case' } }]);
        expect(await readRecusalScope(ORG)).toBe('direct');
        expect((await readPeopleOpsSetup(ORG)).settings).toMatchObject({ recusalScope: 'direct', version: 5 });
        // And back to the whole chain, with another field in the same save: the stricter rule asks for hr:admin alone.
        await S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 5, recusalScope: 'chain', probationDays: 40 });
        expect(stored()[0].value).toEqual({ scope: 'chain' });
        expect(W.audits[1]).toMatchObject({ changed: ['probation_days', 'recusal_scope'], recusalScope: 'chain', version: 6 });
    });

    it('hr:admin alone cannot choose direct lead only, whatever the org is on: 403 in words, nothing written, audited as a change or signalled', async () => {
        const before = writesSoFar();
        for (const now of [null, 'chain', 'direct']) {
            W.db.tables.settings = [];
            if (now) setScope({ scope: now });
            const kept = stored();
            // With another field in the same save, none of it lands.
            const r = await refusal(S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 4, recusalScope: 'direct', probationDays: 40 }));
            expect(r, String(now)).toMatchObject({ httpStatus: 403, clientCode: 'RECUSAL_SCOPE_PERMISSION', message: S.SETUP_WORDS.recusalNarrow });
            expect(stored()).toEqual(kept);
        }
        expect(writesSoFar()).toBe(before);
        expect(W.db.tables.hr_settings[0]).toMatchObject({ version: 4, probation_days: 30 });
        expect(W.audits.filter((a) => a.event === 'hr.settings.updated')).toEqual([]);
        expect(W.broadcasts).toEqual([]);
        // The override alone is not the page's permission either.
        expect((await refusal(S.updatePeopleOpsSettings(ORG, { userId: U.owner, permissions: ['hr:case:override_recusal'] }, { baseVersion: 4, recusalScope: 'direct' }))).clientCode).toBe('SETUP_PERMISSION');
    });

    it('a save without the scope sends no signal and leaves the row alone', async () => {
        await S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 4, probationDays: 40 });
        expect(stored()).toEqual([]);
        expect(W.broadcasts).toEqual([]);
    });

    it('only the two values; a manager; a moved version: nothing written, audited or signalled', async () => {
        const before = writesSoFar();
        for (const bad of ['whole', 'Direct', '', null, 1, { scope: 'direct' }, ['direct']]) {
            const r = await refusal(S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 4, recusalScope: bad }));
            expect(r, JSON.stringify(bad)).toMatchObject({ httpStatus: 400, message: S.SETUP_WORDS.recusalScope });
        }
        expect((await refusal(S.updatePeopleOpsSettings(ORG, { userId: U.owner, permissions: ['hr:manager'] }, { baseVersion: 4, recusalScope: 'direct' }))).httpStatus).toBe(403);
        expect((await refusal(S.updatePeopleOpsSettings(ORG, mayLift, { baseVersion: 3, recusalScope: 'direct' }))).clientCode).toBe('STALE_SETTINGS');
        expect(writesSoFar()).toBe(before);
        expect(stored()).toEqual([]);
        expect(W.audits.filter((a) => a.event === 'hr.settings.updated')).toEqual([]);
        expect(W.broadcasts).toEqual([]);
        expect(W.db.tables.hr_settings[0].version).toBe(4);
    });

    it('the setup read is the whole chain until one is chosen, and refuses when the scope cannot be read', async () => {
        expect((await readPeopleOpsSetup(ORG)).settings.recusalScope).toBe('chain');
        W.db.fail = (c) => (c.table === 'settings' ? { code: 'XX000', message: 'down' } : null);
        await expect(readPeopleOpsSetup(ORG)).rejects.toThrow();
    });
});

describe('the tripwire: Justice\'s unscoped recusalOf stays Justice\'s', () => {
    // recusalOf never reads the scope (the bench runs the whole chain). A People Ops path that imported or called it would
    // silently decide on the whole chain whatever the org chose, and every scope test above would stay green. Parsed, so a
    // comment naming it is never a site. Its one home is lib/db/recusal.ts; its callers are under lib/db/government/justice/.
    const ROOT = process.cwd();
    const walk = (dir: string): string[] => readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => {
        const rel = `${dir}/${d.name}`;
        if (d.isDirectory()) return d.name === 'node_modules' ? [] : walk(rel);
        return /\.tsx?$/.test(d.name) && !d.name.endsWith('.d.ts') ? [rel] : [];
    });
    const sitesIn = (file: string): string[] => {
        const text = readFileSync(path.join(ROOT, file), 'utf8');
        if (!/\brecusalOf\b/.test(text)) return [];
        const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const out: string[] = [];
        const at = (n: ts.Node) => `${file}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1}`;
        const visit = (n: ts.Node): void => {
            if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === 'recusalOf') out.push(`${at(n)} imports it`);
            if (ts.isCallExpression(n)) {
                const c = n.expression;
                const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null;
                if (name === 'recusalOf') out.push(`${at(n)} calls it`);
            }
            ts.forEachChild(n, visit);
        };
        visit(src);
        return out;
    };

    it('is imported and called only under lib/db/government/justice/', () => {
        const files = [...walk('lib'), ...walk('api'), 'server.ts'];
        const sites = files.flatMap(sitesIn);
        const outside = sites.filter((site) => !site.startsWith('lib/db/government/justice/'));
        expect(outside).toEqual([]);
        // The tripwire sees what it guards: the bench and the judgment call it.
        expect(sites.some((site) => site.startsWith('lib/db/government/justice/bench.ts') && site.endsWith('calls it'))).toBe(true);
    });

    it('People Ops\' recusal callers go through the scoped reads', () => {
        for (const file of ['lib/db/hrCases.ts', 'lib/db/vetting.ts', 'lib/db/caseAccess.ts', 'lib/db/peopleOpsReads/case.ts']) {
            expect(readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/\bcaseRecusal(Of|Read)\b/);
        }
    });
});
