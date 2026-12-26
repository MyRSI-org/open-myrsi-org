// The operation named on kit, withheld from a viewer who may not see that operation. An issuance carries its
// operation's uuid; for a viewer the operation's gate refuses — or one the gate could not decide — the uuid goes and
// `operationWithheld` says so. Applied at every response boundary that returns issuances (qm_issuances,
// qm_issuance_detail, qm_mine, qm_record, qm_queue, qm_overdue, the overview's latest issuances, and the actions that
// list them). The db readers stay raw for server code.

import { visibleOperationIds, type LedgerViewer } from './ledgerRedaction.js';
import type { LogisticsRead, QmIssuance, QmOverdueList, QmOverview, QmOwnUnitAsk, QRecord } from '../../types.js';

/** Who is reading: the authed member as the dispatcher and the query handler hold it. */
export interface KitViewer {
    id: number;
    permissions?: string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

/** The viewer as the op gate reads it (the org on both shapes, so a manage bypass holds to this org only). */
export function opGateViewer(organizationId: string, viewer: KitViewer): LedgerViewer {
    return { ...viewer, permissions: viewer.permissions ?? [], organizationId } as LedgerViewer;
}

/**
 * The ops these issuances name that this viewer may see; `undecided` gets the ones the gate could not decide (a failed
 * read), which are withheld like a refusal (fail closed) but must not be called restricted.
 */
export async function kitOpsVisible(
    organizationId: string,
    viewer: KitViewer,
    issuances: readonly Pick<QmIssuance, 'operationId'>[],
    undecided?: Set<string>,
): Promise<Set<string>> {
    const ids = [...new Set(issuances.map((i) => i.operationId).filter((x): x is string => typeof x === 'string'))];
    if (ids.length === 0) return new Set();
    return visibleOperationIds(organizationId, ids, opGateViewer(organizationId, viewer), undecided);
}

const withhold = <T extends QmIssuance>(i: T, visible: ReadonlySet<string>): T =>
    i.operationId === null || visible.has(i.operationId) ? i : { ...i, operationId: null, operationWithheld: true };

/** The list, each op this viewer may not see withheld. */
export async function withholdKitOps<T extends QmIssuance>(organizationId: string, viewer: KitViewer, list: readonly T[]): Promise<T[]> {
    if (!organizationId) throw new Error('withholdKitOps: organizationId is required');
    if (!Array.isArray(list)) return list as unknown as T[];
    const visible = await kitOpsVisible(organizationId, viewer, list);
    return list.map((i) => withhold(i, visible));
}

export async function withholdKitOp<T extends QmIssuance>(organizationId: string, viewer: KitViewer, one: T | null): Promise<T | null> {
    return one ? (await withholdKitOps(organizationId, viewer, [one]))[0] : null;
}

export async function withholdKitRead(organizationId: string, viewer: KitViewer, read: LogisticsRead<QmIssuance[]>): Promise<LogisticsRead<QmIssuance[]>> {
    return read?.state === 'ok' ? { state: 'ok', data: await withholdKitOps(organizationId, viewer, read.data) } : read;
}

/** The asker's own unit asks on `qm_mine`: an op this viewer may no longer see is withheld as on any kit read. */
export async function withholdOwnUnitAsks(organizationId: string, viewer: KitViewer, read: LogisticsRead<QmOwnUnitAsk[]>): Promise<LogisticsRead<QmOwnUnitAsk[]>> {
    if (read?.state !== 'ok') return read;
    const visible = await kitOpsVisible(organizationId, viewer, read.data);
    return { state: 'ok', data: read.data.map((a) => (a.operationId === null || visible.has(a.operationId) ? a : { ...a, operationId: null, operationWithheld: true as const })) };
}

export async function withholdQRecord(organizationId: string, viewer: KitViewer, record: QRecord): Promise<QRecord> {
    const holding = await withholdKitRead(organizationId, viewer, record.holding);
    const history: QRecord['history'] = record.history?.state === 'ok'
        ? { state: 'ok', data: { rows: await withholdKitOps(organizationId, viewer, record.history.data.rows), next: record.history.data.next } }
        : record.history;
    return { ...record, holding, history };
}

export async function withholdOverdue(organizationId: string, viewer: KitViewer, list: QmOverdueList): Promise<QmOverdueList> {
    if (!list || !Array.isArray(list.rows)) return list;
    return { ...list, rows: await withholdKitOps(organizationId, viewer, list.rows) };
}

export async function withholdOverview<T extends QmOverview | null>(organizationId: string, viewer: KitViewer, overview: T): Promise<T> {
    if (!overview || !Array.isArray(overview.recentIssuances) || overview.recentIssuances.length === 0) return overview;
    return { ...overview, recentIssuances: await withholdKitOps(organizationId, viewer, overview.recentIssuances) };
}
