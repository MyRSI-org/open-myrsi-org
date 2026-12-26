import apiService from '../../../services/apiService';
import { OperationStatus } from '../../../types';
import type {
    OpKit, OpLocalStock, Blueprint, BlueprintRequest, LogisticsEraState, LogisticsMovementKind, LogisticsMovementsPage, LogisticsShortList, LogisticsSupplyList, LogisticsSupplyStore, LogisticsWork,
    QmMine, QmOverdueList, QmOverview, QmQueue,
} from '../../../types';
import { subsetWith } from '../broadcasts/eamReads';
import { isObj } from './logisticsModel';
import { refusalWords } from '../../shared/ui/surface/refusalWords';

/**
 * The Logistics roof's reads, through the api service (the session cookie and its 401 handling), never a bare
 * fetch. Every subset is gated on the SERVER (api/query.ts: its permission, its module switch, and the Client
 * denial); the parameters ride URL-encoded beside `subset`.
 *
 * A read that fails, or answers with something that is not what was asked for, THROWS: the panel says it could not
 * load and never draws an empty list or a zero for "could not tell".
 */
/** History's search field takes this many characters (lib/db/historyPage.ts HISTORY_TERM_MAX, the server's cut). */
export const HISTORY_TERM_MAX = 100;

/** The words of a History search the server refused (400: it names too many, or it is no text); null for any other failure. */
export function searchRefusal(err: unknown): string | null {
    return err instanceof Error && (err as Error & { status?: unknown }).status === 400 ? refusalWords(err, 'That search could not be read.') : null;
}

export class LogisticsReadError extends Error {
    constructor(what: string) {
        super(`Couldn't read ${what}`);
        this.name = 'LogisticsReadError';
    }
}

const arr = (v: unknown): v is unknown[] => Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

async function read(subset: string, params: Readonly<Record<string, string | null | undefined>> = {}): Promise<unknown> {
    return apiService.getStateSubset(subsetWith(subset, params));
}

export async function fetchShort(kind: 'kit' | 'commodity'): Promise<LogisticsShortList> {
    const raw = await read('logistics_short', { kind });
    if (!isObj(raw) || !arr(raw.rows) || !num(raw.total) || !num(raw.levelled)) throw new LogisticsReadError('the short list');
    return raw as unknown as LogisticsShortList;
}

/** What the org is asking members to bring. A failed read throws: the screen says Unavailable, never "nothing asked for". */
export async function fetchSupply(kind: LogisticsSupplyStore): Promise<LogisticsSupplyList> {
    const raw = await read('logistics_supply', { kind });
    if (!isObj(raw) || !arr(raw.asks) || !arr(raw.mine) || !isObj(raw.meta)) throw new LogisticsReadError('what the org is asking for');
    return raw as unknown as LogisticsSupplyList;
}

/** Who on the operation's roster has kit on issue (qm:manage). A failed read throws, never "everyone is equipped". */
export async function fetchOpKit(operationId: string, from = 0): Promise<OpKit> {
    const raw = await read('op_kit', { op: operationId, from: from > 0 ? String(from) : null });
    if (!isObj(raw) || !arr(raw.rows) || !num(raw.total) || !num(raw.unequipped)) throw new LogisticsReadError('who is equipped');
    return raw as unknown as OpKit;
}

export interface IssuableOperation { id: string; name: string; scheduledStart: string | null }

/**
 * The operations an issue may name, soonest first: this org's own, read in full for this viewer, not concluded. The `operations` subset is already the
 * viewer's projection (`operations:view`, Operations on): a PIN stub, another org's and an invite stay out here, as the server refuses them. It omits
 * the key when the read failed: that throws, never "no operations".
 */
export async function fetchIssuableOperations(organizationId: string | null | undefined): Promise<IssuableOperation[]> {
    const raw = await read('operations');
    if (!isObj(raw) || !arr(raw.operations)) throw new LogisticsReadError('the operations');
    const stamp = (o: IssuableOperation) => (o.scheduledStart ? Date.parse(o.scheduledStart) : Number.POSITIVE_INFINITY);
    return raw.operations.flatMap((o): IssuableOperation[] => {
        if (!isObj(o) || typeof o.id !== 'string' || typeof o.name !== 'string' || !organizationId) return [];
        if (o.withheld === 'code' || o.organizationId !== organizationId || o.status === OperationStatus.Concluded) return [];
        return [{ id: o.id, name: o.name, scheduledStart: typeof o.scheduledStart === 'string' ? o.scheduledStart : null }];
    }).sort((a, b) => stamp(a) - stamp(b) || a.name.localeCompare(b.name));
}

/** What this store holds where the operation is happening. A failed read throws, never "nothing here". */
export async function fetchOpLocalStock(operationId: string, kind: LogisticsSupplyStore): Promise<OpLocalStock> {
    const raw = await read('op_local_stock', { op: operationId, kind });
    if (!isObj(raw) || typeof raw.located !== 'boolean' || (raw.located && (!arr(raw.lines) || !num(raw.places) || !num(raw.more)))) throw new LogisticsReadError('what is held here');
    return raw as unknown as OpLocalStock;
}

export async function fetchQueue(): Promise<QmQueue> {
    const raw = await read('qm_queue');
    if (!isObj(raw) || !arr(raw.rows) || !num(raw.total)) throw new LogisticsReadError('the kit requests');
    return raw as unknown as QmQueue;
}

export async function fetchOverdue(): Promise<QmOverdueList> {
    const raw = await read('qm_overdue');
    if (!isObj(raw) || !arr(raw.rows) || !num(raw.total)) throw new LogisticsReadError('the overdue kit');
    return raw as unknown as QmOverdueList;
}

export async function fetchMovements(kinds: readonly LogisticsMovementKind[] | null, cursor: { before: string; key: string } | null): Promise<LogisticsMovementsPage> {
    const raw = await read('logistics_movements', {
        kinds: kinds && kinds.length > 0 ? kinds.join(',') : null,
        before: cursor?.before ?? null,
        key: cursor?.key ?? null,
    });
    if (!isObj(raw) || !arr(raw.rows) || !arr(raw.kinds) || !num(raw.windowDays)) throw new LogisticsReadError('the movements');
    return raw as unknown as LogisticsMovementsPage;
}

export async function fetchWork(): Promise<LogisticsWork> {
    const raw = await read('logistics_work');
    if (!isObj(raw) || !arr(raw.rows) || typeof raw.since !== 'string') throw new LogisticsReadError('the work');
    return raw as unknown as LogisticsWork;
}

export async function fetchEra(): Promise<LogisticsEraState> {
    const raw = await read('logistics_era');
    if (!isObj(raw) || !isObj(raw.current) || !arr(raw.eras)) throw new LogisticsReadError('the era');
    return raw as unknown as LogisticsEraState;
}

export async function fetchMine(): Promise<QmMine> {
    const raw = await read('qm_mine');
    if (!isObj(raw) || !isObj(raw.issuances) || !isObj(raw.counts)) throw new LogisticsReadError('your kit');
    // An answer without the asks (a server a release behind this tab) says it could not tell, never that there are none.
    return { ...raw, unitAsks: isObj(raw.unitAsks) ? raw.unitAsks : { state: 'unavailable' } } as unknown as QmMine;
}

/** The craft board's read cap: the server's largest page. A board that fills it is said as "500+", never as 500. */
export const CRAFT_BOARD_CAP = 500;

type Rpc = (action: string, payload?: unknown) => Promise<unknown>;

/**
 * Craft requests the viewer may see (`blueprint:list_requests`, blueprint:view): a manager every one, a crafter their
 * own, the ones they claimed and the open board, anyone else their own; the newest 200. An RPC, since Blueprints has
 * no read subset. `strict` makes the server throw on a failed read, where Blueprints' own screen answers [].
 */
export async function fetchCrafts(rpc: Rpc): Promise<BlueprintRequest[]> {
    const raw = await rpc('blueprint:list_requests', { strict: true });
    if (!arr(raw)) throw new LogisticsReadError('the craft requests');
    return raw as BlueprintRequest[];
}

/** The open board alone, up to the cap: the hub counts it, and `capped` says the count is a floor. */
export async function fetchCraftBoard(rpc: Rpc): Promise<{ rows: BlueprintRequest[]; capped: boolean }> {
    const raw = await rpc('blueprint:list_requests', { strict: true, status: 'open', limit: CRAFT_BOARD_CAP });
    if (!arr(raw)) throw new LogisticsReadError('the craft board');
    return { rows: raw as BlueprintRequest[], capped: raw.length >= CRAFT_BOARD_CAP };
}

/** The craft requests read's own page when no limit is sent (lib/db/blueprints.ts DEFAULT_LIST): a list that fills it may hold more. */
export const CRAFTS_READ_CAP = 200;

/**
 * The Quartermaster door's figures (`qm:get_overview`, qm:view); what is on the shelf and signed out, one SQL
 * aggregate (the latest issuances in it ride only for qm:manage, and the door reads none of them).
 */
export async function fetchQmFigures(rpc: Rpc): Promise<QmOverview> {
    const raw = await rpc('qm:get_overview', {});
    if (!isObj(raw) || !num(raw.totalItems) || !num(raw.itemsOnIssue) || !num(raw.overdueCount) || !num(raw.pendingRequests)) {
        throw new LogisticsReadError('the kit figures');
    }
    return raw as unknown as QmOverview;
}

/** The registry read's ceiling (lib/db/blueprints.ts MAX_LIST): a registry that fills it is said as "500+". */
export const REGISTRY_CAP = 500;

/**
 * The Blueprints member door's figures, from the Registry page's own read (`blueprint:list_registry`,
 * blueprint:view, members only on the server) of what is offered; how many things can be crafted and by how many
 * members. `strict`, so a failed read throws.
 */
export async function fetchRegistry(rpc: Rpc): Promise<{ rows: Blueprint[]; capped: boolean }> {
    const raw = await rpc('blueprint:list_registry', { strict: true, craftableOnly: true, limit: REGISTRY_CAP });
    if (!arr(raw)) throw new LogisticsReadError('the registry');
    return { rows: raw as Blueprint[], capped: raw.length >= REGISTRY_CAP };
}
