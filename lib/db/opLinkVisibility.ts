/**
 * An operation named next to another record (a request's link) reaches a reader only when that reader may see the operation; the
 * clearance and marker rule with the host-org manage bypass, and a DRAFT only to its staff, a live deputy and its roster). A PIN
 * operation the reader is off the roster of reads as its stub, which carries its id, so its link is kept (the list sends the same id).
 *
 * The operations are this org's own (`hostOrgId`): an id that is another org's, or no operation at all, is never visible. A failed
 * read throws (the caller fails closed: every link withheld).
 */
import { supabase } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { operationVerdict, operationViewerFlags, type OperationProjectionSource, type OperationReader } from '../operations/projection.js';
import { runGrantedOperationIds, RUN_GRANT_LIVE_STATUSES } from './opGrants.js';
import { OperationStatus, type HydratedOperation, type HydratedServiceRequest } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.opLinkVisibility' });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids per `.in()` read. */
const LINK_CHUNK = 100;

type LinkedOpRow = {
    id?: unknown; status?: unknown; owner_id?: unknown; is_special?: unknown; clearance_level?: unknown;
    limiting_markers?: Array<{ marker_id?: unknown }> | null;
};

const isPersonId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** Does this reader open operations at all (the gate every operation read stands behind)? */
export function readerOpensOperations(reader: OperationReader | null | undefined): boolean {
    return permissionSatisfied(reader?.permissions, 'operations:view') || permissionSatisfied(reader?.permissions, 'operations:manage');
}

/**
 * Of `opIds`, the ids (lower case) of `hostOrgId`'s operations this reader may see. A reader with no member id, or without
 * operations:view, sees none. Throws when a read fails.
 */
export async function operationIdsReaderMaySee(hostOrgId: string, reader: OperationReader | null | undefined, opIds: readonly unknown[]): Promise<Set<string>> {
    if (!hostOrgId) throw new Error('operationIdsReaderMaySee: organizationId is required');
    const seen = new Set<string>();
    if (!reader || !isPersonId(reader.id) || !readerOpensOperations(reader)) return seen;
    const viewer: OperationReader = { ...reader, organizationId: reader.organizationId ?? hostOrgId };
    // A reader of another org is never shown this org's link (the request reads are the host org's own).
    if (viewer.organizationId !== hostOrgId) return seen;
    const ids = [...new Set(opIds.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)).map((v) => v.toLowerCase()))];
    for (let i = 0; i < ids.length; i += LINK_CHUNK) {
        const chunk = ids.slice(i, i + LINK_CHUNK);
        const { data, error } = await supabase.from('operations')
            .select('id, status, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)')
            .eq('organization_id', hostOrgId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error('operationIdsReaderMaySee: the linked operations could not be read');
        const found: OperationProjectionSource[] = ((data ?? []) as LinkedOpRow[]).map((op) => {
            if (typeof op.id !== 'string') throw new Error('operationIdsReaderMaySee: a linked operation came back malformed');
            return {
                id: op.id.toLowerCase(),
                status: typeof op.status === 'string' ? op.status : '',
                type: 'Other' as HydratedOperation['type'],
                organizationId: hostOrgId,
                ownerId: isPersonId(op.owner_id) ? op.owner_id : undefined,
                isSpecial: op.is_special === true,
                clearanceLevel: typeof op.clearance_level === 'number' ? op.clearance_level : null,
                limitingMarkers: (op.limiting_markers ?? []).map((m) => ({ id: Number(m.marker_id) })),
            };
        });
        // The roster and a live run grant matter only for a draft (hidden off them) and a PIN operation (the stub, which keeps its
        // id either way): read them for the drafts alone. The two reads go together.
        const drafts = found.filter((op) => op.status === OperationStatus.Planning).map((op) => op.id);
        const live = found.filter((op) => RUN_GRANT_LIVE_STATUSES.includes(String(op.status))).map((op) => op.id);
        const [onRoster, granted] = await Promise.all([
            drafts.length > 0 ? rosterOperationIds(viewer.id as number, drafts) : Promise.resolve(new Set<string>()),
            live.length > 0 ? runGrantedOperationIds(hostOrgId, viewer.id as number, live) : Promise.resolve(new Set<string>()),
        ]);
        const grantedLower = new Set([...granted].map((id) => String(id).toLowerCase()));
        for (const op of found) {
            const flags = operationViewerFlags(op, viewer, { onRoster: onRoster.has(op.id), liveRunGrant: grantedLower.has(op.id) });
            if (operationVerdict(op, viewer, flags) !== 'hidden') seen.add(op.id);
        }
    }
    return seen;
}

/** Of these draft operation ids (lower case), those the member is on the roster of. Throws when the read fails. */
async function rosterOperationIds(userId: number, drafts: readonly string[]): Promise<Set<string>> {
    const { data: rows, error: rosterError } = await supabase.from('operation_participants')
        .select('operation_id')
        .eq('user_id', userId)
        .in('operation_id', drafts)
        .order('operation_id', { ascending: true })
        .limit(drafts.length);
    if (rosterError) throw new Error("operationIdsReaderMaySee: the reader's rosters could not be read");
    return new Set(((rows ?? []) as Array<{ operation_id: unknown }>).map((r) => String(r.operation_id).toLowerCase()));
}

/**
 * Every request read (the window, a page, the detail, search, the recents' re-check and so the first load): a request's
 * `operationId` stays only when this reader may see that operation (operationIdsReaderMaySee); otherwise it reads null, the
 * same as a request with no link. A read that failed withholds every link (fail closed, logged with counts only).
 */
export async function withholdUnseenOperationLinks(
    organizationId: string,
    requests: HydratedServiceRequest[],
    reader: OperationReader | null | undefined,
): Promise<HydratedServiceRequest[]> {
    const linked = requests.filter((r) => typeof r.operationId === 'string' && r.operationId !== '');
    if (linked.length === 0) return requests;
    let seen: Set<string>;
    try {
        seen = await operationIdsReaderMaySee(organizationId, reader, linked.map((r) => r.operationId));
    } catch (err) {
        log.warn('request operation links withheld: the operations could not be read', { organizationId, links: linked.length, kind: err instanceof Error ? err.name : typeof err });
        seen = new Set<string>();
    }
    for (const r of requests) {
        if (typeof r.operationId === 'string' && r.operationId !== '' && !seen.has(r.operationId.toLowerCase())) r.operationId = null;
    }
    return requests;
}
