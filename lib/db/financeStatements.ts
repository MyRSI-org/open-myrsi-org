// =============================================================================
// The typed treasury statement on the server
// =============================================================================
// Server-internal and NOT in the lib/db.ts barrel: api/actions/finances.ts (finance:file_statement and
// finance:close_statement, finance:manage, under the Finances switch and the Client denial) and api/query.ts
// (finance_checks, finance_statement_detail, finance:view) reach it.
//
//   fileStatement ONE per alt per filing. The shapes, the Finances switch read uncached, the account a
//                        correction lands on asserted in the org and on that alt, then ONE call, 041's
//                        finance_file_statement, which locks the alt's accounts and answers: agreed (the row
//                        alone), corrected (the row and ONE confirmed CORRECTION of exactly typed − ledger), or a
//                        refusal that wrote nothing. postLedgerEntry never writes one. A retry of the request id is
//                        answered first. closeStatement a disagreeing statement's review closed with a note, once
//                        (a conditional update; 041's guard holds the shape), and its owed rows resolved.
//                        getStatement by id in the org (STATEMENT_COLS, the same columns the checks read lists).
//                        getFinanceChecks each alt's figure, what waits on its desk and its last statement (ONE
//                        heads call), the open reviews with an exact count, and the drift line; every block exact
//                        or unavailable. getAltEntryCount the booked entries behind one alt's figure, which the
//                        statement sheet prints as it opens.
//
// Free text is refused past its bound, never cut. Every refusal is in words; every org signal is id-only on the staff
// channel (`finances:` prefix).

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { toTreasuryStatement } from './mappers.js';
import { readExactly, readExactlyAfter, countExactly } from './exactReads.js';
import { financesSwitchOn } from './ledgerSpine.js';
import { isBalanceCeilingError, balanceCeilingDenial } from './finances.js';
import { notifyStatementReview, resolveStatementReview } from './financeNotices.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { RSI_HANDLE_RE } from '../rsiHandle.js';
import { log as baseLog } from '../log.js';
import {
    STATEMENT_OUTCOMES, STATEMENT_NOTE_MAX, STATEMENT_CLOSE_NOTE_MAX, STATEMENT_REVIEW_LIST_CAP,
    composeStatementNote, isStatementReason, driftSummary, altKeyOf as keyOf, accountCountsToAlt,
    type StatementOutcome, type StatementBlock, type TreasuryStatement, type TreasuryStatementHead,
    type FinanceChecks, type FinanceCheckAlt, type FinanceDriftAccount, type AltEntryCount,
} from '../treasuryStatements.js';
import type { Tables } from './rows.js';

const log = baseLog.child({ module: 'db.financeStatements' });

/** Read parity: the checks read's review list and the by-id read select exactly this. */
export const STATEMENT_COLS = 'id, request_id, game_handle, accounts, entry_count, ledger_total, typed_total, difference, reason, '
    + 'correction_account_id, correction_entry_id, filed_by, filed_at, closed_at, closed_by, close_note';

/** The accounts the checks read and the default account read (an org keeps a handful; past this, unavailable). */
const ACCOUNT_CAP = 500;
/** The entries waiting on the desk the checks read sums (exact; past this, unavailable). */
const WAITING_CAP = 5_000;
const CHECK_ACCOUNT_COLS = 'id, name, type, game_handle, balance_cached, is_active, drift_checked_at, drift_seen_at, drift_cached, drift_computed';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = <T>(data: T): StatementBlock<T> => ({ state: 'ok', data });
const UNAVAILABLE: StatementBlock<never> = Object.freeze({ state: 'unavailable' as const });

type StatementRow = Omit<Tables<'treasury_statements'>, 'organization_id'>;

// ── The words ─────────────────────────────────────────────────────────────────────────────────────────

/** What a filing that wrote nothing answers, in words (409 unless said). */
export const STATEMENT_WORDS = Object.freeze({
    changed: 'The ledger moved since you opened this. Check the figure again.',
    waiting: "Clear what's waiting on the desk first.",
    drift: "One of this alt's balances is being repaired. File the statement once it's repaired.",
    short: 'That would take the account below zero. One account has to hold the whole correction: move the money into one, then file.',
    no_account: "Every account for this alt is archived. Clear the archived balance first.",
    missing: 'No account names that alt.',
    refused: "That statement couldn't be filed as it stands. Open it again.",
    account_archived: 'That account is archived. Pick another.',
    reason: 'Pick why the alt holds something else.',
    agreeing: 'A statement that agrees takes no reason or note.',
    finances_off: 'Finances is switched off, so a statement cannot be filed.',
    agreed_no_review: "That statement agreed with the ledger. There's nothing to review.",
    closed: 'That review is already closed.',
});

const CODES: Record<Exclude<StatementOutcome, 'agreed' | 'corrected'>, string> = {
    changed: 'STATEMENT_LEDGER_MOVED',
    waiting: 'STATEMENT_WAITING',
    drift: 'STATEMENT_DRIFT',
    short: 'STATEMENT_SHORT',
    no_account: 'STATEMENT_NO_ACCOUNT',
    missing: 'STATEMENT_NO_ALT',
    refused: 'STATEMENT_REFUSED',
};

function refusal(organizationId: string, words: string, clientCode: string, httpStatus = 409): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: 'finance.statement.refused',
        outcome: 'refused',
        clientCode,
        httpStatus,
        fields: { organizationId },
    });
}

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────────────

const isBlank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function handleOf(raw: unknown): string {
    const t = typeof raw === 'string' ? raw.trim() : '';
    if (!RSI_HANDLE_RE.test(t)) throw new Error("Type the alt's in-game handle: letters, digits, _ and -, up to 60.");
    return t;
}

function wholeOf(raw: unknown, words: string, min = Number.MIN_SAFE_INTEGER): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < min) throw new Error(words);
    return raw;
}

function uuidOf(raw: unknown, words: string): string {
    if (typeof raw !== 'string' || !UUID_RE.test(raw)) throw new Error(words);
    return raw.toLowerCase();
}

// ── The account a correction lands on ─────────────────────────────────────────────────────────────────

/**
 * The account named for a disagreement: this org's (else SecurityDenial), naming this alt (else SecurityDenial: an
 * account of another alt is never corrected by this alt's statement), and active. None named: the alt's General, else
 * its oldest active account, else null (041 then answers no_account when every one is archived).
 */
async function correctionAccountOf(organizationId: string, handle: string, raw: unknown): Promise<number | null> {
    if (!isBlank(raw)) {
        const accountId = wholeOf(raw, 'Pick an account.', 1);
        const { data, error } = await supabase.from('treasury_accounts')
            .select('id, game_handle, is_active')
            .eq('id', accountId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the account' });
        if (!data) throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, accountId },
        });
        if (typeof data.game_handle !== 'string' || keyOf(data.game_handle) !== keyOf(handle)) {
            throw new SecurityDenial("That account isn't one of this alt's.", {
                auditEvent: 'authz.finance.statement_account.denied',
                fields: { organizationId, accountId },
            });
        }
        // A refusal with a status, like every answer the sheet can draw as "Not filed": an account archived behind an open sheet.
        if (data.is_active === false) throw refusal(organizationId, STATEMENT_WORDS.account_archived, 'STATEMENT_ACCOUNT_ARCHIVED');
        return accountId;
    }
    type AccountPick = Pick<Tables<'treasury_accounts'>, 'id' | 'type' | 'game_handle' | 'is_active' | 'created_at'>;
    const rows = await readExactly<AccountPick>("the alt's accounts", ACCOUNT_CAP,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => supabase.from('treasury_accounts').select('id, type, game_handle, is_active, created_at')
            .eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const mine = rows
        .filter((a) => a.is_active !== false && typeof a.game_handle === 'string' && keyOf(a.game_handle) === keyOf(handle))
        .sort((a, b) => (String(a.created_at ?? '')).localeCompare(String(b.created_at ?? '')) || Number(a.id) - Number(b.id));
    const pick = mine.find((a) => a.type === 'general') ?? mine[0];
    return pick ? Number(pick.id) : null;
}

// ── Filing ────────────────────────────────────────────────────────────────────────────────────────────

export interface FileStatementInput {
    handle: unknown;
    /** The ledger's figure the officer saw (finance_checks); a ledger that moved since is 409, nothing written. */
    ledgerTotal: unknown;
    /** What the alt holds in game: whole aUEC, zero or more. */
    typed: unknown;
    reason?: unknown;
    note?: unknown;
    accountId?: unknown;
    requestId: unknown;
}

export interface FileStatementResult {
    outcome: 'agreed' | 'corrected';
    statement: TreasuryStatement;
    entryId: string | null;
    /** The request id had been answered before: nothing new was written or owed. */
    replay: boolean;
}

export async function fileStatement(organizationId: string, actorUserId: number, input: FileStatementInput): Promise<FileStatementResult> {
    if (!organizationId) throw new Error('fileStatement: organizationId is required');
    if (!Number.isSafeInteger(actorUserId) || actorUserId <= 0) throw new Error('fileStatement: actorUserId is required');
    const handle = handleOf(input.handle);
    const requestId = uuidOf(input.requestId, 'That statement has no request id. Open it again.');
    const ledgerTotal = wholeOf(input.ledgerTotal, "The ledger's figure is missing. Open it again.");
    const typed = wholeOf(input.typed, 'Type what the alt holds as a whole number of aUEC, zero or more.', 0);
    const disagrees = typed !== ledgerTotal;

    let reason: string | null = null;
    let notes: string | null = null;
    if (!disagrees) {
        if (!isBlank(input.reason) || !isBlank(input.note)) throw refusal(organizationId, STATEMENT_WORDS.agreeing, 'STATEMENT_AGREES', 400);
    } else {
        if (!isStatementReason(input.reason)) throw refusal(organizationId, STATEMENT_WORDS.reason, 'STATEMENT_REASON', 400);
        if (!isBlank(input.note) && typeof input.note !== 'string') throw new Error(`Keep the note under ${STATEMENT_NOTE_MAX} characters.`);
        notes = composeStatementNote(input.reason, typeof input.note === 'string' ? input.note : null);
        if (notes === null) throw new Error(`Keep the note under ${STATEMENT_NOTE_MAX} characters.`);
        reason = input.reason;
    }

    // The switch read now, never a cached gate: a review written after Finances went off would be owed for ever.
    if (!(await financesSwitchOn(organizationId))) throw refusal(organizationId, STATEMENT_WORDS.finances_off, 'FINANCES_OFF');

    const account = disagrees ? await correctionAccountOf(organizationId, handle, input.accountId) : null;

    // A retry of this request id: the SQL answers it with the first filing's ids; nothing new is owed.
    const { data: prior, error: priorErr } = await supabase.from('treasury_statements')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('request_id', requestId)
        .maybeSingle();
    handleSupabaseError({ error: priorErr, message: 'Failed to file the statement' });
    const replay = !!prior;

    const { data, error } = await supabase.rpc('finance_file_statement', {
        p_org: organizationId,
        p_actor: actorUserId,
        p_handle: handle,
        p_ledger_total: ledgerTotal,
        p_typed: typed,
        p_reason: reason,
        p_notes: notes,
        p_account: account,
        p_request: requestId,
    });
    // 063's ceiling: a correction that would take its account past the largest balance it can hold; nothing filed.
    if (isBalanceCeilingError(error)) throw balanceCeilingDenial({ organizationId, accountId: account });
    handleSupabaseError({ error, message: 'Failed to file the statement' });
    const row = (Array.isArray(data) ? data[0] : data) as { outcome?: unknown; statement_id?: unknown; entry_id?: unknown } | null | undefined;
    const outcome: StatementOutcome = STATEMENT_OUTCOMES.find((o) => o === row?.outcome) ?? 'refused';
    if (outcome !== 'agreed' && outcome !== 'corrected') {
        throw refusal(organizationId, STATEMENT_WORDS[outcome], CODES[outcome]);
    }
    const statementId = typeof row?.statement_id === 'string' ? row.statement_id : null;
    const entryId = typeof row?.entry_id === 'string' ? row.entry_id : null;
    if (!statementId || (outcome === 'corrected' && !entryId)) throw new Error('Failed to file the statement');
    const statement = await getStatement(organizationId, statementId);
    if (!statement) throw new Error('Failed to file the statement');

    broadcastToOrg(organizationId, 'finances:checks_update', { statementId });
    if (outcome === 'corrected' && entryId) {
        broadcastToOrg(organizationId, 'finances:ledger_update', { entryId });
        if (statement.correctionAccountId !== null) broadcastToOrg(organizationId, 'finances:account_update', { accountId: statement.correctionAccountId });
        if (!replay) await oweReview(organizationId, statementId, actorUserId);
    }
    return { outcome, statement, entryId, replay };
}

/**
 * The review a disagreement owes, then the switch read again: Finances switched off while this filed (its close
 * resolved every `finance` row before this one was written) resolves it here, so it is never owed for ever.
 */
async function oweReview(organizationId: string, statementId: string, filerId: number): Promise<void> {
    try {
        await notifyStatementReview(organizationId, statementId, filerId);
    } catch (err) {
        log.error('statement review: the owed review could not be written', { organizationId, statementId, err });
        return;
    }
    const on = await financesSwitchOn(organizationId).catch(() => true);
    if (!on) {
        await resolveStatementReview(organizationId, statementId, { by: 'system', reason: 'closed' })
            .catch((err) => log.error('statement review: not resolved after Finances went off', { organizationId, statementId, err }));
    }
}

// ── Closing a review ──────────────────────────────────────────────────────────────────────────────────

export interface CloseStatementInput {
    statementId: unknown;
    note: unknown;
}

export async function closeStatement(organizationId: string, actorUserId: number, input: CloseStatementInput): Promise<TreasuryStatement> {
    if (!organizationId) throw new Error('closeStatement: organizationId is required');
    if (!Number.isSafeInteger(actorUserId) || actorUserId <= 0) throw new Error('closeStatement: actorUserId is required');
    const statementId = uuidOf(input.statementId, 'Statement not found.');
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw new Error('Say what was found.');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!note) throw new Error('Say what was found.');
    if (note.length > STATEMENT_CLOSE_NOTE_MAX) throw new Error(`Keep the note under ${STATEMENT_CLOSE_NOTE_MAX} characters.`);

    const current = await getStatement(organizationId, statementId);
    if (!current) throw new Error('Statement not found.');
    if (current.difference === 0) throw refusal(organizationId, STATEMENT_WORDS.agreed_no_review, 'STATEMENT_AGREED');
    if (current.closedAt !== null) throw refusal(organizationId, STATEMENT_WORDS.closed, 'STATEMENT_CLOSED');

    // The claim: only an open review of this org; two closes at once, one wins and the other is told it is closed.
    const { data, error } = await supabase.from('treasury_statements')
        .update({ closed_at: new Date().toISOString(), closed_by: actorUserId, close_note: note })
        .eq('id', statementId)
        .eq('organization_id', organizationId)
        .is('closed_at', null)
        .neq('difference', 0)
        .select(STATEMENT_COLS)
        .maybeSingle();
    if (error && error.code === 'P0001' && /statement_final/.test(error.message ?? '')) {
        throw refusal(organizationId, STATEMENT_WORDS.closed, 'STATEMENT_CLOSED');
    }
    handleSupabaseError({ error, message: 'Failed to close the review' });
    if (!data) throw refusal(organizationId, STATEMENT_WORDS.closed, 'STATEMENT_CLOSED');
    const closed = toTreasuryStatement(data as unknown as StatementRow);

    try {
        await resolveStatementReview(organizationId, statementId, { by: 'user', userId: actorUserId });
    } catch (err) {
        log.error('statement review: closed, but the owed review was not resolved', { organizationId, statementId, err });
    }
    broadcastToOrg(organizationId, 'finances:checks_update', { statementId });
    return closed;
}

// ── Reads ─────────────────────────────────────────────────────────────────────────────────────────────

/** One statement of this org by id, or null (missing and foreign look the same). A failed read throws. */
export async function getStatement(organizationId: string, statementId: string): Promise<TreasuryStatement | null> {
    if (!organizationId) throw new Error('getStatement: organizationId is required');
    if (!UUID_RE.test(statementId)) return null;
    const { data, error } = await supabase.from('treasury_statements')
        .select(STATEMENT_COLS)
        .eq('id', statementId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error('Failed to read the statement', { cause: error });
    return data ? toTreasuryStatement(data as unknown as StatementRow) : null;
}

type CheckAccountRow = Pick<Tables<'treasury_accounts'>,
    'id' | 'name' | 'type' | 'game_handle' | 'balance_cached' | 'is_active' | 'drift_checked_at' | 'drift_seen_at' | 'drift_cached' | 'drift_computed'>;

// The checks' two lists are read by a keyset on the id (readExactlyAfter): the first page carries the exact count, so a list
// one page holds is ONE statement, its count and its rows one snapshot; each page's error is checked, and a page short of the
// count is continued, never read as the end (16.0.6).
async function readCheckAccounts(organizationId: string): Promise<CheckAccountRow[]> {
    const page = (after: CheckAccountRow | null, take: number) => {
        const q = supabase.from('treasury_accounts').select(CHECK_ACCOUNT_COLS, after === null ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId).order('id', { ascending: true }).limit(take);
        return after === null ? q : q.gt('id', after.id);
    };
    return readExactlyAfter<CheckAccountRow>("the treasury's accounts", ACCOUNT_CAP, (r) => Number(r.id), page,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId));
}

type WaitingRow = Pick<Tables<'treasury_ledger_entries'>, 'id' | 'account_id' | 'amount'>;

async function readWaiting(organizationId: string): Promise<WaitingRow[]> {
    const page = (after: WaitingRow | null, take: number) => {
        const q = supabase.from('treasury_ledger_entries').select('id, account_id, amount', after === null ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId).in('status', ['pending', 'receivable']).order('id', { ascending: true }).limit(take);
        return after === null ? q : q.gt('id', after.id);
    };
    return readExactlyAfter<WaitingRow>('the entries waiting on the desk', WAITING_CAP, (r) => r.id, page,
        () => supabase.from('treasury_ledger_entries').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('status', ['pending', 'receivable']));
}

/** Each named alt's last statement, in ONE call (041's finance_statement_heads; at most 500 alts, the accounts cap). */
async function readHeads(organizationId: string, keys: readonly string[]): Promise<Map<string, TreasuryStatementHead>> {
    const heads = new Map<string, TreasuryStatementHead>();
    if (keys.length === 0) return heads;
    const { data, error } = await supabase.rpc('finance_statement_heads', { p_org: organizationId, p_handles: [...keys] });
    if (error) throw new Error('could not read the last statements', { cause: error });
    if (!Array.isArray(data) || data.length > keys.length) throw new Error('the last statements came back out of shape');
    for (const r of data as Array<Record<string, unknown>>) {
        const handleKey = r.handle_key;
        const id = r.id;
        const filedAt = r.filed_at;
        const difference = Number(r.difference);
        if (typeof handleKey !== 'string' || typeof id !== 'string' || typeof filedAt !== 'string' || !Number.isSafeInteger(difference)) {
            throw new Error('a last statement came back out of shape');
        }
        heads.set(handleKey, { handleKey, id, filedAt, difference, closedAt: typeof r.closed_at === 'string' ? r.closed_at : null });
    }
    return heads;
}

function altsOf(accounts: readonly CheckAccountRow[], waiting: readonly WaitingRow[]): Omit<FinanceCheckAlt, 'last'>[] {
    const byAccount = new Map<number, string>();
    const alts = new Map<string, Omit<FinanceCheckAlt, 'last'>>();
    for (const a of accounts) {
        if (typeof a.game_handle !== 'string' || a.game_handle === '') continue;
        const handleKey = keyOf(a.game_handle);
        byAccount.set(Number(a.id), handleKey);
        let alt = alts.get(handleKey);
        if (!alt) {
            alt = { handle: a.game_handle, handleKey, accounts: [], ledgerTotal: 0, waiting: { entries: 0, moneyIn: 0, moneyOut: 0 } };
            alts.set(handleKey, alt);
        }
        const balance = Number(a.balance_cached ?? 0);
        // 041's figure: every active account naming the alt, and an archived one while it still holds money.
        if (accountCountsToAlt(a)) {
            alt.accounts.push({ id: Number(a.id), name: a.name, type: a.type, isActive: a.is_active !== false, balance });
            alt.ledgerTotal += balance;
        }
    }
    for (const e of waiting) {
        const alt = alts.get(byAccount.get(Number(e.account_id)) ?? '');
        if (!alt) continue;
        const amount = Number(e.amount);
        alt.waiting.entries++;
        if (amount > 0) alt.waiting.moneyIn += amount;
        else alt.waiting.moneyOut += -amount;
    }
    // An alt whose every account is archived at zero holds nothing a statement could state.
    return [...alts.values()].filter((a) => a.accounts.length > 0);
}

async function readOpenReviews(organizationId: string): Promise<{ count: number; items: TreasuryStatement[] }> {
    // The rows carry the exact count of every open review (one statement, one snapshot); a count that did not come back throws.
    const { data, error, count } = await supabase.from('treasury_statements').select(STATEMENT_COLS, { count: 'exact' })
        .eq('organization_id', organizationId).neq('difference', 0).is('closed_at', null)
        .order('filed_at', { ascending: true }).order('id', { ascending: true })
        .limit(STATEMENT_REVIEW_LIST_CAP);
    if (error) throw new Error('could not read the open statement reviews', { cause: error });
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error('could not count the open statement reviews');
    const items = (data ?? []).map((r) => toTreasuryStatement(r as unknown as StatementRow));
    if (items.length !== Math.min(count, STATEMENT_REVIEW_LIST_CAP)) throw new Error('the open statement reviews changed while they were read');
    return { count, items };
}

async function block<T>(what: string, organizationId: string, read: () => Promise<T>): Promise<StatementBlock<T>> {
    try {
        return ok(await read());
    } catch (err) {
        log.warn(`treasury checks unavailable: ${what}`, { organizationId, err });
        return UNAVAILABLE;
    }
}

/**
 * `finance_alt_entries` (finance:view): the booked entries on the accounts a statement of this alt would read (every
 * active account naming it, and an archived one still holding money: 041's own set and count). Read only as the sheet
 * opens, so the Treasury's checks read carries no count per alt. Null: no such account. A failed read throws.
 */
export async function getAltEntryCount(organizationId: string, handle: string): Promise<AltEntryCount | null> {
    if (!organizationId) throw new Error('getAltEntryCount: organizationId is required');
    const handleKey = keyOf(handle);
    type AltPick = Pick<Tables<'treasury_accounts'>, 'id' | 'game_handle' | 'balance_cached' | 'is_active'>;
    const accounts = await readExactly<AltPick>("the alt's accounts", ACCOUNT_CAP,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => supabase.from('treasury_accounts').select('id, game_handle, balance_cached, is_active')
            .eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    const ids = accounts
        .filter((a) => typeof a.game_handle === 'string' && keyOf(a.game_handle) === handleKey && accountCountsToAlt(a))
        .map((a) => Number(a.id));
    if (ids.length === 0) return null;
    const entries = await countExactly("the alt's booked entries", () => supabase.from('treasury_ledger_entries')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).in('account_id', ids).in('status', ['confirmed', 'reversed']));
    return { handleKey, entries };
}

/** `finance_checks` (finance:view): the alts, the drift line and the open reviews, each exact or unavailable. */
export async function getFinanceChecks(organizationId: string, now: number = Date.now()): Promise<FinanceChecks> {
    if (!organizationId) throw new Error('getFinanceChecks: organizationId is required');
    // What waits on the desk goes beside the accounts (it needs nothing from them): an alt's figures wait only for the heads.
    const waitingRead = readWaiting(organizationId);
    waitingRead.catch(() => undefined); // read in the alts' block below, which says unavailable if it failed
    const [accounts, reviews] = await Promise.all([
        block('accounts', organizationId, () => readCheckAccounts(organizationId)),
        block('open reviews', organizationId, () => readOpenReviews(organizationId)),
    ]);
    const alts = accounts.state !== 'ok' ? UNAVAILABLE : await block('alts', organizationId, async () => {
        const shaped = altsOf(accounts.data, await waitingRead);
        const heads = await readHeads(organizationId, shaped.map((a) => a.handleKey));
        return shaped.map((a): FinanceCheckAlt => ({ ...a, last: heads.get(a.handleKey) ?? null }));
    });
    const drift = accounts.state !== 'ok' ? UNAVAILABLE : ok(driftSummary(accounts.data.map((a): FinanceDriftAccount => ({
        accountId: Number(a.id),
        name: a.name,
        checkedAt: a.drift_checked_at ?? null,
        seenAt: a.drift_seen_at ?? null,
        cached: a.drift_cached === null || a.drift_cached === undefined ? null : Number(a.drift_cached),
        computed: a.drift_computed === null || a.drift_computed === undefined ? null : Number(a.drift_computed),
    })), now));
    return { alts, drift, reviews };
}
