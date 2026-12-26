/**
 * What an org signal about an operation or a request may name. broadcastToOrg (lib/db/common.ts) shapes every
 * `operation_update`, `operation_alert` and `request_update` through here, whatever its emitter passed, so no writer can
 * widen one.
 *
 * - `operation_update` reaches every staff stream of the org, and the hub checks no record per viewer, so it names its
 *   operation only when the operation is OPEN: no clearance above none, no limiting marker, not PIN and not a draft
 *   (Planning). A restricted one leaves id-less (`{}`): every list re-reads, and an open operation's page hears a signal
 *   naming none as its own (heardByOperation). And only to the host's streams or an ACCEPTED ally's: a pending invitee's
 *   members other than its officers see nothing of the operation (readInvites), so its streams hear it id-less too.
 *   Decided from the operation's own rows by ONE rule (operationRowOpen), never per viewer; a read that fails, or finds no
 *   row (a delete), leaves id-less. A writer's signal goes through the funnel (decideOperationSignal, called by lib/db/ops.ts
 *   broadcastOpChange after the write): one wave, the row with its ally links beside its markers' count, decides every org
 *   it reaches; any other emitter's is read at the publish (operationOpenForSignal), one org at a time.
 * - `operation_alert` carries its alert's id alone, never the operation's: the browser reads the alert back through
 *   operation:get_alert, which answers a hidden operation's alert as a missing one, and reads nothing else of it.
 * - `request_update` and `request_delete` carry the request's id alone; every reader re-reads the request through its own
 *   gated read. The hub hands them only to the streams whose member reads that request, judged by lib/db/requestScope.ts
 *   readsRequest over the request's rows read here (readRequestFacts: its requester and its crew), never anything an emitter
 *   passed.
 * - `new_request` carries the request's id alone: no service type and no requester, whatever its emitter passed. It rides the
 *   staff topic (STAFF_EVENTS) and the hub hands it to the request board's readers alone (lib/liveWire.ts REQUEST_BOARD_EVENTS),
 *   so no Client stream hears it; the toast reads the service type and the requester off the tab's own read of the request
 *   (lib/requestToastReads.ts).
 */
import { supabase } from '../supabaseServer.js';
import { log as baseLog } from '../log.js';
import { OperationStatus } from '../../types.js';
import type { RequestReadFacts } from './requestScope.js';

const log = baseLog.child({ module: 'db.opSignal' });

/** The events shaped here. */
export const SHAPED_SIGNAL_EVENTS: ReadonlySet<string> = new Set(['operation_update', 'operation_alert', 'request_update', 'request_delete', 'new_request']);

/** The statuses every staff reader may read an operation in (a draft is not one). */
const OPEN_STATUSES: ReadonlySet<string> = new Set([OperationStatus.Scheduled, OperationStatus.Active, OperationStatus.Concluded]);

/** What the decision reads of the operation: its rule's three facts, nothing else. */
const SIGNAL_COLUMNS = 'clearance_level, is_special, status';
interface OperationSignalRow { clearance_level?: number | null; is_special?: boolean | null; status?: string | null }

const idOf = (v: unknown): string | number | null =>
    (typeof v === 'string' && v.length > 0 && v.length <= 64) || (typeof v === 'number' && Number.isSafeInteger(v)) ? v : null;

/** The operation's limiting markers counted, head only (no row leaves). Null when the count could not be read. */
async function markerCountOf(operationId: string): Promise<number | null> {
    const { count, error } = await supabase
        .from('operation_limiting_markers')
        .select('operation_id', { count: 'exact', head: true })
        .eq('operation_id', operationId);
    return error || typeof count !== 'number' ? null : count;
}

/**
 * THE rule, the one definition both reads below decide by (the per-signal read and the funnel's after-write read;
 * tests/opSignalFunnel.test.ts holds them to it): open when the row was read, its clearance is none, it is not PIN, its status
 * is one every staff reader may read (a draft is not, nor a status this does not know), and it carries no limiting marker by a
 * count that was read. Anything it cannot tell is not open.
 */
export function operationRowOpen(row: OperationSignalRow | null | undefined, markerCount: number | null): boolean {
    if (!row) return false;
    if ((row.clearance_level ?? 0) !== 0) return false;
    if (row.is_special === true) return false;
    // A draft (Planning) is its staff's, deputies' and roster's alone; a status this does not know is not judged open.
    if (!OPEN_STATUSES.has(String(row.status))) return false;
    return markerCount === 0;
}

/**
 * Whether the operation is open to the signal's org: every staff reader there may hold its id. False for a restricted one, for
 * an org that is neither the host nor an accepted ally, and whenever it cannot tell (a read that failed, no row). Never throws.
 * The path of a signal sent without the funnel's verdict (OperationSignalVerdict): one org, its reads made at the publish.
 */
export async function operationOpenForSignal(operationId: string, orgId: string): Promise<boolean> {
    try {
        // In the signal's org first: the host's own operation. Only when it is not the host's is the accepted ally link
        // looked for, and then the joint operation read by its id (the one intended cross-org case). Nothing of a row leaves.
        let row: OperationSignalRow | null = null;
        const hosted = await supabase.from('operations').select(SIGNAL_COLUMNS).eq('id', operationId).eq('organization_id', orgId).maybeSingle();
        if (hosted.error) return false;
        if (hosted.data) {
            row = hosted.data as OperationSignalRow;
        } else {
            const { data: ally, error: allyError } = await supabase
                .from('operation_allied_orgs')
                .select('organization_id')
                .eq('operation_id', operationId)
                .eq('organization_id', orgId)
                .eq('accepted', true)
                .maybeSingle();
            if (allyError || !ally) return false;
            const joint = await supabase.from('operations').select(SIGNAL_COLUMNS).eq('id', operationId).maybeSingle();
            if (joint.error || !joint.data) return false;
            row = joint.data as OperationSignalRow;
        }
        // Only a row the rule could open is worth its markers' count.
        if (!operationRowOpen(row, 0)) return false;
        return operationRowOpen(row, await markerCountOf(operationId));
    } catch (err) {
        log.warn('the operation signal could not be judged; sent without its id', { operationId, reason: err instanceof Error ? err.name : typeof err });
        return false;
    }
}

/**
 * The funnel's verdict on one operation, decided AFTER its write: which orgs are told, and for which of them the signal may
 * name it. Made only here (a frozen object this module records as its own), so no emitter can forge one: broadcastToOrg trusts
 * a verdict only when this module issued it, for the same operation id, and else reads as before.
 */
export interface OperationSignalVerdict {
    readonly operationId: string;
    /** Every org told: the host first (when known), then each ally link, accepted or pending. */
    readonly orgs: readonly string[];
    /** The orgs whose staff streams may hold the id: the host or an ACCEPTED ally, when the operation is open. */
    readonly openTo: ReadonlySet<string>;
    /**
     * False when the row could not be read (a read that failed or threw, never a row that is simply gone): the verdict then
     * decides nothing, and the funnel falls back to today's per-org path (the ally links read on their own, each org's signal
     * read at the publish), so a failed read never leaves an ally untold.
     */
    readonly decided: boolean;
}
const issued = new WeakSet<OperationSignalVerdict>();

/** A verdict this module made for this operation, or null (not one of ours, another operation). */
export function verdictFor(verdict: unknown, operationId: string): OperationSignalVerdict | null {
    if (verdict === null || typeof verdict !== 'object' || !issued.has(verdict as OperationSignalVerdict)) return null;
    const v = verdict as OperationSignalVerdict;
    return v.operationId === operationId && v.decided ? v : null;
}

/** The after-write read: the rule's facts, the host, and its ally links (every one, accepted or pending) in the same statement. */
const FUNNEL_COLUMNS = `organization_id, ${SIGNAL_COLUMNS}, allied_orgs:operation_allied_orgs(organization_id, accepted)`;
interface FunnelRow extends OperationSignalRow {
    organization_id?: string | null;
    allied_orgs?: Array<{ organization_id?: string | null; accepted?: boolean | null }> | null;
}

/**
 * The funnel: after an operation's write, ONE wave: its row in its host org (the rule's facts and its ally links, embedded)
 * beside its markers' head-only count. Every org it reaches is decided from those two reads by operationRowOpen, the per-signal
 * read's own rule: the id to the host and each accepted ally when the operation is open, `{}` to a pending invitee and to
 * everyone when it is not or the read could not tell. `hostOrgId` scopes the read (every writer knows it); a caller without it
 * (an EAM line, its operation already checked in its org) reads by the id. A failed read, or no row (a delete) leaves the host
 * told id-less and no ally told (a deleted row's links went with it); a read that FAILED decides nothing (`decided: false`) and
 * the funnel falls back to the per-org path. Never throws.
 */
export async function decideOperationSignal(operationId: string, hostOrgId?: string): Promise<OperationSignalVerdict> {
    const verdict = (orgs: string[], openTo: string[], decided = true): OperationSignalVerdict => {
        const v = Object.freeze({ operationId, orgs: Object.freeze([...new Set(orgs.filter(Boolean))]), openTo: new Set(openTo), decided });
        issued.add(v);
        return v;
    };
    try {
        let read = supabase.from('operations').select(FUNNEL_COLUMNS).eq('id', operationId);
        if (hostOrgId) read = read.eq('organization_id', hostOrgId);
        const [row, markers] = await Promise.all([read.maybeSingle(), markerCountOf(operationId)]);
        // A read that failed decides nothing: the funnel falls back to the per-org path (broadcastOpChange).
        if (row.error) return verdict(hostOrgId ? [hostOrgId] : [], [], false);
        const data = row.data as FunnelRow | null;
        const host = data?.organization_id ?? hostOrgId ?? null;
        if (!data || !host) return verdict(host ? [host] : [], []);
        const open = operationRowOpen(data, markers);
        const links = Array.isArray(data.allied_orgs) ? data.allied_orgs : [];
        const allies = links.map((l) => l?.organization_id).filter((o): o is string => typeof o === 'string' && o.length > 0 && o !== host);
        const accepted = links.filter((l) => l?.accepted === true).map((l) => l?.organization_id).filter((o): o is string => typeof o === 'string');
        return verdict([host, ...allies], open ? [host, ...accepted] : []);
    } catch (err) {
        log.warn('the operation signal could not be judged; sent without its id', { operationId, reason: err instanceof Error ? err.name : typeof err });
        return verdict(hostOrgId ? [hostOrgId] : [], [], false);
    }
}

/**
 * What decides a request signal's addressees past the board (lib/db/requestScope.ts readsRequest): the request's requester and
 * the members crewing it (`request_responders`), read in ONE request scoped to the org. Null when it cannot tell (a read that
 * failed, no row of this org): the hub then sends every stream off the board the signal naming no request. Throws only on a
 * missing org (a caller's bug); never on a read.
 */
export async function readRequestFacts(organizationId: string, requestId: string | number): Promise<RequestReadFacts | null> {
    if (!organizationId) throw new Error('readRequestFacts: organizationId is required');
    try {
        const { data, error } = await supabase
            .from('service_requests')
            .select('client_id, request_responders(user_id)')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (error || !data) return null;
        const row = data as { client_id?: unknown; request_responders?: Array<{ user_id?: unknown } | null> | null };
        return {
            requesterId: typeof row.client_id === 'number' ? row.client_id : null,
            responderIds: (Array.isArray(row.request_responders) ? row.request_responders : [])
                .map((r) => r?.user_id)
                .filter((id): id is number => typeof id === 'number'),
        };
    } catch (err) {
        log.warn('the request signal could not be addressed; sent naming no request off the board', { reason: err instanceof Error ? err.name : typeof err });
        return null;
    }
}

/**
 * The payload an operation or request signal leaves with: at once when no read is needed or the funnel's verdict decides it
 * (decideOperationSignal), else once the operation's rows are read (operationOpenForSignal). Never throws or rejects; any other event passes unchanged.
 */
export function shapeOperationSignal(event: string, payload: Record<string, unknown>, orgId: string, operationVerdict?: unknown): Record<string, unknown> | Promise<Record<string, unknown>> {
    if (event === 'new_request') {
        const id = idOf(payload.id);
        return id === null ? {} : { id };
    }
    if (event === 'request_update' || event === 'request_delete') {
        const requestId = idOf(payload.requestId);
        return requestId === null ? {} : { requestId };
    }
    if (event === 'operation_alert') {
        const alertId = idOf(payload.alertId);
        return alertId === null ? {} : { alertId };
    }
    if (event === 'operation_update') {
        const operationId = idOf(payload.operationId);
        if (typeof operationId !== 'string') return {};
        // The funnel decided it after the write (decideOperationSignal): its verdict for this org, no read.
        const decided = verdictFor(operationVerdict, operationId);
        if (decided) return decided.openTo.has(orgId) ? { operationId } : {};
        return operationOpenForSignal(operationId, orgId).then((open) => (open ? { operationId } : {}));
    }
    return payload;
}
