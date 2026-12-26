// lib/peopleOpsContract.ts: every export and signature. The type checks run under `npm run typecheck` (expectTypeOf is
// checked by tsc, not at run time); the run-time checks hold every value and name.
import { describe, it, expect, expectTypeOf } from 'vitest';
import * as contract from '../lib/peopleOpsContract';
import type {
    RecusalOf, RecusalContext, RecusalReason, CaseAccessFn, CaseAccess, CaseAccessRow, CaseViewer, SendToCourt,
    ReturnFromCourt, CloseByJudgment, WithdrawConductByJudgment, ApplySanctions, AnswerSanctionAction, SanctionItem,
    SanctionResult, SuspendPrivilege, LiftSuspensionBySource, VacateSeatBySanction, OpenTransferCase, RecordDeparture,
    FormerMemberLabel, FormerMemberRef, SanctionSource, SuspensionPrivilege,
} from '../lib/peopleOpsContract';
import { caseAccess } from '../lib/caseAccess';

describe('the signatures (checked by tsc)', () => {
    it('1. recusalOf and its context', () => {
        expectTypeOf<RecusalOf>().toEqualTypeOf<(org: string, ctx: RecusalContext, candidateIds: number[]) => Promise<Map<number, RecusalReason[]>>>();
        expectTypeOf<RecusalContext>().toEqualTypeOf<{
            subjectId: number; complainantId?: number; statementAuthorIds: number[]; namedIds: number[];
            appealedDeciderId?: number; extra?: { memberId: number; reason: string }[];
        }>();
    });
    it('2. caseAccess is the contract function', () => {
        expectTypeOf<CaseAccessFn>().toEqualTypeOf<(viewer: CaseViewer, caseRow: CaseAccessRow) => CaseAccess>();
        expectTypeOf(caseAccess).toEqualTypeOf<CaseAccessFn>();
        expectTypeOf<CaseAccess['level']>().toEqualTypeOf<'full' | 'row' | 'withheld' | 'none'>();
    });
    it('4. the court states', () => {
        expectTypeOf<SendToCourt>().toEqualTypeOf<(org: string, hrCaseId: string, governmentCaseId: string, by: number) => Promise<void>>();
        expectTypeOf<ReturnFromCourt>().toEqualTypeOf<(org: string, hrCaseId: string, reason: 'withdrawn' | 'member_left') => Promise<void>>();
        expectTypeOf<CloseByJudgment>().toEqualTypeOf<(org: string, hrCaseId: string, judgmentId: string,
            finding: 'not_proven' | 'proven' | 'proven_no_sanction' | 'lapsed') => Promise<void>>();
    });
    it('7 and 8. the conduct withdraw, the tracker writer and its answer', () => {
        expectTypeOf<WithdrawConductByJudgment>().toEqualTypeOf<(org: string, conductId: number, judgmentId: string, by: number) => Promise<void>>();
        expectTypeOf<ApplySanctions>().toEqualTypeOf<(org: string, actor: { kind: 'hr' | 'court'; id: number },
            source: { kind: 'hr_case' | 'judgment'; id: string }, items: SanctionItem[]) => Promise<SanctionResult[]>>();
        expectTypeOf<AnswerSanctionAction>().toEqualTypeOf<(org: string, sanctionId: string, by: number,
            how: 'done' | 'accepted' | 'refused' | 'withdrawn' | 'undone', reason?: string) => Promise<void>>();
        expectTypeOf<SanctionResult>().toEqualTypeOf<{ key: string; sanctionId: string;
            state: 'planned' | 'due' | 'done' | 'failed' | 'owed' | 'accepted' | 'refused' | 'withdrawn' | 'undone' }>();
        expectTypeOf<SanctionItem['kind']>().toEqualTypeOf<'conduct' | 'fine' | 'suspension' | 'seat_removal' | 'order_revoke'
            | 'election_void' | 'org_removal' | 'rank_demotion' | 'unit_transfer' | 'reseat' | 'ban_review' | 'rank_restore' | 'fine_refund'>();
        expectTypeOf<SanctionItem['mode']>().toEqualTypeOf<'does' | 'owes'>();
    });
    it('9 to 12. suspensions, the seat, the transfer case, the departure and the label', () => {
        expectTypeOf<SuspendPrivilege>().toEqualTypeOf<(org: string, input: { memberId: number; privilege: SuspensionPrivilege;
            endsAt: string; source: SanctionSource }) => Promise<{ suspensionId: string }>>();
        expectTypeOf<SuspensionPrivilege>().toEqualTypeOf<'kit' | 'marketplace_listing' | 'hull_loan'>();
        expectTypeOf<LiftSuspensionBySource>().toEqualTypeOf<(org: string, source: SanctionSource, by: number, reason: string) => Promise<void>>();
        expectTypeOf<VacateSeatBySanction>().toEqualTypeOf<(org: string, holderId: number, source: SanctionSource, by: number) => Promise<'vacated' | 'owed'>>();
        expectTypeOf<OpenTransferCase>().toEqualTypeOf<(org: string, input: { memberId: number; toUnitId: number;
            origin: { kind: 'self' | 'staff' | 'lead' | 'hr_case' | 'judgment'; id?: string } }) => Promise<{ caseId: string }>>();
        expectTypeOf<RecordDeparture>().toEqualTypeOf<(org: string, memberId: number, by: number, reason?: string) => Promise<void>>();
        expectTypeOf<FormerMemberLabel>().toEqualTypeOf<(org: string, member: FormerMemberRef) => string>();
    });
});

describe('the run-time exports', () => {
    it('every value the contract exports, and nothing else', () => {
        expect(Object.keys(contract).sort()).toEqual([
            'COURT_FINDINGS', 'COURT_LADDER_STAGE', 'COURT_OUTCOME', 'COURT_RETURN_REASONS', 'DISPUTE_WINDOW_DAYS',
            'PEOPLE_OPS_CASEWORK_PERMISSION', 'PEOPLE_OPS_CASE_ORG_KEY', 'PEOPLE_OPS_CASE_TABLE', 'PEOPLE_OPS_CLIENT_SLOTS',
            'PEOPLE_OPS_JUSTICE_FUNCTIONS', 'PEOPLE_OPS_KIT_COMPONENTS', 'SANCTION_ID_PARAM', 'SANCTION_NOTICE_SOURCE',
            'SANCTION_OWED_NOTICE_TYPE', 'SANCTION_REFUSE_ACTION', 'SANCTION_TABLE', 'SUSPENSION_GATED_ACTIONS',
            'SUSPENSION_MAX_DAYS', 'SUSPENSION_MIN_DAYS', 'UPHELD_OUTCOMES',
        ].sort());
    });
    it("each value is 's", () => {
        expect(contract.PEOPLE_OPS_CASEWORK_PERMISSION).toBe('hr:recruiter');
        expect(contract.PEOPLE_OPS_CASE_TABLE).toBe('hr_applications');
        expect(contract.PEOPLE_OPS_CASE_ORG_KEY).toBe('hr_applications_org_id_key');
        expect(contract.COURT_LADDER_STAGE).toBe('with_court');
        expect(contract.COURT_OUTCOME).toBe('referred_court');
        expect([...contract.COURT_RETURN_REASONS]).toEqual(['withdrawn', 'member_left']);
        expect([...contract.COURT_FINDINGS]).toEqual(['not_proven', 'proven', 'proven_no_sanction', 'lapsed']);
        expect([...contract.UPHELD_OUTCOMES]).toEqual(['upheld', 'upheld_no_sanction']);
        expect(contract.DISPUTE_WINDOW_DAYS).toBe(14);
        expect([...contract.PEOPLE_OPS_CLIENT_SLOTS]).toEqual(['findingActions', 'caseRailActions']);
        expect(contract.SANCTION_TABLE).toBe('sanction_actions');
        expect(contract.SANCTION_ID_PARAM).toBe('sanctionId');
        expect(contract.SANCTION_REFUSE_ACTION).toBe('personnel:refuse_sanction');
        expect(contract.SANCTION_OWED_NOTICE_TYPE).toBe('sanction_action_owed');
        expect(contract.SANCTION_NOTICE_SOURCE).toBe('sanction_action');
        expect([contract.SUSPENSION_MIN_DAYS, contract.SUSPENSION_MAX_DAYS]).toEqual([1, 90]);
        expect(contract.SUSPENSION_GATED_ACTIONS).toEqual({
            kit: ['qm:request_issuance', 'qm:fulfil_issuance', 'qm:issue_direct', 'qm:issue_bulk'],
            // The org's listings, for the acting member.
            marketplace_listing: ['marketplace:create_listing', 'marketplace:update_listing', 'marketplace:create_org_listing', 'marketplace:update_org_listing'],
            hull_loan: [],
        });
        expect([...contract.PEOPLE_OPS_KIT_COMPONENTS]).toEqual(['SanctionList']);
        expect(contract.PEOPLE_OPS_JUSTICE_FUNCTIONS).toEqual({
            1: ['recusalOf'], 2: ['caseAccess'], 4: ['sendToCourt', 'returnFromCourt', 'closeByJudgment'],
            7: ['withdrawConductByJudgment'], 8: ['applySanctions', 'answerSanctionAction'],
            9: ['suspendPrivilege', 'liftSuspensionBySource'], 10: ['vacateSeatBySanction'], 11: ['openTransferCase'],
            12: ['recordDeparture', 'formerMemberLabel'],
        });
    });
});
