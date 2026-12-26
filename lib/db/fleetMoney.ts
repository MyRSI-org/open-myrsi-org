/**
 * Fleet's ONE call site of the ledger spine.
 *
 * A repair closed with a cost above 0 proposes a charge on the treasury account fleet staff named: a PENDING withdrawal
 * (postLedgerEntry derives out ⇒ pending, never confirmed) with the desk's owed row (the spine's tellApprovers). It is a
 * proposal, not money, until the Finances desk approves it. The spine's own idempotency sees only LIVE lines (pending and
 * confirmed: readLiveSourceLine, uq_treasury_ledger_posted_out), so a rejected charge would post again: before posting, the
 * source pair ('fleet', 'repair:<id>') is read in EVERY status and nothing posts if any line exists; once it posts,
 * `charge_posted_at` is stamped and nothing posts again. Behind the read, the database holds one `repairs` line a repair in
 * every status (053, uq_treasury_ledger_fleet_repair_charge): a close and a send racing a desk reject between them cannot
 * post a second; the loser reads the line that landed. A failed post, or Finances off at the close, leaves the repair
 * closed and its charge "not sent", the only state Send it again (fleet:manage) is offered and accepted in. The charge's
 * state is read back by the source pair (readRepairCharges), never stored.
 *
 *   setRepairAccount fleet staff only, Finances on to name one (clearing it needs none): the account asserted
 *                         in this org (another org's or a malformed id: a SecurityDenial) and active (archived: refused in
 *                         words) before it is stored, on the version read; never once the charge is on the ledger.
 *   closeRepairAndCharge  fleetRepairs.closeRepair with the named account asserted again before its compare-and-set while
 *                         Finances is on, then the charge, which never fails the close (a failed post reads "not sent").
 *   sendRepairCharge      fleet staff: a closed repair with a cost whose charge was never sent; NO_ACCOUNT, CHARGE_SENT,
 *                         FINANCES_OFF in words; claimed on its version first, so two sends never post on one read.
 *   readRepairCharges     each repair's charge line (state and account) by the source pair, for the reads.
 *   readAccountNames, readActiveAccounts   the treasury accounts the reads name, strict.
 *
 * The note is "Repair · <model>": never the hull's own name or its owner. ESLint holds every other Fleet file off
 * lib/db/ledgerSpine.ts (v16/fleet-money-has-one-call-site; tests/fleetMoneyBan.test.ts).
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { postLedgerEntry, financesSwitchOn } from './ledgerSpine.js';
import { readExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { fleetManages, fleetRefusal } from './fleetFilters.js';
import { closeRepair, repairToAct, REPAIR_COLS, type RepairActor, type RepairRow } from './fleetRepairs.js';
import { repairChargeNote, repairChargeSourceId, repairChargeStateOf, repairHasCharge, type RepairChargeState } from '../fleet/repairs.js';
import { ACCOUNT_ARCHIVED_ASK_STAFF } from '../fleet/refusals.js';

const log = baseLog.child({ module: 'db.fleetMoney' });

/** The spine source of every Fleet line. */
const SOURCE = 'fleet' as const;
const WHO_NAMES = 'Only fleet staff can name the account a repair is paid from.';
const WHO_SENDS = 'Only fleet staff can send a repair’s charge.';
const ACCOUNT_NOT_FOUND = 'Treasury account does not belong to this organization.';
/** Treasury accounts one read of the active list holds; past it the list is unavailable. */
export const CHARGE_ACCOUNTS_READ_MAX = 1000;

/** Why a charge was not sent at the close (the screen says "Charge not sent"; the reason is for the closer). */
export type RepairChargeMiss = 'no_account' | 'finances_off' | 'failed';

/** The charge after a close: none (no cost above 0), or its state and, when not sent, why. */
export type RepairChargeOutcome = { state: null } | { state: RepairChargeState; reason: RepairChargeMiss | null };

function emit(organizationId: string, userShipId: number): void {
    void broadcastToOrg(organizationId, 'fleet_update', { userShipId });
}

const isAccountId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The account a charge is paid from: this org's (another org's, a missing or a malformed id: the ONE SecurityDenial, no
 * oracle) and active (archived: ACCOUNT_ARCHIVED in words). Read where it is named and again at the close and the send.
 * `archivedWords`: the words for a caller who cannot name another (a closer who is not fleet staff: who can, said).
 */
async function assertChargeAccount(organizationId: string, raw: unknown, fields: Record<string, unknown>, archivedWords?: string): Promise<number> {
    let found: { id: number; is_active: boolean | null } | null = null;
    if (isAccountId(raw)) {
        const { data, error } = await supabase.from('treasury_accounts').select('id, is_active')
            .eq('id', raw).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the account. Try again." });
        found = (data as { id: number; is_active: boolean | null } | null) ?? null;
    }
    if (!found) {
        throw new SecurityDenial(ACCOUNT_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, ...fields, accountId: isAccountId(raw) ? raw : null } });
    }
    if (found.is_active === false) throw fleetRefusal(organizationId, 'ACCOUNT_ARCHIVED', { ...fields, accountId: found.id }, archivedWords);
    return found.id;
}

interface ChargeLine { id: string; status: string; account_id: number; category: string | null; source_id: string }
const CHARGE_LINE_COLS = 'id, status, account_id, category, source_id';

/** The repair's own line among those on its pair: the `repairs` withdrawal (a reversal adds a CORRECTION beside it). */
function chargeLineOf(lines: readonly ChargeLine[]): ChargeLine | null {
    return lines.find((l) => l.category === 'repairs') ?? lines[0] ?? null;
}

/** Every line on ('fleet', 'repair:<id>'), in EVERY status (strict: a failed read throws, nothing is decided on it). */
async function readChargeLines(organizationId: string, repairId: string): Promise<ChargeLine[]> {
    const { data, error } = await supabase.from('treasury_ledger_entries').select(CHARGE_LINE_COLS)
        .eq('organization_id', organizationId).eq('source', SOURCE).eq('source_id', repairChargeSourceId(repairId))
        .order('created_at', { ascending: true }).limit(10);
    handleSupabaseError({ error, message: "Couldn't read the repair's charge. Try again." });
    return (data ?? []) as unknown as ChargeLine[];
}

/** After the post (or a line found): nothing posts again. Best-effort: the source pair read stays the guard. */
async function stampCharged(organizationId: string, repairId: string): Promise<void> {
    const { error } = await supabase.from('fleet_repairs').update({ charge_posted_at: new Date().toISOString() })
        .eq('id', repairId).eq('organization_id', organizationId).eq('state', 'closed').is('charge_posted_at', null);
    if (error) log.warn('repair charge: charge_posted_at not stamped', { organizationId, repairId, code: (error as { code?: string }).code ?? null });
}

/**
 * The charge on a repair this caller holds closed (the close's claim, or the send's): nothing if any line already sits on
 * the pair (stamped, its state read back); else ONE postLedgerEntry, then the stamp. Throws on a failed read or post.
 */
async function charge(organizationId: string, actorId: number, repair: RepairRow, model: string | null): Promise<RepairChargeOutcome & { posted: boolean }> {
    if (!repairHasCharge(repair)) return { state: null, posted: false };
    if (repair.account_id === null) return { state: 'not_sent', reason: 'no_account', posted: false };
    const existing = chargeLineOf(await readChargeLines(organizationId, repair.id));
    if (existing) {
        await stampCharged(organizationId, repair.id);
        return { state: repairChargeStateOf(existing.status), reason: null, posted: false };
    }
    let result: Awaited<ReturnType<typeof postLedgerEntry>>;
    try {
        result = await postLedgerEntry({
            organizationId,
            actorUserId: actorId,
            source: SOURCE,
            sourceId: repairChargeSourceId(repair.id),
            direction: 'out',
            category: 'repairs',
            amount: repair.cost as number,
            accountId: repair.account_id,
            notes: repairChargeNote(model),
        });
    } catch (e) {
        // 053: the database holds ONE `repairs` line a repair, in every status (uq_treasury_ledger_fleet_repair_charge). A
        // line that landed on the pair after the read above (the other of a close and a send, even one the desk rejected in
        // between, which the spine's live-only index would let through) refuses this one: its state is read back, nothing posted.
        const landed = chargeLineOf(await readChargeLines(organizationId, repair.id));
        if (!landed) throw e;
        await stampCharged(organizationId, repair.id);
        return { state: repairChargeStateOf(landed.status), reason: null, posted: false };
    }
    if (result.status === 'finances_off') return { state: 'not_sent', reason: 'finances_off', posted: false };
    await stampCharged(organizationId, repair.id);
    return { state: repairChargeStateOf(result.entry.status), reason: null, posted: result.status === 'written' };
}

// ── The writers ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Fleet staff name the account a repair is paid from while Finances is on, or clear it with null (on or off). The repair
 * addressed as every repair writer addresses it (the ONE 404); open, in hand, or closed with its charge never sent.
 */
export async function setRepairAccount(input: { organizationId: string; actor: RepairActor; repairId: unknown; accountId: unknown }): Promise<{ version: number; accountId: number | null }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('setRepairAccount: organizationId is required');
    const { repair, row, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!fleetManages(actor)) throw new SecurityDenial(WHO_NAMES, { auditEvent: 'authz.permission_denied', fields: { organizationId, ...fields } });
    if (repair.state === 'withdrawn') throw fleetRefusal(organizationId, 'REPAIR_ENDED', fields);
    if (repair.state === 'closed' && (repair.charge_posted_at !== null || (await readChargeLines(organizationId, repair.id)).length > 0)) {
        throw fleetRefusal(organizationId, 'CHARGE_SENT', fields);
    }
    if (input.accountId === undefined) throw fleetRefusal(organizationId, 'NO_ACCOUNT', fields);
    // Clearing names no account and moves no money, so it needs no Finances; naming one does.
    if (input.accountId !== null && !(await financesSwitchOn(organizationId))) throw fleetRefusal(organizationId, 'FINANCES_OFF', fields);
    const accountId = input.accountId === null ? null : await assertChargeAccount(organizationId, input.accountId, fields);
    const { data, error } = await supabase.from('fleet_repairs').update({ account_id: accountId, version: repair.version + 1 })
        .eq('id', repair.id).eq('organization_id', organizationId).eq('version', repair.version).eq('state', repair.state)
        .is('charge_posted_at', null).select('version');
    handleSupabaseError({ error, message: "Couldn't save the repair. Try again." });
    const rows = (data ?? []) as Array<{ version: number }>;
    if (rows.length === 0) throw fleetRefusal(organizationId, 'STALE', fields);
    emit(organizationId, row.id);
    return { version: rows[0].version, accountId };
}

/**
 * close_repair: the close (fleetRepairs.closeRepair) with the named account asserted again before its compare-and-set
 * while Finances is on (another org's: SecurityDenial; archived: refused in words; nothing closed), then the charge on
 * the closed row. With Finances off the account is not read: nothing posts, and it closes "not sent". The
 * charge never fails the close: a failed read or post is logged and reads "not sent" (Send it again).
 */
export async function closeRepairAndCharge(input: { organizationId: string; actor: RepairActor; repairId: unknown; condition?: unknown; expectedVersion: unknown }): Promise<{ repair: RepairRow; conditionSet: boolean; charge: RepairChargeOutcome }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('closeRepairAndCharge: organizationId is required');
    const closed = await closeRepair({
        organizationId, actor, repairId: input.repairId, condition: input.condition, expectedVersion: input.expectedVersion,
        beforeClose: async (repair, fields) => {
            // Only while Finances is on (could not tell: as if on): with it off nothing posts at this close, the account
            // cannot be renamed, and the send asserts the account again before it posts.
            if (repairHasCharge({ state: 'closed', cost: repair.cost }) && repair.account_id !== null
                && await financesSwitchOn(organizationId).catch(() => true)) {
                // Only fleet staff name another account: the assignee or the owner closing is told who can.
                await assertChargeAccount(organizationId, repair.account_id, fields, fleetManages(actor) ? undefined : ACCOUNT_ARCHIVED_ASK_STAFF);
            }
        },
    });
    let outcome: RepairChargeOutcome;
    try {
        const result = await charge(organizationId, actor.id, closed.repair, closed.model);
        outcome = result.state === null ? { state: null } : { state: result.state, reason: result.reason };
    } catch (e) {
        log.warn('repair charge not sent at the close', { organizationId, repairId: closed.repair.id, kind: e instanceof Error ? e.name : typeof e });
        outcome = { state: 'not_sent', reason: 'failed' };
    }
    return { repair: closed.repair, conditionSet: closed.conditionSet, charge: outcome };
}

/**
 * Send it again (fleet:manage): only a closed repair with a cost above 0 whose charge was never sent (no line on the pair
 * in any state, charge_posted_at unset). Claimed on the version read before anything is posted; the account asserted
 * again; Finances off refused in words. A failed post throws and leaves it not sent.
 */
export async function sendRepairCharge(input: { organizationId: string; actor: RepairActor; repairId: unknown }): Promise<{ state: RepairChargeState; version: number }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('sendRepairCharge: organizationId is required');
    const { repair, row, fields } = await repairToAct(organizationId, actor, input.repairId);
    if (!fleetManages(actor)) throw new SecurityDenial(WHO_SENDS, { auditEvent: 'authz.permission_denied', fields: { organizationId, ...fields } });
    if (!repairHasCharge(repair)) throw fleetRefusal(organizationId, 'NO_CHARGE', fields);
    if (repair.charge_posted_at !== null || (await readChargeLines(organizationId, repair.id)).length > 0) throw fleetRefusal(organizationId, 'CHARGE_SENT', fields);
    if (repair.account_id === null) throw fleetRefusal(organizationId, 'NO_ACCOUNT', fields);
    if (!(await financesSwitchOn(organizationId))) throw fleetRefusal(organizationId, 'FINANCES_OFF', fields);
    await assertChargeAccount(organizationId, repair.account_id, fields);
    const { data, error } = await supabase.from('fleet_repairs').update({ version: repair.version + 1 })
        .eq('id', repair.id).eq('organization_id', organizationId).eq('version', repair.version).eq('state', 'closed')
        .is('charge_posted_at', null).select(REPAIR_COLS);
    handleSupabaseError({ error, message: "Couldn't save the repair. Try again." });
    const claimed = ((data ?? []) as unknown as RepairRow[])[0];
    if (!claimed) throw fleetRefusal(organizationId, 'STALE', fields);
    const result = await charge(organizationId, actor.id, claimed, row.ship?.name ?? null);
    emit(organizationId, row.id);
    if (result.state === null) throw fleetRefusal(organizationId, 'NO_CHARGE', fields);
    if (result.state === 'not_sent') throw fleetRefusal(organizationId, result.reason === 'no_account' ? 'NO_ACCOUNT' : 'FINANCES_OFF', fields);
    if (!result.posted) throw fleetRefusal(organizationId, 'CHARGE_SENT', fields);
    return { state: result.state, version: claimed.version };
}

// ── The reads ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A repair's charge as the reads show it: its state, the account its line sits on, and whether anything is on the pair. */
export interface RepairChargeRead { state: RepairChargeState; accountId: number | null; onLedger: boolean }

/**
 * Each repair's charge line by the source pair, in every status (strict: throws on a failed or over-full read). A repair
 * with no line is absent from the map (its charge was not sent).
 */
export async function readRepairCharges(organizationId: string, repairIds: readonly string[]): Promise<Map<string, RepairChargeRead>> {
    if (!organizationId) throw new Error('readRepairCharges: organizationId is required');
    const byPair = new Map<string, ChargeLine[]>();
    for (const chunk of chunksOf([...new Set(repairIds)].map(repairChargeSourceId), IN_LIST_CHUNK)) {
        const { data, error } = await supabase.from('treasury_ledger_entries').select(CHARGE_LINE_COLS)
            .eq('organization_id', organizationId).eq('source', SOURCE).in('source_id', chunk)
            .order('created_at', { ascending: true }).limit(1000);
        if (error) throw new Error("Couldn't read the repairs' charges.", { cause: error });
        const lines = (data ?? []) as unknown as ChargeLine[];
        if (lines.length >= 1000) throw new Error("Couldn't read every repair's charge.");
        for (const l of lines) byPair.set(l.source_id, [...(byPair.get(l.source_id) ?? []), l]);
    }
    const out = new Map<string, RepairChargeRead>();
    for (const id of repairIds) {
        const line = chargeLineOf(byPair.get(repairChargeSourceId(id)) ?? []);
        if (line) out.set(id, { state: repairChargeStateOf(line.status), accountId: line.account_id, onLedger: true });
    }
    return out;
}

/** A named account as the reads show it: its name, and whether a charge may still post on it (archived: not). */
export interface AccountNamed { name: string; active: boolean }

/** The accounts named, this org's only (strict): each one's name and whether it is active (as assertChargeAccount reads it). */
export async function readAccountNames(organizationId: string, accountIds: readonly number[]): Promise<Map<number, AccountNamed>> {
    if (!organizationId) throw new Error('readAccountNames: organizationId is required');
    const out = new Map<number, AccountNamed>();
    for (const chunk of chunksOf([...new Set(accountIds.filter(isAccountId))], IN_LIST_CHUNK)) {
        // One row an id at most: the chunk bounds the answer.
        const { data, error } = await supabase.from('treasury_accounts').select('id, name, is_active')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(IN_LIST_CHUNK);
        if (error) throw new Error("Couldn't read the accounts.", { cause: error });
        for (const a of (data ?? []) as Array<{ id: number; name: string; is_active: boolean | null }>) out.set(a.id, { name: a.name, active: a.is_active !== false });
    }
    return out;
}

/** The org's active accounts `{ id, name }` by name, exactly (an over-full or failed read throws). */
export async function readActiveAccounts(organizationId: string): Promise<Array<{ id: number; name: string }>> {
    if (!organizationId) throw new Error('readActiveAccounts: organizationId is required');
    return readExactly<{ id: number; name: string }>('the active treasury accounts', CHARGE_ACCOUNTS_READ_MAX,
        () => supabase.from('treasury_accounts').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('is_active', true),
        (from, to) => supabase.from('treasury_accounts').select('id, name').eq('organization_id', organizationId).eq('is_active', true)
            .order('name', { ascending: true }).order('id', { ascending: true }).range(from, to));
}

/** Whether Finances is on, read now (the reads offer the accounts only then). Re-exported so the reads stay off the spine. */
export const financesOnNow = (organizationId: string): Promise<boolean> => financesSwitchOn(organizationId);
