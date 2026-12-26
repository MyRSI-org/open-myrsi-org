/**
 * The sortie count in the seat-filling panel, "31 sorties" beside a member who could fill a seat. Sorties only, for
 * run staff: never a show or turn-out rate (the app keeps no no-show record since a seat is optional), never on a
 * member-facing surface. The handler (operation:get_seat_sorties) admits the operation's staff and a live RUN deputy
 * of the host org only, the line operation:get_eligible_members holds.
 *
 * A sortie is another operation of the host org whose seat log (operation_seat_events, 015) holds a claim by the member,
 * and which the READER may open in full (lib/operations/projection.ts operationVerdict: clearance and caveats with the
 * host-org manage and owner bypass, a draft only to its staff, deputies and roster, a PIN operation's roster only to the
 * same). So a deputy, or an owner without operations:manage, never learns from a count how many operations above their
 * clearance, under a caveat they lack or still drafts a member took a seat on (the member record's count,
 * memberRecord.ts readOperationsFirst, holds the same line). Counted for the host org's live members on THIS operation's
 * roster only: a guest (an ally's member), a stranger, a departed member or an id that is not a member is left out, and
 * the answer never names them. The log is read keyset-paged on its id, an empty page being the end (a short page is not:
 * PostgREST may cut any page), so the 1,000-row cut never shortens a count; a read that fails (the log, or what the
 * reader may open of the claimed operations), or a log past the read ceiling, throws, and the panel then draws no
 * figure, never 0.
 */
import { isModuleOn, supabase } from './common.js';
import { readSeatHoldings } from './certCurrency.js';
import { isPersonId } from '../operations/guestProjection.js';
import {
    isOperationStaff, operationVerdict, operationViewerFlags, type OperationProjectionSource, type OperationReader,
} from '../operations/projection.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { runGrantedOperationIds, RUN_GRANT_LIVE_STATUSES } from './opGrants.js';
import { OperationStatus } from '../../types.js';

/** The most members one answer counts for (the panel draws far fewer). */
export const SORTIE_MEMBERS_MAX = 50;
/** One page of the seat log: PostgREST's default max-rows. */
const SORTIE_PAGE = 1000;
/** Pages read before the count is given up as unreadable (50,000 claims), never cut short. */
const SORTIE_PAGES_MAX = 50;
/** Claimed operations read a call when the reader's verdict is asked of them. */
const SORTIE_OPS_PER_READ = 100;

export interface SeatSorties {
    userId: number;
    sorties: number;
}

/** The asked ids as positive member ids, once each, at most SORTIE_MEMBERS_MAX (a guest key, 0 or a string is dropped). */
export function sortieIdsOf(raw: unknown): number[] {
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.filter(isPersonId))].slice(0, SORTIE_MEMBERS_MAX);
}

type ClaimedOpRow = {
    id: unknown; status: unknown; owner_id: unknown; is_special: unknown; clearance_level: unknown;
    limiting_markers: Array<{ marker_id: unknown }> | null;
};

/**
 * Of the claimed operations (the host org's), the ones the reader opens in FULL: the Operations module's own verdict
 * (operationVerdict with operationViewerFlags), as the wiki's operation links read it (wikiLinks.ts gateOperations). A
 * stub (a PIN operation's outsider) is not one: its roster is what the stub withholds. The reader's roster rows and live
 * RUN grants are read only for a draft or PIN operation they clear and are not staff of. Every read error throws.
 */
export async function operationsReaderOpens(hostOrgId: string, reader: OperationReader, opIds: readonly string[]): Promise<Set<string>> {
    const readerId = reader.id;
    if (!isPersonId(readerId)) throw new Error('seatSortiesOf: the reader has no id');
    const open = new Set<string>();
    for (let i = 0; i < opIds.length; i += SORTIE_OPS_PER_READ) {
        const chunk = opIds.slice(i, i + SORTIE_OPS_PER_READ);
        const { data, error } = await supabase.from('operations')
            .select('id, status, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)')
            .eq('organization_id', hostOrgId)
            .in('id', chunk)
            .limit(chunk.length);
        if (error) throw new Error('seatSortiesOf: the claimed operations could not be read');
        const found: OperationProjectionSource[] = ((data ?? []) as ClaimedOpRow[]).map((op) => {
            if (typeof op.id !== 'string') throw new Error('seatSortiesOf: a claimed operation came back malformed');
            return {
                id: op.id, status: typeof op.status === 'string' ? op.status : '', type: 'Other' as OperationProjectionSource['type'],
                organizationId: hostOrgId, ownerId: isPersonId(op.owner_id) ? op.owner_id : undefined, isSpecial: op.is_special === true,
                clearanceLevel: typeof op.clearance_level === 'number' ? op.clearance_level : null,
                limitingMarkers: (op.limiting_markers ?? []).map((m) => ({ id: Number(m.marker_id) })),
            };
        });
        const ask = found
            .filter((src) => (src.status === OperationStatus.Planning || src.isSpecial) && !isOperationStaff(src, reader)
                && operationVerdict(src, reader, { staff: false, deputy: false, onRoster: true, allyOfficer: false }) === 'full')
            .map((src) => src.id);
        let onRoster = new Set<string>();
        let granted = new Set<string>();
        if (ask.length > 0) {
            const { data: rows, error: rosterError } = await supabase.from('operation_participants')
                .select('operation_id')
                .eq('user_id', readerId)
                .in('operation_id', ask)
                .limit(ask.length);
            if (rosterError) throw new Error("seatSortiesOf: the reader's rosters could not be read");
            onRoster = new Set(((rows ?? []) as Array<{ operation_id: unknown }>).map((r) => String(r.operation_id)));
            const live = found.filter((src) => ask.includes(src.id) && RUN_GRANT_LIVE_STATUSES.includes(src.status)).map((src) => src.id);
            granted = await runGrantedOperationIds(hostOrgId, readerId, live);
        }
        for (const src of found) {
            const flags = operationViewerFlags(src, reader, { onRoster: onRoster.has(src.id), liveRunGrant: granted.has(src.id) });
            if (operationVerdict(src, reader, flags) === 'full') open.add(src.id);
        }
    }
    return open;
}

/**
 * PIN voice, roster only: of these operations of the host org, the PIN ones (is_special) and, of those, the ones the reader opens in
 * FULL (operationsReaderOpens: its staff, a live deputy, its roster). A PIN operation's net is joined, heard and listed only by the
 * second set (lib/radio.ts, the floor and the rooms; lib/db/commsHear.ts, the board). `reader.organizationId` is the reader's own org
 * (an ally's member is judged as such). A reader with no member id opens none. Ids lower case. A failed read throws.
 */
export async function pinOpsOpenTo(
    hostOrgId: string,
    reader: OperationReader,
    ops: ReadonlyArray<{ id: unknown; is_special?: unknown }>,
): Promise<{ pin: Set<string>; open: Set<string> }> {
    const pin = new Set(ops.filter((op) => op.is_special === true).map((op) => String(op.id).toLowerCase()));
    const open = new Set<string>();
    if (pin.size === 0 || !isPersonId(reader.id)) return { pin, open };
    for (const id of await operationsReaderOpens(hostOrgId, reader, [...pin])) {
        if (pin.has(id.toLowerCase())) open.add(id.toLowerCase());
    }
    return { pin, open };
}

/** Of the asked ids, the host org's live members on THIS operation's roster: never a guest, a stranger or a departed member. */
async function hostMembersOnRoster(hostOrgId: string, operationId: string, rawIds: unknown): Promise<number[]> {
    const asked = sortieIdsOf(rawIds);
    if (asked.length === 0) return [];

    // On THIS operation's roster (the guard has placed the operation in the host org).
    const { data: roster, error: rosterError } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', operationId)
        .in('user_id', asked)
        .limit(SORTIE_MEMBERS_MAX);
    if (rosterError) throw new Error('seatSortiesOf: the roster could not be read');
    const onRoster = [...new Set(((roster ?? []) as Array<{ user_id: unknown }>).map((r) => r.user_id).filter(isPersonId))];
    if (onRoster.length === 0) return [];

    // The host org's live members among them: never a guest.
    const { data: members, error: memberError } = await supabase.from('users')
        .select('id')
        .eq('organization_id', hostOrgId)
        .is('deleted_at', null)
        .in('id', onRoster)
        .limit(SORTIE_MEMBERS_MAX);
    if (memberError) throw new Error('seatSortiesOf: the members could not be read');
    return [...new Set(((members ?? []) as Array<{ id: unknown }>).map((m) => m.id).filter(isPersonId))].sort((a, b) => a - b);
}

/** One member's holding of a certificate this operation's seats name. `stale`: held, past its refresh interval. */
export interface SeatHolding {
    userId: number;
    certificationId: number;
    stale: boolean;
}

/**
 * Same members as the sorties (the host org's live members on this roster; never a guest, whose certificates are another
 * org's). Null with the Academy off: nothing of it is read and nothing is ranked. Throws on a failed read: the panel then
 * ranks nobody and says nothing, never "nobody holds it".
 */
export async function seatHoldingsOf(hostOrgId: string, operationId: string, rawIds: unknown, nowMs: number = Date.now()): Promise<SeatHolding[] | null> {
    if (!hostOrgId) throw new Error('seatHoldingsOf: hostOrgId is required');
    if (!operationId) throw new Error('seatHoldingsOf: operationId is required');
    if (!(await isModuleOn(hostOrgId, 'academy'))) return null;
    const { data: slots, error: slotError } = await supabase.from('operation_ship_slots')
        .select('id, required_certification_id')
        .eq('operation_id', operationId)
        .not('required_certification_id', 'is', null)
        .order('id', { ascending: true })
        .limit(SORTIE_PAGE);
    if (slotError) throw new Error("seatHoldingsOf: the seats' certificates could not be read");
    const wanted = [...new Set(((slots ?? []) as Array<{ required_certification_id: unknown }>).map((s) => s.required_certification_id).filter(isPersonId))];
    if (wanted.length === 0) return [];
    const ids = await hostMembersOnRoster(hostOrgId, operationId, rawIds);
    if (ids.length === 0) return [];
    const { held, stale } = await readSeatHoldings(hostOrgId, wanted, ids, nowMs);
    return ids.flatMap((userId) => [...(held.get(userId) ?? [])].sort((a, b) => a - b)
        .map((certificationId) => ({ userId, certificationId, stale: stale.get(userId)?.has(certificationId) === true })));
}

/**
 * Each asked member's sorties, for the host org's live members on the operation's roster only, on the operations the
 * reader (the dispatcher's session member) may open. Throws on a failed read.
 */
export async function seatSortiesOf(hostOrgId: string, operationId: string, rawIds: unknown, reader: OperationReader | null | undefined): Promise<SeatSorties[]> {
    if (!hostOrgId) throw new Error('seatSortiesOf: hostOrgId is required');
    if (!operationId) throw new Error('seatSortiesOf: operationId is required');
    if (!reader) throw new Error('seatSortiesOf: the reader is required');
    const ids = await hostMembersOnRoster(hostOrgId, operationId, rawIds);
    if (ids.length === 0) return [];

    const flown = new Map<number, Set<string>>(ids.map((id) => [id, new Set<string>()]));
    let cursor: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= SORTIE_PAGES_MAX) throw new Error('seatSortiesOf: the seat log is past its read ceiling');
        let q = supabase.from('operation_seat_events')
            .select('id, operation_id, user_id')
            .eq('organization_id', hostOrgId)
            .eq('kind', 'claim')
            .in('user_id', ids)
            .neq('operation_id', operationId);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(SORTIE_PAGE);
        if (error) throw new Error('seatSortiesOf: the seat log could not be read');
        const rows = (data ?? []) as Array<{ id: unknown; operation_id: unknown; user_id: unknown }>;
        if (rows.length === 0) break;
        for (const r of rows) {
            const id = Number(r.id);
            // A server that ignored the cursor would loop for ever: refuse instead.
            if (!Number.isSafeInteger(id) || (cursor !== null && id <= cursor)) throw new Error('seatSortiesOf: the seat log came back out of order');
            cursor = id;
            if (isPersonId(r.user_id) && typeof r.operation_id === 'string') flown.get(r.user_id)?.add(r.operation_id);
        }
    }

    // operations:manage of the host org opens every one of its operations (operationVerdict's bypass and staff line):
    // no further read. Anyone else (a live deputy, an owner without it) counts only what they open in full.
    if (reader.organizationId === hostOrgId && permissionSatisfied(reader.permissions, 'operations:manage')) {
        return ids.map((userId) => ({ userId, sorties: flown.get(userId)?.size ?? 0 }));
    }
    const claimed = [...new Set([...flown.values()].flatMap((s) => [...s]))].sort();
    const opens = await operationsReaderOpens(hostOrgId, reader, claimed);
    return ids.map((userId) => ({ userId, sorties: [...(flown.get(userId) ?? [])].filter((op) => opens.has(op)).length }));
}
