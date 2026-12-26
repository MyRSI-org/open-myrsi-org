// =============================================================================
// The ONE sanction tracker's writers.
// =============================================================================
// sanction_actions is one table for both sources (a People Ops finding, a court's judgment). A row is one item of one
// source, idempotent on (source, its id, item_key). Its mode says who carries it out: `does` (the app, here) or `owes` (a
// desk, lib/sanctions.ts SANCTION_DESKS). Its state moves only through this file:
//   due      the app still has to carry it out (a failed write leaves it here: owed work is never lost). Taken up on a
//            claim first (`notified_at`, a compare-and-set on NULL, given back when the row is still due after the try), so
//            two applies at once, or an apply and the retry (people_ops_daily, resumeSanction), never carry one row out
//            twice; owed a desk has to answer it: ONE notice type, `sanction_action_owed` (lib/db/sanctionNotices.ts); done
//            / accepted / refused / withdrawn / undone its answer (answerSanctionAction), the notice closed. What the app
//            carries out: a conduct entry (the finding writes its own), a suspension (suspendPrivilege, 1 to 90 days, the
//            one bound), a fine (postLedgerEntry only: a receivable, category fine, no reason in its notes), a title-only
//            seat (vacateSeatBySanction), a rank demotion (applied when the decider holds admin:user:update, else owed to
//            its holders). Removal from the org is always owed to admin:user:ban. A transfer opens its case
//            (openTransferCase, lib/db/transfers.ts) and stays `due` until that case is posted or declined; the court's own
//            kinds stay `due` for their writers. Refusals are in words (RenderableDenial), ids only in every audit field;
//            no read here returns a row's reason or params to a client.

import { supabase, handleSupabaseError, isGovernmentEnabled } from './common.js';
import { RenderableDenial, SecurityDenial } from '../errors.js';
import { securityAudit } from '../audit.js';
import { notify } from './notifications.js';
import { userHoldsPermission } from './permissionHolders.js';
import { assertIdsInOrg } from './assertIds.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { postLedgerEntry } from './ledgerSpine.js';
import { removePositionHolder } from './government/structure.js';
import { APEX_POSITION_COLS, isApexPosition, liveSeatFilter, type ApexPositionFields } from './government/internal.js';
import { electionLink, governmentLink, officeLink, orderLink } from '../governmentLinks.js';
import { CASE_REF_PATTERN, judgmentFineNotesOf, judgmentFineSourceIdOf, judgmentKeyVersion } from '../justice.js';
import { oweSanction, resolveSanctionOwed } from './sanctionNotices.js';
import {
    COURT_ONLY_SANCTION_KINDS, SANCTION_ANSWERS, SANCTION_ANSWER_FROM, SANCTION_ANSWER_REASON_MAX,
    SANCTION_ITEM_KEY_PATTERN, SANCTION_KINDS, SANCTION_MODES, SANCTION_SOURCES, SUSPENDABLE_PRIVILEGES,
    fineNotesOf, fineSourceIdOf, isGovernmentSanctionKind, isUndoSanction, sanctionDeskOf, sanctionModeAllowed, suspendedUntilWords,
    suspensionSpanProblem,
    type SanctionActor, type SanctionItem, type SanctionKind, type SanctionResult, type SanctionSource,
    type SanctionState, type SuspensionPrivilege,
} from '../sanctions.js';
import type {
    AnswerSanctionAction, ApplySanctions, LiftSuspensionBySource, SuspendPrivilege, VacateSeatBySanction,
} from '../peopleOpsContract.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.sanctions' });

/** The words a refusal says (no word names a member, a reason or a case). */
export const SANCTION_WORDS = Object.freeze({
    notFound: "That sanction wasn't found.",
    answered: 'This sanction was already answered.',
    notOwed: 'Only a sanction waiting on a desk can be refused.',
    reasonRequired: 'Give a reason (up to 500 characters).',
    self: "You can't answer a sanction about yourself.",
    governmentOff: 'Government is switched off, so this sanction cannot be answered now.',
    wrongTarget: "That sanction isn't about this member.",
    wrongKind: "That sanction isn't answered here.",
    otherRank: 'That sanction names another rank.',
    privilege: 'Only kit and marketplace listings can be suspended.',
    span: 'Choose between 1 and 90 days.',
    badInput: "That request isn't valid.",
} as const);

type Fields = Record<string, unknown>;
const refuse = (words: string, clientCode: string, httpStatus: 400 | 403 | 404 | 409, fields: Fields) =>
    new RenderableDenial(words, {
        auditEvent: httpStatus === 403 ? 'authz.sanction.denied' : 'hr.sanction.refused',
        outcome: httpStatus === 403 ? 'denied' : 'refused', clientCode, httpStatus, fields,
    });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isSanctionId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const nowIso = () => new Date().toISOString();
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** The tracker's columns every writer here reads (never `answered_reason` or the audit columns). */
const ROW_COLS = 'id, target_user_id, source, hr_case_id, judgment_id, item_key, kind, mode, state, holder_id, order_id, election_id, params, conduct_id, suspension_id, ledger_entry_id, transfer_case_id, notified_at, undoes_action_id, created_by';

export interface SanctionRow {
    id: string;
    target_user_id: number;
    source: SanctionSource['kind'];
    hr_case_id: string | null;
    judgment_id: string | null;
    item_key: string;
    kind: SanctionKind;
    mode: 'does' | 'owes';
    state: SanctionState;
    holder_id: number | null;
    order_id?: string | null;
    election_id?: number | null;
    params: Record<string, unknown>;
    conduct_id: number | null;
    suspension_id: string | null;
    ledger_entry_id: string | null;
    transfer_case_id: string | null;
    /** An owed row: when its desk was told. A due row: the app's claim while it carries the row out (null otherwise). */
    notified_at: string | null;
    /** The row a judgment's undo row overturns (lib/sanctions.ts isUndoSanction). */
    undoes_action_id?: string | null;
    /** The decider (a retry carries the row out in their name). */
    created_by?: number | null;
}

function assertSource(fn: string, source: SanctionSource): void {
    if (!source || !oneOf(SANCTION_SOURCES, source.kind) || !isSanctionId(source.id)) throw new Error(`${fn}: a source is required`);
}

const sourceColumn = (source: SanctionSource) => (source.kind === 'hr_case' ? 'hr_case_id' : 'judgment_id');

/** One row by id, in the org; null when there is none. Strict. */
async function readRow(organizationId: string, sanctionId: string): Promise<SanctionRow | null> {
    const { data, error } = await supabase.from('sanction_actions')
        .select(ROW_COLS)
        .eq('organization_id', organizationId)
        .eq('id', sanctionId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the sanction. Try again." });
    return (data as SanctionRow | null) ?? null;
}

/** One source's row by its item key, in the org. Strict. */
async function readItemRow(organizationId: string, source: SanctionSource, key: string): Promise<SanctionRow | null> {
    const { data, error } = await supabase.from('sanction_actions')
        .select(ROW_COLS)
        .eq('organization_id', organizationId)
        .eq('source', source.kind)
        .eq(sourceColumn(source), source.id)
        .eq('item_key', key)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the sanction. Try again." });
    return (data as SanctionRow | null) ?? null;
}

/** Move a row from one state to another (compare-and-set on the state it was read in), with its effect's id. */
async function moveRow(organizationId: string, row: SanctionRow, to: Partial<SanctionRow> & { state: SanctionState }): Promise<boolean> {
    const { data, error } = await supabase.from('sanction_actions')
        .update({ ...to, updated_at: nowIso() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', row.state)
        .select('id');
    handleSupabaseError({ error, message: "Couldn't update the sanction. Try again." });
    return ((data ?? []) as unknown[]).length > 0;
}

// ── applySanctions (contract item 8) ─────────────────────────────────────────────

/** A court may hand more items than a finding; a bound, never a page. */
const ITEMS_MAX = 32;

function itemProblem(item: SanctionItem, source: SanctionSource): string | null {
    if (!item || typeof item !== 'object') return 'item';
    if (typeof item.key !== 'string' || !SANCTION_ITEM_KEY_PATTERN.test(item.key)) return 'key';
    if (!oneOf(SANCTION_KINDS, item.kind) || !oneOf(SANCTION_MODES, item.mode)) return 'kind';
    if (!sanctionModeAllowed(item.kind, item.mode)) return 'org_removal_owed';
    if (source.kind === 'hr_case' && (COURT_ONLY_SANCTION_KINDS as readonly string[]).includes(item.kind)) return 'court_only';
    if (!isId(item.targetUserId)) return 'target';
    if (!item.params || typeof item.params !== 'object' || Array.isArray(item.params)) return 'params';
    if (item.kind === 'seat_removal' && !isId(seatOf(item))) return 'holder';
    return null;
}

const seatOf = (item: SanctionItem): number | null => {
    if (isId(item.holderId)) return item.holderId;
    const raw = item.params?.holder_id;
    const n = typeof raw === 'string' && /^[0-9]{1,15}$/.test(raw) ? Number(raw) : raw;
    return isId(n) ? n : null;
};

/** The row for an item: written now, or the one already there (the finding wrote HR's; a replay finds its own). */
async function rowFor(organizationId: string, actor: SanctionActor, source: SanctionSource, item: SanctionItem): Promise<SanctionRow> {
    const existing = await readItemRow(organizationId, source, item.key);
    if (existing) return existing;
    const { data, error } = await supabase.from('sanction_actions')
        .insert({
            organization_id: organizationId,
            target_user_id: item.targetUserId,
            source: source.kind,
            hr_case_id: source.kind === 'hr_case' ? source.id : null,
            judgment_id: source.kind === 'judgment' ? source.id : null,
            item_key: item.key,
            kind: item.kind,
            mode: item.mode,
            state: item.mode === 'owes' ? 'owed' : 'due',
            holder_id: item.kind === 'seat_removal' ? seatOf(item) : (isId(item.holderId) ? item.holderId : null),
            order_id: item.orderId ?? null,
            election_id: isId(item.electionId) ? item.electionId : null,
            params: item.params,
            created_by: actor.id,
        })
        .select(ROW_COLS)
        .single();
    if (error?.code === '23505') {
        const raced = await readItemRow(organizationId, source, item.key);
        if (raced) return raced;
    }
    handleSupabaseError({ error, message: "Couldn't record the sanction. Try again." });
    if (!data) throw new Error('applySanctions: the row was not written');
    return data as SanctionRow;
}

/**
 * Apply a finding's or a judgment's items, each idempotent on its row: a replay carries out what is still `due`, tells a
 * desk what is `owed` and has not been told, and leaves every answered row alone. A side effect that fails is logged and
 * its row stays open (never lost, never marked done). Every target and seat is asserted in the org first.
 */
export const applySanctions: ApplySanctions = async (org, actor, source, items) => {
    if (!org) throw new Error('applySanctions: organizationId is required');
    if (!actor || (actor.kind !== 'hr' && actor.kind !== 'court') || !isId(actor.id)) throw new Error('applySanctions: the actor is required');
    assertSource('applySanctions', source);
    if (!Array.isArray(items) || items.length > ITEMS_MAX) throw new Error('applySanctions: items must be a list');
    const keys = new Set<string>();
    for (const item of items) {
        const problem = itemProblem(item, source);
        if (problem || keys.has(item.key)) throw new Error(`applySanctions: invalid item (${problem ?? 'duplicate key'})`);
        keys.add(item.key);
    }
    await assertIdsInOrg('users', items.map((i) => i.targetUserId), org, {
        fn: 'applySanctions', message: 'That member is not in this organization.', field: 'targetUserId',
    });
    for (const item of items) {
        if (item.kind === 'seat_removal') await assertSeatOf(org, seatOf(item) as number, item.targetUserId);
    }

    const results: SanctionResult[] = [];
    for (const item of items) {
        const row = await rowFor(org, actor, source, item);
        results.push({ key: item.key, sanctionId: row.id, state: await settle(org, actor, source, row) });
    }
    return results;
};

/** The seat is the target's, in this org (SecurityDenial otherwise). */
async function assertSeatOf(organizationId: string, holderId: number, targetUserId: number): Promise<void> {
    const { data, error } = await supabase.from('government_position_holders')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('id', holderId)
        .eq('user_id', targetUserId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the seat. Try again." });
    if (!data) {
        throw new SecurityDenial('That seat is not in this organization.', {
            auditEvent: 'authz.cross_org.denied', fields: { organizationId, holderId, targetUserId },
        });
    }
}

/** The kinds the app carries out itself; the rest of `due` (the court's own kinds) waits on its own writer. */
export const APP_CARRIED_KINDS = ['conduct', 'suspension', 'fine', 'seat_removal', 'rank_demotion', 'unit_transfer'] as const satisfies readonly SanctionKind[];
const appCarries = (kind: SanctionKind): boolean => (APP_CARRIED_KINDS as readonly string[]).includes(kind);

/**
 * Take a `due` row up before carrying it out: a compare-and-set on `notified_at IS NULL` (on a due row it is the app's
 * claim). Only the winner carries it out; `updated_at` moves with it, so a retry takes the longest-waiting rows first.
 * Answers the claim, or null when another caller holds the row.
 */
async function claimDue(organizationId: string, row: SanctionRow): Promise<string | null> {
    const at = nowIso();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ notified_at: at, updated_at: at })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', 'due')
        .is('notified_at', null)
        .select('id');
    handleSupabaseError({ error, message: "Couldn't take up the sanction. Try again." });
    return ((data ?? []) as unknown[]).length > 0 ? at : null;
}

/** Give a claim back (the row is still due), so the retry takes it up. Only this caller's claim; best-effort, logged. */
async function releaseClaim(organizationId: string, row: SanctionRow, claim: string): Promise<void> {
    const { error } = await supabase.from('sanction_actions')
        .update({ notified_at: null })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', 'due')
        .eq('notified_at', claim);
    if (error) log.warn('a sanction claim was not given back; the retry takes it up when it is stale', { organizationId, sanctionId: row.id, code: error.code });
}

/** Carry a row out as far as the app can, now. Never throws for a side effect: the row's state says what happened. */
async function settle(organizationId: string, actor: SanctionActor, source: SanctionSource, row: SanctionRow): Promise<SanctionState> {
    let claim: string | null = null;
    try {
        if (row.state === 'owed') {
            if (row.notified_at === null) await oweSanction(organizationId, row, await deskLinkOf(organizationId, row));
            return 'owed';
        }
        // An undo row is the court's own writer's (lib/db/government/justice/effects.ts): never applied as its kind.
        if (row.state !== 'due' || !appCarries(row.kind) || row.transfer_case_id || isUndoSanction(row)) return row.state;
        claim = await claimDue(organizationId, row);
        // Another caller is carrying it out: this one does nothing (its effect would be a second one).
        if (claim === null) return (await readRow(organizationId, row.id))?.state ?? row.state;
        const state = await carryOut(organizationId, actor, source, { ...row, notified_at: claim });
        if (state === 'due') await releaseClaim(organizationId, row, claim);
        return state;
    } catch (err) {
        log.warn('a sanction was left open: its write failed', { organizationId, sanctionId: row.id, err });
        if (claim !== null) await releaseClaim(organizationId, row, claim);
        return row.state;
    }
}

/**
 * The retry (people_ops_daily): an open row taken up again in its decider's name. A `due` row the app carries out is
 * claimed and carried out (settle); an `owed` row nobody was told of tells its desk once (oweSanction's own claim). Answers
 * whether this call moved the row on (carried out, owed instead, or the desk told). Never throws.
 */
export async function resumeSanction(organizationId: string, sanctionId: string): Promise<boolean> {
    if (!organizationId) throw new Error('resumeSanction: organizationId is required');
    if (!isSanctionId(sanctionId)) return false;
    try {
        const row = await readRow(organizationId, sanctionId);
        if (!row) return false;
        // A row a judgment's draft planned (`v<n>-…`) is the court's own carry-out's to take up: it carries out the entered
        // version's rows only (another version's are withdrawn) and concludes the case once every row is settled.
        if (row.source === 'judgment' && isSanctionId(row.judgment_id) && judgmentKeyVersion(row.item_key) !== null) {
            const { carryOutJudgment } = await import('./government/justice/effects.js');
            await carryOutJudgment(organizationId, row.judgment_id);
            const after = await readRow(organizationId, sanctionId);
            return after !== null && (after.state !== row.state || after.notified_at !== row.notified_at);
        }
        if (row.state === 'owed') return row.notified_at === null && await oweSanction(organizationId, row, await deskLinkOf(organizationId, row));
        const sourceId = row.source === 'hr_case' ? row.hr_case_id : row.judgment_id;
        if (row.state !== 'due' || !isId(row.created_by) || !isSanctionId(sourceId)) return false;
        const actor: SanctionActor = { kind: row.source === 'hr_case' ? 'hr' : 'court', id: row.created_by };
        const state = await settle(organizationId, actor, { kind: row.source, id: sourceId }, row);
        if (row.source === 'judgment' && state !== 'due') await concludeJudgmentCase(organizationId, row.judgment_id);
        return state !== 'due';
    } catch (err) {
        log.warn('an open sanction was not taken up again', { organizationId, sanctionId, err });
        return false;
    }
}

/**
 * A Government kind's deep link: the office a seat sits in (a removal, a reseat), the order, the election;
 * undefined for the rest (sanctionNotices links its own page).
 */
export async function deskLinkOf(organizationId: string, row: Pick<SanctionRow, 'kind' | 'order_id' | 'election_id' | 'params' | 'holder_id'>): Promise<string | undefined> {
    if (row.kind === 'order_revoke' && typeof row.order_id === 'string') return orderLink(row.order_id);
    if (row.kind === 'election_void' && isId(row.election_id)) return electionLink(row.election_id);
    const reseatOffice = row.kind === 'reseat' ? row.params?.position_id : undefined;
    if (isId(reseatOffice)) return officeLink(reseatOffice);
    if (row.kind !== 'seat_removal' || !isId(row.holder_id)) return undefined;
    const { data } = await supabase.from('government_position_holders')
        .select('position_id')
        .eq('organization_id', organizationId)
        .eq('id', row.holder_id)
        .maybeSingle();
    const positionId = (data as { position_id: number | null } | null)?.position_id;
    return isId(positionId) ? governmentLink('office', positionId) : undefined;
}

/** Turn a `due` row the app cannot carry out into owed work for its desk, and tell the desk. */
async function oweInstead(organizationId: string, row: SanctionRow): Promise<SanctionState> {
    // The app's claim goes with the move: an owed row's notified_at is its desk's notice (oweSanction claims it next).
    if (!(await moveRow(organizationId, row, { state: 'owed', mode: 'owes', notified_at: null }))) return (await readRow(organizationId, row.id))?.state ?? row.state;
    const owed: SanctionRow = { ...row, state: 'owed', mode: 'owes', notified_at: null };
    await oweSanction(organizationId, owed, await deskLinkOf(organizationId, owed));
    return 'owed';
}

async function carryOut(organizationId: string, actor: SanctionActor, source: SanctionSource, row: SanctionRow): Promise<SanctionState> {
    const done = async (effect: Partial<SanctionRow>): Promise<SanctionState> =>
        (await moveRow(organizationId, row, { ...effect, state: 'done', notified_at: null })) ? 'done' : ((await readRow(organizationId, row.id))?.state ?? row.state);

    switch (row.kind) {
        case 'conduct':
            return done({ conduct_id: await conductFor(organizationId, actor, source, row) });
        case 'suspension':
            return done({ suspension_id: await suspensionFor(organizationId, source, row) });
        case 'fine': {
            const ledgerEntryId = await fineFor(organizationId, actor, source, row);
            return ledgerEntryId === null ? 'due' : done({ ledger_entry_id: ledgerEntryId });
        }
        case 'seat_removal': {
            if (!isId(row.holder_id)) return 'due';
            const how = await vacateSeatBySanction(organizationId, row.holder_id, source, actor.id);
            return how === 'vacated' ? done({}) : oweInstead(organizationId, row);
        }
        case 'rank_demotion': {
            // Applied when the decider holds the rank permission, else owed to its holders.
            if (!(await userHoldsPermission(organizationId, actor.id, 'admin:user:update'))) return oweInstead(organizationId, row);
            const toRankId = row.params?.to_rank_id;
            if (!isId(toRankId)) return 'due';
            // The rank it moves the member from is kept on the row (a replacing appeal owes it back as a rank_restore).
            const { data: before, error: beforeError } = await supabase.from('users').select('rank_id')
                .eq('organization_id', organizationId).eq('id', row.target_user_id).maybeSingle();
            handleSupabaseError({ error: beforeError, message: "Couldn't read the member's rank. Try again." });
            const fromRankId = (before as { rank_id: number | null } | null)?.rank_id;
            // The one rank writer (its record line, the Discord sync). Loaded on use: users.ts reaches this file through
            // hrCases.ts (releaseCasesOf), and a static import would close that cycle at load time.
            const { updateUser } = await import('./users.js');
            // 066: carried out, so no reason is asked and none is written: words would name the sanction the Conduct card
            // withholds. Reasons reach only the member and the Conduct card's readers, so nobody else can tell this line apart.
            try {
                await updateUser(row.target_user_id, { rankId: toRankId }, organizationId, { id: actor.id }, { carriedOut: true });
            } catch (err) {
                // A rank whose Discord role hands out a set the decider may not give is owed to the rank desk instead,
                // never left due to be retried in the decider's name.
                if (err instanceof RenderableDenial && (err.clientCode === 'RANK_CARRIES_SET' || err.clientCode === 'RANK_MOVES_SET')) {
                    return oweInstead(organizationId, row);
                }
                throw err;
            }
            return done(isId(fromRankId) ? { params: { ...(row.params ?? {}), from_rank_id: fromRankId } } : {});
        }
        case 'unit_transfer':
            return transferFor(organizationId, source, row, done);
        default:
            // The court's own kinds are carried out by their own writers (lib/db/government/justice/effects.ts and the
            // desks' acts with `sanctionId`), which answer the row; until then it stays due.
            return 'due';
    }
}

/**
 * The transfer (it lands on the unit leads' desks): a transfer case opened once (origin hr_case or judgment) and kept on the
 * row; the row stays `due` until the case is posted (done) or declined (refused), which lib/db/transfers.ts answers. A
 * member already in the unit needs no case: the row is done.
 */
async function transferFor(
    organizationId: string, source: SanctionSource, row: SanctionRow, done: (effect: Partial<SanctionRow>) => Promise<SanctionState>,
): Promise<SanctionState> {
    if (row.transfer_case_id) return 'due';
    const toUnitId = row.params?.to_unit_id;
    if (!isId(toUnitId)) return 'due';
    // Loaded on use: transfers.ts answers this file's rows (answerSanctionAction), so a static import would close a cycle.
    const { openTransferCase } = await import('./transfers.js');
    let caseId: string;
    try {
        ({ caseId } = await openTransferCase(organizationId, { memberId: row.target_user_id, toUnitId, origin: { kind: source.kind, id: source.id } }));
    } catch (err) {
        if (err instanceof RenderableDenial && err.clientCode === 'TRANSFER_SAME_UNIT') return done({});
        throw err;
    }
    const { error } = await supabase.from('sanction_actions')
        .update({ transfer_case_id: caseId, updated_at: nowIso() })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('state', 'due')
        .is('transfer_case_id', null);
    handleSupabaseError({ error, message: "Couldn't update the sanction. Try again." });
    return 'due';
}

/** The source's conduct entry: the one already written for it, else one now. Answers its id. */
async function conductFor(organizationId: string, actor: SanctionActor, source: SanctionSource, row: SanctionRow): Promise<number> {
    if (isId(row.conduct_id)) return row.conduct_id;
    const column = source.kind === 'hr_case' ? 'case_id' : 'judgment_id';
    const { data: found, error: readError } = await supabase.from('conduct_records')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', row.target_user_id)
        .eq(column, source.id)
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error: readError, message: "Couldn't read the conduct record. Try again." });
    const existing = ((found ?? []) as Array<{ id: number }>)[0];
    if (existing) return existing.id;
    const type = typeof row.params?.type === 'string' ? row.params.type : 'Observation';
    const reason = trimmed(row.params?.reason) || (source.kind === 'judgment' ? 'Recorded by judgment.' : 'Recorded by finding.');
    const { data, error } = await supabase.from('conduct_records')
        .insert({ organization_id: organizationId, user_id: row.target_user_id, type, reason, entered_by_id: actor.id, [column]: source.id })
        .select('id')
        .single();
    handleSupabaseError({ error, message: "Couldn't write the conduct entry. Try again." });
    if (!data) throw new Error('applySanctions: the conduct entry was not written');
    return (data as { id: number }).id;
}

/** The source's live suspension of that privilege, else one now. Answers its id. */
async function suspensionFor(organizationId: string, source: SanctionSource, row: SanctionRow): Promise<string> {
    if (row.suspension_id) return row.suspension_id;
    const privilege = row.params?.privilege;
    const endsAt = row.params?.ends_at;
    if (!oneOf(SUSPENDABLE_PRIVILEGES, privilege) || typeof endsAt !== 'string') throw new Error('applySanctions: a suspension needs a privilege and an end');
    const { data, error } = await supabase.from('member_suspensions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', row.target_user_id)
        .eq('privilege', privilege)
        .eq('source', source.kind)
        .eq('source_id', source.id)
        .order('created_at', { ascending: true })
        .limit(1);
    handleSupabaseError({ error, message: "Couldn't read the suspension. Try again." });
    const existing = ((data ?? []) as Array<{ id: string }>)[0];
    if (existing) return existing.id;
    return (await suspendPrivilege(organizationId, { memberId: row.target_user_id, privilege, endsAt, source })).suspensionId;
}

/**
 * The fine, as a receivable through the spine, idempotent on its source line. People Ops' is the case's line
 * (`hr_case:<case>:fine`); a court's is Government's. Never the reason. Null when Finances is off: the row stays due (the
 * court's carry-out marks a judgment's fine failed in words first, lib/db/government/justice/effects.ts).
 */
async function fineFor(organizationId: string, actor: SanctionActor, source: SanctionSource, row: SanctionRow): Promise<string | null> {
    if (row.ledger_entry_id) return row.ledger_entry_id;
    const amount = row.params?.amount;
    const accountId = row.params?.account_id;
    if (!isId(amount) || !isId(accountId)) throw new Error('applySanctions: a fine needs an amount and an account');
    const caseRef = row.params?.case_ref;
    if (source.kind === 'judgment' && (typeof caseRef !== 'string' || !CASE_REF_PATTERN.test(caseRef))) {
        throw new Error("applySanctions: a court's fine names its case's reference");
    }
    const posted = await postLedgerEntry({
        organizationId,
        actorUserId: actor.id,
        source: source.kind === 'hr_case' ? 'hr_case' : 'government',
        sourceId: source.kind === 'hr_case' ? fineSourceIdOf(source.id) : judgmentFineSourceIdOf(source.id),
        direction: 'in',
        amount,
        category: 'fine',
        accountId,
        counterpartyUserId: row.target_user_id,
        notes: source.kind === 'hr_case' ? fineNotesOf(source.id) : judgmentFineNotesOf(caseRef as string),
    });
    if (posted.status === 'finances_off') {
        log.warn('a fine was left due: Finances is off', { organizationId, sanctionId: row.id });
        return null;
    }
    return posted.entry.id;
}

// ── answerSanctionAction (contract item 8) ───────────────────────────────────────

/**
 * Answer a row: open work (due, owed) is done, accepted, refused (a reason) or withdrawn; a carried-out one undone. A
 * compare-and-set on the states it may move from, so two answers never both land; the row's owed notice is closed with
 * it. 404 in words for a row not in the org, 409 for one already answered.
 */
export const answerSanctionAction: AnswerSanctionAction = async (org, sanctionId, by, how, reason) => {
    if (!org) throw new Error('answerSanctionAction: organizationId is required');
    const fields = { organizationId: org, userId: by, sanctionId };
    if (!isSanctionId(sanctionId)) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    if (!isId(by)) throw new Error('answerSanctionAction: the answering member is required');
    if (!oneOf(SANCTION_ANSWERS, how)) throw refuse(SANCTION_WORDS.badInput, 'SANCTION_INVALID', 400, fields);
    const why = trimmed(reason);
    if (why.length > SANCTION_ANSWER_REASON_MAX || (how === 'refused' && why.length === 0)) {
        throw refuse(SANCTION_WORDS.reasonRequired, 'SANCTION_REASON', 400, fields);
    }
    const at = nowIso();
    const { data, error } = await supabase.from('sanction_actions')
        .update({ state: how, answered_by: by, answered_at: at, answered_reason: why || null, updated_at: at })
        .eq('organization_id', org)
        .eq('id', sanctionId)
        .in('state', [...SANCTION_ANSWER_FROM[how]])
        .select('id, kind, params, source, judgment_id');
    handleSupabaseError({ error, message: "Couldn't answer the sanction. Try again." });
    const moved = ((data ?? []) as AnsweredRow[])[0];
    if (!moved) {
        const row = await readRow(org, sanctionId);
        if (!row) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
        throw refuse(SANCTION_WORDS.answered, 'SANCTION_ANSWERED', 409, fields);
    }
    await afterAnswered(org, moved, by);
};

type AnsweredRow = { id: string; kind: SanctionKind; params: Record<string, unknown> | null; source: string; judgment_id: string | null };

/** A row just answered: its owed notice closed and, for a judgment's row, the case concluded and relayed. Never throws. */
async function afterAnswered(org: string, moved: AnsweredRow, by: number): Promise<void> {
    const sanctionId = moved.id;
    try {
        await resolveSanctionOwed(org, moved, { by: 'user', userId: by });
    } catch (err) {
        log.warn('a sanction was answered but its notice was not closed', { organizationId: org, sanctionId, err });
    }
    if (moved.source === 'judgment') {
        await concludeJudgmentCase(org, moved.judgment_id);
        // A judgment's action answered relays the judgment (no id for a closed hearing). Loaded on use, as above.
        try {
            const { relayJudgmentOf } = await import('./government/justice/relay.js');
            await relayJudgmentOf(org, moved.judgment_id);
        } catch (err) {
            log.warn("a judgment's action was answered but not relayed", { organizationId: org, sanctionId, err });
        }
    }
}

/**
 * The court's undo withdraws an open row only while no carry-out holds it. A compare-and-set on the state it was read in
 * and, for a due row, on `notified_at IS NULL` as well (the app's claim, claimDue), so a claim taken after the read is
 * never withdrawn under: that carry-out finishes (a fine it posts is recorded on the row), and the undo's retry puts its
 * effect right. Answers whether the row moved; on a miss the caller reads it again on its retry.
 */
export async function withdrawUnclaimedSanction(org: string, sanctionId: string, by: number, from: 'due' | 'owed', reason: string): Promise<boolean> {
    if (!org) throw new Error('withdrawUnclaimedSanction: organizationId is required');
    if (!isSanctionId(sanctionId)) throw new Error('withdrawUnclaimedSanction: a sanction id is required');
    if (!isId(by)) throw new Error('withdrawUnclaimedSanction: the answering member is required');
    const why = trimmed(reason);
    if (why.length === 0 || why.length > SANCTION_ANSWER_REASON_MAX) throw new Error('withdrawUnclaimedSanction: a reason is required');
    const at = nowIso();
    let q = supabase.from('sanction_actions')
        .update({ state: 'withdrawn', answered_by: by, answered_at: at, answered_reason: why, updated_at: at })
        .eq('organization_id', org)
        .eq('id', sanctionId)
        .eq('state', from);
    if (from === 'due') q = q.is('notified_at', null);
    const { data, error } = await q.select('id, kind, params, source, judgment_id');
    handleSupabaseError({ error, message: "Couldn't answer the sanction. Try again." });
    const moved = ((data ?? []) as AnsweredRow[])[0];
    if (!moved) return false;
    await afterAnswered(org, moved, by);
    return true;
}

/**
 * A judgment's case stays decided until every one of its rows is settled, then concludes; every writer here that settles
 * a judgment's row asks again. Loaded on use (the court's carry-out imports this file). Never throws.
 */
async function concludeJudgmentCase(organizationId: string, judgmentId: string | null): Promise<void> {
    if (!isSanctionId(judgmentId)) return;
    try {
        const { concludeIfSettled } = await import('./government/justice/effects.js');
        await concludeIfSettled(organizationId, judgmentId);
    } catch (err) {
        log.warn("a judgment's row was settled but its case was not concluded", { organizationId, judgmentId, err });
    }
}

// ── The desk writers' `sanctionId` (contract item 8) ─────────────────────────────

export interface SanctionExpectation {
    kinds: readonly SanctionKind[];
    targetUserId: number;
    holderId?: number;
    /** The rank writer: the rank the save moves the member to (a demotion is answered only by its own rank). */
    toRankId?: number | null;
}

/**
 * Before a desk's doing act carries out a row (`ban:place`, the rank writer, `gov:remove_holder`): the row is in the org,
 * still open, of the act's kind and about the act's target, and not about the actor. 404 / 409 / 403 in words, so the
 * act never runs on a row it would not answer. Answers the row.
 */
export async function assertSanctionAnswerable(organizationId: string, sanctionId: unknown, actorUserId: number, expect: SanctionExpectation): Promise<SanctionRow> {
    if (!organizationId) throw new Error('assertSanctionAnswerable: organizationId is required');
    const fields = { organizationId, userId: actorUserId, sanctionId: isSanctionId(sanctionId) ? sanctionId : null };
    if (!isSanctionId(sanctionId)) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    const row = await readRow(organizationId, sanctionId);
    if (!row) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    if (!expect.kinds.includes(row.kind)) throw refuse(SANCTION_WORDS.wrongKind, 'SANCTION_KIND', 409, fields);
    if (row.target_user_id !== expect.targetUserId || (expect.holderId !== undefined && row.holder_id !== expect.holderId)) {
        throw refuse(SANCTION_WORDS.wrongTarget, 'SANCTION_TARGET', 409, fields);
    }
    if (row.target_user_id === actorUserId) throw refuse(SANCTION_WORDS.self, 'SANCTION_SELF', 403, fields);
    if (row.state !== 'due' && row.state !== 'owed') throw refuse(SANCTION_WORDS.answered, 'SANCTION_ANSWERED', 409, fields);
    if (expect.toRankId !== undefined && !rankAnswers(row, expect.toRankId)) throw refuse(SANCTION_WORDS.otherRank, 'SANCTION_RANK', 409, fields);
    return row;
}

/**
 * Does a rank change to `toRankId` answer this rank row? A demotion only by its own rank; a restore by the rank it names,
 * or by any rank change when the demotion it puts right kept no rank to go back to.
 */
function rankAnswers(row: { kind: SanctionKind; params?: Record<string, unknown> | null }, toRankId: number | null | undefined): boolean {
    const named = row.params?.to_rank_id;
    if (row.kind === 'rank_restore' && !isId(named)) return isId(toRankId);
    return named === toRankId;
}

export interface SanctionMatch {
    kind: SanctionKind;
    targetUserId: number;
    holderId?: number;
    /** rank_demotion: the rank the act moved the member to (only a row naming that rank is answered). */
    toRankId?: number | null;
    /** rank_demotion: the rank the member held before the act, kept on each answered row (noteDemotedFrom). */
    fromRankId?: number | null;
}

/**
 * The member's rank now, or null (no rank, not in the org, or a failed read: the caller keeps no "from" rank rather than a
 * wrong one). The rank writer reads it before the save, for the demotion it answers (api/actions/admin.ts).
 */
export async function rankHeldBy(organizationId: string, userId: number): Promise<number | null> {
    if (!organizationId) throw new Error('rankHeldBy: organizationId is required');
    const { data, error } = await supabase.from('users').select('rank_id').eq('organization_id', organizationId).eq('id', userId).maybeSingle();
    if (error) return null;
    const rank = (data as { rank_id: number | null } | null)?.rank_id;
    return typeof rank === 'number' && Number.isSafeInteger(rank) && rank > 0 ? rank : null;
}

/**
 * A demotion a desk carried out keeps the rank it moved the member from (`params.from_rank_id`, as the app's own carry-out
 * writes it), so an undo owes that rank back by name. Only on the row as answered (done), never over a rank already kept.
 * Best-effort and logged: the rank change and its answer have landed.
 */
export async function noteDemotedFrom(organizationId: string, row: { id: string; params?: Record<string, unknown> | null }, fromRankId: number | null | undefined): Promise<void> {
    if (!organizationId || !isId(fromRankId) || isId(row.params?.from_rank_id)) return;
    const { error } = await supabase.from('sanction_actions')
        .update({ params: { ...(row.params ?? {}), from_rank_id: fromRankId } })
        .eq('organization_id', organizationId)
        .eq('id', row.id)
        .eq('kind', 'rank_demotion')
        .eq('state', 'done');
    if (error) log.warn('a demotion answered by a desk did not keep the rank it moved from', { organizationId, sanctionId: row.id, code: error.code });
}

/**
 * Any act that does the same thing answers the open rows it carried out (the owed notice's resolve paths): a permanent ban
 * every open removal from the org about the member, a seat ended every open removal of that seat, a rank change every open
 * demotion to that rank. Best-effort and logged: the act already happened. Answers how many it answered.
 */
export async function answerMatchingSanctions(organizationId: string, by: number, match: SanctionMatch): Promise<number> {
    if (!organizationId) throw new Error('answerMatchingSanctions: organizationId is required');
    if (!isId(by) || !isId(match.targetUserId)) return 0;
    try {
        let q = supabase.from('sanction_actions')
            .select('id, params')
            .eq('organization_id', organizationId)
            .eq('kind', match.kind)
            .eq('target_user_id', match.targetUserId)
            .in('state', ['due', 'owed']);
        if (match.holderId !== undefined) q = q.eq('holder_id', match.holderId);
        const { data, error } = await q.order('created_at', { ascending: true }).limit(50);
        handleSupabaseError({ error, message: "Couldn't read the open sanctions." });
        let answered = 0;
        for (const r of (data ?? []) as Array<{ id: string; params: Record<string, unknown> | null }>) {
            if ((match.kind === 'rank_demotion' || match.kind === 'rank_restore') && !rankAnswers({ kind: match.kind, params: r.params }, match.toRankId)) continue;
            try {
                await answerSanctionAction(organizationId, r.id, by, 'done');
                answered += 1;
            } catch (err) {
                log.info('an open sanction was answered elsewhere first', { organizationId, sanctionId: r.id, err });
                continue;
            }
            if (match.kind === 'rank_demotion') await noteDemotedFrom(organizationId, r, match.fromRankId);
        }
        return answered;
    } catch (err) {
        log.warn('the open sanctions were not answered after their act', { organizationId, kind: match.kind, err });
        return 0;
    }
}

/** The seat's member, in the org (SecurityDenial for a seat that is not). Strict. */
async function seatHolderOf(organizationId: string, holderId: unknown): Promise<number> {
    if (!isId(holderId)) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, { organizationId });
    const { data, error } = await supabase.from('government_position_holders')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('id', holderId)
        .maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the seat. Try again." });
    const userId = (data as { user_id: number | null } | null)?.user_id;
    if (!isId(userId)) throw new SecurityDenial('That seat is not in this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, holderId } });
    return userId;
}

/** gov:remove_holder's sanctionId: an open removal of THIS seat, about its member, not about the actor. */
export async function assertSeatSanctionAnswerable(organizationId: string, sanctionId: unknown, actorUserId: number, holderId: unknown): Promise<SanctionRow> {
    const targetUserId = await seatHolderOf(organizationId, holderId);
    return assertSanctionAnswerable(organizationId, sanctionId, actorUserId, { kinds: ['seat_removal'], targetUserId, holderId: holderId as number });
}

/** A seat ended without a sanctionId answers every open removal of that seat (best-effort, logged). */
export async function answerSanctionsForSeat(organizationId: string, by: number, holderId: unknown): Promise<number> {
    if (!organizationId) throw new Error('answerSanctionsForSeat: organizationId is required');
    if (!isId(holderId)) return 0;
    try {
        return await answerMatchingSanctions(organizationId, by, { kind: 'seat_removal', targetUserId: await seatHolderOf(organizationId, holderId), holderId });
    } catch (err) {
        log.warn('the open seat removals were not answered after the unseat', { organizationId, holderId, err });
        return 0;
    }
}

// ── personnel:refuse_sanction (the ONE refuse action, both sources) ──────────────

export interface SanctionActorPerms {
    userId: number;
    permissions: readonly string[];
}

/**
 * Refuse an owed row with a reason. The row's desk permission decides (lib/sanctions.ts SANCTION_DESKS), whatever the
 * People Ops switch; a Government kind is refused while Government is off; never a row about yourself. A row the caller
 * may not answer is the same 404 as a missing one (its existence is not told).
 */
export async function refuseSanction(organizationId: string, actor: SanctionActorPerms, input: { sanctionId: unknown; reason: unknown }): Promise<{ sanctionId: string }> {
    if (!organizationId) throw new Error('refuseSanction: organizationId is required');
    if (!actor || !isId(actor.userId) || !Array.isArray(actor.permissions)) throw new Error('refuseSanction: the actor is required');
    const sanctionId = input?.sanctionId;
    const fields = { organizationId, userId: actor.userId, sanctionId: isSanctionId(sanctionId) ? sanctionId : null };
    if (!isSanctionId(sanctionId)) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    const row = await readRow(organizationId, sanctionId);
    const desk = row ? sanctionDeskOf(row) : null;
    if (!row || !desk || !permissionSatisfied(actor.permissions, desk)) throw refuse(SANCTION_WORDS.notFound, 'SANCTION_NOT_FOUND', 404, fields);
    if (row.target_user_id === actor.userId) throw refuse(SANCTION_WORDS.self, 'SANCTION_SELF', 403, fields);
    if (row.state !== 'owed') throw refuse(SANCTION_WORDS.notOwed, 'SANCTION_NOT_OWED', 409, fields);
    if (isGovernmentSanctionKind(row.kind) && !(await isGovernmentEnabled(organizationId))) {
        throw refuse(SANCTION_WORDS.governmentOff, 'SANCTION_GOVERNMENT_OFF', 409, fields);
    }
    const why = trimmed(input?.reason);
    if (why.length < 1 || why.length > SANCTION_ANSWER_REASON_MAX) throw refuse(SANCTION_WORDS.reasonRequired, 'SANCTION_REASON', 400, fields);
    await answerSanctionAction(organizationId, sanctionId, actor.userId, 'refused', why);
    return { sanctionId };
}

/** The console's Bans page rows: every owed removal from the org, from EITHER source. Strict; ids only. */
export interface OwedRemovalRow {
    sanctionId: string;
    targetUserId: number;
    source: SanctionSource['kind'];
    sourceId: string;
    createdAt: string;
}
export const OWED_REMOVALS_CAP = 100;
export async function readOwedOrgRemovals(organizationId: string): Promise<OwedRemovalRow[]> {
    if (!organizationId) throw new Error('readOwedOrgRemovals: organizationId is required');
    const { data, error } = await supabase.from('sanction_actions')
        .select('id, target_user_id, source, hr_case_id, judgment_id, created_at')
        .eq('organization_id', organizationId)
        .eq('kind', 'org_removal')
        .eq('state', 'owed')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(OWED_REMOVALS_CAP);
    handleSupabaseError({ error, message: "Couldn't read the recommended removals. Try again." });
    return ((data ?? []) as Array<{ id: string; target_user_id: number; source: SanctionSource['kind']; hr_case_id: string | null; judgment_id: string | null; created_at: string }>)
        .map((r) => ({
            sanctionId: r.id, targetUserId: r.target_user_id, source: r.source,
            sourceId: (r.source === 'hr_case' ? r.hr_case_id : r.judgment_id) ?? '', createdAt: r.created_at,
        }));
}

// ── Suspensions (contract item 9) ────────────────────────────────────────────────

/** The member is told a privilege of theirs is suspended: fyi, about them, bell only, nobody else signalled. */
export const SUSPENDED_WORDS = Object.freeze({ title: 'A privilege of yours is suspended', body: 'Your record shows until when.' });
export async function tellSuspended(organizationId: string, memberId: number, suspensionId: string): Promise<void> {
    try {
        await notify({
            organizationId, to: { users: [memberId] }, kind: 'fyi', category: 'about_me', type: 'member_suspension',
            source: 'member_suspension', sourceId: suspensionId, title: SUSPENDED_WORDS.title, body: SUSPENDED_WORDS.body,
            link: `?view=member-record&member=${memberId}`, push: false, signal: 'none',
        });
    } catch (err) {
        log.warn('the suspended member was not told', { organizationId, suspensionId, err });
    }
}

/**
 * Suspend a privilege from now until `endsAt`, 1 to 90 days. Refused in words for any other privilege or span; the member
 * asserted in the org. The member is told (bell). Answers the row's id.
 */
export const suspendPrivilege: SuspendPrivilege = async (org, input) => {
    if (!org) throw new Error('suspendPrivilege: organizationId is required');
    assertSource('suspendPrivilege', input?.source);
    const fields = { organizationId: org, targetUserId: isId(input?.memberId) ? input.memberId : null };
    if (!oneOf(SUSPENDABLE_PRIVILEGES, input?.privilege)) throw refuse(SANCTION_WORDS.privilege, 'SUSPENSION_PRIVILEGE', 400, fields);
    const starts = nowIso();
    if (typeof input.endsAt !== 'string' || suspensionSpanProblem(starts, input.endsAt) !== null) {
        throw refuse(SANCTION_WORDS.span, 'SUSPENSION_SPAN', 400, fields);
    }
    await assertIdsInOrg('users', [input.memberId], org, { fn: 'suspendPrivilege', message: 'That member is not in this organization.', field: 'memberId' });
    const { data, error } = await supabase.from('member_suspensions')
        .insert({
            organization_id: org, user_id: input.memberId, privilege: input.privilege, starts_at: starts,
            ends_at: new Date(input.endsAt).toISOString(), source: input.source.kind, source_id: input.source.id,
        })
        .select('id')
        .single();
    handleSupabaseError({ error, message: "Couldn't write the suspension. Try again." });
    if (!data) throw new Error('suspendPrivilege: the suspension was not written');
    const suspensionId = (data as { id: string }).id;
    await tellSuspended(org, input.memberId, suspensionId);
    return { suspensionId };
};

/** Lift every live suspension a source placed (an early lift, a replacing appeal), with a reason. */
export const liftSuspensionBySource: LiftSuspensionBySource = async (org, source, by, reason) => {
    if (!org) throw new Error('liftSuspensionBySource: organizationId is required');
    assertSource('liftSuspensionBySource', source);
    if (!isId(by)) throw new Error('liftSuspensionBySource: the lifting member is required');
    const why = trimmed(reason);
    if (why.length < 1 || why.length > SANCTION_ANSWER_REASON_MAX) {
        throw refuse(SANCTION_WORDS.reasonRequired, 'SUSPENSION_REASON', 400, { organizationId: org, userId: by });
    }
    const { error } = await supabase.from('member_suspensions')
        .update({ lifted_at: nowIso(), lifted_by: by, lifted_reason: why })
        .eq('organization_id', org)
        .eq('source', source.kind)
        .eq('source_id', source.id)
        .is('lifted_at', null);
    handleSupabaseError({ error, message: "Couldn't lift the suspension. Try again." });
};

/**
 * A gate's id, read the way the writer behind it reads it: PostgREST sends 5 and "5" as the same `id=eq.5`, so a numeric
 * string is that number. Anything that is not a positive safe integer is refused (a gate never waves a malformed id on).
 */
function gateIdOf(organizationId: string, v: unknown): number {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN;
    if (isId(n)) return n;
    throw new RenderableDenial(SANCTION_WORDS.badInput, {
        auditEvent: 'authz.suspension.denied', outcome: 'refused', clientCode: 'SUSPENSION_GATE_INVALID', httpStatus: 400,
        fields: { organizationId },
    });
}

/**
 * The gate: a live suspension of `privilege` (started, not ended, not lifted) refuses the act with its end date and
 * nothing else. Strict: a failed read throws (a gate that cannot read never waves the act through), and so does an id
 * that is not one.
 */
export async function assertNotSuspended(organizationId: string, member: unknown, privilege: SuspensionPrivilege): Promise<void> {
    if (!organizationId) throw new Error('assertNotSuspended: organizationId is required');
    const memberId = gateIdOf(organizationId, member);
    const endsAt = await liveSuspensionEndsAt(organizationId, memberId, privilege);
    if (endsAt) {
        throw new RenderableDenial(suspendedUntilWords(endsAt), {
            auditEvent: 'authz.suspension.denied', outcome: 'refused', clientCode: 'SUSPENDED', httpStatus: 403,
            fields: { organizationId, targetUserId: memberId },
        });
    }
}

/**
 * The end of this member's live suspension of `privilege` (started, not ended, not lifted; the latest end), or null: the
 * gate's one read. assertNotSuspended answers the member in their own words; the hull lend refuses them as the BORROWER
 * in the lender's. Strict: a failed read throws.
 */
export async function liveSuspensionEndsAt(organizationId: string, memberId: number, privilege: SuspensionPrivilege): Promise<string | null> {
    if (!organizationId) throw new Error('liveSuspensionEndsAt: organizationId is required');
    const now = nowIso();
    const { data, error } = await supabase.from('member_suspensions')
        .select('ends_at')
        .eq('organization_id', organizationId)
        .eq('user_id', memberId)
        .eq('privilege', privilege)
        .is('lifted_at', null)
        .lte('starts_at', now)
        .gt('ends_at', now)
        .order('ends_at', { ascending: false })
        .limit(1);
    if (error) throw new Error("Couldn't check for a suspension. Try again.", { cause: error });
    return ((data ?? []) as Array<{ ends_at: string }>)[0]?.ends_at ?? null;
}

/**
 * liveSuspensionEndsAt for many members in one read. Each member's latest end; a member with none is absent. Strict: a
 * failed read throws.
 */
export async function liveSuspensionsAmong(organizationId: string, memberIds: readonly number[], privilege: SuspensionPrivilege): Promise<Map<number, string>> {
    if (!organizationId) throw new Error('liveSuspensionsAmong: organizationId is required');
    const out = new Map<number, string>();
    if (memberIds.length === 0) return out;
    const now = nowIso();
    const { data, error } = await supabase.from('member_suspensions')
        .select('user_id, ends_at')
        .eq('organization_id', organizationId)
        .in('user_id', [...memberIds])
        .eq('privilege', privilege)
        .is('lifted_at', null)
        .lte('starts_at', now)
        .gt('ends_at', now)
        .order('ends_at', { ascending: false })
        .limit(1000);
    if (error) throw new Error("Couldn't check for a suspension. Try again.", { cause: error });
    // A read cut at PostgREST's ceiling cannot say who is NOT suspended.
    if ((data ?? []).length >= 1000) throw new Error("Couldn't check for a suspension. Try again.");
    for (const r of (data ?? []) as Array<{ user_id: number; ends_at: string }>) {
        if (!out.has(r.user_id)) out.set(r.user_id, r.ends_at);
    }
    return out;
}

/** qm:fulfil_issuance: the kit's member, read off the issuance in the org (none: the fulfil's own read refuses it). */
export async function assertIssuanceNotSuspended(organizationId: string, issuance: unknown): Promise<void> {
    if (!organizationId) throw new Error('assertIssuanceNotSuspended: organizationId is required');
    const issuanceId = gateIdOf(organizationId, issuance);
    const { data, error } = await supabase.from('quartermaster_issuances')
        .select('issued_to_user_id')
        .eq('organization_id', organizationId)
        .eq('id', issuanceId)
        .maybeSingle();
    if (error) throw new Error("Couldn't check for a suspension. Try again.", { cause: error });
    const memberId = (data as { issued_to_user_id: number | null } | null)?.issued_to_user_id;
    if (isId(memberId)) await assertNotSuspended(organizationId, memberId, 'kit');
}

/**
 * A reopening marketplace:update_listing: the listing's seller, read in the org; an org listing the acting member.
 * None: the update's own scope refuses. A member listing's seller is judged only for the seller or a moderator
 * (`canModerate`, the writer's own reach): a peer's listing says nothing here and goes on to the writer's ONE 404, so
 * no member learns another's suspension.
 */
export async function assertListingReopenNotSuspended(organizationId: string, listingId: unknown, actorId: unknown, canModerate = false): Promise<void> {
    if (!organizationId) throw new Error('assertListingReopenNotSuspended: organizationId is required');
    const listing = typeof listingId === 'string' && listingId.length > 0 ? listingId : gateIdOf(organizationId, listingId);
    const { data, error } = await supabase.from('marketplace_listings')
        .select('seller_id, by_org')
        .eq('organization_id', organizationId)
        .eq('id', listing)
        .maybeSingle();
    if (error) throw new Error("Couldn't check for a suspension. Try again.", { cause: error });
    const row = data as { seller_id: number | null; by_org: boolean | null } | null;
    if (row?.by_org === true) return assertNotSuspended(organizationId, actorId, 'marketplace_listing');
    const sellerId = row?.seller_id;
    if (isId(sellerId) && (canModerate || sellerId === (typeof actorId === 'string' ? Number(actorId) : actorId))) {
        await assertNotSuspended(organizationId, sellerId, 'marketplace_listing');
    }
}

// ── vacateSeatBySanction (contract item 10) ──────────────────────────────────────

/**
 * A seat a sanction removes. A title-only seat ends now (`removed`, as every unseat writes; one audit record); a seat
 * with a power is owed to gov:admin. "Title-only" is decided ONLY by lib/db/government/internal.ts isApexPosition over
 * APEX_POSITION_COLS, never a copy, so every power that rule learns is a power here. A seat already ended answers
 * `vacated` (nothing left to remove); a seat not in the org is a SecurityDenial; refused while Government is off.
 */
export const vacateSeatBySanction: VacateSeatBySanction = async (org, holderId, source, by) => {
    if (!org) throw new Error('vacateSeatBySanction: organizationId is required');
    assertSource('vacateSeatBySanction', source);
    if (!isId(holderId) || !isId(by)) throw new Error('vacateSeatBySanction: a seat and the acting member are required');
    if (!(await isGovernmentEnabled(org))) {
        throw refuse(SANCTION_WORDS.governmentOff, 'SANCTION_GOVERNMENT_OFF', 409, { organizationId: org, userId: by, holderId });
    }
    const at = nowIso();
    const { data: liveRows, error } = await liveSeatFilter(supabase.from('government_position_holders')
        .select(`id, position_id, position:government_positions!inner(${APEX_POSITION_COLS})`)
        .eq('organization_id', org)
        .eq('id', holderId)
        .limit(1), at);
    handleSupabaseError({ error, message: "Couldn't read the seat. Try again." });
    const live = ((liveRows ?? []) as Array<{ id: number; position_id: number | null; position: ApexPositionFields | ApexPositionFields[] | null }>)[0];
    if (!live) {
        const { data: held, error: heldError } = await supabase.from('government_position_holders')
            .select('id').eq('organization_id', org).eq('id', holderId).maybeSingle();
        handleSupabaseError({ error: heldError, message: "Couldn't read the seat. Try again." });
        if (!held) throw new SecurityDenial('That seat is not in this organization.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId: org, holderId } });
        return 'vacated';
    }
    const position = Array.isArray(live.position) ? live.position[0] : live.position;
    // No office read is no answer: never treat an unread office as title-only.
    if (!position || isApexPosition(position)) return 'owed';
    try {
        // The unseat path itself (its own apex ceiling re-reads the office: one that gained a power meanwhile refuses an
        // actor without gov:admin, and the seat is owed instead).
        await removePositionHolder(holderId, 'removed', org, { id: by, permissions: [] });
    } catch (err) {
        if (err instanceof RenderableDenial && err.clientCode === 'APEX_OFFICE') return 'owed';
        // The live read has just found this seat in this org, so the unseat matching no row is the seat ending meanwhile
        // (resigned, or lapsed by the terms job): already vacated, as a seat already ended answers. Its denial is never
        // thrown, so the dispatcher writes no record of it.
        if (err instanceof RenderableDenial && err.clientCode === 'RECORD_GONE') return 'vacated';
        throw err;
    }
    securityAudit({
        event: 'gov.seat.vacated_by_sanction', outcome: 'allowed', organizationId: org, actorUserId: by,
        holderId, positionId: live.position_id ?? null, sourceKind: source.kind, sourceId: source.id,
    });
    return 'vacated';
};
