// The tracker carries a row out ONCE and never leaves a failed one silent.
//   - A `due` row is claimed before its effect (lib/db/sanctions.ts claimDue: a compare-and-set on notified_at IS NULL), so
//     two applies of one source at once (a court's retry, a double submit) write one conduct entry, one suspension and one
//     bell, not two.
//   - people_ops_daily takes the open work up again (lib/db/sweeps/peopleOps.ts, resumeSanction): an owed row whose desk
//     notice failed is told on the next run, once; a fine left due by Finances switching off is posted once it is back on,
//     once; a claim left by a run that died is given back when stale; a fresh claim is left to its holder.
// The real writers over the sanctions world.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const failNotify = vi.hoisted(() => ({ times: 0 }));
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => {
    const base = (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications();
    return {
        ...base,
        notify: async (input: Record<string, unknown>) => {
            if (failNotify.times > 0) { failNotify.times -= 1; throw new Error('the notice store is down'); }
            return base.notify(input);
        },
    };
});
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/sweeps/orgGate', async () => ({ listModuleOrgs: async () => [(await import('./fixtures/peopleOpsCaseWorld')).ORG] }));
vi.mock('../lib/db/sweeps/log', () => ({ recordSweepActions: async (lines: unknown[]) => ({ written: lines.length }) }));

const { W, ORG, U, CASE, ACCOUNT, JUDGMENT, resetSanctionsWorld, tracker, owedNotices, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { recordFinding } = await import('../lib/db/hrCases');
const { applySanctions } = await import('../lib/db/sanctions');
const { runPeopleOpsDaily, SANCTION_CLAIM_STALE_MS } = await import('../lib/db/sweeps/peopleOps');

const DAY = 86_400_000;
const COURT = { kind: 'judgment' as const, id: JUDGMENT };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const financesOn = (on: boolean) => {
    (W.db.tables.organizations.find((o) => o.id === ORG) as Record<string, unknown>).features = { finances: { enabled: on } };
};

/** A court's row already written and due (the state a 23505 read-back hands a second apply). */
function seedDue(key: string, kind: string, params: Record<string, unknown>, over: Record<string, unknown> = {}): string {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    W.db.tables.sanction_actions.push({
        id, organization_id: ORG, target_user_id: U.subject, source: 'judgment', hr_case_id: null, judgment_id: JUDGMENT,
        item_key: key, kind, mode: 'does', state: 'due', holder_id: null, params, conduct_id: null, suspension_id: null,
        ledger_entry_id: null, transfer_case_id: null, notified_at: null, created_by: U.owner, created_at: now, updated_at: now, ...over,
    });
    return id;
}
const courtConduct = () => W.db.tables.conduct_records.filter((r) => r.judgment_id === JUDGMENT);
const courtSuspensions = () => W.db.tables.member_suspensions.filter((r) => r.source_id === JUDGMENT);

beforeEach(() => { resetSanctionsWorld(); failNotify.times = 0; });

describe('a due row is claimed before it is carried out', () => {
    it('two applies of one judgment at once write one conduct entry, one suspension and one bell', async () => {
        const ends = new Date(Date.now() + 7 * DAY + 120_000).toISOString();
        seedDue('conduct', 'conduct', { type: 'Warning', reason: 'x' });
        seedDue('suspension', 'suspension', { privilege: 'kit', ends_at: ends });
        const items = [
            { key: 'conduct', kind: 'conduct', mode: 'does', targetUserId: U.subject, params: { type: 'Warning', reason: 'x' } },
            { key: 'suspension', kind: 'suspension', mode: 'does', targetUserId: U.subject, params: { privilege: 'kit', ends_at: ends } },
        ] as never;
        const actor = { kind: 'court' as const, id: U.owner };
        await Promise.all([applySanctions(ORG, actor, COURT, items), applySanctions(ORG, actor, COURT, items)]);
        expect(courtConduct()).toHaveLength(1);
        expect(courtSuspensions()).toHaveLength(1);
        expect(W.notices.filter((n) => n.type === 'member_suspension')).toHaveLength(1);
        expect(tracker({ judgment_id: JUDGMENT })).toEqual([
            expect.objectContaining({ kind: 'conduct', state: 'done', conduct_id: courtConduct()[0].id, notified_at: null }),
            expect.objectContaining({ kind: 'suspension', state: 'done', suspension_id: courtSuspensions()[0].id, notified_at: null }),
        ]);
    });
});

describe('people_ops_daily takes the open work up again', () => {
    it('an owed removal whose notice failed is told on the next run, once', async () => {
        failNotify.times = 1;
        await recordFinding(ORG, CASE.routine, manager(['admin:user:ban']), upheld([{ kind: 'org_removal', params: {} }]));
        expect(tracker({ kind: 'org_removal' })).toEqual([expect.objectContaining({ state: 'owed', notified_at: null })]);
        expect(owedNotices()).toHaveLength(0);

        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 1, failed: false });
        expect(owedNotices()).toEqual([expect.objectContaining({ to: { permission: 'admin:user:ban' }, kind: 'action' })]);
        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 0, failed: false });
        expect(owedNotices()).toHaveLength(1);
    });

    it('a fine left due by Finances switching off is posted once it is back on, once', async () => {
        let reads = 0;
        const after = W.db.after;
        W.db.after = (call) => {
            after(call);
            if (call.table === 'organizations' && call.verb === 'select' && ++reads === 1) financesOn(false);
        };
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'fine', params: { amount: 12000, accountId: ACCOUNT.live } }]));
        W.db.after = after;
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'due', notified_at: null })]);

        // Still off: the run tries, the row stays due and its claim is given back (the next run can take it).
        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 0 });
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'due', notified_at: null, ledger_entry_id: null })]);
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(0);

        financesOn(true);
        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 1, failed: false });
        const lines = W.db.tables.treasury_ledger_entries;
        expect(lines).toHaveLength(1);
        expect(tracker({ kind: 'fine' })).toEqual([expect.objectContaining({ state: 'done', ledger_entry_id: lines[0].id })]);
        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 0 });
        expect(W.db.tables.treasury_ledger_entries).toHaveLength(1);
    });

    it('a claim left by a run that died is given back when stale; a fresh claim is left to its holder', async () => {
        const stale = seedDue('stale', 'conduct', { type: 'Warning' }, { notified_at: ago(SANCTION_CLAIM_STALE_MS + 60_000) });
        const fresh = seedDue('fresh', 'conduct', { type: 'Warning' }, { notified_at: ago(60_000) });
        expect(await runPeopleOpsDaily()).toMatchObject({ resumed: 1, failed: false });
        expect(courtConduct()).toHaveLength(1);
        expect(tracker({ id: stale })).toEqual([expect.objectContaining({ state: 'done', conduct_id: courtConduct()[0].id })]);
        expect(tracker({ id: fresh })).toEqual([expect.objectContaining({ state: 'due', conduct_id: null })]);
    });
});
