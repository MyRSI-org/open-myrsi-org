// The Justice contract's item 7: a conduct entry is WITHDRAWN, never deleted. The row stays (stamped with who and when),
// every reader drops it (the users select reads withdrawn_at, toUser leaves it out), and the member's history gains one
// `conduct_withdrawn` line (its type, who withdrew it; never its reason). admin:withdraw_conduct_entry refuses an entry a
// judgment wrote (409, "Only a successful appeal withdraws this"); withdrawConductByJudgment withdraws only that
// judgment's own entry. admin:delete_conduct_entry is retired (it answers in words, no handler runs).
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

const { W, ORG, OTHER_ORG, U, JUDGMENT, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { withdrawConductEntry, withdrawConductByJudgment, CONDUCT_WORDS } = await import('../lib/db/conduct');
const { toUser } = await import('../lib/db/mappers');
const { adminActions } = await import('../api/actions/admin');
const { fullPermissionMap, RETIRED_ACTION_WORDS } = await import('../api/services');

const ENTRY = { plain: 31, byJudgment: 32, foreign: 33 } as const;
const REASON = 'Late to the muster twice.';
const entry = (id: number) => W.db.tables.conduct_records.find((r) => r.id === id) as Record<string, unknown>;
const linesOf = (userId: number) => W.db.tables.member_record_events.filter((r) => r.user_id === userId && r.kind === 'conduct_withdrawn');

beforeEach(() => {
    resetSanctionsWorld();
    const row = (id: number, over: Record<string, unknown> = {}) => ({
        id, organization_id: ORG, user_id: U.subject, type: 'Warning', reason: REASON, entered_by_id: U.owner,
        case_id: null, judgment_id: null, withdrawn_at: null, withdrawn_by_id: null, created_at: '2026-09-01T00:00:00.000Z', ...over,
    });
    W.db.tables.conduct_records.push(row(ENTRY.plain), row(ENTRY.byJudgment, { type: 'Infraction', judgment_id: JUDGMENT }), row(ENTRY.foreign, { organization_id: OTHER_ORG }));
});

describe('admin:withdraw_conduct_entry', () => {
    it('stamps the entry, keeps the row, and writes one history line with its type and who withdrew it', async () => {
        expect(await adminActions['admin:withdraw_conduct_entry']({ organizationId: ORG, userId: U.owner, entryId: ENTRY.plain })).toEqual({ entryId: ENTRY.plain });
        expect(entry(ENTRY.plain)).toMatchObject({ withdrawn_by_id: U.owner, reason: REASON });
        expect(entry(ENTRY.plain).withdrawn_at).toEqual(expect.any(String));
        const lines = linesOf(U.subject);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ from_label: 'Warning', to_label: null, actor_user_id: U.owner, source: 'admin' });
        expect(JSON.stringify(lines[0])).not.toContain(REASON);
    });

    it("refuses a judgment's entry in words (409) and writes nothing", async () => {
        expect(await refusal(withdrawConductEntry(ORG, U.owner, ENTRY.byJudgment))).toMatchObject({ httpStatus: 409, message: CONDUCT_WORDS.byJudgment });
        expect(entry(ENTRY.byJudgment).withdrawn_at).toBeNull();
        expect(linesOf(U.subject)).toHaveLength(0);
    });

    it("another org's entry is ONE 404; a second withdrawal is refused", async () => {
        expect(await refusal(withdrawConductEntry(ORG, U.owner, ENTRY.foreign))).toMatchObject({ httpStatus: 404, message: CONDUCT_WORDS.notFound });
        expect(entry(ENTRY.foreign).withdrawn_at).toBeNull();
        await withdrawConductEntry(ORG, U.owner, ENTRY.plain);
        expect(await refusal(withdrawConductEntry(ORG, U.owner, ENTRY.plain))).toMatchObject({ httpStatus: 409, message: CONDUCT_WORDS.withdrawn });
        expect(linesOf(U.subject)).toHaveLength(1);
    });

    it('nobody withdraws an entry on their own record (403 in words, nothing written); another officer does', async () => {
        const act = adminActions['admin:withdraw_conduct_entry'];
        expect(await refusal(act({ organizationId: ORG, userId: U.subject, entryId: ENTRY.plain }))).toMatchObject({ httpStatus: 403, clientCode: 'CONDUCT_OWN', message: CONDUCT_WORDS.own });
        expect(entry(ENTRY.plain).withdrawn_at).toBeNull();
        expect(linesOf(U.subject)).toHaveLength(0);
        // Their own judgment's entry still says what withdraws it.
        expect(await refusal(act({ organizationId: ORG, userId: U.subject, entryId: ENTRY.byJudgment }))).toMatchObject({ httpStatus: 409, message: CONDUCT_WORDS.byJudgment });
        expect(await act({ organizationId: ORG, userId: U.owner, entryId: ENTRY.plain })).toEqual({ entryId: ENTRY.plain });
    });

    it('an admin (admin:config:roles) may, on their own; a lesser set of permissions may not', async () => {
        const act = adminActions['admin:withdraw_conduct_entry'];
        const own = (permissions: string[]) => act({ organizationId: ORG, userId: U.subject, entryId: ENTRY.plain, user: { permissions } });
        expect(await refusal(own(['user:manage:conduct_record', 'admin:access', 'hr:admin', 'admin:user:update']))).toMatchObject({ httpStatus: 403, clientCode: 'CONDUCT_OWN' });
        expect(await own(['user:manage:conduct_record', 'admin:config:roles'])).toEqual({ entryId: ENTRY.plain });
        expect(linesOf(U.subject)).toHaveLength(1);
    });

    it("the court's undo carries out a judgment whoever records it, so the writer refuses an own entry only where it is asked to", async () => {
        expect(await withdrawConductEntry(ORG, U.subject, ENTRY.plain)).toEqual({ entryId: ENTRY.plain });
        expect(entry(ENTRY.plain).withdrawn_by_id).toBe(U.subject);
    });

    it('the delete is retired: no handler, no gate, words instead; the withdrawal sits on the conduct permission', () => {
        expect((adminActions as Record<string, unknown>)['admin:delete_conduct_entry']).toBeUndefined();
        expect(fullPermissionMap['admin:delete_conduct_entry']).toBeUndefined();
        expect(RETIRED_ACTION_WORDS['admin:delete_conduct_entry']).toMatch(/withdrawn/);
        expect(fullPermissionMap['admin:withdraw_conduct_entry']).toBe('user:manage:conduct_record');
    });
});

describe('the readers drop a withdrawn entry', () => {
    it('toUser leaves it out of the conduct record; the live one stays', () => {
        const u = toUser({
            id: U.subject, organization_id: ORG, name: 'Member 20',
            conductRecord: [
                { id: 1, type: 'Warning', reason: 'kept', created_at: '2026-09-01T00:00:00Z', withdrawn_at: null },
                { id: 2, type: 'Infraction', reason: 'gone', created_at: '2026-09-02T00:00:00Z', withdrawn_at: '2026-10-01T00:00:00Z' },
            ],
        } as never);
        expect(u?.conductRecord?.map((c) => c.id)).toEqual([1]);
    });
});

describe('withdrawConductByJudgment (the appeal)', () => {
    it("withdraws its judgment's own entry once, with one line; a replay writes nothing more", async () => {
        await withdrawConductByJudgment(ORG, ENTRY.byJudgment, JUDGMENT, U.owner);
        await withdrawConductByJudgment(ORG, ENTRY.byJudgment, JUDGMENT, U.owner);
        expect(entry(ENTRY.byJudgment)).toMatchObject({ withdrawn_by_id: U.owner });
        expect(linesOf(U.subject)).toHaveLength(1);
    });

    it("refuses another judgment's entry, or one no judgment wrote", async () => {
        expect(await refusal(withdrawConductByJudgment(ORG, ENTRY.byJudgment, '00000000-0000-4000-8000-0000000000bb', U.owner))).toMatchObject({ httpStatus: 409, message: CONDUCT_WORDS.notThisJudgment });
        expect(await refusal(withdrawConductByJudgment(ORG, ENTRY.plain, JUDGMENT, U.owner))).toMatchObject({ httpStatus: 409 });
        expect(entry(ENTRY.byJudgment).withdrawn_at).toBeNull();
        expect(entry(ENTRY.plain).withdrawn_at).toBeNull();
    });
});
