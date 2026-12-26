// The order's two questions of the stores: who on the host's roster has kit on issue for this operation (`op_kit`), and what the org holds
// where the operation is happening (`op_local_stock`). Reads only: no write across a boundary, no notice. An operation the reader's
// projection does not admit in FULL is the ONE 404, so neither read can say an operation exists. A read that fails throws: the screen says
// Unavailable, never "everyone is equipped" or "nothing here".

import { supabase, handleSupabaseError, isModuleOn } from './common.js';
import { chunksOf, readExactly } from './exactReads.js';
import { requireClientRoleId } from './fleetFilters.js';
import { readsOperationInFull } from './ops.js';
import { assertQmOperationInOrg, QM_OPERATION_REFUSED } from './quartermaster.js';
import { commodityHeldAt, kitHeldAt, placesForSum } from './storesHeld.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { SecurityDenial } from '../errors.js';
import type { LogisticsSupplyStore, OpKit, OpKitMember, OpLocalStock, User } from '../../types.js';

/** One answer of `op_kit` names at most this many members; `next` says where the rest start. */
export const OP_KIT_PAGE = 200;
/** A roster or an op's issuances past these are refused, never a part (a figure over a cut list is a guess). */
const ROSTER_READ_MAX = 2_000;
const ISSUANCE_READ_MAX = 5_000;
/** The catalogue rows one text can name. */
const CATALOGUE_ROWS_MAX = 20;

/**
 * May this reader's store read touch this operation at all: Operations on, the reader able to open operations, and the operation of THIS
 * org projected in FULL for them (projectOperationForViewer, through readsOperationInFull: clearance, markers, a draft, the PIN stub). An
 * ally's operation is another org's and never passes. A failed read throws.
 */
export async function storesMayReadOperation(organizationId: string, viewer: User, operationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('storesMayReadOperation: organizationId is required');
    const perms = viewer.permissions ?? [];
    if (!permissionSatisfied(perms, 'operations:view') && !permissionSatisfied(perms, 'operations:manage')) return false;
    if (!(await isModuleOn(organizationId, 'operations'))) return false;
    return readsOperationInFull(operationId, organizationId, viewer);
}

/**
 * An issue naming an operation (`qm:issue_bulk`, `qm:issue_direct`): of this org, and one this issuer can read in full, by the same gate as the
 * reads. An id they may not read gets a foreign one's refusal word for word, so the write cannot say a hidden operation exists. No operation
 * named passes. A failed read throws, and nothing is issued.
 */
export async function assertIssuerReadsOperation(organizationId: string, issuer: User | null | undefined, operationId: unknown): Promise<void> {
    if (!organizationId) throw new Error('assertIssuerReadsOperation: organizationId is required');
    if (operationId === null || operationId === undefined) return;
    await assertQmOperationInOrg(organizationId, operationId);
    if (issuer && await storesMayReadOperation(organizationId, issuer, String(operationId))) return;
    throw new SecurityDenial(QM_OPERATION_REFUSED, { auditEvent: 'authz.denied', fields: { organizationId, operationId: String(operationId) } });
}

/**
 * `op_kit` (qm:manage, Quartermaster on, Client-denied; the operation already through storesMayReadOperation): the host's roster against
 * the issuances naming this operation. On the roster: a row of `operation_participants` not Declined, of a live member of this org, a
 * Client aside by the role id. On issue: an `active` issuance naming the operation (requested, returned, written off and declined are not).
 * The figures are over everyone; the page is at most OP_KIT_PAGE, those not on issue first, then by name. Whether a member is on issue is
 * all that leaves: no item, no count, no issuance.
 */
export async function readOpKit(organizationId: string, operationId: string, from: number): Promise<OpKit> {
    if (!organizationId) throw new Error('readOpKit: organizationId is required');
    const clientRoleId = await requireClientRoleId(organizationId);
    // operation_participants has no org of its own: the gate has placed the operation in this org.
    const roster = await readExactly<{ user_id: number; rsvp_status: string | null }>('the operation\'s roster', ROSTER_READ_MAX,
        () => supabase.from('operation_participants').select('user_id', { count: 'exact', head: true }).eq('operation_id', operationId),
        (a, b) => supabase.from('operation_participants').select('user_id, rsvp_status').eq('operation_id', operationId)
            .order('user_id', { ascending: true }).range(a, b));
    const ids = [...new Set(roster.filter((r) => r.rsvp_status !== 'Declined').map((r) => Number(r.user_id)))];

    const onIssue = new Set((await readExactly<{ issued_to_user_id: number }>('the issuances naming the operation', ISSUANCE_READ_MAX,
        () => supabase.from('quartermaster_issuances').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('operation_uuid', operationId).eq('status', 'active'),
        (a, b) => supabase.from('quartermaster_issuances').select('issued_to_user_id')
            .eq('organization_id', organizationId).eq('operation_uuid', operationId).eq('status', 'active')
            .order('id', { ascending: true }).range(a, b))).map((r) => Number(r.issued_to_user_id)));

    const rows: OpKitMember[] = [];
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('users').select('id, name, avatar_url, role_id')
            .eq('organization_id', organizationId).is('deleted_at', null).is('departed_at', null).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read the roster' });
        for (const u of (data ?? []) as Array<{ id: number; name: string | null; avatar_url: string | null; role_id: number | null }>) {
            if (u.role_id === clientRoleId) continue;
            rows.push({ id: Number(u.id), name: u.name ?? 'Member', avatarUrl: u.avatar_url ?? null, onIssue: onIssue.has(Number(u.id)) });
        }
    }
    rows.sort((a, b) => Number(a.onIssue) - Number(b.onIssue) || a.name.localeCompare(b.name) || a.id - b.id);
    const end = from + OP_KIT_PAGE;
    return {
        total: rows.length,
        unequipped: rows.filter((r) => !r.onIssue).length,
        rows: rows.slice(from, end),
        from,
        next: end < rows.length ? end : null,
    };
}

/**
 * The catalogue rows an operation's place text names, as the place picker writes it (components/ui/LocationInput.tsx: a row's path, or its
 * name where it has none). Anything else is free text and names no row; that is never "none here". A failed read throws.
 */
async function catalogueRowsNamed(text: string): Promise<number[]> {
    const byPath = await supabase.from('platform_locations').select('id')
        .eq('path', text).eq('is_internal', false).eq('is_hidden', false).order('id', { ascending: true }).limit(CATALOGUE_ROWS_MAX);
    handleSupabaseError({ error: byPath.error, message: 'Failed to read the catalogue' });
    const onPath = ((byPath.data ?? []) as Array<{ id: number }>).map((r) => Number(r.id));
    if (onPath.length > 0) return onPath;
    const byName = await supabase.from('platform_locations').select('id, path')
        .eq('name', text).eq('is_internal', false).eq('is_hidden', false).order('id', { ascending: true }).limit(CATALOGUE_ROWS_MAX);
    handleSupabaseError({ error: byName.error, message: 'Failed to read the catalogue' });
    return ((byName.data ?? []) as Array<{ id: number; path: string | null }>).filter((r) => !r.path).map((r) => Number(r.id));
}

/**
 * `op_local_stock?kind=` (gated in its handler as logistics_short is, each kind on its permission and its module; Client-denied; the operation
 * already through storesMayReadOperation): what this store holds at the org's live places pinned to the operation's primary catalogue place,
 * at most STORE_HELD_LINES lines. `located: false`: it names no catalogue place, and nothing is read of the stores. Null: no such operation.
 */
export async function readOpLocalStock(organizationId: string, operationId: string, kind: LogisticsSupplyStore): Promise<OpLocalStock | null> {
    if (!organizationId) throw new Error('readOpLocalStock: organizationId is required');
    const { data: op, error: opError } = await supabase.from('operations').select('location_text')
        .eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: opError, message: 'Failed to load the operation' });
    if (!op) return null;
    const text = ((op as { location_text?: string | null }).location_text ?? '').trim();
    const catalogueIds = text ? await catalogueRowsNamed(text) : [];
    if (catalogueIds.length === 0) return { kind, located: false };

    const placeIds = await placesForSum((limit) => supabase.from('quartermaster_locations').select('id')
        .eq('organization_id', organizationId).in('platform_location_id', catalogueIds).is('archived_at', null)
        .order('id', { ascending: true }).limit(limit));
    const held = kind === 'kit' ? await kitHeldAt(organizationId, placeIds) : await commodityHeldAt(organizationId, placeIds);
    return { kind, located: true, places: placeIds.length, lines: held.lines, more: held.more };
}
