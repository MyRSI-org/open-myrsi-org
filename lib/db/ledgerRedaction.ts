// The ledger as ONE viewer may see it. "Redact, officers exempt."
//
// A settlement writes its operation onto every row of the batch: the op link (`operation_uuid`, and the
// source pair `operation` / <op id>), one transfer group, and a payout per crew member that names them
// (the member's user id, or an allied guest's name as text). The ledger is open to every finance:view
// holder, a Member default, but the operation is not: its clearance and limiting markers gate every op
// read (lib/opVisibility.ts). Served whole, the ledger would rebuild what the op gate hides: who flew a
// classified op, for how much, and when.
//
// So a viewer who may not see the op a row belongs to gets that row with the op link, the payee and the
// batch id REMOVED, on the server, and `operationWithheld: true`. The amount, category, status, account
// and dates stay, so the books still add up.
//
//   - Exempt: a finance:approve holder (the desk pays people in-game and has to know whom), and the
//     payee's OWN row, which keeps its counterparty. It still loses the op link and the batch id.
//   - Withheld: an op the viewer cannot see (no operations:view, or the op's clearance or markers), an
//     op that is gone (a purge cleared the link and the source id still names it), and an op whose
//     visibility read failed, came back over its cap or changed mid-read. It fails closed.
//   - Free text goes too (memo, notes) on a row the viewer is not party to: a decline or reversal
//     reason is typed by an officer and routinely names the person ("left before the split").
//   - A read filtered to one member is refused outside the exemption unless that member is the viewer
//     (assertLedgerFilterForViewer): the page would be cut from rows the viewer may not see.
//
// The db readers stay RAW: server code needs the real rows (the verdict re-read that tells a payee they
// were paid, the owed-work resolve, postLedgerEntry's re-read). This pass runs where a response is
// built, and the viewer is a REQUIRED argument that throws when absent, so no response can skip it.
//
// What it does not hide (recorded with the call): one settlement's rows share their time, their
// settler and their account, and the earnings row keeps its category, so a withheld op's take and the
// size of its crew stay readable. It hides identities, not existence.

import { supabase } from './common.js';
import { RenderableDenial } from '../errors.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { operationVerdict, operationViewerFlags, type OperationProjectionSource, type OperationReader } from '../operations/projection.js';
import { readExactlyAfter, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { readDoor, type ReadDoor, type ReadPace } from './readPace.js';
import { log as baseLog } from '../log.js';
import { OperationStatus, type HydratedOperation, type LedgerEntry } from '../../types.js';

const log = baseLog.child({ module: 'db.ledgerRedaction' });

/** Who is reading. `User` is assignable; the fields are the ones the op visibility rule reads. */
export interface LedgerViewer {
    id: number;
    /** The set they are on, for the one read that asks (Summary only, lib/db/financePosition.ts). Absent: not the Member set. */
    roleId?: number | null;
    permissions: string[];
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

export interface RedactLedgerOptions {
    /**
     * The read was filtered to one counterparty (`finance:list_ledger`, the CSV export). A withheld row
     * the viewer is not party to came back BECAUSE it names that member, so returning it, even
     * stripped, says the member was paid for an operation the viewer may not see. It is dropped.
     *
     * A belt only: outside the exemption the filter may name nobody but the viewer
     * (assertLedgerFilterForViewer, before any read), and the viewer's own rows are never dropped. A
     * drop made here comes AFTER limit, offset and the CSV ceiling were applied, so the dropped row
     * would still have taken its place in the window.
     */
    counterpartyFiltered?: boolean;
    /**
     * The visibility the ledger search already decided for this request (lib/db/ledgerSearch.ts planLedgerSearch). An
     * operation it asked about is visible exactly when it decided so, with no second read: two reads could disagree and
     * hand back, withheld, a row the search matched on its memo. Every other operation is read as before.
     */
    decided?: LedgerVisibilityDecision | null;
    /** The pace of the operations it reads (visibleOperationIds): a search's slot passes `SEQUENCED`; a screen nothing. */
    pace?: ReadPace;
}

/** One request's visibility decision: the operations asked about, and of those the ones the viewer may see. */
export interface LedgerVisibilityDecision {
    readonly asked: ReadonlySet<string>;
    readonly visible: ReadonlySet<string>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Marker rows one chunk of operations may carry. Past it the read is incomplete, and so withheld. */
const MARKER_READ_CAP = 2000;
/** The most statements one answer's operation visibility holds in flight at once (its chunks read together). */
export const VISIBILITY_READS_MOST = 4;

/** The operation a ledger row belongs to: its link, or, once a purge cleared the link, its source id. */
export function ledgerOperationId(entry: Pick<LedgerEntry, 'operationUuid' | 'source' | 'sourceId'>): string | null {
    if (entry.operationUuid) return entry.operationUuid;
    if (entry.source === 'operation' && entry.sourceId) return entry.sourceId;
    return null;
}

/**
 * Whether the viewer reads operations at all (operations:view, or manage): without it no operation is visible to them,
 * so every row that belongs to one is withheld. Exported for the ledger search, which asks it first.
 */
export function viewerReadsOperations(viewer: LedgerViewer): boolean {
    const perms = viewer.permissions ?? [];
    return permissionSatisfied(perms, 'operations:view') || permissionSatisfied(perms, 'operations:manage');
}

/**
 * The ids, of those given, of the org's operations this viewer may see. A chunk whose read fails, or whose markers are over the cap or
 * change mid-read, contributes nothing. An id that is not the org's op (or not an op at all) is never visible.
 *
 * Exported for the treasury reads that name an operation without a ledger row to redact: the committed
 * lines (a settlement's payouts per operation) and the ledger's op filter, which is refused as one 404
 * for an operation the viewer may not see. ONE rule, so they cannot drift from the redaction.
 */
export async function visibleOperationIds(
    organizationId: string,
    opIds: readonly string[],
    viewer: LedgerViewer,
    /** given, it collects the ids of a chunk whose read failed (withheld, but not decided). */
    undecided?: Set<string>,
    /**
     * The pace (16.0.6): a screen's answer (absent) reads its chunks together through ONE door, at most
     * VISIBILITY_READS_MOST statements in flight, each chunk's markers and draft roster together once its operations are in;
     * a search's slot reads one statement at a time, as before. The answer is the same either way.
     */
    pace?: ReadPace,
): Promise<Set<string>> {
    const visible = new Set<string>();
    if (!viewerReadsOperations(viewer)) return visible;
    const ids = [...new Set(opIds)].filter((id) => UUID_RE.test(id));
    const sequenced = pace?.sequenced === true;
    const door: ReadDoor = sequenced ? (read) => read() : readDoor(VISIBILITY_READS_MOST);
    const decideChunk = async (chunk: string[]): Promise<void> => {
        try {
            const { data: ops, error } = await door(async () => supabase.from('operations')
                .select('id, owner_id, clearance_level, status')
                .eq('organization_id', organizationId)
                .in('id', chunk)
                .order('id', { ascending: true })
                .limit(chunk.length));
            if (error) throw error;
            const found = ops ?? [];
            if (found.length === 0) return;
            const foundIds = found.map((o) => o.id);
            // A draft shows only to its staff and its roster (a run grant holds only a Scheduled or Active operation), so the
            // roster is read for the drafts alone; a failed read withholds the chunk like any other.
            const drafts = found.filter((o) => o.status === OperationStatus.Planning).map((o) => o.id);
            const readsRoster = drafts.length > 0 && Number.isSafeInteger(viewer.id) && viewer.id > 0;
            const reads: [() => Promise<Array<{ operation_id: string; marker_id: number }>>, () => Promise<Set<string>>] = [
                () => door(() => readOperationMarkers(foundIds)),
                () => (readsRoster ? door(() => readDraftRoster(viewer.id, drafts)) : Promise.resolve(new Set<string>())),
            ];
            const [markers, onRoster] = sequenced
                ? [await reads[0](), await reads[1]()]
                : await Promise.all([reads[0](), reads[1]()]);
            const markersOf = new Map<string, Array<{ id: number }>>();
            for (const m of markers) {
                const list = markersOf.get(m.operation_id) ?? [];
                list.push({ id: m.marker_id });
                markersOf.set(m.operation_id, list);
            }
            const reader: OperationReader = {
                id: viewer.id, organizationId, permissions: viewer.permissions,
                clearanceLevel: viewer.clearanceLevel, limitingMarkers: viewer.limitingMarkers,
            };
            for (const op of found) {
                const source: OperationProjectionSource = {
                    id: op.id, status: op.status ?? '', type: 'Other' as HydratedOperation['type'], organizationId,
                    ownerId: op.owner_id ?? undefined, clearanceLevel: op.clearance_level, limitingMarkers: markersOf.get(op.id) ?? [],
                };
                const flags = operationViewerFlags(source, reader, { onRoster: onRoster.has(String(op.id).toLowerCase()), liveRunGrant: false });
                if (operationVerdict(source, reader, flags) !== 'hidden') visible.add(op.id);
            }
        } catch (err) {
            for (const id of chunk) undecided?.add(id);
            log.warn('ledger rows withheld: an operation visibility read did not complete', { organizationId, operations: chunk.length, err });
        }
    };
    const chunks = chunksOf(ids, IN_LIST_CHUNK);
    if (sequenced) for (const chunk of chunks) await decideChunk(chunk);
    else await Promise.all(chunks.map(decideChunk));
    return visible;
}

/**
 * These operations' limiting markers, every one or a throw (the chunk is then withheld): by a keyset over (operation, marker),
 * the first page carrying the exact count, so the usual chunk is ONE statement, its count and its rows one snapshot
 * (readExactlyAfter: each page's error checked, a page short of the count continued, never read as "no markers").
 */
async function readOperationMarkers(foundIds: readonly string[]): Promise<Array<{ operation_id: string; marker_id: number }>> {
    type MarkerRow = { operation_id: string; marker_id: number };
    return readExactlyAfter<MarkerRow>(
        "the operations' limiting markers", MARKER_READ_CAP,
        (m) => `${m.operation_id}:${m.marker_id}`,
        (after, take) => {
            let q = supabase.from('operation_limiting_markers')
                .select('operation_id, marker_id', { count: 'exact' })
                .in('operation_id', [...foundIds]);
            // Built from a row this read answered: a uuid and a whole number, never typed text.
            if (after) {
                if (!UUID_RE.test(after.operation_id) || !Number.isSafeInteger(after.marker_id)) throw new Error('operation markers: a row out of shape');
                q = q.or(`operation_id.gt.${after.operation_id},and(operation_id.eq.${after.operation_id},marker_id.gt.${after.marker_id})`);
            }
            return q.order('operation_id', { ascending: true }).order('marker_id', { ascending: true }).limit(take);
        },
        () => supabase.from('operation_limiting_markers')
            .select('operation_id', { count: 'exact', head: true })
            .in('operation_id', [...foundIds]),
    );
}

/** Which of these drafts the viewer is on the roster of (lower-cased ids). A failed read throws. */
async function readDraftRoster(viewerId: number, drafts: readonly string[]): Promise<Set<string>> {
    const { data: rows, error } = await supabase.from('operation_participants')
        .select('operation_id')
        .eq('user_id', viewerId)
        .in('operation_id', [...drafts])
        .order('operation_id', { ascending: true })
        .limit(drafts.length);
    if (error) throw error;
    return new Set((rows ?? []).map((r) => String((r as { operation_id: unknown }).operation_id).toLowerCase()));
}

/** The row with its op link, batch id and (unless it is the viewer's own) its payee and free text removed. */
function withhold(entry: LedgerEntry, viewerId: number): LedgerEntry {
    const out: LedgerEntry = { ...entry, operationUuid: null, sourceId: null, transferGroupId: null, operationWithheld: true };
    delete out.paidByHand;
    if (entry.counterpartyUserId === viewerId) return out;
    delete out.counterparty;
    out.counterpartyUserId = null;
    out.counterpartyText = null;
    out.memo = null;
    out.notes = null;
    return out;
}

/** Fail closed: a response is never built from rows nobody filtered. */
function assertViewer(organizationId: string, viewer: LedgerViewer, fn: string): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
    if (!viewer || typeof viewer.id !== 'number' || !Number.isSafeInteger(viewer.id)) throw new Error(`${fn}: the viewer is required`);
}

/**
 * The one exemption: the desk (finance:approve) pays people in-game and sees every row as it is. Exported so the
 * treasury reads ask the same question the redaction does.
 */
export function isExemptViewer(viewer: LedgerViewer): boolean {
    return permissionSatisfied(viewer.permissions ?? [], 'finance:approve');
}

/**
 * A ledger read filtered to one counterparty (`finance:list_ledger`, the CSV export): outside the
 * exemption the filter may name only the viewer. Run BEFORE the read.
 *
 * Why: filtered to another member, the answer would be cut (limit, offset, the CSV ceiling) from rows
 * that include ones this viewer may not see, and the redaction can only drop those afterwards. The
 * size and position of what is left would then say whether that member was paid by an operation the
 * viewer may not see: `limit: 1` comes back empty for the member who was, one row for the member who
 * was not. Refused instead, the same way for every member, so the refusal says nothing about anyone.
 * The viewer's own rows are never dropped for them, so a filter on themself pages exactly what they
 * may see.
 *
 * The reader applies the filter when the value is truthy (lib/db/finances.ts ledgerPageQuery); so
 * does this check.
 */
export function assertLedgerFilterForViewer(organizationId: string, viewer: LedgerViewer, counterpartyUserId: unknown): void {
    assertViewer(organizationId, viewer, 'assertLedgerFilterForViewer');
    if (!counterpartyUserId || counterpartyUserId === viewer.id || isExemptViewer(viewer)) return;
    throw new RenderableDenial('You can only filter the ledger to entries that name you.', {
        auditEvent: 'authz.self_scope.denied',
        clientCode: 'LEDGER_FILTER_OWN_ONLY',
        httpStatus: 403,
        fields: {
            organizationId,
            userId: viewer.id,
            targetUserId: Number.isSafeInteger(counterpartyUserId) ? counterpartyUserId : null,
        },
    });
}

/**
 * The rows as `viewer` may see them, in the order given. A finance:approve holder gets them unchanged;
 * everyone else loses what belongs to an operation they may not see (see the file header). Throws when
 * the org or the viewer is missing.
 */
export async function redactLedgerForViewer(
    organizationId: string,
    entries: readonly LedgerEntry[],
    viewer: LedgerViewer,
    opts: RedactLedgerOptions = {},
): Promise<LedgerEntry[]> {
    assertViewer(organizationId, viewer, 'redactLedgerForViewer');
    if (isExemptViewer(viewer)) return [...entries];
    const opIds = entries.map(ledgerOperationId).filter((id): id is string => id !== null);
    if (opIds.length === 0) return [...entries];

    // An operation the search decided is not read again (one decision per request); the rest are.
    const decided = opts.decided ?? null;
    const toRead = decided ? opIds.filter((id) => !decided.asked.has(id)) : opIds;
    const read = toRead.length > 0 ? await visibleOperationIds(organizationId, toRead, viewer, undefined, opts.pace) : new Set<string>();
    const isVisible = (opId: string): boolean => (decided?.asked.has(opId) ? decided.visible.has(opId) : read.has(opId));
    const out: LedgerEntry[] = [];
    for (const entry of entries) {
        const opId = ledgerOperationId(entry);
        if (opId === null || isVisible(opId)) {
            out.push(entry);
            continue;
        }
        const withheld = withhold(entry, viewer.id);
        if (opts.counterpartyFiltered && withheld.counterpartyUserId !== viewer.id) continue;
        out.push(withheld);
    }
    return out;
}

/** One row (the by-id reads). Null stays null: to the realtime patcher, null means the row was deleted. */
export async function redactLedgerEntryForViewer(
    organizationId: string,
    entry: LedgerEntry | null,
    viewer: LedgerViewer,
): Promise<LedgerEntry | null> {
    assertViewer(organizationId, viewer, 'redactLedgerEntryForViewer');
    if (!entry) return null;
    const [out] = await redactLedgerForViewer(organizationId, [entry], viewer);
    return out ?? null;
}
