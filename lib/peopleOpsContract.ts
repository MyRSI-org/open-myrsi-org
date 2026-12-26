// tests/peopleOpsJusticeContract.test.ts holds every name and signature, so renaming one turns both plans red. Each
// slice that builds an item declares its function with the type below (`export const recusalOf: RecusalOf = …`). The
// slice that delivers each is in brackets.

import type { RecusalContext, RecusalReason } from './recusal.js';
import type { CaseAccess, CaseAccessRow, CaseViewer } from './caseAccess.js';
import type { SanctionActor, SanctionAnswer, SanctionItem, SanctionResult, SanctionSource, SuspensionPrivilege } from './sanctions.js';

export type { RecusalContext, RecusalReason } from './recusal.js';
export type { CaseAccess, CaseAccessRow, CaseViewer } from './caseAccess.js';
export type { SanctionActor, SanctionAnswer, SanctionItem, SanctionResult, SanctionSource, SuspensionPrivilege } from './sanctions.js';

// 1. Never reads an override or a break glass. The court's relations ride ctx.extra.
export type RecusalOf = (org: string, ctx: RecusalContext, candidateIds: number[]) => Promise<Map<number, RecusalReason[]>>;

export type CaseAccessFn = (viewer: CaseViewer, caseRow: CaseAccessRow) => CaseAccess;
export { PEOPLE_OPS_CASEWORK_PERMISSION } from './peopleOps.js';

// 3. The conduct rung while the court has it.
export const PEOPLE_OPS_CASE_TABLE = 'hr_applications' as const;
export const PEOPLE_OPS_CASE_ORG_KEY = 'hr_applications_org_id_key' as const;
export { COURT_LADDER_STAGE, COURT_OUTCOME } from './peopleOps.js';

export const COURT_RETURN_REASONS = ['withdrawn', 'member_left'] as const;
export type CourtReturnReason = typeof COURT_RETURN_REASONS[number];
export const COURT_FINDINGS = ['not_proven', 'proven', 'proven_no_sanction', 'lapsed'] as const;
export type CourtFinding = typeof COURT_FINDINGS[number];
export type SendToCourt = (org: string, hrCaseId: string, governmentCaseId: string, by: number) => Promise<void>;
export type ReturnFromCourt = (org: string, hrCaseId: string, reason: CourtReturnReason) => Promise<void>;
export type CloseByJudgment = (org: string, hrCaseId: string, judgmentId: string, finding: CourtFinding) => Promise<void>;

// 5. decided_by, decided_at and a conduct entry for every upheld outcome.
export { UPHELD_OUTCOMES } from './peopleOps.js';
export const DISPUTE_WINDOW_DAYS = 14;

export const PEOPLE_OPS_CLIENT_SLOTS = ['findingActions', 'caseRailActions'] as const;

export type WithdrawConductByJudgment = (org: string, conductId: number, judgmentId: string, by: number) => Promise<void>;

export const SANCTION_TABLE = 'sanction_actions' as const;
export type ApplySanctions = (
    org: string,
    actor: SanctionActor,
    source: SanctionSource,
    items: SanctionItem[],
) => Promise<SanctionResult[]>;
export type AnswerSanctionAction = (org: string, sanctionId: string, by: number, how: SanctionAnswer, reason?: string) => Promise<void>;
export const SANCTION_ID_PARAM = 'sanctionId' as const;
export const SANCTION_REFUSE_ACTION = 'personnel:refuse_sanction' as const;
export const SANCTION_OWED_NOTICE_TYPE = 'sanction_action_owed' as const;
export const SANCTION_NOTICE_SOURCE = 'sanction_action' as const;

// 9. 1 to 90 days (lib/sanctions.ts); the gates refuse with the end date only.
export interface SuspendPrivilegeInput {
    memberId: number;
    privilege: SuspensionPrivilege;
    endsAt: string;
    source: SanctionSource;
}
export type SuspendPrivilege = (org: string, input: SuspendPrivilegeInput) => Promise<{ suspensionId: string }>;
export type LiftSuspensionBySource = (org: string, source: SanctionSource, by: number, reason: string) => Promise<void>;
export { SUSPENSION_MIN_DAYS, SUSPENSION_MAX_DAYS, SUSPENSION_GATED_ACTIONS } from './sanctions.js';

// 10. A seat with a power is owed to gov:admin.
export type VacateSeatBySanction = (org: string, holderId: number, source: SanctionSource, by: number) => Promise<'vacated' | 'owed'>;

// 11. Its posted or declined answers the tracker row.
export interface TransferCaseOrigin {
    kind: 'self' | 'staff' | 'lead' | 'hr_case' | 'judgment';
    id?: string;
}
export type OpenTransferCase = (org: string, input: { memberId: number; toUnitId: number; origin: TransferCaseOrigin }) => Promise<{ caseId: string }>;

export type RecordDeparture = (org: string, memberId: number, by: number, reason?: string) => Promise<void>;
export interface FormerMemberRef {
    id: number;
    organizationId: string;
    formerMemberNo: number | null;
}
export type FormerMemberLabel = (org: string, member: FormerMemberRef) => string;

// 13. Needs you lists an owed row from either source.
export const PEOPLE_OPS_KIT_COMPONENTS = ['SanctionList'] as const;

export const PEOPLE_OPS_JUSTICE_FUNCTIONS = Object.freeze({
    1: ['recusalOf'],
    2: ['caseAccess'],
    4: ['sendToCourt', 'returnFromCourt', 'closeByJudgment'],
    7: ['withdrawConductByJudgment'],
    8: ['applySanctions', 'answerSanctionAction'],
    9: ['suspendPrivilege', 'liftSuspensionBySource'],
    10: ['vacateSeatBySanction'],
    11: ['openTransferCase'],
    12: ['recordDeparture', 'formerMemberLabel'],
} as const);
