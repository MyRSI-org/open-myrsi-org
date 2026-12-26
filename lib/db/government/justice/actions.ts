// A judgment's actions. A judgment's sanctions are rows of People Ops' ONE tracker (`sanction_actions`, source `judgment`),
// never a table of Justice's own. This file plans them from what the bench picked, from the server's own reads, and holds
// the Government desks' side: the optional `sanctionId` on gov:revoke_order, gov:void_election and gov:appoint_holder (a
// reseat), and the same act without one answering the rows it carried out.
//
// THE SPLIT. The app does: a conduct entry, a fine (a receivable on the treasury desk), a suspension of kit or listings
// (only while its module is on), a title-only seat (vacateSeatBySanction). A desk owes: a seat with a power and an order
// (gov:admin), an election (its electoral officers less its candidates), removal from the org (admin:user:ban: never a ban
// by the court), a demotion (the rank desk), a transfer (a transfer case on the unit leads' desks). Remedies by kind
// (lib/justice.ts sanctionsFor): personal sanctions for conduct, disputes and removal (a removal's seat ticked first); a
// challenge only its own revoke or void; Not proven and Proven, no sanction carry none.
//
// A DISPUTE carries no sanction of its own: its rows are UNDO rows over People Ops' finding (`params.undo`,
// `undoes_action_id`, lib/sanctions.ts isUndoSanction), carried out by ./effects.ts. Not proven undoes every People Ops
// sanction and withdraws the entry; Proven undoes only the unticked; Proven, no sanction undoes every sanction and keeps the
// entry.
//
// AN APPEAL: Upheld carries no line. Replaced carries an undo row over every row of the first judgment it carried out or
// still owes (never the first's own undo rows, never a put-right kind), then the replacement's own lines, planned as the
// first case would plan them.
//
// Rows are planned per draft version (`v<n>-…` item keys): gov_enter_judgment turns the version's planned rows due or owed
// in the entry's one transaction; a new version withdraws the old one's.

import { supabase, moduleSwitchOf } from '../../common.js';
import { RenderableDenial, SecurityDenial } from '../../../errors.js';
import { financesSwitchOn } from '../../ledgerSpine.js';
import { answerSanctionAction, isSanctionId, SANCTION_WORDS } from '../../sanctions.js';
import { APEX_POSITION_COLS, isApexPosition, liveSeatFilter, log, type ApexPositionFields } from '../internal.js';
import {
    CONDUCT_SANCTION_TYPES, FINDING_ITEMS_MAX, SUSPENSION_MAX_DAYS, SUSPENSION_MIN_DAYS, isSuspendablePrivilege, isUndoSanction,
    type SanctionItem, type SanctionKind, type SanctionMode, type SuspendablePrivilege,
} from '../../../sanctions.js';
import {
    APPEAL_OUTCOMES, JUDGMENT_LINE_WORDS, caseRef, judgmentKeyVersion, sanctionsFor, type JudgmentFinding,
} from '../../../justice.js';
import { justiceDenial, justiceUnread } from './denial.js';
import { firstCaseOf, respondentOf, type CaseRow } from './caseRow.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
type Fields = Record<string, unknown>;

/** The module a suspension needs on (each only while its module is on). */
export const SUSPENSION_MODULE: Readonly<Record<SuspendablePrivilege, string>> = Object.freeze({
    kit: 'quartermaster',
    marketplace_listing: 'marketplace',
    hull_loan: 'fleet',
});

// ── What the planner reads about the case ─────────────────────────────────────────────

/** The case's columns a judgment needs beyond the writers' CASE_COLS. */
export interface CaseFacts {
    row: CaseRow;
    ref: string;
    holderId: number | null;
    conductRecordId: number | null;
    appealOfJudgmentId: string | null;
}

/** The case's reference and subject columns. Strict (503 words on a failed read). */
export async function readCaseFacts(organizationId: string, row: CaseRow): Promise<CaseFacts> {
    const { data, error } = await supabase.from('government_cases')
        .select('ref_year, ref_seq, holder_id, conduct_record_id, appeal_of_judgment_id')
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .maybeSingle();
    if (error || !data) throw justiceUnread('hearing', { organizationId, caseId: row.id });
    const d = data as { ref_year: number; ref_seq: number; holder_id: number | null; conduct_record_id: number | null; appeal_of_judgment_id: string | null };
    return { row, ref: caseRef(d.ref_year, d.ref_seq), holderId: d.holder_id, conductRecordId: d.conduct_record_id, appealOfJudgmentId: d.appeal_of_judgment_id };
}

// ── One planned line ──────────────────────────────────────────────────────────────

/** A line of the judgment: the tracker item, what it will do in words, and the desk it goes to (null: the app does it). */
export interface PlannedLine {
    item: SanctionItem;
    undoesActionId: string | null;
    words: string;
    desk: string | null;
}

/** One remedy as the bench picked it (each field read one by one). */
export interface RemedyInput {
    kind?: unknown;
    type?: unknown;
    amount?: unknown;
    accountId?: unknown;
    privilege?: unknown;
    days?: unknown;
    holderId?: unknown;
    toRankId?: unknown;
    toUnitId?: unknown;
}

export interface PlanInput {
    sanctions?: unknown;
    /** A Dispute found Proven: the People Ops sanctions the bench unticked (each undone). */
    unticked?: unknown;
    /** An appeal's judgment: it upholds or replaces the first. */
    appealOutcome?: unknown;
}

const badSanction = (fields: Fields) => justiceDenial('BAD_SANCTION', fields);

/** A client-supplied id of a table the dispatcher does not force, asserted in the org; a miss is a SecurityDenial. */
async function assertRowInOrg(organizationId: string, table: 'ranks' | 'units' | 'treasury_accounts', id: number, fields: Fields): Promise<Record<string, unknown>> {
    const cols = table === 'treasury_accounts' ? 'id, is_active' : 'id';
    const { data, error } = await supabase.from(table).select(cols).eq('organization_id', organizationId).eq('id', id).maybeSingle();
    if (error) throw justiceUnread('hearing', fields);
    if (!data) {
        throw new SecurityDenial("That record isn't in this organisation.", { auditEvent: 'authz.cross_org.denied', fields: { ...fields, table, targetId: id } });
    }
    return data as unknown as Record<string, unknown>;
}

/** A live seat of the target in this org, with its office's powers. A seat of another org is a SecurityDenial. */
async function liveSeatOfTarget(organizationId: string, holderId: number, targetUserId: number, fields: Fields): Promise<{ positionId: number; apex: boolean }> {
    const { data: held, error: heldError } = await supabase.from('government_position_holders')
        .select('id, user_id').eq('organization_id', organizationId).eq('id', holderId).maybeSingle();
    if (heldError) throw justiceUnread('hearing', fields);
    if (!held) throw new SecurityDenial("That seat isn't in this organisation.", { auditEvent: 'authz.cross_org.denied', fields: { ...fields, holderId } });
    if ((held as { user_id: number }).user_id !== targetUserId) throw badSanction(fields);
    const { data, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .select(`id, position_id, position:government_positions!inner(${APEX_POSITION_COLS})`)
        .eq('organization_id', organizationId)
        .eq('id', holderId)
        .limit(1), new Date().toISOString());
    if (error) throw justiceUnread('hearing', fields);
    const live = ((data ?? []) as Array<{ position_id: number; position: ApexPositionFields | ApexPositionFields[] | null }>)[0];
    if (!live) throw badSanction(fields);
    const office = Array.isArray(live.position) ? live.position[0] : live.position;
    // No office read is no answer: never treat an unread office as title-only.
    return { positionId: live.position_id, apex: !office || isApexPosition(office) };
}

const key = (version: number, ...parts: Array<string | number>) => [`v${version}`, ...parts].join('-');

/** What a remedy's line does, in words, and its desk (null: the app does it). The one table the preview and the plan read. */
export function remedyLineOf(kind: SanctionKind, mode: SanctionMode): { words: string; desk: string | null } {
    switch (kind) {
        case 'conduct': return { words: JUDGMENT_LINE_WORDS.conduct, desk: null };
        case 'fine': return { words: JUDGMENT_LINE_WORDS.fine, desk: null };
        case 'suspension': return { words: JUDGMENT_LINE_WORDS.suspension, desk: null };
        case 'seat_removal': return mode === 'owes' ? { words: JUDGMENT_LINE_WORDS.govAdmin, desk: 'gov:admin' } : { words: JUDGMENT_LINE_WORDS.seatNow, desk: null };
        case 'rank_demotion': return { words: JUDGMENT_LINE_WORDS.rank, desk: 'admin:user:update' };
        case 'unit_transfer': return { words: JUDGMENT_LINE_WORDS.transfer, desk: null };
        case 'org_removal': return { words: JUDGMENT_LINE_WORDS.orgRemoval, desk: 'admin:user:ban' };
        case 'order_revoke': return { words: JUDGMENT_LINE_WORDS.govAdmin, desk: 'gov:admin' };
        case 'election_void': return { words: JUDGMENT_LINE_WORDS.electoral, desk: 'gov:electoral_officer' };
        default: return { words: JUDGMENT_LINE_WORDS.undoOwed, desk: null };
    }
}

/** One personal or challenge remedy, checked against the case and the server's reads. */
async function planRemedy(
    organizationId: string, facts: CaseFacts, r: RemedyInput, version: number, target: number, fields: Fields,
): Promise<PlannedLine> {
    const kind = r.kind as SanctionKind;
    const line = (mode: SanctionMode, params: SanctionItem['params'], extra: Partial<SanctionItem> = {}, keyTail: Array<string | number> = []): PlannedLine => ({
        item: { key: key(version, kind, ...keyTail), kind, mode, targetUserId: target, params, ...extra }, undoesActionId: null, ...remedyLineOf(kind, mode),
    });
    switch (kind) {
        case 'conduct': {
            if (!(CONDUCT_SANCTION_TYPES as readonly unknown[]).includes(r.type)) throw badSanction(fields);
            return line('does', { type: r.type as string, reason: `Entered by judgment ${facts.ref}.` });
        }
        case 'fine': {
            let on: boolean;
            try {
                on = await financesSwitchOn(organizationId);
            } catch {
                throw justiceUnread('hearing', fields);
            }
            if (!on) throw justiceDenial('FINE_OFF', fields);
            if (!isId(r.amount) || !isId(r.accountId)) throw badSanction(fields);
            const account = await assertRowInOrg(organizationId, 'treasury_accounts', r.accountId, fields);
            if (account.is_active !== true) throw badSanction(fields);
            return line('does', { amount: r.amount, account_id: r.accountId, case_ref: facts.ref });
        }
        case 'suspension': {
            if (!isSuspendablePrivilege(r.privilege)) throw badSanction(fields);
            const privilege = r.privilege;
            if (!Number.isInteger(r.days) || (r.days as number) < SUSPENSION_MIN_DAYS || (r.days as number) > SUSPENSION_MAX_DAYS) throw badSanction(fields);
            const on = await moduleSwitchOf(organizationId, SUSPENSION_MODULE[privilege]);
            if (on === null) throw justiceUnread('hearing', fields);
            if (!on) throw justiceDenial('MODULE_OFF', fields);
            return line('does', { privilege, days: r.days as number }, {}, [privilege]);
        }
        case 'seat_removal': {
            const holderId = r.holderId === undefined && facts.row.kind === 'office_removal' ? facts.holderId : r.holderId;
            if (!isId(holderId)) throw badSanction(fields);
            const seat = await liveSeatOfTarget(organizationId, holderId, target, fields);
            return line(seat.apex ? 'owes' : 'does', { holder_id: holderId, position_id: seat.positionId }, { holderId }, [holderId]);
        }
        case 'rank_demotion': {
            if (!isId(r.toRankId)) throw badSanction(fields);
            await assertRowInOrg(organizationId, 'ranks', r.toRankId, fields);
            return line('owes', { to_rank_id: r.toRankId });
        }
        case 'unit_transfer': {
            if (!isId(r.toUnitId)) throw badSanction(fields);
            await assertRowInOrg(organizationId, 'units', r.toUnitId, fields);
            return line('does', { to_unit_id: r.toUnitId });
        }
        case 'org_removal':
            return line('owes', {});
        case 'order_revoke':
            if (facts.row.order_id === null) throw badSanction(fields);
            return line('owes', {}, { orderId: facts.row.order_id });
        case 'election_void':
            if (facts.row.election_id === null) throw badSanction(fields);
            return line('owes', {}, { electionId: facts.row.election_id });
        default:
            throw badSanction(fields);
    }
}

/** People Ops' rows of the disputed finding (strict). */
export interface PeopleOpsRow { id: string; kind: SanctionKind; state: string; target_user_id: number; conduct_id: number | null }
const PO_ROW_CAP = 64;

export async function peopleOpsRowsOf(organizationId: string, hrCaseId: string): Promise<PeopleOpsRow[]> {
    const { data, error } = await supabase.from('sanction_actions')
        .select('id, kind, state, target_user_id, conduct_id')
        .eq('organization_id', organizationId)
        .eq('source', 'hr_case')
        .eq('hr_case_id', hrCaseId)
        .order('created_at', { ascending: true })
        .limit(PO_ROW_CAP);
    if (error) throw justiceUnread('hearing', { organizationId });
    const rows = (data ?? []) as PeopleOpsRow[];
    if (rows.length >= PO_ROW_CAP) throw justiceUnread('hearing', { organizationId });
    return rows;
}

/** What undoing a row will do, in words (said before the click). */
function undoWords(r: Pick<PeopleOpsRow, 'kind' | 'state'>): string {
    if (r.kind === 'conduct') return JUDGMENT_LINE_WORDS.withdrawEntry;
    if (r.state === 'done' || r.state === 'accepted') {
        if (r.kind === 'seat_removal' || r.kind === 'org_removal' || r.kind === 'rank_demotion') return JUDGMENT_LINE_WORDS.undoOwed;
        // A posted transfer, a revoked order and a voided election stay; the judgment says so.
        if (r.kind === 'unit_transfer' || r.kind === 'order_revoke' || r.kind === 'election_void') return JUDGMENT_LINE_WORDS.stays;
    }
    return JUDGMENT_LINE_WORDS.undoNow;
}

/** A Dispute's undo rows. */
async function planDispute(organizationId: string, facts: CaseFacts, finding: JudgmentFinding, input: PlanInput, version: number, fields: Fields): Promise<PlannedLine[]> {
    if (input.sanctions !== undefined && input.sanctions !== null && !(Array.isArray(input.sanctions) && input.sanctions.length === 0)) throw badSanction(fields);
    if (facts.row.hr_case_id === null) throw justiceUnread('hearing', fields);
    const rows = await peopleOpsRowsOf(organizationId, facts.row.hr_case_id);
    let undo: PeopleOpsRow[];
    if (finding === 'proven') {
        const unticked = input.unticked === undefined || input.unticked === null ? [] : input.unticked;
        if (!Array.isArray(unticked) || unticked.length > PO_ROW_CAP || !unticked.every(isSanctionId)) throw badSanction(fields);
        const sanctions = new Map(rows.filter((r) => r.kind !== 'conduct').map((r) => [r.id, r] as const));
        if (!unticked.every((id) => sanctions.has(id))) throw badSanction(fields);
        undo = [...new Set(unticked)].map((id) => sanctions.get(id) as PeopleOpsRow);
    } else {
        if (input.unticked !== undefined && input.unticked !== null && !(Array.isArray(input.unticked) && input.unticked.length === 0)) throw badSanction(fields);
        undo = finding === 'not_proven' ? rows : rows.filter((r) => r.kind !== 'conduct');
    }
    const lines: PlannedLine[] = undo.map((r) => ({
        item: { key: key(version, 'undo', r.id), kind: r.kind, mode: 'does', targetUserId: r.target_user_id, params: { undo: true } },
        undoesActionId: r.id, words: undoWords(r), desk: null,
    }));
    // Not proven withdraws the entry itself, whether or not People Ops carried a conduct item for it.
    const entryCovered = rows.some((r) => r.kind === 'conduct' && r.conduct_id === facts.conductRecordId);
    if (finding === 'not_proven' && !entryCovered && isId(facts.conductRecordId) && isId(facts.row.accused_id)) {
        lines.push({
            item: { key: key(version, 'undo', 'entry'), kind: 'conduct', mode: 'does', targetUserId: facts.row.accused_id, params: { undo: true, conduct_id: facts.conductRecordId } },
            undoesActionId: null, words: JUDGMENT_LINE_WORDS.withdrawEntry, desk: null,
        });
    }
    // Proven, and Proven with no sanction, keep the entry.
    return lines;
}

// ── An appeal's judgment ─────────────────

/** A first judgment's rows a replacing appeal puts right: open work is withdrawn, carried-out work undone. */
const UNDOABLE_STATES: readonly string[] = ['due', 'owed', 'done', 'accepted'];
/** The court's own put-right kinds are never put right in turn (a reseat, a ban review, a rank restore, a refund). */
const PUT_RIGHT_KINDS: readonly SanctionKind[] = ['reseat', 'ban_review', 'rank_restore', 'fine_refund'];
const FIRST_ROW_CAP = 100;

/**
 * The undo lines over a first judgment: one per row it carried out or still owes, in its order. Never its own undo rows
 * (what a Dispute's judgment put right stays put right) and never a put-right kind. `keyOf` names each line's item key.
 * Throws on a failed read.
 */
export async function appealUndoLines(organizationId: string, firstJudgmentId: string, keyOf: (rowId: string) => string): Promise<PlannedLine[]> {
    const { data, error } = await supabase.from('sanction_actions')
        .select('id, kind, state, target_user_id, params, undoes_action_id')
        .eq('organization_id', organizationId)
        .eq('source', 'judgment')
        .eq('judgment_id', firstJudgmentId)
        .order('created_at', { ascending: true })
        .limit(FIRST_ROW_CAP);
    if (error) throw new Error(`appealUndoLines: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as Array<{ id: string; kind: SanctionKind; state: string; target_user_id: number; params: Record<string, unknown> | null; undoes_action_id: string | null }>;
    if (rows.length >= FIRST_ROW_CAP) throw new Error('appealUndoLines: too many rows to read');
    return rows
        .filter((r) => UNDOABLE_STATES.includes(r.state) && !PUT_RIGHT_KINDS.includes(r.kind) && !isUndoSanction(r))
        .map((r) => ({
            item: { key: keyOf(r.id), kind: r.kind, mode: 'does' as const, targetUserId: r.target_user_id, params: { undo: true } },
            undoesActionId: r.id, words: undoWords(r), desk: null,
        }));
}

/** The appealed judgment's finding and the case it decided. Strict (503 words on a failed read). */
export async function readAppealed(organizationId: string, facts: CaseFacts, fields: Fields): Promise<{ judgmentId: string; finding: JudgmentFinding; first: CaseFacts }> {
    try {
        const first = await firstCaseOf(organizationId, { id: facts.row.id, appeal_of_judgment_id: facts.appealOfJudgmentId });
        if (!first) throw new Error('readAppealed: the appealed judgment is gone');
        const { data, error } = await supabase.from('government_judgments').select('finding')
            .eq('organization_id', organizationId).eq('id', first.judgmentId).maybeSingle();
        if (error || !data) throw new Error('readAppealed: the appealed judgment is unread');
        return { judgmentId: first.judgmentId, finding: (data as { finding: JudgmentFinding }).finding, first: await readCaseFacts(organizationId, first.row) };
    } catch (err) {
        if (err instanceof RenderableDenial) throw err;
        throw justiceUnread('hearing', fields);
    }
}

const isEmptyList = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);

/**
 * An appeal's lines. Upheld: none (the first judgment and all it did stand). Replaced: every row of the first judgment put
 * right per the table (./effects.ts carries the undo rows out), then the replacing judgment's own lines, planned as the
 * first case would plan them (its kind, basis and subject). A replacement never deletes the first judgment.
 */
async function planAppeal(organizationId: string, facts: CaseFacts, finding: JudgmentFinding, input: PlanInput, version: number, fields: Fields): Promise<PlannedLine[]> {
    if (!(APPEAL_OUTCOMES as readonly unknown[]).includes(input.appealOutcome)) throw justiceDenial('BAD_FINDING', fields);
    if (input.appealOutcome === 'upheld') {
        if (!isEmptyList(input.sanctions) || !isEmptyList(input.unticked)) throw badSanction(fields);
        return [];
    }
    const appealed = await readAppealed(organizationId, facts, fields);
    let undo: PlannedLine[];
    try {
        undo = await appealUndoLines(organizationId, appealed.judgmentId, (rowId) => key(version, 'undo', rowId));
    } catch {
        throw justiceUnread('hearing', fields);
    }
    const own = await planJudgment(organizationId, appealed.first, finding, { sanctions: input.sanctions, unticked: input.unticked }, version, fields);
    return [...undo, ...own];
}

/**
 * The judgment's lines for this finding, from the server's own reads: refused in words (400 a sanction the case cannot
 * carry, 409 a fine while Finances is off or a suspension while its module is off, a SecurityDenial for an id of another
 * org), never trimmed. `version` keys the rows to the draft they belong to.
 */
export async function planJudgment(organizationId: string, facts: CaseFacts, finding: JudgmentFinding, input: PlanInput, version: number, fields: Fields): Promise<PlannedLine[]> {
    if (facts.row.basis === 'appeal') return planAppeal(organizationId, facts, finding, input, version, fields);
    if (input.appealOutcome !== undefined && input.appealOutcome !== null) throw justiceDenial('BAD_FINDING', fields);
    if (facts.row.basis === 'subject') return planDispute(organizationId, facts, finding, input, version, fields);
    if (input.unticked !== undefined && input.unticked !== null) throw badSanction(fields);
    const picked = input.sanctions === undefined || input.sanctions === null ? [] : input.sanctions;
    if (!Array.isArray(picked) || picked.length > FINDING_ITEMS_MAX) throw badSanction(fields);
    if (picked.length === 0) return [];
    const subject = facts.row.order_id !== null ? 'order' as const : facts.row.election_id !== null ? 'election' as const : undefined;
    const allowed = new Set<string>(sanctionsFor(facts.row.kind, finding, subject).map((o) => o.kind));
    const target = facts.row.kind === 'order_or_election'
        ? respondentOf(facts.row) ?? facts.row.referred_by_id
        : facts.row.accused_id;
    if (!isId(target)) throw badSanction(fields);
    const lines: PlannedLine[] = [];
    for (const raw of picked) {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw badSanction(fields);
        const r = raw as RemedyInput;
        if (typeof r.kind !== 'string' || !allowed.has(r.kind)) throw badSanction(fields);
        lines.push(await planRemedy(organizationId, facts, r, version, target, fields));
    }
    const keys = lines.map((l) => l.item.key);
    if (new Set(keys).size !== keys.length) throw badSanction(fields);
    for (const once of ['conduct', 'fine', 'rank_demotion', 'unit_transfer', 'org_removal']) {
        if (lines.filter((l) => l.item.kind === once).length > 1) throw badSanction(fields);
    }
    return lines;
}

// ── Writing the plan onto the tracker ─────────────────────────────────────────────

/** A judgment's planned rows are a draft's handful (FINDING_ITEMS_MAX, a Dispute's or an appeal's undo rows); past this is refused. */
const PLANNED_CAP = 100;

interface PlannedRow { id: string; item_key: string; kind: SanctionKind; mode: SanctionMode; params: Record<string, unknown> | null; undoes_action_id: string | null }

async function plannedRowsOf(organizationId: string, judgmentId: string): Promise<PlannedRow[]> {
    const { data, error } = await supabase.from('sanction_actions')
        .select('id, item_key, kind, mode, params, undoes_action_id')
        .eq('organization_id', organizationId)
        .eq('source', 'judgment')
        .eq('judgment_id', judgmentId)
        .eq('state', 'planned')
        .order('created_at', { ascending: true })
        .limit(PLANNED_CAP);
    if (error) throw new Error(`plannedRowsOf: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as PlannedRow[];
    if (rows.length >= PLANNED_CAP) throw new Error('plannedRowsOf: too many rows to read');
    return rows;
}

/**
 * Withdraw the judgment's planned rows of the versions `which` picks (compare-and-set on planned). Answers how many.
 * Throws on a failed read or write.
 */
export async function withdrawPlannedRows(organizationId: string, judgmentId: string, which: (version: number | null) => boolean): Promise<number> {
    const ids = (await plannedRowsOf(organizationId, judgmentId)).filter((r) => which(judgmentKeyVersion(r.item_key))).map((r) => r.id);
    if (ids.length === 0) return 0;
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ state: 'withdrawn', answered_at: now, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('judgment_id', judgmentId)
        .in('id', ids)
        .eq('state', 'planned')
        .select('id');
    if (error) throw new Error(`withdrawPlannedRows: ${error.code ?? 'write failed'}`);
    return ((data ?? []) as unknown[]).length;
}

/** A stored line a switch now refuses: a fine while Finances is off, a suspension while its module is off. */
export type DraftLineRefusal = 'FINE_OFF' | 'MODULE_OFF';

/**
 * What the draft's own version will do (said before the click that signs it): its planned rows as stored, each in words
 * with its desk, and `refused` on a line a switch turned since it was drafted now refuses (the same refusal a new draft of
 * it gets): a version carrying one is never signed, a new version is written instead. Throws on a failed read, an unread
 * switch included.
 */
export async function draftLinesOf(organizationId: string, judgmentId: string, version: number): Promise<Array<{ kind: SanctionKind; words: string; desk: string | null; refused?: DraftLineRefusal }>> {
    const rows = (await plannedRowsOf(organizationId, judgmentId)).filter((r) => judgmentKeyVersion(r.item_key) === version);
    let financesOn: boolean | null = null;
    const refusalOf = async (r: PlannedRow): Promise<{ refused?: DraftLineRefusal }> => {
        if (r.kind === 'fine') {
            financesOn ??= await financesSwitchOn(organizationId);
            return financesOn ? {} : { refused: 'FINE_OFF' };
        }
        const privilege = r.params?.privilege;
        if (r.kind !== 'suspension' || !isSuspendablePrivilege(privilege)) return {};
        const on = await moduleSwitchOf(organizationId, SUSPENSION_MODULE[privilege]);
        if (on === null) throw new Error('draftLinesOf: a switch was not read');
        return on ? {} : { refused: 'MODULE_OFF' };
    };
    const refusals: Array<{ refused?: DraftLineRefusal }> = [];
    for (const r of rows) refusals.push(await refusalOf(r));
    const undoIds = [...new Set(rows.map((r) => r.undoes_action_id).filter(isSanctionId))];
    const overturned = new Map<string, Pick<PeopleOpsRow, 'kind' | 'state'>>();
    if (undoIds.length > 0) {
        const { data, error } = await supabase.from('sanction_actions').select('id, kind, state')
            .eq('organization_id', organizationId).in('id', undoIds).limit(undoIds.length);
        if (error) throw new Error(`draftLinesOf: ${error.code ?? 'read failed'}`);
        for (const r of (data ?? []) as Array<{ id: string; kind: SanctionKind; state: string }>) overturned.set(r.id, r);
    }
    return rows.map((r, i) => {
        if (!isUndoSanction(r)) return { kind: r.kind, ...remedyLineOf(r.kind, r.mode), ...refusals[i] };
        const po = r.undoes_action_id ? overturned.get(r.undoes_action_id) : undefined;
        // A Dispute's own entry (no row named it) is withdrawn; an overturned row read as it stands now.
        return { kind: r.kind, words: po ? undoWords(po) : JUDGMENT_LINE_WORDS.withdrawEntry, desk: null };
    });
}

/**
 * The draft's rows: the OLDER versions' planned rows withdrawn (never a newer one's: a later draft's lines are its own),
 * this version's written `planned` (gov_enter_judgment turns them due or owed; ./effects.ts carries out only the entered
 * version's). Throws on a failed write.
 */
export async function writePlannedRows(organizationId: string, judgmentId: string, actorId: number, version: number, lines: readonly PlannedLine[]): Promise<void> {
    await withdrawPlannedRows(organizationId, judgmentId, (n) => n === null || n < version);
    if (lines.length === 0) return;
    const { error } = await supabase.from('sanction_actions').insert(lines.map((l) => ({
        organization_id: organizationId,
        target_user_id: l.item.targetUserId,
        source: 'judgment',
        hr_case_id: null,
        judgment_id: judgmentId,
        item_key: l.item.key,
        kind: l.item.kind,
        mode: l.item.mode,
        state: 'planned',
        holder_id: isId(l.item.holderId) ? l.item.holderId : null,
        order_id: l.item.orderId ?? null,
        election_id: isId(l.item.electionId) ? l.item.electionId : null,
        params: l.item.params,
        undoes_action_id: l.undoesActionId,
        created_by: actorId,
    })));
    if (error) throw new Error(`writePlannedRows: ${error.code ?? 'write failed'}`);
}

// ── The Government desks' side (gov:revoke_order, gov:void_election, gov:appoint_holder) ──────────────

type DeskKind = 'order_revoke' | 'election_void' | 'reseat';

interface DeskRow {
    id: string; kind: SanctionKind; state: string; target_user_id: number; source: string; judgment_id: string | null;
    order_id: string | null; election_id: number | null; params: Record<string, unknown> | null;
}
const DESK_COLS = 'id, kind, state, target_user_id, source, judgment_id, order_id, election_id, params';

/** The reason a desk's act gives when it carries out a court's row without one of its own: "As judgment 2026-04 ordered." */
export async function courtOrderedReason(organizationId: string, judgmentId: string | null): Promise<string> {
    const fallback = 'As a judgment ordered.';
    if (!judgmentId) return fallback;
    const { data: j } = await supabase.from('government_judgments').select('case_id')
        .eq('organization_id', organizationId).eq('id', judgmentId).maybeSingle();
    const caseId = (j as { case_id?: string } | null)?.case_id;
    if (!caseId) return fallback;
    const { data: c } = await supabase.from('government_cases').select('ref_year, ref_seq')
        .eq('organization_id', organizationId).eq('id', caseId).maybeSingle();
    const ref = c as { ref_year?: number; ref_seq?: number } | null;
    return ref && isId(ref.ref_year) && isId(ref.ref_seq) ? `As judgment ${caseRef(ref.ref_year, ref.ref_seq)} ordered.` : fallback;
}

const deskRefusal = (words: string, clientCode: string, httpStatus: 403 | 404 | 409, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.sanction.denied' : 'hr.sanction.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused', clientCode, httpStatus, fields,
    });

/** Does this row name the act's subject? */
function rowMatches(row: DeskRow, kind: DeskKind, subject: { orderId?: string; electionId?: number; positionId?: number; targetUserId?: number }): boolean {
    if (row.kind !== kind) return false;
    if (kind === 'order_revoke') return row.order_id === subject.orderId;
    if (kind === 'election_void') return row.election_id === subject.electionId;
    return row.target_user_id === subject.targetUserId && row.params?.position_id === subject.positionId;
}

/**
 * Before a desk's act carries out a court's owed row: the row is in the org, of the act's kind, about the act's subject
 * (this order, this election, this member into this office), still open, and not about the actor. 404 / 409 / 403 in
 * words, so the act never runs on a row it would not answer. Answers the row's id and its judgment's.
 */
export async function assertDeskSanction(
    organizationId: string, sanctionId: unknown, actorId: number, kind: DeskKind,
    subject: { orderId?: string; electionId?: number; positionId?: number; targetUserId?: number },
): Promise<{ sanctionId: string; judgmentId: string | null }> {
    if (!organizationId) throw new Error('assertDeskSanction: organizationId is required');
    const fields = { organizationId, userId: actorId, sanctionId: isSanctionId(sanctionId) ? sanctionId : null };
    if (!isSanctionId(sanctionId)) throw deskRefusal(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    const { data, error } = await supabase.from('sanction_actions').select(DESK_COLS)
        .eq('organization_id', organizationId).eq('id', sanctionId).maybeSingle();
    if (error) throw new Error("Couldn't read the sanction. Try again.", { cause: error });
    const row = data as DeskRow | null;
    if (!row) throw deskRefusal(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    if (row.kind !== kind) throw deskRefusal(SANCTION_WORDS.wrongKind, 'SANCTION_KIND', 409, fields);
    if (!rowMatches(row, kind, subject)) throw deskRefusal(SANCTION_WORDS.wrongTarget, 'SANCTION_TARGET', 409, fields);
    if (row.target_user_id === actorId) throw deskRefusal(SANCTION_WORDS.self, 'SANCTION_SELF', 403, fields);
    if (row.state !== 'due' && row.state !== 'owed') throw deskRefusal(SANCTION_WORDS.answered, 'SANCTION_ANSWERED', 409, fields);
    return { sanctionId: row.id, judgmentId: row.source === 'judgment' ? row.judgment_id : null };
}

/**
 * Any act that does the same thing answers the open court rows it carried out (the owed notice's resolve paths): a revoke
 * every open revoke of that order, a void every open void of that election, a seating every open reseat of that member in
 * that office. Best-effort and logged: the act already happened. Answers how many it answered.
 */
export async function answerDeskSanctions(
    organizationId: string, by: number, kind: DeskKind,
    subject: { orderId?: string; electionId?: number; positionId?: number; targetUserId?: number },
): Promise<number> {
    if (!organizationId) throw new Error('answerDeskSanctions: organizationId is required');
    if (!isId(by)) return 0;
    try {
        let q = supabase.from('sanction_actions').select(DESK_COLS)
            .eq('organization_id', organizationId).eq('kind', kind).in('state', ['due', 'owed']);
        if (kind === 'order_revoke') q = q.eq('order_id', subject.orderId as string);
        else if (kind === 'election_void') q = q.eq('election_id', subject.electionId as number);
        else q = q.eq('target_user_id', subject.targetUserId as number);
        const { data, error } = await q.order('created_at', { ascending: true }).limit(50);
        if (error) throw new Error(`answerDeskSanctions: ${error.code ?? 'read failed'}`);
        let answered = 0;
        for (const r of (data ?? []) as DeskRow[]) {
            if (!rowMatches(r, kind, subject)) continue;
            try {
                await answerSanctionAction(organizationId, r.id, by, 'done');
                answered += 1;
            } catch (err) {
                log.info('a court row was answered elsewhere first', { organizationId, sanctionId: r.id, err: (err as Error)?.message });
            }
        }
        return answered;
    } catch (err) {
        log.warn('the open court rows were not answered after their act', { organizationId, kind, err: (err as Error)?.message });
        return 0;
    }
}
