import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { toTreasuryAccount, toLedgerEntry } from './mappers.js';
import { SecurityDenial, RenderableDenial, isOpaqueServerError, refusedDenial } from '../errors.js';
import { recordGoneDenial } from './recordGone.js';
import { log as baseLog } from '../log.js';
import { csvDocument } from '../csv.js';
import { provenanceCsvRow } from '../provenance.js';
import { countExactly, readExactly } from './exactReads.js';
import { usersHoldingPermission } from './permissionHolders.js';
import { redactLedgerForViewer, type LedgerViewer } from './ledgerRedaction.js';
import { compareNewestFirst, dropWithheldMatches, planLedgerSearch, searchedLedger, type LedgerSearch } from './ledgerSearch.js';
import {
    isLedgerCategory, ledgerCategoryDirection, isTreasuryAccountType, LEDGER_BOOKED_STATUSES, isLedgerCategoryFilter, isLedgerStatusFilter, parseLedgerSearch,
    ADJUSTMENT_UNREAD, LEDGER_MEMO_MAX, LEDGER_NOTE_MAX, LEDGER_COUNTERPARTY_TEXT_MAX, TREASURY_ACCOUNT_NAME_MAX, TREASURY_ACCOUNT_DESCRIPTION_MAX,
    MEMBER_WITHDRAWAL_NOTE, isOwnMoneyRequest,
    type LedgerCategory,
} from '../ledger.js';
import { RSI_HANDLE_RE } from '../rsiHandle.js';
import { depositReference, ownReferenceProblem, looksMinted, RESERVED_REFERENCE_WORDS } from '../depositReference.js';
import type { Tables } from './rows.js';
import type {
    TreasuryAccount,
    LedgerEntry,
    LedgerEntryPage,
    LedgerEntryType,
    LedgerEntryStatus,
    FinancesOverview,
} from '../../types.js';

const log = baseLog.child({ module: 'db.finances' });

/** Read parity: the list, the by-id fetcher and lib/db/financePosition.ts's held figure all select this. */
export const ACCOUNT_COLS = 'id, organization_id, name, type, description, game_handle, balance_cached, is_active, created_at, updated_at';

/** aUEC as the refusals print it: grouped, whole, no sign. */
const aUec = (n: number): string => Math.abs(n).toLocaleString('en-US');

/**
 * Free text is REFUSED past its bound, never cut — an authed body may be 10 MB and a claim's text rides every member's
 * ledger page. Absent, null or blank after trimming is null; anything but text is refused.
 */
function boundedText(raw: unknown, max: number, words: string): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw new Error(words);
    const t = raw.trim();
    if (t.length > max) throw new Error(words);
    return t || null;
}

/** An account's in-game alt: an RSI handle (lib/rsiHandle.ts RSI_HANDLE_RE, the 018 CHECK), or null to clear it. */
function gameHandleOf(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'string') throw new Error("Type the alt's in-game handle: letters, digits, _ and -, up to 60.");
    const t = raw.trim();
    if (t === '') return null;
    if (!RSI_HANDLE_RE.test(t)) throw new Error("Type the alt's in-game handle: letters, digits, _ and -, up to 60.");
    return t;
}

/** An account's name: 1–60 characters once trimmed. */
function accountNameOf(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw new Error('Name the account.');
    if (name.length > TREASURY_ACCOUNT_NAME_MAX) throw new Error(`Keep the account's name to ${TREASURY_ACCOUNT_NAME_MAX} characters.`);
    return name;
}

/** An account's type: one of the four, checked before the CHECK constraint sees it. */
function accountTypeOf(raw: unknown): TreasuryAccount['type'] {
    if (!isTreasuryAccountType(raw)) throw new Error('Pick one of the four account types.');
    return raw;
}

/**
 * The ONE ledger select: every reader (the page, the by-id fetcher, the export, the desk and
 * receivable lists, lib/db/ledgerSpine.ts) reuses it, so they can never drift (read parity). It
 * pulls the counterparty + creator + approver user rows inline so the UI can render names
 * without a follow-up lookup. It NEVER embeds `operations`: an op's name is clearance-gated, so
 * the client names an op only from its own op list.
 *
 * These readers return RAW rows, for server code. A settled operation's rows carry its link, its
 * batch id and each payee, and the op is clearance- and marker-gated while the ledger is open to
 * every finance:view holder: every RESPONSE built from these rows goes through
 * lib/db/ledgerRedaction.ts first.
 */
export const LEDGER_SELECT = `
    id, organization_id, account_id, entry_type, amount, status, memo, counterparty_user_id, counterparty_text, category, source, source_id, operation_uuid, related_inventory_id, related_entry_id, transfer_group_id, created_by_user_id, approved_by_user_id, approved_at, notes, created_at, updated_at,
    counterparty:users!treasury_ledger_entries_counterparty_user_id_fkey(id, name, avatar_url, rsi_handle),
    created_by:users!treasury_ledger_entries_created_by_user_id_fkey(id, name, avatar_url, rsi_handle),
    approved_by:users!treasury_ledger_entries_approved_by_user_id_fkey(id, name, avatar_url, rsi_handle)
`;

// ---------------------------------------------------------------------------
// Query caps. The ledger is append-only and grows for the life of the org, and
// LEDGER_SELECT carries three user embeds, so an uncapped scan is a real lever
// for any `finance:view` member on the shared service-role pool. Every list
// read below is bounded AND ordered.
// ---------------------------------------------------------------------------

/** Ledger rows returned when the caller names no limit. Matches what the finances subset asks for. */
const DEFAULT_LEDGER_LIMIT = 200;
/** Hard ceiling on the caller-supplied ledger limit — the PAGED UI path only. */
const MAX_LEDGER_LIMIT = 500;
/**
 * Ceiling for the CSV export path ONLY. The export is a deliberate, permission-
 * gated bulk read (one officer clicks "Export", the whole result is rendered into
 * one string), not a UI page that scrolls — so it gets its own ceiling an order of
 * magnitude above MAX_LEDGER_LIMIT.
 *
 * It needs one because the previous code asked listLedgerEntries for 5000 rows and
 * was silently clamped to MAX_LEDGER_LIMIT: an "audit export" that was quietly the
 * newest 500 entries, with nothing in the file saying so. A truncated audit trail
 * is a WRONG answer, not a short list, so this path (a) reads to this far higher
 * ceiling and (b) states in the file itself when it is reached — see exportLedgerCsv.
 */
const MAX_LEDGER_EXPORT_LIMIT = 5000;
/** Rows per export round-trip. Matches the paged-UI ceiling, i.e. a window PostgREST is known to serve. */
const LEDGER_EXPORT_PAGE = MAX_LEDGER_LIMIT;
/**
 * The desk's pending list is its OWN read, oldest first, never a filter of the newest ledger page
 * (a claim older than the newest 200 rows used to vanish from the only screen that can approve
 * it, and a settlement writes one row per payee). Capped under PostgREST's max-rows, with an
 * exact count beside it so the screen can say how many it is not showing.
 */
export const MAX_PENDING_DESK = 500;
/** The receivables band, oldest first, same shape. */
export const MAX_RECEIVABLES = 200;
/**
 * Deepest ledger page a caller may request. Postgres still walks every skipped
 * row, so an unbounded offset is a full-table scan by another name. 100k is
 * 200 max-size pages deep — no client paginates the ledger today (the finances
 * subset fetches ONE 200-row page and CSV export is the bulk path), so this can
 * only ever bite a hand-crafted request.
 */
const MAX_LEDGER_OFFSET = 100_000;
/**
 * Treasury accounts are hand-created by officers; real orgs run a handful
 * ("Main", "Ops fund", "Salvage"…). 500 is ~two orders of magnitude past that,
 * so the cap cannot truncate the Accounts tab or understate the overview's
 * totalBalance — it just stops an unbounded scan.
 */
const MAX_ACCOUNTS = 500;
/**
 * Row ceiling for the getFinancesOverview JS-aggregation FALLBACK only — the
 * live path is the finance_overview_stats SQL aggregate, which returns five
 * numbers and is exact. The fallback runs solely while that function is not
 * migrated (PGRST202 / 42883; any other error throws). PostgREST cuts every
 * response at 1,000 rows, so a read that comes back AT this ceiling may have
 * been cut and throws: never a sum of the first 1,000 rows.
 */
const MAX_OVERVIEW_SCAN = 1_000;

/** The overview's SQL aggregate is missing (not yet migrated): the only case the JS fallback may run. */
const isMissingFunction = (e: { code?: string } | null | undefined): boolean => !!e && (e.code === 'PGRST202' || e.code === '42883');

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

export async function listTreasuryAccounts(organizationId: string): Promise<TreasuryAccount[]> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select(ACCOUNT_COLS)
        .eq('organization_id', organizationId)
        .order('is_active', { ascending: false })
        .order('created_at', { ascending: true })
        .limit(MAX_ACCOUNTS);
    if (error && error.code === '42P01') return []; // Migration not yet run
    handleSupabaseError({ error, message: 'Failed to load treasury accounts' });
    return (data || []).map(toTreasuryAccount);
}

export interface CreateAccountInput {
    name: unknown;
    type?: unknown;
    description?: unknown;
    /** The in-game alt (an RSI handle), or absent / null / '' for none yet. */
    gameHandle?: unknown;
}

export async function createTreasuryAccount(
    organizationId: string,
    input: CreateAccountInput,
): Promise<TreasuryAccount> {
    if (!organizationId) throw new Error('createTreasuryAccount: organizationId is required');
    const made = await insertTreasuryAccount(organizationId, input, false);
    if (!made) throw new Error('Failed to create account');
    return made;
}

/** 062's uq_treasury_accounts_first_run: the treasury's first-run account is one an organisation. */
const isFirstRunTaken = (error: { code?: string; message?: string } | null | undefined): boolean =>
    !!error && error.code === '23505' && /uq_treasury_accounts_first_run/.test(error.message ?? '');

/**
 * The account insert. `firstRun` marks the General account the treasury's first run makes (062: one an organisation), and is
 * set only by openTreasury, never from a payload; null when another first run already made that account (23505 on the mark).
 */
async function insertTreasuryAccount(organizationId: string, input: CreateAccountInput, firstRun: boolean): Promise<TreasuryAccount | null> {
    const name = accountNameOf(input.name);
    const type = input.type === undefined || input.type === null ? 'general' : accountTypeOf(input.type);
    const description = boundedText(input.description, TREASURY_ACCOUNT_DESCRIPTION_MAX, `Keep the description under ${TREASURY_ACCOUNT_DESCRIPTION_MAX} characters.`);
    const gameHandle = gameHandleOf(input.gameHandle);

    const { data, error } = await supabase.from('treasury_accounts')
        .insert({
            organization_id: organizationId,
            name,
            type,
            description,
            game_handle: gameHandle,
            ...(firstRun ? { first_run: true } : {}),
        })
        .select(ACCOUNT_COLS)
        .single();
    if (firstRun && isFirstRunTaken(error)) return null;
    handleSupabaseError({ error, message: 'Failed to create account' });
    if (!data) throw new Error('Failed to create account');
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: data.id });
    return toTreasuryAccount(data);
}

export interface UpdateAccountInput {
    id: number;
    name?: unknown;
    type?: unknown;
    description?: unknown;
    gameHandle?: unknown;
    isActive?: boolean;
}

/**
 * An account archives only when it is EMPTY and nothing waits on it — held money never leaves the treasury's total
 * by an archive, and a claim or a receivable never sits on an account nobody can open. Refused in words (409
 * ACCOUNT_NOT_EMPTY).
 *
 * 025: the archive is ONE call, finance_archive_account. It locks the account row FOR UPDATE, reads the balance and what
 * waits on it under that lock, and only then archives. A new entry takes the same row FOR SHARE and is refused on an
 * archived account (the ledger's BEFORE INSERT trigger, P0001 `account_archived`, mapped to ACCOUNT_ARCHIVED's words),
 * so a claim can no longer land between an archive's check and its write.
 */
function accountNotEmpty(organizationId: string, accountId: number, why: 'balance' | 'open'): RenderableDenial {
    return new RenderableDenial(why === 'balance' ? 'Move its balance out first.' : "Clear what's waiting on it first.", {
        auditEvent: 'finance.account.archive_refused',
        outcome: 'refused',
        clientCode: 'ACCOUNT_NOT_EMPTY',
        httpStatus: 409,
        fields: { organizationId, accountId },
    });
}

export async function updateTreasuryAccount(
    organizationId: string,
    input: UpdateAccountInput,
): Promise<TreasuryAccount> {
    if (!organizationId) throw new Error('updateTreasuryAccount: organizationId is required');
    const patch: Partial<Tables<'treasury_accounts'>> = { updated_at: new Date().toISOString() };
    if (input.name !== undefined) patch.name = accountNameOf(input.name);
    if (input.type !== undefined) patch.type = accountTypeOf(input.type);
    if (input.description !== undefined) {
        patch.description = boundedText(input.description, TREASURY_ACCOUNT_DESCRIPTION_MAX, `Keep the description under ${TREASURY_ACCOUNT_DESCRIPTION_MAX} characters.`);
    }
    if (input.gameHandle !== undefined) patch.game_handle = gameHandleOf(input.gameHandle);
    if (input.isActive !== undefined) {
        if (typeof input.isActive !== 'boolean') throw new Error('Choose whether the account is active.');
        patch.is_active = input.isActive;
    }

    if (patch.is_active === false) {
        // The archive under the account's row lock (025): refused in words, nothing written, unless it is empty.
        const { data: verdict, error: archiveErr } = await supabase.rpc('finance_archive_account', { p_org: organizationId, p_account: input.id });
        handleSupabaseError({ error: archiveErr, message: 'Failed to update account' });
        if (verdict === 'missing') {
            throw new SecurityDenial('Treasury account does not belong to this organization.', {
                auditEvent: 'authz.cross_org.denied',
                fields: { organizationId, accountId: input.id },
            });
        }
        if (verdict === 'balance' || verdict === 'open') throw accountNotEmpty(organizationId, input.id, verdict);
        if (verdict !== 'archived') throw new Error('Failed to update account');
        delete patch.is_active;
    }

    const { data, error } = await supabase.from('treasury_accounts')
        .update(patch)
        .eq('id', input.id)
        .eq('organization_id', organizationId)
        .select(ACCOUNT_COLS)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update account' });
    if (!data) {
        throw new SecurityDenial('Treasury account does not belong to this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, accountId: input.id },
        });
    }
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: input.id });
    return toTreasuryAccount(data);
}

export interface OpenTreasuryInput {
    name?: unknown;
    gameHandle?: unknown;
    /** What the alt holds right now, whole aUEC, 0 or more. Above 0 it becomes the opening adjustment. */
    openingBalance?: unknown;
}

/** Where the first run's opening balance stands, as a refused second run reads it. */
export type OpeningOnLedger = 'recorded' | 'waiting' | 'not_found' | 'unread';

export const TREASURY_OPEN_WORDS: Readonly<Record<OpeningOnLedger | 'plain', string>> = Object.freeze({
    plain: 'The treasury is already set up. Add an account in Accounts & rules instead.',
    recorded: 'The treasury is already set up, and its opening balance is on the ledger.',
    waiting: 'The treasury is already set up, and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.',
    not_found: 'The treasury is already set up, but its opening balance is not on the ledger yet. Look again before recording it as an adjustment.',
    unread: 'The treasury is already set up. Its opening balance could not be checked: look at the ledger before recording it.',
});

function treasuryAlreadyOpen(organizationId: string, opening?: OpeningOnLedger): RenderableDenial {
    return new RenderableDenial(TREASURY_OPEN_WORDS[opening ?? 'plain'], {
        auditEvent: 'finance.treasury.open_refused',
        outcome: 'refused',
        clientCode: 'TREASURY_OPEN',
        httpStatus: 409,
        fields: { organizationId },
        ...(opening ? { data: { opening } } : {}),
    });
}

/**
 * The opening balance of the account the treasury's first run made (062's first_run mark), in the opening's shape: on the
 * ledger (booked), waiting on the desk, or not found. Null when no account carries the mark. A failed read is said, never
 * taken for "not found".
 */
async function openingOnLedger(organizationId: string): Promise<OpeningOnLedger | null> {
    const { data: marked, error: markedErr } = await supabase.from('treasury_accounts')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('first_run', true)
        .limit(1);
    if (markedErr) {
        log.warn('open treasury: the first-run account could not be read', { organizationId, code: markedErr.code ?? null });
        return 'unread';
    }
    const account = (marked ?? [])[0];
    if (!account) return null;
    const { data: entries, error } = await supabase.from('treasury_ledger_entries')
        .select('status')
        .eq('organization_id', organizationId)
        .eq('account_id', account.id)
        .eq('entry_type', 'adjustment')
        .eq('category', 'correction')
        .eq('notes', OPENING_BALANCE_NOTE)
        .in('status', ['confirmed', 'reversed', 'pending'])
        .limit(10);
    if (error) {
        log.warn('open treasury: the opening balance could not be read', { organizationId, accountId: account.id, code: error.code ?? null });
        return 'unread';
    }
    const statuses = (entries ?? []).map((e) => e.status);
    if (statuses.some((s) => s === 'confirmed' || s === 'reversed')) return 'recorded';
    if (statuses.includes('pending')) return 'waiting';
    return 'not_found';
}

/** A second first run, refused: with an opening balance asked for, the answer says where the first run's one stands. */
async function treasuryAlreadyOpenAnswer(organizationId: string, openingAsked: number): Promise<RenderableDenial> {
    if (openingAsked === 0) return treasuryAlreadyOpen(organizationId);
    return treasuryAlreadyOpen(organizationId, (await openingOnLedger(organizationId)) ?? undefined);
}

/** The words the opening adjustment carries: its signed line comes from its author and time. */
export const OPENING_BALANCE_NOTE = 'Opening balance';

/**
 * recordAdjustment's entry was written and not applied: its apply refused by the database, or a check before the apply
 * failed short of a refusal in words. It waits on the desk. Its words are the failure's own (an opaque one's are the
 * generic words), unchanged for every caller.
 */
export class AdjustmentApplyRefused extends Error {
    constructor(message = 'Failed to apply adjustment', options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'AdjustmentApplyRefused';
    }
}

/**
 * recordAdjustment's insert failed short of the database (no SQLSTATE: a gateway's page, a closed socket): the entry may
 * land yet, so nobody is told it was not written. Its words are unchanged for every caller.
 */
export class AdjustmentInsertUnanswered extends Error {
    constructor(message = 'Failed to create adjustment', options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'AdjustmentInsertUnanswered';
    }
}

/** A database refusal carries a five-character SQLSTATE; anything else failed short of the database. */
const hasSqlState = (err: { code?: unknown } | null | undefined): boolean => /^[0-9A-Z]{5}$/.test(String(err?.code ?? ''));

/** The code of a failure (its own, or its cause's) for a log line: never its message. */
function failureCodeOf(err: unknown): string | null {
    for (const e of [err, err instanceof Error ? err.cause : undefined]) {
        if (typeof e === 'object' && e !== null && 'code' in e) {
            const code = (e as { code?: unknown }).code;
            if (code !== undefined && code !== null) return String(code);
        }
    }
    return null;
}

const OPENING_MAY_BE_RECORDED = 'The treasury was set up, and its opening balance may have been recorded. Look at the ledger before recording it.';
const OPENING_WAITS_ON_DESK = 'The treasury was set up and its opening balance is waiting on the desk to be applied. Apply it there; do not record it again.';
/**
 * The first run stopped after its account insert was sent and before its opening balance was tried (the insert's answer lost on
 * the way back, or the check after it failed). The account may stand without its opening balance, so the tab that pressed is
 * told so, in the words a second run is told it (TREASURY_OPEN_WORDS.not_found), never "Failed to create account" alone.
 */
export const OPENING_NOT_ON_LEDGER = 'The treasury may have been set up, but its opening balance is not on the ledger yet. Look at the ledger before recording it as an adjustment.';

/** What a first run that stopped before its opening balance answers when one was asked for (with none, there is none to miss). */
function openingNotOnLedger(organizationId: string, err: unknown): Error {
    log.error('open treasury: stopped before its opening balance', { organizationId, answer: 'not on the ledger', code: failureCodeOf(err) });
    return new Error(OPENING_NOT_ON_LEDGER, { cause: err });
}

/**
 * 1o — the treasury's first run (`finance:open_treasury`, finance:manage). Refused in words once any account exists
 * (archived ones included): the treasury is set up once, and after that accounts are made one by one. Writes the
 * General account with its alt and, when the alt already holds money, the opening balance as a signed CORRECTION
 * adjustment through the same locked path as every adjustment (recordAdjustment), so the balance and its ledger
 * agree from the first row.
 */
export async function openTreasury(
    organizationId: string,
    actorUserId: number,
    input: OpenTreasuryInput,
): Promise<{ account: TreasuryAccount; opening: LedgerEntry | null }> {
    if (!organizationId) throw new Error('openTreasury: organizationId is required');
    const name = input.name === undefined || input.name === null || input.name === '' ? 'General' : accountNameOf(input.name);
    const gameHandle = gameHandleOf(input.gameHandle);
    const raw = input.openingBalance ?? 0;
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
        throw new Error('Enter what the alt holds now as a whole number of aUEC, 0 or more.');
    }
    const existing = await countExactly("the treasury's accounts", () => supabase.from('treasury_accounts')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId));
    if (existing > 0) throw await treasuryAlreadyOpenAnswer(organizationId, raw);
    // 062: the first-run account is one an organisation. The second of two first runs at once (a double click, two tabs)
    // meets the mark's index and is refused like any second run, so there is one General account and one opening balance.
    let account: TreasuryAccount | null;
    try {
        account = await insertTreasuryAccount(organizationId, { name, type: 'general', gameHandle }, true);
    } catch (err) {
        if (raw > 0) throw openingNotOnLedger(organizationId, err);
        throw err;
    }
    if (!account) throw await treasuryAlreadyOpenAnswer(organizationId, raw);
    // An account made by hand while the first run ran passes the count above too. The run whose account is NOT the
    // org's first takes its own account back, before any opening balance is written, and is refused like any second
    // run.
    const { data: earlier, error: earlierErr } = await supabase.from('treasury_accounts')
        .select('id')
        .eq('organization_id', organizationId)
        .lt('id', account.id)
        .limit(1);
    try {
        handleSupabaseError({ error: earlierErr, message: 'Failed to check the treasury' });
    } catch (err) {
        if (raw > 0) throw openingNotOnLedger(organizationId, err);
        throw err;
    }
    if ((earlier ?? []).length > 0) {
        const { error: undoErr } = await supabase.from('treasury_accounts')
            .delete()
            .eq('id', account.id)
            .eq('organization_id', organizationId);
        if (undoErr) log.error('open treasury: a second first run could not take its account back', { organizationId, accountId: account.id, err: undoErr });
        broadcastToOrg(organizationId, 'finances:account_update', { accountId: account.id });
        throw treasuryAlreadyOpen(organizationId);
    }
    if (raw === 0) return { account, opening: null };
    let opening: LedgerEntry;
    try {
        opening = await recordAdjustment(organizationId, actorUserId, { accountId: account.id, amount: raw, reason: OPENING_BALANCE_NOTE });
    } catch (err) {
        // Logged once the answer is decided, by its name and the failure's code only.
        const answer = (words: string, given: string): Error => {
            log.error('open treasury: the account was made and its opening balance failed', { organizationId, accountId: account.id, answer: given, code: failureCodeOf(err) });
            return new Error(words, { cause: err });
        };
        if (err instanceof Error && err.message === ADJUSTMENT_UNREAD) throw answer(OPENING_MAY_BE_RECORDED, 'may have been recorded');
        // The opening entry was written and its apply refused: it waits on the desk, and recorded again it would count twice.
        if (err instanceof AdjustmentApplyRefused) throw answer(OPENING_WAITS_ON_DESK, 'waiting on the desk');
        // Any other failure may have come after the entry was written (its answer lost on the way back). Only the opening's
        // own entry is read (its shape, as waitingAdjustment reads it): another writer's entry on the new account is not it.
        const { data: written, error: writtenErr } = await supabase.from('treasury_ledger_entries')
            .select('id, status')
            .eq('organization_id', organizationId)
            .eq('account_id', account.id)
            .eq('entry_type', 'adjustment')
            .eq('category', 'correction')
            .eq('amount', raw)
            .eq('notes', OPENING_BALANCE_NOTE)
            .eq('created_by_user_id', actorUserId)
            .limit(1);
        if (writtenErr) {
            log.warn('open treasury: the new account\'s ledger could not be read after a failed opening balance', { organizationId, accountId: account.id, code: writtenErr.code });
        }
        const entry = (written ?? [])[0];
        if (!writtenErr && entry?.status === 'pending') throw answer(OPENING_WAITS_ON_DESK, 'waiting on the desk');
        if (writtenErr || entry) throw answer(OPENING_MAY_BE_RECORDED, 'may have been recorded');
        // An insert that failed short of the database may commit after the read: "not recorded" only for a refusal by the
        // database or a failure before the insert.
        if (err instanceof AdjustmentInsertUnanswered) throw answer(OPENING_MAY_BE_RECORDED, 'may have been recorded');
        throw answer('The treasury was set up, but its opening balance was not recorded. Record it as an adjustment.', 'not recorded');
    }
    // The opening balance is on the books from here, so nothing after this point answers "not recorded". A failed re-read
    // answers with the account just made; finances:account_update brings its balance to the screen.
    const fresh = await getTreasuryAccount(organizationId, account.id).catch((err: unknown) => {
        const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : undefined;
        log.warn('open treasury: the account could not be read again after its opening balance', { organizationId, accountId: account.id, code });
        return null;
    });
    return { account: fresh ?? account, opening };
}

// ---------------------------------------------------------------------------
// Ledger queries
// ---------------------------------------------------------------------------

export interface ListLedgerOpts {
    accountId?: number;
    entryType?: LedgerEntryType;
    status?: LedgerEntryStatus | 'open' | 'booked'; // 'open' = pending only; 'booked' = confirmed or reversed
    /** One of the nine, or 'unsorted' (no category, transfers aside). */
    category?: LedgerCategory | 'unsorted';
    counterpartyUserId?: number;
    fromDate?: string;   // ISO
    toDate?: string;     // ISO
    limit?: number;
    offset?: number;
}

/** The FILTER half of ListLedgerOpts. Paging is chosen per read path, never by the filter. */
type LedgerFilterOpts = Omit<ListLedgerOpts, 'limit' | 'offset'>;

/** Raw ledger row shape as returned by LEDGER_SELECT (whatever the mapper accepts). */
type LedgerRow = Parameters<typeof toLedgerEntry>[0];

/**
 * One page of ledger rows: the shared select + filters + a deterministic order +
 * the caller's ALREADY-CLAMPED window. Both readers (the paged UI list and the CSV
 * export) go through here, so the export can never drift from the list on WHAT it
 * selects or filters — and the cap lives inside the builder, so there is no way to
 * construct an unbounded ledger query from outside it.
 *
 * ORDERING: `created_at` alone is NOT a total order — a transfer writes both legs in
 * one statement and imports/adjustments share a timestamp — so ties would make the
 * capped window an arbitrary, non-repeatable subset and let offset paging skip or
 * repeat rows across pages. The uuid PK breaks every tie, in the same direction.
 */
function ledgerPageQuery(
    organizationId: string,
    opts: LedgerFilterOpts,
    limit: number,
    offset: number,
    // The ledger page's booking order (one account, Booked, nothing else; lib/db/financePosition.ts). Set only by
    // exportLedgerCsv from its own check, never from a payload: the date window and the order then run on the booking
    // time, as the screen's do.
    booking = false,
    // The ledger search, planned for the viewer by exportLedgerCsv (lib/db/ledgerSearch.ts); its rows come from
    // finance_ledger_search (025), filtered, ordered and windowed below exactly as the plain read.
    search?: LedgerSearch,
) {
    const timeCol = booking ? 'approved_at' : 'created_at';
    // A builder sends nothing until awaited: the plain one is only the shape when the search's rows are read instead.
    const plain = supabase.from('treasury_ledger_entries').select(LEDGER_SELECT);
    let q = (search ? (searchedLedger(organizationId, search, LEDGER_SELECT) as unknown as typeof plain) : plain)
        .eq('organization_id', organizationId);

    if (opts.accountId) q = q.eq('account_id', opts.accountId);
    if (opts.entryType) q = q.eq('entry_type', opts.entryType);
    if (opts.status === 'open') q = q.eq('status', 'pending');
    else if (opts.status === 'booked') q = q.in('status', [...LEDGER_BOOKED_STATUSES]);
    else if (opts.status) q = q.eq('status', opts.status);
    // The same Unsorted rule as the ledger page (lib/db/financePosition.ts): no category, a transfer is not Unsorted.
    if (opts.category === 'unsorted') q = q.is('category', null).neq('entry_type', 'transfer');
    else if (opts.category) q = q.eq('category', opts.category);
    if (opts.counterpartyUserId) q = q.eq('counterparty_user_id', opts.counterpartyUserId);
    if (booking) q = q.not('approved_at', 'is', null);
    if (opts.fromDate) q = q.gte(timeCol, opts.fromDate);
    if (opts.toDate) q = q.lte(timeCol, opts.toDate);

    q = q
        .order(timeCol, { ascending: false })
        .order('id', { ascending: false })
        .limit(limit);
    if (offset > 0) q = q.range(offset, offset + limit - 1);
    return q;
}

export async function listLedgerEntries(
    organizationId: string,
    opts: ListLedgerOpts = {},
): Promise<LedgerEntry[]> {
    const limit = Math.max(1, Math.min(MAX_LEDGER_LIMIT, opts.limit ?? DEFAULT_LEDGER_LIMIT));
    // The offset is caller-supplied and was previously passed to .range() raw:
    // a negative value makes a malformed range request, a fractional/NaN one
    // reaches PostgREST verbatim, and an arbitrarily large one is a deep-offset
    // scan. Integer-ise, floor at 0, ceiling at MAX_LEDGER_OFFSET (a page past
    // the ceiling returns the ceiling page — deep paging is not a supported
    // access pattern here; CSV export is the bulk path).
    const offset = Math.min(Math.max(Math.trunc(Number(opts.offset)) || 0, 0), MAX_LEDGER_OFFSET);

    const { data, error } = await ledgerPageQuery(organizationId, opts, limit, offset);
    if (error && error.code === '42P01') return [];
    handleSupabaseError({ error, message: 'Failed to load ledger' });
    return ((data || []) as unknown as LedgerRow[]).map(toLedgerEntry);
}

// Also the realtime by-id detail fetcher (Phase 4 targeted hydration) — same
// LEDGER_SELECT + org scope as listLedgerEntries (read-parity), and the same
// per-viewer redaction at the response (api/query.ts). THROWS on any
// error, including 42P01: in the Phase-4 pipeline null means "deleted" and
// triggers a local row removal, so a transient/migration error must surface as
// a throw (client self-heals via full refetch), never masquerade as a delete.
export async function getLedgerEntry(
    organizationId: string,
    entryId: string,
): Promise<LedgerEntry | null> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT)
        .eq('id', entryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? toLedgerEntry(data as unknown as Parameters<typeof toLedgerEntry>[0]) : null;
}

// Realtime by-id detail fetcher for accounts (Phase 4 targeted hydration).
// Same ACCOUNT_COLS + org scope as listTreasuryAccounts (read-parity; an account
// carries no per-row clearance, so org scope alone is exact parity — unlike a
// ledger row, which can belong to a gated operation). Null only on
// genuine not-found (deleted → client removes; note account ARCHIVE is a soft
// is_active=false update — the row is still returned and stays in the list).
export async function getTreasuryAccount(
    organizationId: string,
    accountId: number,
): Promise<TreasuryAccount | null> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select(ACCOUNT_COLS)
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw error;
    return data ? toTreasuryAccount(data) : null;
}

/**
 * Every entry in ONE status, oldest first (the one waiting longest heads the list), capped, with
 * the exact number that match. The count is a head count, so it is never trimmed by PostgREST's
 * max-rows; `total` can only be at least what came back.
 */
async function ledgerStatusPage(
    organizationId: string,
    status: 'pending' | 'receivable',
    cap: number,
    what: string,
    memberId?: number,
): Promise<LedgerEntryPage> {
    // The rows carry the exact count of every row that matches (one statement, one snapshot): the count is never trimmed
    // by PostgREST's max-rows, and a count that did not come back is a throw, never the rows' length.
    const query = supabase.from('treasury_ledger_entries')
        .select(LEDGER_SELECT, { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('status', status);
    const narrowed = memberId === undefined ? query : query.or(entryNamesMember(memberId));
    const { data, error, count } = await narrowed
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(cap);
    handleSupabaseError({ error, message: `Failed to load ${what}` });
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw new Error(`Failed to count ${what}`);
    const total = count;
    const entries = ((data || []) as unknown as LedgerRow[]).map(toLedgerEntry);
    return { entries, total: Math.max(total, entries.length) };
}

/**
 * The PostgREST or() of "this entry is this member's": it names them as its party, or it names no party at all and they
 * wrote it. A settler or an officer who wrote a line naming someone else is not its member, so a payout under the desk's
 * filter is the payee's alone, and under Summary only a payout naming another member is never "theirs" (`mineOr` there adds
 * the hand claims the reader typed). `id` is a number the caller checked, so nothing typed reaches the filter string.
 */
export const entryNamesMember = (id: number): string =>
    `counterparty_user_id.eq.${id},and(counterparty_user_id.is.null,counterparty_text.is.null,created_by_user_id.eq.${id})`;

/** Every pending entry of any type (claims, requests, payouts), oldest first. */
export async function listPendingLedgerEntries(organizationId: string, memberId?: number): Promise<LedgerEntryPage> {
    if (!organizationId) throw new Error('listPendingLedgerEntries: organizationId is required');
    const page = await ledgerStatusPage(organizationId, 'pending', MAX_PENDING_DESK, "the treasury's pending entries", memberId);
    return { entries: await markPaidByHand(page.entries), total: page.total };
}

/**
 * The most (operation, member) cells one read of the hand marks covers. A roster row is one such pair, so a read can never
 * hold more rows than this, and it never passes PostgREST's 1,000-row cut.
 */
const HAND_MARK_READ_CAP = 1000;

/**
 * The desk's settlement payouts, as their operations and payees, grouped into reads whose operations times payees stays
 * within the cap. Each read names only the desk's own payees, so its size follows the desk (MAX_PENDING_DESK rows at most),
 * never the size of the operations' rosters, and a hand mark on a line the desk no longer holds is never read. One
 * operation's payees alone fit: they are at most the desk's rows, below the cap.
 */
export function handMarkReads(payees: ReadonlyMap<string, ReadonlySet<number>>): Array<{ ops: string[]; users: number[] }> {
    const reads: Array<{ ops: string[]; users: number[] }> = [];
    let ops: string[] = [];
    let users = new Set<number>();
    for (const [op, members] of payees) {
        const joined = new Set([...users, ...members]);
        if (ops.length > 0 && (ops.length + 1) * joined.size > HAND_MARK_READ_CAP) {
            reads.push({ ops, users: [...users] });
            ops = [op];
            users = new Set(members);
            continue;
        }
        ops.push(op);
        users = joined;
    }
    if (ops.length > 0) reads.push({ ops, users: [...users] });
    return reads;
}

/**
 * A settlement payout whose line the operation's staff marked paid by hand before it settled (Finances off). The
 * settlement takes the mark's time and keeps who set it (`payout_paid_by` with no `payout_paid_at`, settlement.ts
 * `clearHandMarks`); the desk's approve writes both again. Such a row carries `paidByHand`, so the desk says it was paid
 * by hand before settling and nobody pays the member twice in game. The pairs are the ones these rows (this org's, read
 * above) name, read in groups bounded by the desk's own rows (`handMarkReads`), so no roster's size can cut a read. Read
 * exactly: a failed read fails the desk, never a row drawn as not paid by hand.
 */
async function markPaidByHand(entries: LedgerEntry[]): Promise<LedgerEntry[]> {
    const settled = (e: LedgerEntry): e is LedgerEntry & { operationUuid: string; counterpartyUserId: number } =>
        e.entryType === 'payout' && e.source === 'operation' && e.operationUuid !== null && e.counterpartyUserId !== null;
    const payees = new Map<string, Set<number>>();
    for (const e of entries.filter(settled)) {
        const members = payees.get(e.operationUuid) ?? new Set<number>();
        members.add(e.counterpartyUserId);
        payees.set(e.operationUuid, members);
    }
    if (payees.size === 0) return entries;
    const marked = new Set<string>();
    for (const read of handMarkReads(payees)) {
        const rows = await readExactly<{ operation_id: string; user_id: number }>(
            'the payouts marked paid by hand', HAND_MARK_READ_CAP,
            () => supabase.from('operation_participants')
                .select('user_id', { count: 'exact', head: true })
                .in('operation_id', read.ops)
                .in('user_id', read.users)
                .is('payout_paid_at', null)
                .not('payout_paid_by', 'is', null),
            (from, to) => supabase.from('operation_participants')
                .select('operation_id, user_id')
                .in('operation_id', read.ops)
                .in('user_id', read.users)
                .is('payout_paid_at', null)
                .not('payout_paid_by', 'is', null)
                .order('operation_id', { ascending: true })
                .order('user_id', { ascending: true })
                .range(from, to),
        );
        for (const r of rows) marked.add(`${r.operation_id}:${r.user_id}`);
    }
    if (marked.size === 0) return entries;
    return entries.map((e) => (settled(e) && marked.has(`${e.operationUuid}:${e.counterpartyUserId}`) ? { ...e, paidByHand: true } : e));
}

/** Money a module expects to come in and nobody has marked paid yet, oldest first. */
export async function listReceivables(organizationId: string, memberId?: number): Promise<LedgerEntryPage> {
    if (!organizationId) throw new Error('listReceivables: organizationId is required');
    return ledgerStatusPage(organizationId, 'receivable', MAX_RECEIVABLES, "the treasury's receivables", memberId);
}

// ---------------------------------------------------------------------------
// Ledger writes
// ---------------------------------------------------------------------------

// account_id / counterparty_user_id arrive from the client and are NOT forced by the
// dispatcher. account_id is a single-column FK (not composite with org), so a foreign
// account/user id passes the FK; the service-role key bypasses RLS. These guards are
// the only thing stopping a cross-tenant balance write or a PII echo (the
// LEDGER_SELECT embed returns the counterparty's name/avatar/rsi_handle). The
// operation link: the dead bigint `operation_id` is no longer written by anything,
// and the real link, `operation_uuid`, is written only by the settlement
// (finance_settle_operation) and by lib/db/ledgerSpine.ts, which asserts it in-org. A
// hand-written entry may not carry an op link at all in v16.0: the settlement books
// the op's take once, and a linked claim would book it twice.

async function assertAccountInOrg(organizationId: string, accountId: number): Promise<void> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate account' });
    if (!data) throw new SecurityDenial('Treasury account does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, accountId },
    });
}

/**
 * The account a new claim, request or adjustment lands on: this org's, and not archived (an archived account is
 * empty and holds nothing open — the archive rule — so nothing new may be written onto it).
 */
async function assertAccountOpenInOrg(organizationId: string, accountId: unknown): Promise<number> {
    if (typeof accountId !== 'number' || !Number.isSafeInteger(accountId) || accountId <= 0) throw new Error('Pick an account.');
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to validate account' });
    if (!data) throw new SecurityDenial('Treasury account does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, accountId },
    });
    if (data.is_active === false) throw new Error('That account is archived. Pick another.');
    return accountId;
}

/** The org's slug, the deposit reference's stem. A failed read refuses the deposit rather than mint a different one. */
export async function readOrgSlug(organizationId: string): Promise<string> {
    const { data, error } = await supabase.from('organizations')
        .select('slug')
        .eq('id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the organization' });
    const slug = typeof data?.slug === 'string' ? data.slug.trim() : '';
    if (!slug) throw new Error('Could not make a reference for this deposit. Try again.');
    return slug;
}

/**
 * How many of this member's deposits on this account have been booked: the deposit reference's sequence. Exact; a read
 * that fails refuses the deposit rather than mint a reference it cannot vouch for.
 */
export async function bookedDepositSeq(organizationId: string, userId: number, accountId: number): Promise<number> {
    if (!organizationId) throw new Error('bookedDepositSeq: organizationId is required');
    return countExactly("the member's booked deposits", () => supabase.from('treasury_ledger_entries')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('account_id', accountId)
        .eq('created_by_user_id', userId)
        .eq('entry_type', 'deposit')
        .in('status', [...LEDGER_BOOKED_STATUSES]));
}

/**
 * The generated reference: minted at the sequence the dialog showed (never ahead of now's), and refused when that
 * reference already sits on a booked row of this account and amount, whoever wrote it. So the desk never holds two
 * booked deposits it would match to one in-game transfer note.
 */
async function mintDepositReference(organizationId: string, slug: string, userId: number, accountId: number, amount: number, asked: unknown): Promise<string> {
    const current = await bookedDepositSeq(organizationId, userId, accountId);
    const seq = asked === undefined || asked === null ? current : asked;
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || seq > current) {
        throw new Error('That reference is out of date. Open the deposit again.');
    }
    const reference = depositReference(slug, userId, accountId, amount, seq);
    const used = await countExactly('the booked deposits carrying the reference', () => supabase.from('treasury_ledger_entries')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('account_id', accountId)
        .eq('memo', reference)
        .eq('amount', amount)
        .in('status', [...LEDGER_BOOKED_STATUSES]));
    if (used > 0) {
        throw new RenderableDenial('That reference was used for an earlier deposit. Open the deposit again for a new one.', {
            auditEvent: 'finance.deposit.reference_used',
            outcome: 'refused',
            clientCode: 'REFERENCE_USED',
            httpStatus: 409,
            fields: { organizationId, accountId },
        });
    }
    return reference;
}

/** The words of the 409 ACCOUNT_ARCHIVED refusal. */
export const ACCOUNT_ARCHIVED_WORDS = 'That account is archived, so nothing more is booked on it. Mark this entry Not there or Decline it on the desk, or record the correction on an active account.';

/** The 409 ACCOUNT_ARCHIVED refusal: booking onto, or a new entry on, an archived account. */
export function accountArchivedDenial(organizationId: string, accountId: number, entryId?: string): RenderableDenial {
    // The ways out that exist (no account is unarchived in v16); clear a waiting entry on the desk, or correct it elsewhere.
    return new RenderableDenial(ACCOUNT_ARCHIVED_WORDS, {
        auditEvent: 'finance.entry.archived_account_refused',
        outcome: 'refused',
        clientCode: 'ACCOUNT_ARCHIVED',
        httpStatus: 409,
        fields: { organizationId, accountId, ...(entryId ? { entryId } : {}) },
    });
}

/**
 * 025's refusal (P0001 `account_archived`): the database refused a new pending, receivable or confirmed entry on an
 * archived account (one archived after the writer's own check). Every ledger writer maps it to accountArchivedDenial.
 */
export function isAccountArchivedError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001' && /account_archived/.test(error.message ?? '');
}

/**
 * Booking onto an account (approve, reverse, an adjustment) needs it live: an archived account holds no
 * money. Refused in words; the claim stays where it is and the desk clears it with "Not there".
 */
async function assertAccountBookable(organizationId: string, accountId: number, entryId: string): Promise<void> {
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the account' });
    if (!data) throw new Error('Entry not found.');
    if (data.is_active === false) throw accountArchivedDenial(organizationId, accountId, entryId);
}

async function assertCounterpartyInOrg(organizationId: string, userId: number | null | undefined): Promise<void> {
    if (userId == null) return;
    const { data } = await supabase.from('users')
        .select('id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!data) throw new SecurityDenial('Counterparty user does not belong to this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, counterpartyUserId: userId },
    });
}

/**
 * Only a hand-written entry picks a category, and it must be one of the nine that points the
 * way the money moves. CORRECTION goes either way, so it is refused here: it is written by an
 * adjustment or a reversal, never by a claim. Absent / null / '' → Unsorted.
 */
function handCategory(raw: unknown, direction: 'in' | 'out'): LedgerCategory | null {
    if (raw === undefined || raw === null || raw === '') return null;
    if (!isLedgerCategory(raw) || ledgerCategoryDirection(raw) !== direction) {
        throw new Error(direction === 'in' ? 'Pick a category for money coming in.' : 'Pick a category for money going out.');
    }
    return raw;
}

/** A hand-written entry carries no operation link, in either spelling. */
function refuseOperationLink(input: { operationId?: unknown; operationUuid?: unknown }): void {
    if ((input.operationId ?? null) !== null || (input.operationUuid ?? null) !== null) {
        throw new Error('Operation money is recorded when the operation is settled.');
    }
}

export interface SubmitDepositInput {
    accountId: number;
    amount: number;   // positive integer
    /**
     * `generated` — the server mints the reference (lib/depositReference.ts) from the org, the member, the account and
     * the amount, so the same deposit from two tabs is refused by the pending-memo index; `own` (or absent) — the
     * member's own reference in `memo`, 3–40 characters, never in the minted form (`looksMinted`).
     */
    reference?: unknown;
    /** `generated` only: the sequence the dialog showed its reference at (DepositTarget.referenceSeq); absent = now's. */
    referenceSeq?: unknown;
    memo?: unknown;
    counterpartyUserId?: number | null;
    counterpartyText?: unknown;
    notes?: unknown;
    /** One of the four in-categories, or none (Unsorted). */
    category?: unknown;
    /** Refused when set — carried only so a crafted link is refused, never dropped. */
    operationId?: unknown;
    operationUuid?: unknown;
}

/**
 * Member submits a deposit claim. Row is status='pending' until an approver confirms (matching the reference against
 * the org's alt in-game). The reference is the row's memo: minted (`reference: 'generated'`) or the member's own. The
 * partial unique index on (account_id, memo, amount) refuses a duplicate while one is still pending, and the refusal
 * says what is already there, never "you" (the index is per account, reference and amount, not per member).
 */
export async function submitDeposit(
    organizationId: string,
    createdByUserId: number,
    input: SubmitDepositInput,
): Promise<LedgerEntry> {
    if (!organizationId) throw new Error('submitDeposit: organizationId is required');
    const amount = input.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error('Enter the amount you sent as a whole number of aUEC above zero.');
    }
    if (input.reference !== undefined && input.reference !== 'generated' && input.reference !== 'own') {
        throw new Error('Choose a generated reference or your own.');
    }
    refuseOperationLink(input);
    const category = handCategory(input.category, 'in');
    const notes = boundedText(input.notes, LEDGER_NOTE_MAX, `Keep the note under ${LEDGER_NOTE_MAX} characters.`);
    const counterpartyText = boundedText(input.counterpartyText, LEDGER_COUNTERPARTY_TEXT_MAX, `Keep the name under ${LEDGER_COUNTERPARTY_TEXT_MAX} characters.`);
    let memo = '';
    if (input.reference !== 'generated') {
        const problem = ownReferenceProblem(input.memo);
        if (problem) throw new Error(problem);
        memo = (input.memo as string).trim();
    }

    const accountId = await assertAccountOpenInOrg(organizationId, input.accountId);
    await assertCounterpartyInOrg(organizationId, input.counterpartyUserId);
    const slug = await readOrgSlug(organizationId);
    if (input.reference === 'generated') {
        memo = await mintDepositReference(organizationId, slug, createdByUserId, accountId, amount, input.referenceSeq);
    } else if (looksMinted(memo, slug)) {
        // The minted form is its minter's alone. Refused on its shape, before any read of anyone's deposits.
        throw new Error(RESERVED_REFERENCE_WORDS);
    }
    if (memo.length > LEDGER_MEMO_MAX) throw new Error(`Keep the reference to ${LEDGER_MEMO_MAX} characters.`);

    const { data, error } = await supabase.from('treasury_ledger_entries')
        .insert({
            organization_id: organizationId,
            account_id: accountId,
            entry_type: 'deposit',
            amount,
            status: 'pending',
            memo,
            counterparty_user_id: input.counterpartyUserId ?? createdByUserId,
            counterparty_text: counterpartyText,
            notes,
            category,
            created_by_user_id: createdByUserId,
        })
        .select(LEDGER_SELECT)
        .single();

    if (isAccountArchivedError(error)) throw accountArchivedDenial(organizationId, accountId);
    if (error && error.code === '23505') {
        throw new RenderableDenial(`There's already a pending deposit of ${aUec(amount)} aUEC with reference ${memo}. Wait for it to be reviewed, or use your own reference.`, {
            auditEvent: 'finance.deposit.duplicate_refused',
            outcome: 'refused',
            clientCode: 'DEPOSIT_PENDING',
            httpStatus: 409,
            fields: { organizationId, accountId },
            data: { reference: memo, amount },
        });
    }
    handleSupabaseError({ error, message: 'Failed to submit deposit' });
    if (!data) throw new Error('Failed to submit deposit');
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: data.id });
    return toLedgerEntry(data as unknown as Parameters<typeof toLedgerEntry>[0]);
}

export interface SubmitWithdrawalInput {
    accountId: number;
    amount: number;   // positive integer; will be stored as negative
    reason: unknown;
    counterpartyUserId?: number | null;
    counterpartyText?: unknown;
    /** One of the four out-categories, or none (Unsorted). */
    category?: unknown;
    /** Refused when set. */
    operationId?: unknown;
    operationUuid?: unknown;
}

/**
 * Member (or officer) requests a withdrawal. Row is stored with negative
 * amount and status='pending' until an approver with `finance:approve`
 * executes the transfer in-game and confirms.
 */
export async function submitWithdrawal(
    organizationId: string,
    createdByUserId: number,
    input: SubmitWithdrawalInput,
): Promise<LedgerEntry> {
    if (!organizationId) throw new Error('submitWithdrawal: organizationId is required');
    const magnitude = input.amount;
    if (typeof magnitude !== 'number' || !Number.isSafeInteger(magnitude) || magnitude <= 0) {
        throw new Error('Enter the amount as a whole number of aUEC above zero.');
    }
    const reason = boundedText(input.reason, LEDGER_NOTE_MAX, `Keep the reason under ${LEDGER_NOTE_MAX} characters.`);
    if (!reason) throw new Error('Say what the withdrawal is for.');
    refuseOperationLink(input);
    const category = handCategory(input.category, 'out');
    const counterpartyText = boundedText(input.counterpartyText, LEDGER_COUNTERPARTY_TEXT_MAX, `Keep the name under ${LEDGER_COUNTERPARTY_TEXT_MAX} characters.`);

    const accountId = await assertAccountOpenInOrg(organizationId, input.accountId);
    await assertCounterpartyInOrg(organizationId, input.counterpartyUserId);

    const { data, error } = await supabase.from('treasury_ledger_entries')
        .insert({
            organization_id: organizationId,
            account_id: accountId,
            entry_type: 'withdrawal',
            amount: -magnitude,
            status: 'pending',
            memo: null,
            counterparty_user_id: input.counterpartyUserId ?? createdByUserId,
            counterparty_text: counterpartyText,
            notes: reason,
            category,
            created_by_user_id: createdByUserId,
        })
        .select(LEDGER_SELECT)
        .single();
    if (isAccountArchivedError(error)) throw accountArchivedDenial(organizationId, accountId);
    handleSupabaseError({ error, message: 'Failed to submit withdrawal request' });
    if (!data) throw new Error('Failed to submit withdrawal request');
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: data.id });
    return toLedgerEntry(data as unknown as Parameters<typeof toLedgerEntry>[0]);
}

/** 062's refusal (P0001 `account_below_zero`) to approve a withdrawal or a payout that would take its account below zero. */
function isBelowZeroError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001' && /account_below_zero/.test(error.message ?? '');
}

export const BELOW_ZERO_WORDS = "This would take the account below zero, so it can't be approved.";

/**
 * 063's ceiling (stage 2 LOW 8): treasury_accounts_balance_safe refuses (23514) any write that would leave a balance past
 * the largest whole number the server reads back exactly (2^53 - 1, either side of zero). The whole call rolls back.
 */
export function isBalanceCeilingError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === '23514' && /treasury_accounts_balance_safe/.test(error.message ?? '');
}

/** LOW 8's words: no amount, no balance. */
export const BALANCE_CEILING_WORDS = "This would take the account past the largest balance it can hold, so it can't be recorded.";

export function balanceCeilingDenial(fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(BALANCE_CEILING_WORDS, {
        auditEvent: 'finance.balance.refused',
        outcome: 'refused',
        clientCode: 'BALANCE_CEILING',
        httpStatus: 409,
        fields,
    });
}

/** A reversal another call made first (the same press sent many times at once): the function finds the entry no longer confirmed. */
function isAlreadyReversedError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001'
        && /was no longer in confirmed state|Only confirmed entries may be reversed \(status=reversed\)/.test(error.message ?? '');
}

/** The money look's LOW 2: a reversal that lost the race says so, never a 500. */
export const ALREADY_REVERSED_WORDS = 'This entry was already reversed.';

/** 010's refusal (P0001 `receivable_not_waiting`) to confirm a payment claim whose receivable no longer waits. */
function isReceivableNotWaitingError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001' && /receivable_not_waiting/.test(error.message ?? '');
}

/** The words for approving a withdrawal or a payout to yourself while another member can. */
export const SELF_PAYOUT_WORDS = 'Someone else needs to approve a payout to you.';

export const SELF_FINE_WORDS = 'Someone else needs to confirm a fine you paid.';

/** A holders read that did not answer, or answered only in part: never taken as "nobody else". */
export const SELF_PAYOUT_UNREAD_WORDS = "Couldn't check who else can approve a payout to you. Try again.";
export const SELF_FINE_UNREAD_WORDS = "Couldn't check who else can confirm a fine you paid. Try again.";

/**
 * A withdrawal or a payout whose member (counterparty_user_id, the row My money files it under) is the approver is
 * approved by them only when no other live member holds finance:approve (the gate's resolved answer: role grants through
 * the ladder and live office grants; Clients and members under an active ban hold nothing here). A pending entry's member
 * is written once, at its insert, so the row read above is the one the function approves. `fine`: the same rule for the
 * payment of a fine the approver owes, in its own words.
 */
async function assertNobodyElseApproves(organizationId: string, approverUserId: number, entryId: string, fine = false): Promise<void> {
    let others: { ids: number[]; saturated: boolean };
    try {
        others = await usersHoldingPermission(organizationId, 'finance:approve', { excludeUserIds: [approverUserId], excludeBanned: true });
    } catch (err) {
        log.warn('approve: the approvers read failed; the self payout is refused', { organizationId, entryId, err });
        others = { ids: [], saturated: true };
    }
    if (others.ids.length > 0) {
        throw new RenderableDenial(fine ? SELF_FINE_WORDS : SELF_PAYOUT_WORDS, {
            auditEvent: 'finance.approve.self_refused',
            outcome: 'refused',
            clientCode: fine ? 'SELF_FINE' : 'SELF_PAYOUT',
            httpStatus: 403,
            fields: { organizationId, entryId },
        });
    }
    if (others.saturated) {
        throw new RenderableDenial(fine ? SELF_FINE_UNREAD_WORDS : SELF_PAYOUT_UNREAD_WORDS, {
            auditEvent: 'finance.approve.self_refused',
            outcome: 'refused',
            clientCode: fine ? 'SELF_FINE_UNREAD' : 'SELF_PAYOUT_UNREAD',
            httpStatus: 503,
            fields: { organizationId, entryId },
        });
    }
}

/**
 * Officer confirms a pending entry. Atomic via PL/pgSQL finance_approve_entry:
 * row-locks the account, conditional UPDATE idempotency-gates the status flip,
 * applies the delta. Returns true on success, false if the entry was already
 * processed (double-click, stale UI).
 */
export async function approveLedgerEntry(
    organizationId: string,
    approverUserId: number,
    entryId: string,
    opts: { refuseOwnFine?: boolean } = {},
): Promise<boolean> {
    // Enforce tenant scope before invoking the function (the function itself
    // is org-agnostic; we verify the entry belongs to the caller's org).
    // account_id is read here so the account emit below can be id-ful.
    const { data: row, error: scopeErr } = await supabase.from('treasury_ledger_entries')
        .select('id, status, account_id, entry_type, category, counterparty_user_id')
        .eq('id', entryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: scopeErr, message: 'Failed to load entry' });
    if (!row) throw new Error('Entry not found.');
    if (row.status !== 'pending') return false;
    if ((row.entry_type === 'withdrawal' || row.entry_type === 'payout') && row.counterparty_user_id === approverUserId) {
        await assertNobodyElseApproves(organizationId, approverUserId, entryId);
    }
    // lib/ownRecord.ts: the payment of a fine the approver owes, the same way (`refuseOwnFine`: the action's, for all but an admin).
    if (opts.refuseOwnFine && row.entry_type === 'deposit' && row.category === 'fine' && row.counterparty_user_id === approverUserId) {
        await assertNobodyElseApproves(organizationId, approverUserId, entryId, true);
    }
    await assertAccountBookable(organizationId, row.account_id, entryId);

    const { data, error } = await supabase.rpc('finance_approve_entry', {
        p_entry_id: entryId,
        p_approver_id: approverUserId,
    });
    // A payment claim is confirmed only while its receivable still waits. When the receivable was
    // written off (withdrawn) after the claim was made, 010's after-status trigger refuses and the
    // approval rolls back whole: the claim stays pending, nothing is booked. Its one way off the desk
    // is the reject button, which on a deposit reads "Not there" (lib/ledgerSourceLine.ts deskVerbs).
    if (isReceivableNotWaitingError(error)) {
        throw new RenderableDenial('The money this payment was for was written off, so it can\'t be matched. Choose "Not there" to clear it.', {
            auditEvent: 'finance.receivable.refused',
            outcome: 'refused',
            clientCode: 'RECEIVABLE_NOT_WAITING',
            httpStatus: 409,
            fields: { organizationId, entryId },
        });
    }
    // 062's finance_approve_entry refuses, under the account's lock, a withdrawal or a payout that would take the account
    // below zero. The approval rolls back whole and the entry stays on the desk.
    if (isBelowZeroError(error)) {
        throw new RenderableDenial(BELOW_ZERO_WORDS, {
            auditEvent: 'finance.approve.refused',
            outcome: 'refused',
            clientCode: 'ACCOUNT_BELOW_ZERO',
            httpStatus: 409,
            fields: { organizationId, entryId, accountId: row.account_id },
        });
    }
    // 063's ceiling: the approval rolls back whole and the entry stays on the desk.
    if (isBalanceCeilingError(error)) throw balanceCeilingDenial({ organizationId, entryId, accountId: row.account_id });
    handleSupabaseError({ error, message: 'Failed to approve entry' });
    const affected = Number(data ?? 0);
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId });
    // id-ful: the approve moved balance_cached on exactly this account.
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: row.account_id });
    return affected > 0;
}

export async function rejectLedgerEntry(
    organizationId: string,
    approverUserId: number,
    entryId: string,
    reason: string,
): Promise<boolean> {
    // The reason is appended to the row's notes and read on every ledger page — refused past its bound.
    const why = boundedText(reason, LEDGER_NOTE_MAX, `Keep the reason under ${LEDGER_NOTE_MAX} characters.`) ?? '';
    const { data: row, error: scopeErr } = await supabase.from('treasury_ledger_entries')
        .select('id, status')
        .eq('id', entryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: scopeErr, message: 'Failed to load entry' });
    if (!row) throw new Error('Entry not found.');
    if (row.status !== 'pending') return false;

    const { data, error } = await supabase.rpc('finance_reject_entry', {
        p_entry_id: entryId,
        p_approver_id: approverUserId,
        p_reason: why,
    });
    handleSupabaseError({ error, message: 'Failed to reject entry' });
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId });
    return Number(data ?? 0) > 0;
}

export const ENTRY_DECIDED_WORDS = 'An officer already decided this one, so it can no longer be withdrawn.';
export const ENTRY_WITHDRAWN_WORDS = 'You already withdrew this one.';

/**
 * A member takes back their own pending deposit or withdrawal request (`isOwnMoneyRequest`: they made it and it names
 * them). Anyone else's entry, a module's, another org's and none at all are the one 404. It goes through the desk's own
 * finance_reject_entry with a fixed reason, so the ledger stays append-only and a crossing verdict is settled by that
 * function's UPDATE on `pending`: whichever lands second changes nothing, and here that is answered in words. Answers the
 * row's own id, never the text sent (a uuid matches in either case; the owed notice's source id does not).
 */
export async function withdrawOwnLedgerEntry(organizationId: string, memberId: number, entryId: unknown): Promise<string> {
    if (!organizationId) throw new Error('withdrawOwnLedgerEntry: organizationId is required');
    if (!isPositiveId(memberId)) throw new Error('withdrawOwnLedgerEntry: memberId is required');
    if (typeof entryId !== 'string' || !UUID_RE.test(entryId)) throw recordGoneDenial(organizationId);
    const read = async () => {
        const { data, error } = await supabase.from('treasury_ledger_entries')
            .select('id, status, entry_type, source, related_entry_id, transfer_group_id, created_by_user_id, counterparty_user_id, approved_by_user_id')
            .eq('id', entryId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to load entry' });
        return data;
    };
    const decided = (row: Awaited<ReturnType<typeof read>>): RenderableDenial => {
        const own = row?.status === 'rejected' && row.approved_by_user_id === memberId;
        return refusedDenial(own ? ENTRY_WITHDRAWN_WORDS : ENTRY_DECIDED_WORDS, {
            auditEvent: 'finance.withdraw_entry.refused', httpStatus: 409, clientCode: 'ENTRY_DECIDED', fields: { organizationId, entryId },
        });
    };
    const row = await read();
    const own = row !== null && row.created_by_user_id === memberId && isOwnMoneyRequest({
        entryType: row.entry_type, source: row.source, relatedEntryId: row.related_entry_id, transferGroupId: row.transfer_group_id,
        createdByUserId: row.created_by_user_id, counterpartyUserId: row.counterparty_user_id,
    });
    if (!own) throw recordGoneDenial(organizationId, { entryId });
    if (row.status !== 'pending') throw decided(row);

    const { data, error } = await supabase.rpc('finance_reject_entry', {
        p_entry_id: row.id,
        p_approver_id: memberId,
        p_reason: MEMBER_WITHDRAWAL_NOTE,
    });
    handleSupabaseError({ error, message: 'Failed to withdraw entry' });
    if (Number(data ?? 0) === 0) throw decided(await read());
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: row.id });
    return row.id;
}

/** 010's refusal (P0001 `ledger_reversal_final`) to reverse the correction of an op payout or a claim. */
function isReversalFinalError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001' && /ledger_reversal_final/.test(error.message ?? '');
}

export const STATEMENT_CORRECTION_FINAL_WORDS = "A statement's correction can't be reversed. File a new statement instead.";

/** 041's refusal (P0001 `statement_correction_final`) to reverse the correction a treasury statement wrote. */
function isStatementCorrectionFinalError(error: { code?: string; message?: string } | null | undefined): boolean {
    return !!error && error.code === 'P0001' && /statement_correction_final/.test(error.message ?? '');
}

/**
 * Reverse a previously-confirmed entry. Creates a compensating adjustment
 * row (opposite sign, immediately confirmed) and flips the original to
 * 'reversed'. Tenant scope enforced before invoking the PL/pgSQL function.
 * Returns the new adjustment entry's id.
 */
export async function reverseLedgerEntry(
    organizationId: string,
    actorUserId: number,
    entryId: string,
    reason: string,
): Promise<string> {
    // The reason becomes the correction's notes — refused past its bound.
    const why = boundedText(reason, LEDGER_NOTE_MAX, `Keep the reason under ${LEDGER_NOTE_MAX} characters.`) ?? '';
    const { data: row, error: scopeErr } = await supabase.from('treasury_ledger_entries')
        .select('id, status, account_id, entry_type')
        .eq('id', entryId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: scopeErr, message: 'Failed to load entry' });
    if (!row) throw new Error('Entry not found.');
    // A transfer is two legs under one group id. Reversing one leg alone would leave the
    // other standing and the org's total held moved by money that never left or arrived.
    if (row.entry_type === 'transfer') {
        throw new RenderableDenial('A transfer is corrected with a transfer back.', {
            auditEvent: 'finance.reverse.transfer_leg_refused',
            outcome: 'refused',
            clientCode: 'TRANSFER_LEG',
            httpStatus: 409,
            fields: { organizationId, entryId },
        });
    }
    const alreadyReversed = () => new RenderableDenial(ALREADY_REVERSED_WORDS, {
        auditEvent: 'finance.reverse.refused',
        outcome: 'refused',
        clientCode: 'ALREADY_REVERSED',
        httpStatus: 409,
        fields: { organizationId, entryId },
    });
    if (row.status === 'reversed') throw alreadyReversed();
    if (row.status !== 'confirmed') throw new Error('Only confirmed entries may be reversed.');
    await assertAccountBookable(organizationId, row.account_id, entryId);

    const { data, error } = await supabase.rpc('finance_reverse_entry', {
        p_entry_id: entryId,
        p_actor_id: actorUserId,
        p_reason: why,
    });
    // The correction of an operation payout or of a receivable's claim is final. 010's after-status
    // trigger refuses reversing it and the whole reversal rolls back: un-reversing would book the
    // money again while the paid mark or the receivable stayed where the first one left it.
    if (isReversalFinalError(error)) {
        throw new RenderableDenial("This correction can't be reversed.", {
            auditEvent: 'finance.reverse.final_refused',
            outcome: 'refused',
            clientCode: 'REVERSAL_FINAL',
            httpStatus: 409,
            fields: { organizationId, entryId },
        });
    }
    // 041: a treasury statement's correction is final (P0001 `statement_correction_final`, nothing written): the
    // next statement corrects it, so the alt's last statement always names what the ledger holds.
    if (isStatementCorrectionFinalError(error)) {
        throw new RenderableDenial(STATEMENT_CORRECTION_FINAL_WORDS, {
            auditEvent: 'finance.reverse.statement_correction_refused',
            outcome: 'refused',
            clientCode: 'STATEMENT_CORRECTION_FINAL',
            httpStatus: 409,
            fields: { organizationId, entryId },
        });
    }
    if (isAccountArchivedError(error)) throw accountArchivedDenial(organizationId, row.account_id, entryId);
    // The same reversal sent many times at once: the first reversed it, the rest find it no longer confirmed.
    if (isAlreadyReversedError(error)) throw alreadyReversed();
    if (isBalanceCeilingError(error)) throw balanceCeilingDenial({ organizationId, entryId, accountId: row.account_id });
    handleSupabaseError({ error, message: 'Failed to reverse entry' });
    const newEntryId = String(data);
    // Two ledger emits: the ORIGINAL flips confirmed→reversed AND the RPC
    // inserts a NEW compensating adjustment row (previously never broadcast —
    // live ledgers showed a reversed entry with no offsetting line until a
    // full refetch).
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId });
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: newEntryId });
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: row.account_id });
    return newEntryId;
}

export interface AdjustmentInput {
    accountId: number;
    amount: number;    // signed
    reason: unknown;
    counterpartyText?: unknown;
    /** Minted by the dialog when it opens and re-sent on every retry: it becomes the entry's id, so one opening is written once. None only from openTreasury, which runs once. */
    requestId?: unknown;
}

/** An adjustment as it is asked for, checked. */
interface AskedAdjustment { accountId: number; amount: number; reason: string; counterpartyText: string | null }

/** A request id that already went on another entry, or an adjustment another opening is finishing: never written again. */
function adjustmentAlreadySent(organizationId: string, accountId: number): RenderableDenial {
    return new RenderableDenial('This adjustment was already sent. Look at the ledger before recording another.', {
        auditEvent: 'finance.adjustment.refused',
        outcome: 'refused',
        clientCode: 'ADJUSTMENT_DONE',
        httpStatus: 409,
        fields: { organizationId, accountId },
    });
}

export const ADJUSTMENT_ALREADY_RECORDED = 'This adjustment was already recorded.';

/** recordAdjustment's answer: the entry as it stands; when an earlier call under the same request id finished it, said so. */
export type AdjustmentAnswer = LedgerEntry & { alreadyRecorded?: true; words?: string };

/**
 * The entry this very request wrote or finished before, or null: the one under its id, or the one finished under it. One
 * that says anything else, or that was refused or reversed since, is refused as already sent.
 */
async function adjustmentSentBefore(organizationId: string, actorUserId: number, requestId: string, asked: AskedAdjustment): Promise<{ id: string; status: string } | null> {
    // requestId passed UUID_RE, so it is safe inside the filter.
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .select('id, account_id, entry_type, category, amount, notes, counterparty_text, created_by_user_id, status')
        .eq('organization_id', organizationId)
        .or(`id.eq.${requestId},finished_request_id.eq.${requestId}`)
        .limit(2);
    handleSupabaseError({ error, message: 'Failed to check the adjustment' });
    const rows = data ?? [];
    if (rows.length === 0) return null;
    const same = rows.find((r) => r.entry_type === 'adjustment' && r.category === 'correction' && r.account_id === asked.accountId
        && Number(r.amount) === asked.amount && r.notes === asked.reason && (r.counterparty_text ?? null) === asked.counterpartyText
        && r.created_by_user_id === actorUserId && (r.status === 'pending' || r.status === 'confirmed'));
    if (same) return { id: same.id, status: same.status };
    throw adjustmentAlreadySent(organizationId, asked.accountId);
}

/**
 * A press that finishes another opening's waiting adjustment takes it under its own request id first, so a retry of this press
 * finds it (adjustmentSentBefore) whatever became of this answer. Taken only while it waits and no other opening's press has
 * taken it (its own id, written at its insert, is not a press that finished it). A request id that already finished an entry
 * meets 062's index: that entry is this request's answer. One another press took is never finished or written again here.
 */
async function claimWaitingAdjustment(organizationId: string, actorUserId: number, requestId: string, waiting: { id: string; status: string }, asked: AskedAdjustment): Promise<{ id: string; status: string }> {
    const { data, error } = await supabase.from('treasury_ledger_entries')
        .update({ finished_request_id: requestId })
        .eq('id', waiting.id)
        .eq('organization_id', organizationId)
        .eq('status', 'pending')
        .or(`finished_request_id.is.null,finished_request_id.eq.${waiting.id},finished_request_id.eq.${requestId}`)
        .select('id, status');
    if (error && error.code !== '23505') {
        // Nothing is applied; what landed of the claim is read by the next press under this request id.
        log.error('adjustment: a waiting entry could not be taken', { organizationId, entryId: waiting.id, code: error.code ?? null });
        throw new AdjustmentApplyRefused(undefined, { cause: error });
    }
    const taken = error ? undefined : (data ?? [])[0];
    if (taken) return { id: taken.id, status: taken.status };
    // Taken by nothing here: this request finished another entry (23505), or the same request took and applied this one
    // meanwhile; else it is another press's, or the desk dealt with it.
    const mine = await adjustmentSentBefore(organizationId, actorUserId, requestId, asked);
    if (mine) return mine;
    throw adjustmentAlreadySent(organizationId, asked.accountId);
}

/**
 * An adjustment whose apply never came back (a crash, a failed call) still waits, in the same officer's words: the next call
 * finishes it, and never writes a second one beside it. Anything else waiting stays on the desk, where it is approved or
 * refused by hand.
 */
async function waitingAdjustment(organizationId: string, actorUserId: number, asked: AskedAdjustment): Promise<{ id: string; status: string } | null> {
    let unfinished = supabase.from('treasury_ledger_entries')
        .select('id, status')
        .eq('organization_id', organizationId)
        .eq('account_id', asked.accountId)
        .eq('entry_type', 'adjustment')
        .eq('status', 'pending')
        .eq('category', 'correction')
        .eq('amount', asked.amount)
        .eq('notes', asked.reason)
        .eq('created_by_user_id', actorUserId)
        .is('related_entry_id', null);
    unfinished = asked.counterpartyText === null ? unfinished.is('counterparty_text', null) : unfinished.eq('counterparty_text', asked.counterpartyText);
    const { data, error } = await unfinished.order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1);
    handleSupabaseError({ error, message: 'Failed to read the adjustments that wait' });
    return data?.[0] ? { id: data[0].id, status: data[0].status } : null;
}

/** What an adjustment stands at: read from the entry, never taken from an answer that was lost. Read twice, then said so. */
async function adjustmentAsItStands(organizationId: string, entryId: string): Promise<LedgerEntry> {
    const entry = await getLedgerEntry(organizationId, entryId)
        .catch(() => getLedgerEntry(organizationId, entryId))
        .catch((err: unknown) => {
            log.error('adjustment: what became of it could not be read', { organizationId, entryId, err });
            throw new Error(ADJUSTMENT_UNREAD, { cause: err });
        });
    if (!entry) throw new Error('Adjustment disappeared after creation.');
    return entry;
}

/**
 * Officer-written direct entry that skips the pending/confirm flow. Used
 * for corrections, one-off payouts, or seeding initial balances on an
 * existing real-world account. Applied immediately via the same approve
 * function path to keep balance_cached in lockstep. One request id is one
 * entry: sent again (a lost answer, two presses at once) it is finished or
 * answered, and what it came to is read from the entry.
 */
export async function recordAdjustment(
    organizationId: string,
    actorUserId: number,
    input: AdjustmentInput,
): Promise<AdjustmentAnswer> {
    if (!organizationId) throw new Error('recordAdjustment: organizationId is required');
    const amount = input.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount === 0) {
        throw new Error('Enter the adjustment as a whole number of aUEC, not zero.');
    }
    const reason = boundedText(input.reason, LEDGER_NOTE_MAX, `Keep the reason under ${LEDGER_NOTE_MAX} characters.`);
    if (!reason) throw new Error('Say why the balance is being adjusted.');
    const counterpartyText = boundedText(input.counterpartyText, LEDGER_COUNTERPARTY_TEXT_MAX, `Keep the name under ${LEDGER_COUNTERPARTY_TEXT_MAX} characters.`);
    const requestId = input.requestId ?? null;
    if (requestId !== null && (typeof requestId !== 'string' || !UUID_RE.test(requestId))) {
        throw new Error('That adjustment could not be sent. Open it again and retry.');
    }
    const asked: AskedAdjustment = { accountId: input.accountId, amount, reason, counterpartyText };

    // This request, sent before: what it wrote or finished is finished or answered, whatever became of the account since.
    let row = requestId === null ? null : await adjustmentSentBefore(organizationId, actorUserId, requestId, asked);
    // Finished before this call (an earlier answer lost), it is answered as already recorded.
    let finishedBefore = row?.status === 'confirmed';
    if (!row) {
        // An archived account that still holds money (v15 archived them with a balance) takes ONE adjustment: the
        // write-off that brings it to exactly zero. Every other adjustment on one is refused below.
        const archived = await archivedAccountOf(organizationId, input.accountId);
        if (archived && archived.balance !== 0) {
            return writeOffArchivedBalance(organizationId, actorUserId, archived, amount, reason, counterpartyText);
        }
        await assertAccountOpenInOrg(organizationId, input.accountId);
        row = await waitingAdjustment(organizationId, actorUserId, asked);
        if (row && requestId !== null) {
            row = await claimWaitingAdjustment(organizationId, actorUserId, requestId, row, asked);
            finishedBefore = row.status === 'confirmed';
        }
    }
    if (!row) {
        // Insert as pending then approve, so the balance mutation happens inside the same
        // locked-transaction path as normal deposits. An adjustment is always a CORRECTION — the one
        // category that goes either way.
        const { data: inserted, error: insErr } = await supabase.from('treasury_ledger_entries')
            .insert({
                // The request id is the entry's id and the request it is finished under, from its insert (062's index
                // refuses a second entry under it, even beside one another press finished under it).
                ...(requestId === null ? {} : { id: requestId, finished_request_id: requestId }),
                organization_id: organizationId,
                account_id: input.accountId,
                entry_type: 'adjustment',
                amount,
                status: 'pending',
                notes: reason,
                counterparty_text: counterpartyText,
                category: 'correction',
                created_by_user_id: actorUserId,
            })
            .select('id, status')
            .single();
        if (isAccountArchivedError(insErr)) throw accountArchivedDenial(organizationId, input.accountId);
        // The same request sent twice at once, or finished under it meanwhile (062's index): the other wrote or finished it,
        // and this one finishes or answers the same entry, never as a failure.
        if (insErr?.code === '23505' && requestId !== null) {
            row = await adjustmentSentBefore(organizationId, actorUserId, requestId, asked);
            finishedBefore = row?.status === 'confirmed';
            // A clash no row of this organisation explains (the id is taken by an entry elsewhere): the same words as an
            // id already used here, so the answer never tells whether an id exists in another organisation (money look LOW 1).
            if (!row) throw adjustmentAlreadySent(organizationId, input.accountId);
        }
        if (!row) {
            // Failed short of the database (no SQLSTATE): the entry may land yet, so it is that class, in the same words.
            if (insErr && !hasSqlState(insErr)) {
                log.error('Failed to create adjustment', { organizationId, code: insErr.code ?? null });
                throw new AdjustmentInsertUnanswered(undefined, { cause: insErr });
            }
            handleSupabaseError({ error: insErr, message: 'Failed to create adjustment' });
            if (!inserted) throw new Error('Adjustment insert returned no row.');
            row = { id: inserted.id, status: inserted.status };
        }
    }

    if (row.status === 'pending') {
        // The entry is written and not yet applied: a failed check here leaves it waiting on the desk, so it is that class.
        // A refusal in words (an archived account) keeps its own.
        try {
            await assertAccountBookable(organizationId, input.accountId, row.id);
        } catch (err) {
            if (err instanceof SecurityDenial) throw err;
            throw new AdjustmentApplyRefused(isOpaqueServerError(err) ? undefined : (err as Error).message, { cause: err });
        }
        const { data: approved, error: approveErr } = await supabase.rpc('finance_approve_entry', {
            p_entry_id: row.id,
            p_approver_id: actorUserId,
        });
        // 0: no longer waiting, so another call (the same request sent twice at once) applied it.
        if (!approveErr && Number(approved ?? 0) === 0) finishedBefore = true;
        // 063's ceiling: the apply rolled back whole, the entry still waits on the desk.
        if (isBalanceCeilingError(approveErr)) throw balanceCeilingDenial({ organizationId, entryId: row.id, accountId: input.accountId });
        // A failed answer is not a failed apply: only an entry that still waits is one, and only where the database refused
        // it. One that failed short of the database (no SQLSTATE) may land yet, so nobody is told it was not recorded.
        if (approveErr && (await adjustmentAsItStands(organizationId, row.id)).status === 'pending') {
            if (!/^[0-9A-Z]{5}$/.test(String(approveErr.code ?? ''))) {
                log.error('adjustment: its apply may land yet', { organizationId, entryId: row.id, code: approveErr.code ?? null });
                throw new Error(ADJUSTMENT_UNREAD, { cause: approveErr });
            }
            log.error('Failed to apply adjustment', { err: approveErr });
            throw new AdjustmentApplyRefused();
        }
    }

    const final = await adjustmentAsItStands(organizationId, row.id);
    // Approved by this call or by another that finished it; refused at the desk meanwhile is not applied.
    if (final.status !== 'confirmed') throw new Error('The adjustment was not applied. Look at it in the ledger.');
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId: row.id });
    // id-ful: the adjustment moved balance_cached on exactly this account.
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: input.accountId });
    return finishedBefore ? { ...final, alreadyRecorded: true, words: ADJUSTMENT_ALREADY_RECORDED } : final;
}

// ---------------------------------------------------------------------------
// An archived account that still holds money. The archive rule keeps money off an archived account today
// (updateTreasuryAccount), but v15 archived accounts with a balance, and that money is still counted in what the treasury
// holds. It leaves by ONE signed ledger entry in ONE call (025, finance_clear_archived_balance), never by a delete (the
// ledger is append-only and its rows name the account): moved whole into an active account (transferFunds), or written
// off to zero with a reason (recordAdjustment). The function locks the account, compares the balance the caller
// previewed, refuses while anything waits on it, writes the legs or the correction and leaves the account archived at
// zero; it opens nothing to anyone else on the way. Nothing else is ever booked onto an archived account.
// ---------------------------------------------------------------------------

/** The account when it is this org's and archived; null otherwise (the caller's own checks then speak). */
async function archivedAccountOf(organizationId: string, accountId: unknown): Promise<{ id: number; balance: number } | null> {
    if (typeof accountId !== 'number' || !Number.isSafeInteger(accountId) || accountId <= 0) return null;
    const { data, error } = await supabase.from('treasury_accounts')
        .select('id, is_active, balance_cached')
        .eq('id', accountId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the account' });
    if (!data || data.is_active !== false) return null;
    return { id: accountId, balance: Number(data.balance_cached ?? 0) };
}

/** The words for an archived account's balance that moved, or that something waits on, while it was being cleared. */
export const ARCHIVED_BALANCE_WORDS = Object.freeze({
    changed: "That account's balance changed. Open it again.",
    waiting: "Clear what's waiting on it first.",
});

function archivedBalanceRefused(organizationId: string, accountId: number, why: keyof typeof ARCHIVED_BALANCE_WORDS): RenderableDenial {
    return new RenderableDenial(ARCHIVED_BALANCE_WORDS[why], {
        auditEvent: 'finance.account.archived_balance_refused',
        outcome: 'refused',
        clientCode: why === 'waiting' ? 'ACCOUNT_NOT_EMPTY' : 'ARCHIVED_BALANCE_CHANGED',
        httpStatus: 409,
        fields: { organizationId, accountId },
    });
}

/** What finance_clear_archived_balance answers (025). It writes nothing unless it answers moved or written_off. */
type ClearOutcome = 'moved' | 'written_off' | 'changed' | 'waiting' | 'not_archived' | 'missing' | 'refused';
const CLEAR_OUTCOMES: readonly ClearOutcome[] = ['moved', 'written_off', 'changed', 'waiting', 'not_archived', 'missing', 'refused'];

/** The one call that clears an archived account: `to` moves the balance there, none writes it off. A failed call throws. */
async function clearArchivedBalance(
    organizationId: string,
    actorUserId: number,
    accountId: number,
    balance: number,
    to: number | null,
    reason: string,
    counterpartyText: string | null,
    requestId: string | null,
): Promise<{ outcome: ClearOutcome; entryId: string | null }> {
    const { data, error } = await supabase.rpc('finance_clear_archived_balance', {
        p_org: organizationId,
        p_actor: actorUserId,
        p_account: accountId,
        p_balance: balance,
        p_to: to,
        p_reason: reason,
        p_counterparty: counterpartyText,
        p_request: requestId,
    });
    // 063's ceiling: a balance moved onto an account it would take past the largest it can hold; nothing written.
    if (isBalanceCeilingError(error)) throw balanceCeilingDenial({ organizationId, accountId: to ?? accountId });
    handleSupabaseError({ error, message: 'Failed to clear the account' });
    const row = (Array.isArray(data) ? data[0] : data) as { outcome?: unknown; entry_id?: unknown } | null | undefined;
    const outcome = CLEAR_OUTCOMES.find((o) => o === row?.outcome) ?? 'refused';
    return { outcome, entryId: typeof row?.entry_id === 'string' ? row.entry_id : null };
}

/** The refusals the two clearings share, in words (the balance the dialog showed is not the account's; something waits). */
function clearRefusal(organizationId: string, accountId: number, outcome: ClearOutcome): RenderableDenial | null {
    if (outcome === 'changed' || outcome === 'not_archived') return archivedBalanceRefused(organizationId, accountId, 'changed');
    if (outcome === 'waiting') return archivedBalanceRefused(organizationId, accountId, 'waiting');
    return null;
}

/**
 * Write an archived account's balance off to zero: ONE confirmed CORRECTION of exactly −balance, with its reason, in one
 * call. Refused (409, nothing written) unless the amount is exactly −balance as the database holds it, and nothing waits
 * on the account. Two write-offs, or a write-off and a move, at once: the second finds the account at zero (changed).
 */
async function writeOffArchivedBalance(
    organizationId: string,
    actorUserId: number,
    account: { id: number; balance: number },
    amount: number,
    reason: string,
    counterpartyText: string | null,
): Promise<LedgerEntry> {
    const { outcome, entryId } = await clearArchivedBalance(organizationId, actorUserId, account.id, -amount, null, reason, counterpartyText, null);
    const refused = clearRefusal(organizationId, account.id, outcome);
    if (refused) throw refused;
    if (outcome !== 'written_off' || !entryId) throw new Error('Failed to apply adjustment');
    const final = await getLedgerEntry(organizationId, entryId);
    if (!final) throw new Error('Adjustment disappeared after creation.');
    broadcastToOrg(organizationId, 'finances:ledger_update', { entryId });
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: account.id });
    return final;
}

// ---------------------------------------------------------------------------
// Transfers — two confirmed legs under one group id, written by the
// finance_transfer SQL function with both accounts locked in id order.
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSFER_REASON_MAX = 500;
const isPositiveId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export interface TransferInput {
    fromAccountId: number;
    toAccountId: number;
    amount: number;
    reason: string;
    /**
     * Minted by the transfer dialog when it opens and re-sent on every retry: it becomes the
     * transfer's group id, so a double click or a retried request moves the money once.
     */
    requestId: string;
}

/** Whether this org already holds transfer legs under the request id (the request went through before). */
async function transferLegsExist(organizationId: string, requestId: string): Promise<boolean> {
    const { data: legs, error: legErr } = await supabase.from('treasury_ledger_entries')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('entry_type', 'transfer')
        .eq('transfer_group_id', requestId)
        .limit(1);
    handleSupabaseError({ error: legErr, message: 'Failed to check the transfer' });
    return (legs ?? []).length > 0;
}

/**
 * Move money between two of the org's own accounts. Needs no approval: no aUEC leaves the org, so there is nothing
 * to verify in-game. The SQL function refuses — returning NULL and writing nothing — when either account is not the
 * org's or is archived, or the source's balance does not cover it; a replay of the same request returns the same
 * group id without moving money again, and a request id already spent on other figures is refused as already made
 * (TRANSFER_DONE). The one exception is an archived account that still holds money: its WHOLE balance moves out into
 * an active account in one call (finance_clear_archived_balance, 025), and nothing less. It notifies nobody.
 */
export async function transferFunds(
    organizationId: string,
    actorUserId: number,
    input: TransferInput,
): Promise<{ groupId: string }> {
    if (!organizationId) throw new Error('transferFunds: organizationId is required');
    if (!isPositiveId(actorUserId)) throw new Error('transferFunds: actorUserId is required');
    const { fromAccountId, toAccountId, amount, requestId } = input;
    if (typeof requestId !== 'string' || !UUID_RE.test(requestId)) {
        throw new Error('That transfer could not be sent. Open it again and retry.');
    }
    if (!isPositiveId(fromAccountId) || !isPositiveId(toAccountId)) throw new Error('Pick both accounts.');
    if (fromAccountId === toAccountId) throw new Error('Pick two different accounts.');
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
        throw new Error('Enter a whole number of aUEC above zero.');
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason) throw new Error('Give a reason for the transfer.');
    if (reason.length > TRANSFER_REASON_MAX) throw new Error(`Keep the reason under ${TRANSFER_REASON_MAX} characters.`);

    // Both ids are client-supplied targets: assert them in-org before the RPC sees them.
    await assertAccountInOrg(organizationId, fromAccountId);
    await assertAccountInOrg(organizationId, toAccountId);

    const call = async () => supabase.rpc('finance_transfer', {
        p_org: organizationId,
        p_actor: actorUserId,
        p_from: fromAccountId,
        p_to: toAccountId,
        p_amount: amount,
        p_reason: reason,
        p_request: requestId,
    });
    // Out of an archived account that still holds money: its whole balance, once, in one call (025). A retry of a move
    // that went through is answered by the function itself, before any account check.
    const archivedFrom = await archivedAccountOf(organizationId, fromAccountId);
    let data: unknown;
    if (archivedFrom) {
        const { outcome } = await clearArchivedBalance(organizationId, actorUserId, fromAccountId, amount, toAccountId, reason, null, requestId);
        const refused = clearRefusal(organizationId, fromAccountId, outcome);
        if (refused) throw refused;
        data = outcome === 'moved' ? requestId : null;
    } else {
        const moved = await call();
        // 063's ceiling: the transfer rolls back whole.
        if (isBalanceCeilingError(moved.error)) throw balanceCeilingDenial({ organizationId, fromAccountId, toAccountId });
        handleSupabaseError({ error: moved.error, message: 'Failed to move funds' });
        data = moved.data;
    }
    // NULL is a refusal, never a success: nothing was written.
    if (typeof data !== 'string' || !data) {
        // 010 answers a replay of the same transfer with its id before any other check, so a NULL
        // while legs already sit under this request id means the request went through earlier with
        // other figures (a lost response, then an edited amount). Saying so stops the member opening
        // a new dialog, whose new request id would move the money a second time.
        if (await transferLegsExist(organizationId, requestId)) {
            throw new RenderableDenial('This transfer was already made.', {
                auditEvent: 'finance.transfer.refused',
                outcome: 'refused',
                clientCode: 'TRANSFER_DONE',
                httpStatus: 409,
                fields: { organizationId, fromAccountId, toAccountId },
            });
        }
        throw new RenderableDenial('That transfer could not be made. Check both accounts are active and the balance covers it.', {
            auditEvent: 'finance.transfer.refused',
            outcome: 'refused',
            clientCode: 'TRANSFER_REFUSED',
            httpStatus: 409,
            fields: { organizationId, fromAccountId, toAccountId },
        });
    }
    // ONE ledger signal for the pair (the client refetches the bundle on a group id) and one
    // id-ful account signal per touched account.
    broadcastToOrg(organizationId, 'finances:ledger_update', { groupId: data });
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: fromAccountId });
    broadcastToOrg(organizationId, 'finances:account_update', { accountId: toAccountId });
    return { groupId: data };
}

// ---------------------------------------------------------------------------
// Overview — powers the first tab
// ---------------------------------------------------------------------------

/** The overview's five figures (finance_overview_stats): what waits on the desk and the thirty-day net. */
export interface OverviewFigures {
    pendingDepositsCount: number;
    pendingDepositsAmount: number;
    pendingWithdrawalsCount: number;
    pendingWithdrawalsAmount: number;
    thirtyDayNet: number;
}

/** The overview's recent entries: the newest this many of the ledger, in the ledger's own order. */
export const OVERVIEW_RECENT_ENTRIES = 10;

/**
 * The five figures. Single SQL aggregate (finance_overview_stats) instead of fetching every pending + every 30-day-confirmed
 * ledger row and summing in JS — that egress + JS cost scaled with ledger volume even though only five numbers are
 * displayed. Falls back to the JS aggregation when the function isn't migrated yet (deploy-safe). A read that failed throws.
 */
export async function readOverviewFigures(organizationId: string): Promise<OverviewFigures> {
    if (!organizationId) throw new Error('readOverviewFigures: organizationId is required');
    let pendingDepositsCount = 0;
    let pendingDepositsAmount = 0;
    let pendingWithdrawalsCount = 0;
    let pendingWithdrawalsAmount = 0;
    let thirtyDayNet: number;

    const { data: stats, error: statErr } = await supabase.rpc('finance_overview_stats', { p_org_id: organizationId });
    if (statErr && !isMissingFunction(statErr)) handleSupabaseError({ error: statErr, message: 'Failed to load the treasury figures' });
    const statRow = !statErr && Array.isArray(stats) ? stats[0] as Record<string, unknown> | undefined : undefined;
    if (statRow) {
        pendingDepositsCount = Number(statRow.pending_deposits_count) || 0;
        pendingDepositsAmount = Number(statRow.pending_deposits_amount) || 0;
        pendingWithdrawalsCount = Number(statRow.pending_withdrawals_count) || 0;
        pendingWithdrawalsAmount = Number(statRow.pending_withdrawals_amount) || 0;
        thirtyDayNet = Number(statRow.thirty_day_net) || 0;
    } else {
        // Fallback (function not migrated → PGRST202/42883, or table missing → 42P01):
        // aggregate the rows in JS, with the SAME rules as 010's finance_overview_stats —
        // bounded + ordered so the deploy-window path can't become an unbounded
        // whole-ledger scan on every overview load.
        //   - a pending PAYOUT is money going out, like a withdrawal (a settlement writes
        //     one per payee; leaving them out hid them from the Requests badge);
        //   - the thirty-day net sums the BOOKED set, {confirmed, reversed}: a reversal
        //     leaves its original booked beside the compensating −x row, so counting
        //     'confirmed' alone reported a reversal as money that never came in;
        //   - windowed on approved_at (when the money was booked), not created_at.
        const { data: pendingRows, error: pErr } = await supabase.from('treasury_ledger_entries')
            .select('entry_type, amount')
            .eq('organization_id', organizationId)
            .eq('status', 'pending')
            .order('created_at', { ascending: false })
            .limit(MAX_OVERVIEW_SCAN);
        if (pErr && pErr.code !== '42P01') handleSupabaseError({ error: pErr, message: 'Failed to load pending totals' });
        if ((pendingRows ?? []).length >= MAX_OVERVIEW_SCAN) throw new Error('Too many pending entries to total here.');
        for (const r of pendingRows || []) {
            const amt = Math.abs(Number(r.amount));
            if (r.entry_type === 'deposit') {
                pendingDepositsCount += 1;
                pendingDepositsAmount += amt;
            } else if (r.entry_type === 'withdrawal' || r.entry_type === 'payout') {
                pendingWithdrawalsCount += 1;
                pendingWithdrawalsAmount += amt;
            }
        }
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const { data: recentBooked, error: bErr } = await supabase.from('treasury_ledger_entries')
            .select('amount')
            .eq('organization_id', organizationId)
            .in('status', [...LEDGER_BOOKED_STATUSES])
            .gte('approved_at', thirtyDaysAgo)
            .order('approved_at', { ascending: false })
            .limit(MAX_OVERVIEW_SCAN);
        // A read that failed is never a net of 0 — it throws, and the overview says it could not load.
        handleSupabaseError({ error: bErr, message: 'Failed to load the 30-day net' });
        if ((recentBooked ?? []).length >= MAX_OVERVIEW_SCAN) throw new Error('Too many entries in the last 30 days to total here.');
        thirtyDayNet = (recentBooked || []).reduce((s: number, r: { amount: number }) => s + Number(r.amount), 0);
    }
    return { pendingDepositsCount, pendingDepositsAmount, pendingWithdrawalsCount, pendingWithdrawalsAmount, thirtyDayNet };
}

/**
 * The overview from reads already made: the accounts, the figures, and the newest entries ALREADY REDACTED for its viewer
 * (newest first, the ledger's order; the first OVERVIEW_RECENT_ENTRIES are kept). The finances bundle builds it from its own
 * accounts and its own redacted page (lib/db/financesBundle.ts), so nothing is read twice.
 */
export function overviewOf(accounts: TreasuryAccount[], figures: OverviewFigures, newestRedacted: readonly LedgerEntry[]): FinancesOverview {
    return {
        accounts,
        // EVERY account's balance — an archived account's money is still held, and an archive can no longer leave one
        // holding any (updateTreasuryAccount), so a legacy archive never drops money from the total.
        totalBalance: accounts.reduce((sum, a) => sum + a.balanceCached, 0),
        ...figures,
        recentEntries: newestRedacted.slice(0, OVERVIEW_RECENT_ENTRIES),
    };
}

/**
 * The overview tab. Response-only (the `finances_overview` subset, `finance:get_overview`), so it takes the VIEWER: its ten
 * recent entries go through the same per-viewer redaction as every other ledger response. Its three reads go together; the
 * bundle does not call it (it builds the same answer from its own reads, overviewOf).
 */
export async function getFinancesOverview(organizationId: string, viewer: LedgerViewer): Promise<FinancesOverview> {
    if (!organizationId) throw new Error('getFinancesOverview: organizationId is required');
    const [accounts, figures, recent] = await Promise.all([
        listTreasuryAccounts(organizationId),
        readOverviewFigures(organizationId),
        listLedgerEntries(organizationId, { limit: OVERVIEW_RECENT_ENTRIES }),
    ]);
    return overviewOf(accounts, figures, await redactLedgerForViewer(organizationId, recent, viewer));
}

// ---------------------------------------------------------------------------
// CSV export — returns string payload; no file storage involved.
// ---------------------------------------------------------------------------

export interface ExportLedgerOpts extends ListLedgerOpts {
    // Same FILTER shape as listLedgerEntries. Paging differs on purpose:
    //   * `limit`  is clamped to MAX_LEDGER_EXPORT_LIMIT, not MAX_LEDGER_LIMIT —
    //     this is the bulk path (the UI asks for 5000 and used to silently get 500).
    //   * `offset` is IGNORED: an export always starts at the newest matching entry,
    //     so a stale client offset cannot silently behead the file.
    /** The ledger search (`q` on the page), unchecked: parseLedgerSearch decides, and refuses in words. */
    search?: unknown;
}



/**
 * The ledger as a CSV file, for `viewer`. The rows go through the per-viewer redaction BEFORE the
 * file is built: a withheld row keeps its amount, category, status, account and dates and carries
 * no payee, op link, source id or batch id; under a counterparty filter a withheld row the viewer
 * is not party to is left out.
 */
export async function exportLedgerCsv(
    organizationId: string,
    viewer: LedgerViewer,
    opts: ExportLedgerOpts = {},
    /** Told whether the file stopped at its ceiling (the toast says so; the file's own notice row stays), and whether its search was partial. */
    outcome?: { truncated?: boolean; partial?: boolean },
): Promise<string> {
    // The export carries the ledger page's filters, so each is checked before it reaches a query; a filter that is not
    // one is refused, never dropped (a dropped filter would export more than the screen showed).
    if (opts.category !== undefined && !isLedgerCategoryFilter(opts.category)) throw new Error('Pick a category from the list.');
    if (opts.status !== undefined && opts.status !== 'open' && !isLedgerStatusFilter(opts.status)) throw new Error('Pick a status from the list.');
    const ceiling = Math.max(1, Math.min(
        MAX_LEDGER_EXPORT_LIMIT,
        Math.trunc(Number(opts.limit)) || MAX_LEDGER_EXPORT_LIMIT,
    ));

    // Paged, rather than one request for `ceiling` rows, for a specific reason: PostgREST enforces its own
    // server-side max-rows, so a single large request can come back SHORT with no error at all — which is exactly the
    // silent truncation this function exists to stop. Advancing by the rows actually received and stopping only on an
    // EMPTY page makes the read independent of that setting. One row past the ceiling is requested purely so "exactly
    // full" can be told apart from "there was more" — a truncation flag we can only report honestly if we can detect
    // it. "Export this view" is the view: where the ledger page reads in booking order (one account, Booked, no other
    // filter, every booked row on the account dated), the file's window and order run on the booking time too. The
    // same rule as getLedgerPage (lib/db/financePosition.ts), decided here from the filter alone. The search rides
    // the export as it rides the page: checked by the same rule, refused in words, and planned for this viewer, so
    // the file holds exactly the rows the screen's search found (lib/db/ledgerSearch.ts).
    const parsedSearch = parseLedgerSearch(opts.search);
    if ('problem' in parsedSearch) throw new Error(parsedSearch.message);
    const search = parsedSearch.q !== null ? await planLedgerSearch(organizationId, viewer, parsedSearch.q) : undefined;
    let booking = opts.accountId !== undefined && opts.status === 'booked' && opts.entryType === undefined
        && opts.category === undefined && opts.counterpartyUserId === undefined && search === undefined;
    if (booking) {
        const undated = await countExactly('booked entries with no booking time', () => supabase.from('treasury_ledger_entries')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('account_id', opts.accountId as number)
            .in('status', [...LEDGER_BOOKED_STATUSES])
            .is('approved_at', null));
        booking = undated === 0;
    }

    // One source of rows (the ledger, or the search's finance_ledger_search, 025), read a page at a time and only while
    // a row is needed: the read stops once one row past the ceiling is known.
    const rows = await mergeLedgerLegs([search], ceiling + 1, booking, async (s, want, offset) => {
        const { data, error } = await ledgerPageQuery(organizationId, opts, Math.min(LEDGER_EXPORT_PAGE, want), offset, booking, s);
        if (error && error.code === '42P01') return []; // migration not yet run — no ledger to export
        handleSupabaseError({ error, message: 'Failed to load ledger for export' });
        return (data || []) as unknown as LedgerRow[];
    });
    let truncated = false;
    if (rows.length > ceiling) {
        rows.splice(ceiling);
        truncated = true;
    }

    // A searched file is redacted on the search's own visibility decision, and the belt drops any matched row that still
    // came back withheld from a viewer who is not its payee (lib/db/ledgerSearch.ts): one decision per request.
    const redacted = await redactLedgerForViewer(organizationId, rows.map(toLedgerEntry), viewer, {
        counterpartyFiltered: Boolean(opts.counterpartyUserId),
        decided: search?.decision ?? null,
    });
    const belt = search ? dropWithheldMatches(organizationId, redacted, viewer.id) : { entries: redacted, dropped: 0 };
    const entries = belt.entries;
    const partial = search !== undefined && (search.partial || belt.dropped > 0);
    if (outcome && search) outcome.partial = partial;
    const header = [
        'created_at', 'account_id', 'entry_type', 'amount', 'status',
        'memo', 'counterparty_name', 'counterparty_text',
        'created_by', 'approved_by', 'approved_at', 'notes', 'entry_id',
        'category', 'source', 'source_id', 'operation_uuid', 'transfer_group_id',
    ];
    // csvDocument, not a hand-rolled `[header.join(',')]` plus per-row `.map(csvCell)`.
    // The per-cell helper is losable one column at a time and nothing notices: this
    // file has two csvCell call sites, so dropping one leaves the import used and
    // ESLint quiet. csvDocument takes whole rows and has no opt-out, and it defuses the
    // header too — hygiene here, since these headers are constants.
    const body: unknown[][] = entries.map(r => [
        r.createdAt,
        r.accountId,
        r.entryType,
        r.amount,
        r.withdrawnByMember ? 'withdrawn' : r.status,
        r.memo,
        r.counterparty?.name ?? '',
        r.counterpartyText,
        r.createdBy?.name ?? r.createdByUserId,
        r.approvedBy?.name ?? '',
        r.approvedAt,
        r.notes,
        r.id,
        r.category,
        r.source,
        r.sourceId,
        r.operationUuid,
        r.transferGroupId,
    ]);

    if (truncated) {
        // Undefined (not 'unknown') when there is no row to name: the disclosure then omits the
        // older-than sentence rather than printing a date it cannot stand behind.
        const oldestIncluded = entries[entries.length - 1]?.createdAt;
        log.warn('ledger CSV export hit its row ceiling — the file is a partial (newest-first) window', {
            organizationId,
            ceiling,
            exported: entries.length,
        });
        // NOT silent. The caller downloads this straight to disk and files it as the
        // ledger; a partial file that looks complete is the whole failure mode being
        // fixed here, so the truncation has to travel WITH the data, not just sit in a
        // server log the auditor will never see. Emitted as a full-width row so the
        // file stays rectangular through a spreadsheet import, and last so rows 1.N
        // stay a clean, parseable ledger. The same words the screen's Provenance line
        // prints for a capped list, so a reader who saw one recognises the other.
        const notice = new Array(header.length).fill('');
        // `remedy` names the control THIS export has (fromDate/toDate), not the kit's default.
        notice[0] = provenanceCsvRow({
            scope: 'partial', counted: entries.length, of: null, limit: ceiling, what: 'entries', oldest: oldestIncluded,
            remedy: 'Re-export with a narrower fromDate/toDate range to see the rest.',
        }) ?? '';
        body.push(notice);
    }
    if (partial && search) {
        // The same honesty for a search that could not reach every entry it may match: the file says so itself, so a
        // saved or forwarded copy never reads as the whole answer. Last, full width, like the ceiling's row.
        const notice = new Array(header.length).fill('');
        notice[0] = ledgerSearchPartialCsvRow(search.q);
        body.push(notice);
    }
    if (outcome) outcome.truncated = truncated;
    return csvDocument(header, body);
}

/** The searched file's own disclosure when its search was partial. */
export function ledgerSearchPartialCsvRow(q: string): string {
    return `Some entries could not be searched for “${q}”, so entries that match may be missing from this file.`;
}

/**
 * The newest `want` rows of the disjoint legs' union, newest first (the file's order), read lazily: a leg is read a page
 * at a time (`read(leg, want, offset)`, at most `want` rows, by offset in that order) and only when its head is needed,
 * and the merge stops once `want` rows are known. A leg is done only on an EMPTY page (a short page may be PostgREST's
 * own max-rows). Exported for its test.
 */
export async function mergeLedgerLegs<L, R extends { id: string; created_at?: string | null; approved_at?: string | null }>(
    legs: ReadonlyArray<L>,
    want: number,
    booking: boolean,
    read: (leg: L, want: number, offset: number) => Promise<R[]>,
): Promise<R[]> {
    const timeOf = (r: R) => String((booking ? r.approved_at : r.created_at) ?? '');
    const newer = (a: R, b: R) => compareNewestFirst({ time: timeOf(a), id: a.id }, { time: timeOf(b), id: b.id }) < 0;
    const cursors = legs.map((leg) => ({ leg, buf: [] as R[], at: 0, offset: 0, done: false }));
    const out: R[] = [];
    while (out.length < want) {
        for (const c of cursors) {
            if (c.at < c.buf.length || c.done) continue;
            const page = await read(c.leg, want - out.length, c.offset);
            if (page.length === 0) { c.done = true; continue; }
            c.buf = page;
            c.at = 0;
            c.offset += page.length;
        }
        let best: (typeof cursors)[number] | null = null;
        for (const c of cursors) {
            if (c.at >= c.buf.length) continue;
            if (best === null || newer(c.buf[c.at], best.buf[best.at])) best = c;
        }
        if (best === null) break;
        out.push(best.buf[best.at]);
        best.at += 1;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Reconciliation — on-demand drift detector. Safe to call nightly.
// ---------------------------------------------------------------------------

export interface BalanceDrift {
    accountId: number;
    cached: number;
    computed: number;
    delta: number;
}

export async function reconcileBalances(organizationId: string): Promise<BalanceDrift[]> {
    // p_org is the only boundary here: the RPC aggregates treasury_accounts and
    // the server's service-role key bypasses RLS, so an unscoped call would
    // return every tenant's drift rows.
    if (!organizationId) throw new Error('reconcileBalances: organizationId is required');
    const { data, error } = await supabase.rpc('finance_reconcile_balances', { p_org: organizationId });
    // A reconcile that could not run is NOT "no drift". A missing function or a missing table (42P01) used to
    // read as an empty list — the screen then said every account agreed. It refuses in words instead.
    if (error && (error.code === '42P01' || error.code === '42883' || error.code === 'PGRST202')) {
        throw new Error("The balances couldn't be checked: the treasury's database functions are missing.");
    }
    handleSupabaseError({ error, message: 'Failed to reconcile balances' });
    return (data || []).map((row: { account_id: number; cached: number; computed: number; delta: number }) => ({
        accountId: row.account_id,
        cached: Number(row.cached),
        computed: Number(row.computed),
        delta: Number(row.delta),
    }));
}
