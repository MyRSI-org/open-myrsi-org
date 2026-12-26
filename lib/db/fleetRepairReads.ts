/**
 * The officers' repairs list: the `fleet_repairs` subset.
 *
 * Strict, never safeFetch: each block is `ok` or `unavailable` (never a 0 or an empty list for "could not tell"). Each
 * block is ONE exact read under PostgREST's 1,000 rows (readExactly, paged; past REPAIRS_READ_MAX it is unavailable);
 * the hulls, the operations, the parts requests, the charges and the account names are second keyed reads joined in
 * code. Every hull through projectHull for THIS viewer: a repair on a hull they may not see is counted in `withheld`,
 * never named; no ListMeta, since that projection is not SQL. The operation it last flew is named only through
 * operationRefsFor (the viewer's own operation gate). The account and the charge's state go only to fleet:manage and
 * finance:view holders (seesRepairMoney); the cost to anyone who may open the hull. The active accounts ride only while
 * Finances is on.
 */
import { supabase } from './common.js';
import { readExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { readHullsByIds, projectHull, fleetManages, hullFactsOf, requireClientRoleId, operationRefsFor, type FleetOpViewer } from './fleetFilters.js';
import { REPAIR_COLS, type RepairRow } from './fleetRepairs.js';
import { readRepairCharges, readAccountNames, readActiveAccounts, financesOnNow, type RepairChargeRead, type AccountNamed } from './fleetMoney.js';
import { repairHasCharge } from '../fleet/repairs.js';
import { mayAssignRepair, mayTakeRepair, mayWithdrawRepair, mayWorkRepair, type HullFacts } from '../fleet/claim.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { FleetHeldRepair, FleetRepairListRow, FleetRepairsView } from '../../types.js';

/** Repairs one block of fleet_repairs holds; past it the block is unavailable. */
export const REPAIRS_READ_MAX = 1000;
/** Closed repairs are listed for this many days after the close. */
export const REPAIRS_CLOSED_DAYS = 30;
const DAY_MS = 86_400_000;

/** Who reads a repair's account and its charge's state: fleet staff and those who can see the treasury. */
export const seesRepairMoney = (viewer: { permissions?: readonly string[] | null }): boolean =>
    permissionSatisfied([...(viewer.permissions ?? [])], 'fleet:manage') || permissionSatisfied([...(viewer.permissions ?? [])], 'finance:view');

type Block = { status: 'ok'; rows: FleetRepairListRow[]; withheld: number } | { status: 'unavailable' };

interface Joined {
    charges: Map<string, RepairChargeRead> | null;
    accountNames: Map<number, AccountNamed> | null;
    parts: Map<string, string> | null;
    financesOn: boolean;
}

/** The parts requests' states (Logistics' own word), this org's only; null when they could not be read. */
async function readPartsStates(organizationId: string, ids: readonly string[]): Promise<Map<string, string> | null> {
    const out = new Map<string, string>();
    try {
        for (const chunk of chunksOf([...new Set(ids)], IN_LIST_CHUNK)) {
            // One row an id at most: the chunk bounds the answer.
            const { data, error } = await supabase.from('warehouse_requests').select('id, status').eq('organization_id', organizationId).in('id', chunk)
                .order('id', { ascending: true }).limit(IN_LIST_CHUNK);
            if (error) throw error;
            for (const r of (data ?? []) as Array<{ id: string; status: string }>) out.set(String(r.id), r.status);
        }
        return out;
    } catch { return null; }
}

/** The record, parts and the close, by their writers' rule (mayWorkRepair, in hand) and the dispatcher's fleet:manage_own. */
const mayWork = (r: RepairRow, facts: HullFacts, viewer: FleetOpViewer): boolean =>
    permissionSatisfied([...(viewer.permissions ?? [])], 'fleet:manage_own') && r.state === 'in_hand'
    && mayWorkRepair(facts, viewer, fleetManages(viewer), r.assignee_user_id);

/** One repair as this viewer reads and may act on it: the list's rows and the hull record's held job alike, so the two never differ. */
function jobRowOf(r: RepairRow, facts: HullFacts, viewer: FleetOpViewer, joined: Joined, nowMs: number): FleetHeldRepair['row'] {
    const manage = fleetManages(viewer);
    // The both-permissions rule: take, work (the record, parts, the close) and withdraw are mapped to fleet:manage_own, so
    // a fleet:manage holder without it is offered none of them; assign, the account and the send sit on fleet:manage.
    const ownGate = permissionSatisfied([...(viewer.permissions ?? [])], 'fleet:manage_own');
    const line = joined.charges?.get(r.id) ?? null;
    const charged = repairHasCharge(r);
    const accountId = line?.accountId ?? r.account_id;
    const live = r.state === 'open' || r.state === 'in_hand';
    const out: FleetHeldRepair['row'] = {
        id: r.id,
        state: r.state as FleetRepairListRow['state'],
        raisedAt: r.raised_at,
        assigneeId: r.assignee_user_id,
        daysWaited: r.state === 'open' ? Math.max(0, Math.floor((nowMs - Date.parse(r.raised_at)) / DAY_MS)) : null,
        report: r.report,
        fault: r.fault,
        estimate: r.estimate,
        cost: r.cost,
        readyBy: r.ready_by,
        closedAt: r.closed_at,
        closedById: r.closed_by,
        parts: r.parts_request_id ? { requestId: r.parts_request_id, status: joined.parts?.get(r.parts_request_id) ?? null } : null,
        version: r.version,
        can: {
            // The account read active (archived, or could not tell: not offered; the send would refuse it).
            sendCharge: manage && charged && joined.financesOn && joined.charges !== null && !line
                && r.charge_posted_at === null && r.account_id !== null && joined.accountNames?.get(r.account_id)?.active === true,
            // Each act as its writer decides it (lib/fleet/claim.ts), on the state that writer accepts.
            take: ownGate && r.state === 'open' && mayTakeRepair(facts, viewer, manage),
            assign: live && mayAssignRepair(facts, manage),
            work: mayWork(r, facts, viewer),
            withdraw: ownGate && live && mayWithdrawRepair(facts, viewer, manage, r.raised_by),
            // Fleet staff name the account while Finances is on: a live job, or a closed charge never sent.
            setAccount: manage && joined.financesOn && (live || (charged && joined.charges !== null && !line && r.charge_posted_at === null)),
        },
    };
    if (seesRepairMoney(viewer)) {
        const named = accountId === null ? undefined : joined.accountNames?.get(accountId);
        out.account = accountId === null ? null : { id: accountId, name: named?.name ?? null, ...(named?.active === false ? { archived: true as const } : {}) };
        out.charge = !charged ? null : joined.charges === null ? 'unknown' : (line?.state ?? 'not_sent');
    }
    return out;
}

/** One block's repairs, each on a hull this viewer may see, with what it carries for them. Throws when a hull read fails. */
async function rowsOf(organizationId: string, viewer: FleetOpViewer, repairs: readonly RepairRow[], joined: Joined, clientRoleId: number, nowMs: number): Promise<Block> {
    const manage = fleetManages(viewer);
    const hulls = await readHullsByIds(organizationId, repairs.map((r) => r.user_ship_id));
    const refs = await operationRefsFor(organizationId, repairs.map((r) => r.operation_id).filter((id): id is string => !!id), viewer);
    const rows: FleetRepairListRow[] = [];
    let withheld = 0;
    for (const r of repairs) {
        const row = hulls.get(r.user_ship_id);
        const hull = row ? projectHull(row, viewer, { manage, clientRoleId }) : null;
        if (!row || !hull) { withheld++; continue; }
        rows.push({
            ...jobRowOf(r, hullFactsOf(row), viewer, joined, nowMs), hull, raisedById: r.raised_by,
            operation: r.operation_id ? (refs.get(r.operation_id) ?? { visible: false }) : null,
        });
    }
    return { status: 'ok', rows, withheld };
}

/**
 * Open repairs oldest first (with the days each has waited), the ones in hand oldest first, and those closed in the last
 * 30 days newest first; the active accounts while Finances is on. A block that could not be read is `unavailable`.
 */
export async function readRepairs(organizationId: string, viewer: FleetOpViewer, nowMs = Date.now()): Promise<FleetRepairsView> {
    if (!organizationId) throw new Error('readRepairs: organizationId is required');
    const out: FleetRepairsView = { open: { status: 'unavailable' }, inHand: { status: 'unavailable' }, closed: { status: 'unavailable' }, financesOn: null };
    let clientRoleId: number;
    try { clientRoleId = await requireClientRoleId(organizationId); } catch { return out; }
    const since = new Date(nowMs - REPAIRS_CLOSED_DAYS * DAY_MS).toISOString();
    const count = () => supabase.from('fleet_repairs').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    const [open, inHand, closed] = await Promise.all([
        readExactly<RepairRow>('the open repairs', REPAIRS_READ_MAX, () => count().eq('state', 'open'),
            (from, to) => supabase.from('fleet_repairs').select(REPAIR_COLS).eq('organization_id', organizationId).eq('state', 'open')
                .order('raised_at', { ascending: true }).order('id', { ascending: true }).range(from, to)).catch(() => null),
        readExactly<RepairRow>('the repairs in hand', REPAIRS_READ_MAX, () => count().eq('state', 'in_hand'),
            (from, to) => supabase.from('fleet_repairs').select(REPAIR_COLS).eq('organization_id', organizationId).eq('state', 'in_hand')
                .order('raised_at', { ascending: true }).order('id', { ascending: true }).range(from, to)).catch(() => null),
        readExactly<RepairRow>('the closed repairs', REPAIRS_READ_MAX, () => count().eq('state', 'closed').gte('closed_at', since),
            (from, to) => supabase.from('fleet_repairs').select(REPAIR_COLS).eq('organization_id', organizationId).eq('state', 'closed').gte('closed_at', since)
                .order('closed_at', { ascending: false }).order('id', { ascending: true }).range(from, to)).catch(() => null),
    ]);
    const all = [...(open ?? []), ...(inHand ?? []), ...(closed ?? [])];
    const { joined, financesOn } = await joinedFor(organizationId, viewer, all);
    // The switch itself, to every closer: the close sentence says what the close will do, never a guess from the fields sent.
    out.financesOn = financesOn;
    for (const [key, rows] of [['open', open], ['inHand', inHand], ['closed', closed]] as const) {
        if (rows === null) continue;
        try { out[key] = await rowsOf(organizationId, viewer, rows, joined, clientRoleId, nowMs); } catch { /* unavailable */ }
    }
    const accounts = await accountsFor(organizationId, viewer, financesOn);
    if (accounts) out.accounts = accounts;
    return out;
}

/** What these repairs carry from other modules, each read on its own: one that failed is null (unknown), never an empty. */
async function joinedFor(organizationId: string, viewer: FleetOpViewer, all: readonly RepairRow[]): Promise<{ joined: Joined; financesOn: boolean | null }> {
    const financesOn = await financesOnNow(organizationId).catch(() => null);
    const charged = all.filter(repairHasCharge).map((r) => r.id);
    const charges = charged.length === 0 ? new Map<string, RepairChargeRead>() : await readRepairCharges(organizationId, charged).catch(() => null);
    const accountIds = seesRepairMoney(viewer) ? all.map((r) => charges?.get(r.id)?.accountId ?? r.account_id).filter((id): id is number => id !== null) : [];
    const accountNames = accountIds.length === 0 ? new Map<number, AccountNamed>() : await readAccountNames(organizationId, accountIds).catch(() => null);
    const partsIds = all.map((r) => r.parts_request_id).filter((id): id is string => !!id);
    const parts = partsIds.length === 0 ? new Map<string, string>() : await readPartsStates(organizationId, partsIds);
    return { joined: { charges, accountNames, parts, financesOn: financesOn === true }, financesOn };
}

/** The accounts list: only while Finances is on, to a viewer who may name one. */
async function accountsFor(organizationId: string, viewer: FleetOpViewer, financesOn: boolean | null): Promise<FleetRepairsView['accounts']> {
    if (!fleetManages(viewer) || financesOn === false) return undefined;
    return financesOn === null
        ? { status: 'unavailable' }
        : readActiveAccounts(organizationId).then((rows) => ({ status: 'ok' as const, rows })).catch(() => ({ status: 'unavailable' as const }));
}

/**
 * The hull record's job for the member who HOLDS it (its real assignee) and may work it, by the list's own rule; null for
 * anyone else, the owner and fleet staff who do not hold it included (they read the band). The caller has already opened
 * the hull to this viewer. Never throws: what could not be read is said on its own field.
 */
export async function readHeldRepair(organizationId: string, viewer: FleetOpViewer, facts: HullFacts, repair: RepairRow | null, nowMs = Date.now()): Promise<FleetHeldRepair | null> {
    if (!organizationId) throw new Error('readHeldRepair: organizationId is required');
    if (repair === null || repair.assignee_user_id !== viewer.id || !mayWork(repair, facts, viewer)) return null;
    const { joined, financesOn } = await joinedFor(organizationId, viewer, [repair]);
    const accounts = await accountsFor(organizationId, viewer, financesOn);
    return { row: jobRowOf(repair, facts, viewer, joined, nowMs), financesOn, ...(accounts ? { accounts } : {}) };
}
