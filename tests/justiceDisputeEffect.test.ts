import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A Dispute's finding
// =============================================================================
// A Dispute carries no sanction of its own: Not proven withdraws People Ops' entry and undoes its sanctions; Proven keeps
// the entry and undoes only what the bench unticked; Proven, no sanction keeps the entry and undoes every sanction. An open
// sanction is withdrawn; a carried-out one is put right (a suspension lifted, a fine still owed withdrawn as a receivable,
// a removed seat owed back as a reseat). People Ops' closed case gets the judgment's line and no new outcome.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const {
    J, ORG, NOW, DAY, M, iso, BODY, HR_FINDING, CONDUCT, ACCOUNT, ACCUSED_SEAT, resetJudgmentWorld, seedCase, judge, tracker, refusal,
} = await import('./fixtures/judgmentWorld');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { carryOutJudgment } = await import('../lib/db/government/justice/effects');

const at = { now: new Date(NOW), rng: () => 0 };
const PO = {
    conduct: '00000000-0000-4000-8000-00000000c001', suspension: '00000000-0000-4000-8000-00000000c002', fine: '00000000-0000-4000-8000-00000000c003',
    seat: '00000000-0000-4000-8000-00000000c004', removal: '00000000-0000-4000-8000-00000000c005',
} as const;
const SUSPENSION = '00000000-0000-4000-8000-00000000d001';
const RECEIVABLE = '00000000-0000-4000-8000-00000000e001';

function seedFinding(): string {
    const t = J.db.tables;
    const row = (id: string, kind: string, state: string, over: Record<string, unknown> = {}) => ({
        id, organization_id: ORG, target_user_id: M.accused, source: 'hr_case', hr_case_id: HR_FINDING, judgment_id: null, item_key: kind, kind,
        mode: state === 'owed' ? 'owes' : 'does', state, holder_id: null, order_id: null, election_id: null, params: {}, conduct_id: null,
        suspension_id: null, ledger_entry_id: null, transfer_case_id: null, notified_at: null, undoes_action_id: null, created_by: M.decider,
        created_at: iso(NOW - 2 * DAY), updated_at: iso(NOW - 2 * DAY), ...over,
    });
    t.sanction_actions.push(
        row(PO.conduct, 'conduct', 'done', { conduct_id: CONDUCT }),
        row(PO.suspension, 'suspension', 'done', { suspension_id: SUSPENSION }),
        row(PO.fine, 'fine', 'done', { ledger_entry_id: RECEIVABLE }),
        row(PO.seat, 'seat_removal', 'done', { holder_id: ACCUSED_SEAT.title }),
        row(PO.removal, 'org_removal', 'owed'),
    );
    t.member_suspensions.push({ id: SUSPENSION, organization_id: ORG, user_id: M.accused, privilege: 'kit', starts_at: iso(NOW - 2 * DAY), ends_at: iso(NOW + 20 * DAY), source: 'hr_case', source_id: HR_FINDING, lifted_at: null });
    t.treasury_ledger_entries.push({
        id: RECEIVABLE, organization_id: ORG, account_id: ACCOUNT.live, entry_type: 'deposit', amount: 9000, status: 'receivable', category: 'fine',
        source: 'hr_case', source_id: `hr_case:${HR_FINDING}:fine`, counterparty_user_id: M.accused, created_by_user_id: M.decider, notes: 'Fine · case C-22222222',
        created_at: iso(NOW - 2 * DAY), updated_at: iso(NOW - 2 * DAY),
    });
    J.db.tables.government_position_holders.find((h) => h.id === ACCUSED_SEAT.title)!.ended_at = iso(NOW - 2 * DAY);
    return seedCase({ mode: 'court', kind: 'contested_conduct', basis: 'subject', referredById: M.accused, putterId: M.decider, otherPartyId: null, hrCaseId: HR_FINDING, conductRecordId: CONDUCT });
}
const po = (id: string) => tracker({ id })[0];
const entry = () => J.db.tables.conduct_records.find((c) => c.id === CONDUCT)!;
const suspension = () => J.db.tables.member_suspensions.find((s) => s.id === SUSPENSION)!;
const receivable = () => J.db.tables.treasury_ledger_entries.find((e) => e.id === RECEIVABLE)!;
const dispute = (caseId: string, finding: string, over: Record<string, unknown> = {}) =>
    enterJudgment(ORG, judge(M.j1), { caseId, finding, body: BODY, ...over }, at);

beforeEach(() => resetJudgmentWorld());

describe('Not proven', () => {
    it("withdraws People Ops' entry and undoes every one of its sanctions", async () => {
        const caseId = seedFinding();
        const r = await dispute(caseId, 'not_proven');
        expect(entry().withdrawn_at).not.toBeNull();
        expect(po(PO.conduct).state).toBe('undone');
        expect(suspension().lifted_at).not.toBeNull();
        expect(po(PO.suspension).state).toBe('undone');
        expect(receivable().status).toBe('rejected');
        expect(po(PO.fine).state).toBe('undone');
        expect(po(PO.seat).state).toBe('undone');
        const reseat = tracker({ kind: 'reseat' })[0];
        expect(reseat).toMatchObject({ source: 'judgment', judgment_id: r.judgmentId, state: 'owed', undoes_action_id: PO.seat, target_user_id: M.accused });
        expect((reseat.params as Record<string, unknown>).desk).toBe('gov:manage');
        expect(po(PO.removal).state).toBe('withdrawn');
        // Every undo row of the judgment is settled; the reseat waits on its desk, so the case stays decided.
        expect(tracker({ judgment_id: r.judgmentId }).filter((x) => x.kind !== 'reseat').every((x) => x.state === 'done')).toBe(true);
        expect(J.closes).toEqual([{ hrCaseId: HR_FINDING, judgmentId: r.judgmentId, finding: 'not_proven' }]);
    });
});

describe('Proven', () => {
    it('keeps the entry and every sanction, undoing only the unticked', async () => {
        const caseId = seedFinding();
        await dispute(caseId, 'proven', { unticked: [PO.suspension] });
        expect(suspension().lifted_at).not.toBeNull();
        expect(po(PO.suspension).state).toBe('undone');
        expect(entry().withdrawn_at ?? null).toBeNull();
        expect(po(PO.conduct).state).toBe('done');
        expect(receivable().status).toBe('receivable');
        expect(po(PO.fine).state).toBe('done');
        expect(po(PO.seat).state).toBe('done');
        expect(po(PO.removal).state).toBe('owed');
        expect(tracker({ kind: 'reseat' })).toEqual([]);
    });

    it("unticks only People Ops' own sanctions of this finding (never its entry, never another row)", async () => {
        const caseId = seedFinding();
        for (const unticked of [[PO.conduct], ['00000000-0000-4000-8000-00000000ffff']]) {
            expect(await refusal(dispute(caseId, 'proven', { unticked }))).toMatchObject({ httpStatus: 400, clientCode: 'BAD_SANCTION' });
        }
        expect(J.db.tables.government_judgments).toEqual([]);
    });
});

describe('Proven, no sanction', () => {
    it('keeps the entry and undoes every sanction', async () => {
        const caseId = seedFinding();
        await dispute(caseId, 'proven_no_sanction');
        expect(entry().withdrawn_at ?? null).toBeNull();
        expect(po(PO.conduct).state).toBe('done');
        expect(po(PO.suspension).state).toBe('undone');
        expect(po(PO.fine).state).toBe('undone');
        expect(po(PO.seat).state).toBe('undone');
        expect(po(PO.removal).state).toBe('withdrawn');
    });
});

describe('a Dispute carries no sanction of its own', () => {
    it('a new sanction is refused in words, nothing written', async () => {
        const caseId = seedFinding();
        expect(await refusal(dispute(caseId, 'proven', { sanctions: [{ kind: 'org_removal' }] }))).toMatchObject({ clientCode: 'BAD_SANCTION' });
        expect(tracker({ source: 'judgment' })).toEqual([]);
    });
});

// The sweep: an open row the app is carrying out right now (its claim, notified_at) is never withdrawn under it: the undo
// waits, and the retry withdraws it once the claim is given back. An unclaimed one is withdrawn as before.
describe('an open row under a live claim', () => {
    it('waits while the app carries it out, then is withdrawn once the claim is given back', async () => {
        const caseId = seedFinding();
        const claimed = iso(NOW - 60_000);
        Object.assign(po(PO.fine), { state: 'due', ledger_entry_id: null, notified_at: claimed });
        const r = await dispute(caseId, 'not_proven');
        expect(po(PO.fine)).toMatchObject({ state: 'due', notified_at: claimed });
        const undo = tracker({ judgment_id: r.judgmentId, undoes_action_id: PO.fine })[0];
        expect(undo.state).toBe('due');
        // The carry-out gave its claim back with the row still due: the retry now withdraws it and the undo is done.
        po(PO.fine).notified_at = null;
        const { retryJudgmentEffects } = await import('../lib/db/government/justice/effects');
        await retryJudgmentEffects(ORG);
        expect(po(PO.fine).state).toBe('withdrawn');
        expect(tracker({ id: undo.id as string })[0].state).toBe('done');
    });
});
