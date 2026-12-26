// Justice contract item 5: every UPHELD finding writes a conduct entry for its subject, upheld_no_sanction included, so a
// Dispute always has an entry to name; not upheld writes none. A People Ops finding goes through recordFinding (the one
// caller of hr_record_finding); a court's goes through applySanctions with its own conduct item, keyed to the judgment, and
// a replay writes no second entry. Behavioural: the real writers against the row store.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

const { W, ORG, U, CASE, JUDGMENT, resetSanctionsWorld, tracker, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { actor } = await import('./fixtures/peopleOpsCaseWorld');
const { recordFinding } = await import('../lib/db/hrCases');
const { applySanctions } = await import('../lib/db/sanctions');
const { UPHELD_OUTCOMES } = await import('../lib/peopleOpsContract');

const conductOf = (userId: number) => W.db.tables.conduct_records.filter((r) => r.user_id === userId);

beforeEach(() => { resetSanctionsWorld(); });

describe('a People Ops finding', () => {
    for (const outcome of UPHELD_OUTCOMES) {
        it(`${outcome}: exactly one conduct entry for the subject, on the case`, async () => {
            await recordFinding(ORG, CASE.routine, actor(U.owner), upheld([], { outcome }));
            const entries = conductOf(U.subject);
            expect(entries).toHaveLength(1);
            expect(entries[0]).toMatchObject({ organization_id: ORG, case_id: CASE.routine, entered_by_id: U.owner, type: 'Observation' });
            expect(W.db.tables.hr_applications.find((r) => r.id === CASE.routine)).toMatchObject({ outcome, decided_by: U.owner });
        });
    }

    it('not upheld: no conduct entry', async () => {
        await recordFinding(ORG, CASE.routine, actor(U.owner), upheld([], { outcome: 'not_upheld' }));
        expect(conductOf(U.subject)).toHaveLength(0);
    });

    it("an upheld finding with a conduct item writes ONE entry of that type, and the item's row names it", async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'conduct', params: { type: 'Warning' } }]));
        const entries = conductOf(U.subject);
        expect(entries).toHaveLength(1);
        expect(entries[0].type).toBe('Warning');
        expect(tracker({ kind: 'conduct' })).toEqual([expect.objectContaining({ state: 'done', conduct_id: entries[0].id })]);
    });

    it('the subject is told (bell, about them, no signal); never for a finding not upheld', async () => {
        await recordFinding(ORG, CASE.routine, actor(U.owner), upheld([], { outcome: 'upheld_no_sanction' }));
        expect(W.notices.filter((n) => n.type === 'hr_finding')).toEqual([
            expect.objectContaining({ to: { users: [U.subject] }, kind: 'fyi', category: 'about_me', push: false, signal: 'none' }),
        ]);
    });
});

describe("a court's judgment (applySanctions, source judgment)", () => {
    const item = { key: 'conduct', kind: 'conduct' as const, mode: 'does' as const, targetUserId: U.subject, params: { type: 'Infraction', reason: 'Proven at trial.' } };

    it('writes one conduct entry keyed to the judgment; a replay writes none more', async () => {
        const [first] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [item]);
        expect(first.state).toBe('done');
        await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [item]);
        const entries = conductOf(U.subject);
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ judgment_id: JUDGMENT, type: 'Infraction', reason: 'Proven at trial.' });
        expect(entries[0].case_id ?? null).toBeNull();
        expect(tracker({ source: 'judgment' })).toHaveLength(1);
    });
});
