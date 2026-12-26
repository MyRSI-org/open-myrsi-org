// =============================================================================
// The floor in bulk; which nets a member can hear.
// =============================================================================
// lib/radio.ts authorizeChannelFor (and the operation gate) answers "may THIS member join THIS room" for
// one room; the board (comms:board) and the dock (subset `voice_nets`) need the answer for every net at
// once. `hearableNets` is the SAME rule, batched (tests/commsHearParity.test.ts holds bulk == single for
// every scope). It decides only what is LISTED; joining is still the minter's own check.
//
//   standing nets   LiveKit channels (`radio_channels`, usable slugs only: a legacy `unit-…` / `req-…`
//                   id is never a net) and written-carrier standing nets (`comms_nets`): staff,
//                   never a Client (a comms manager is staff). unit nets a comms manager: every unit
//                   with its radio on and not linked to a standing channel (a linked unit's net IS
//                   that channel, as the dock always read it); anyone else who is not a Client:
//                   their own unit's, after the restricted-unit guard. request nets open requests
//                   only (isActiveStatus). The board: rooms LiveKit lists as live, for a manager or
//                   a party; the dock: the requests the member is the client or a responder on, at
//                   most 50 (a Client's only nets). operation nets the board only: a live
//                   `op-radio-*` room of THIS org's operation, Active, for a non-Client with
//                   operations:view, Operations on, viewerCanSeeOperation; a PIN operation's only to
//                   its staff, a live deputy and its roster.
//
// Stored hear / speak lists advise and never decide. Every read is org-scoped and ≤1,000 rows
// (listCapCeiling); any failure throws — a half-read list is never shown as the whole. Also here: the
// unit leads, the dispatcher's door for them, the order's target list, and a net's name for an
// order's or a call's snapshot.
// =============================================================================

import { supabase, placedClientRoleId, isModuleOn } from './common.js';
import { findActiveBan } from './bans.js';
import { platformBanned } from './platformBanList.js';
import { getOrgEnforcement } from './organizations.js';
import { assertUnitAccess } from './system.js';
import { COMMS_NET_SELECT } from './comms.js';
import { toCommsNet } from './mappers.js';
import type { Tables } from './rows.js';
import { chunksOf } from './exactReads.js';
import { log as baseLog } from '../log.js';
import { hasAnyStaffViewPerm } from '../staffPerms.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { viewerCanSeeOperation } from '../opVisibility.js';
import { pinOpsOpenTo } from './opSorties.js';
import { ACTIVE_REQUEST_STATUSES, isActiveStatus } from '../requestStates.js';
import { listMetaOf } from '../listMeta.js';
import {
    CARRIER_WORDS, isSafeSlug, legacyRequestName, legacyUnitName, netKeyOf, parseRoomRef, requestNetName,
    roomForChannel, roomForOperation, roomForRequest, roomForUnit,
} from '../commsNets.js';
import { COMMS_VOICE_LIMITS, NET_NAME_FALLBACK } from '../commsVoice.js';
import { OperationStatus } from '../../types.js';
import type { BoardNet, CommsNetRecord, ListMeta, ServiceRequestStatus, VoiceNet, VoiceNets } from '../../types.js';

const log = baseLog.child({ module: 'db.commsHear' });

/** Every list read here: PostgREST's response ceiling, and far above any org's nets. */
const NET_READ_CAP = 1_000;
/**
 * The dock lists at most this many of the member's open requests (newest first). One number with the dock, which
 * reads a shorter list as whole and drops a request net it no longer lists (contexts/RadioContext.tsx).
 */
export const DOCK_REQUESTS_MAX = COMMS_VOICE_LIMITS.dockRequestsMax;
/** The member's responder rows read to find their open requests (newest first). */
const RESPONDER_SCAN = 200;

/** Said when a net list cannot be read whole. */
export const NETS_UNREADABLE_WORDS = 'MyRSI couldn\'t read the nets just now. Try again.';

const INT4_MAX = 2_147_483_647;
const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isRowId = (v: unknown): v is number => isPositiveInt(v) && v <= INT4_MAX;
const textOr = (v: unknown, fallback: string): string => (typeof v === 'string' && v.trim() !== '' ? v : fallback);

/** The member as the floor reads them (`toUser`'s User satisfies it). */
export interface HearViewer {
    id: number;
    organizationId?: string | null;
    discordId?: string | null;
    permissions?: string[];
    roleId?: number | null;
    unit?: { id: number } | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

export interface HearOptions {
    for: 'board' | 'dock';
    /**
     * The board's LiveKit rooms live now (lib/radio.ts readLiveKitRooms), or null when LiveKit could not
     * be read: then no request or operation net is listed.
     */
    liveRooms?: ReadonlySet<string> | null;
}

export interface HeardNets {
    /** In order: standing, unit, request, operation. */
    nets: BoardNet[];
    client: boolean;
    /** A comms manager (never a Client): the board's `all` scope. */
    manager: boolean;
    /** The window of the org-config reads behind the standing and unit rows (the board's meta for a manager). */
    meta: ListMeta;
    /** The dock's start net: `radioConfig.channelName` as a room, when it is one of `nets`. */
    startRoom: string | null;
}

type ChannelRow = Pick<Tables<'radio_channels'>, 'id' | 'name' | 'sort_order'>;
/** One select for every unit-net read (read-parity), exactly what the rows below are built from. */
const UNIT_NET_SELECT = 'id, name, sort_order, has_radio_channel, linked_channel_id';
type UnitRow = Pick<Tables<'units'>, 'id' | 'name' | 'sort_order' | 'has_radio_channel' | 'linked_channel_id'>;
type RequestRow = Pick<Tables<'service_requests'>, 'id' | 'client_id' | 'status' | 'created_at'>;
interface OpRow {
    id: string;
    name: string | null;
    status: string | null;
    owner_id: number | null;
    is_special: boolean | null;
    clearance_level: number | null;
    limiting_markers: Array<{ marker_id: number }> | null;
}

function unreadable(organizationId: string, what: string, code: string | undefined): never {
    log.warn('comms: a net read failed', { organizationId, what, code });
    throw new Error(NETS_UNREADABLE_WORDS);
}

/** The facts a net row carries from its overlay, none of them a gate. */
function factsOf(o: CommsNetRecord | undefined): Pick<BoardNet, 'purpose' | 'frequency' | 'callsign' | 'address' | 'port' | 'url' | 'discordChannelId'> {
    return {
        purpose: o?.purpose ?? null,
        frequency: o?.frequency ?? null,
        callsign: o?.callsign ?? null,
        address: o?.address ?? null,
        port: o?.port ?? null,
        url: o?.url ?? null,
        discordChannelId: o?.discordChannelId ?? null,
    };
}

async function readOverlays(organizationId: string, scopes: readonly string[]): Promise<CommsNetRecord[]> {
    const { data, error } = await supabase.from('comms_nets')
        .select(COMMS_NET_SELECT)
        .eq('organization_id', organizationId)
        .in('scope', [...scopes])
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(NET_READ_CAP);
    if (error) unreadable(organizationId, 'overlays', error.code);
    return ((data ?? []) as Parameters<typeof toCommsNet>[0][]).map(toCommsNet);
}

async function readRequestOverlays(organizationId: string, requestIds: readonly string[]): Promise<Map<string, CommsNetRecord>> {
    const out = new Map<string, CommsNetRecord>();
    for (const chunk of chunksOf(requestIds)) {
        const { data, error } = await supabase.from('comms_nets')
            .select(COMMS_NET_SELECT)
            .eq('organization_id', organizationId)
            .eq('scope', 'request')
            .in('request_id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) unreadable(organizationId, 'request overlays', error.code);
        for (const o of ((data ?? []) as Parameters<typeof toCommsNet>[0][]).map(toCommsNet)) {
            if (o.requestId !== null) out.set(o.requestId, o);
        }
    }
    return out;
}

/** This org's requests among `ids` (any status), chunked. */
async function readRequestsById(organizationId: string, ids: readonly string[]): Promise<RequestRow[]> {
    const out: RequestRow[] = [];
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('service_requests')
            .select('id, client_id, status, created_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) unreadable(organizationId, 'requests', error.code);
        out.push(...((data ?? []) as RequestRow[]));
    }
    return out;
}

/**
 * The floor's door, in bulk: a removed member, an active ban (the org's or the platform's) and a suspended org hold no net,
 * whatever their role says. The session gate stands in front of both reads that reach here; this keeps the bulk the same
 * rule as lib/radio.ts all the same (tests/commsHearParity.test.ts). A read that fails throws: a list is never drawn on a
 * guess.
 */
async function holdsAnyNet(organizationId: string, viewer: HearViewer): Promise<boolean> {
    const { data, error } = await supabase.from('users')
        .select('id, deleted_at, discord_id')
        .eq('id', viewer.id)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) unreadable(organizationId, 'member', error.code);
    const row = data as Pick<Tables<'users'>, 'id' | 'deleted_at' | 'discord_id'> | null;
    if (!row || row.deleted_at) return false;
    try {
        // The platform's ban as lib/radio.ts's single floor asks it: the account the row holds now, and the one the
        // caller was given if it differs. A list that cannot be read throws, so this fails closed.
        for (const discordId of new Set([row.discord_id, viewer.discordId].filter((d): d is string => !!d))) {
            if (await platformBanned(discordId)) return false;
        }
        if (await findActiveBan(organizationId, { userId: viewer.id, discordId: viewer.discordId || null })) return false;
        return !(await getOrgEnforcement(organizationId)).suspended;
    } catch (e) {
        log.warn('comms: the member\'s standing could not be read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        throw new Error(NETS_UNREADABLE_WORDS, { cause: e });
    }
}

/** The requests among `ids` the member is a responder on (request_responders is read by THEIR id; the requests were read in-org). */
async function respondsTo(organizationId: string, userId: number, ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('request_responders')
            .select('request_id')
            .eq('user_id', userId)
            .in('request_id', chunk)
            .order('request_id', { ascending: true })
            .limit(chunk.length);
        if (error) unreadable(organizationId, 'responders', error.code);
        for (const r of (data ?? []) as Array<Pick<Tables<'request_responders'>, 'request_id'>>) out.add(r.request_id);
    }
    return out;
}

/**
 * The dock's requests: the member's own open requests as client or responder, newest first, at most DOCK_REQUESTS_MAX. A
 * Client's responder rows never count (such a row outlives a demotion; a Client only ever their own request's net).
 */
async function ownOpenRequests(organizationId: string, userId: number, client: boolean): Promise<RequestRow[]> {
    const [asClient, responderRows] = await Promise.all([
        supabase.from('service_requests')
            .select('id, client_id, status, created_at')
            .eq('organization_id', organizationId)
            .eq('client_id', userId)
            .in('status', [...ACTIVE_REQUEST_STATUSES])
            .order('created_at', { ascending: false })
            .order('id', { ascending: true })
            .limit(DOCK_REQUESTS_MAX),
        client
            ? Promise.resolve({ data: [] as Array<Pick<Tables<'request_responders'>, 'request_id'>>, error: null })
            : supabase.from('request_responders')
                .select('request_id')
                .eq('user_id', userId)
                .order('created_at', { ascending: false })
                .limit(RESPONDER_SCAN),
    ]);
    if (asClient.error) unreadable(organizationId, 'own requests', asClient.error.code);
    if (responderRows.error) unreadable(organizationId, 'responder rows', responderRows.error.code);
    const crewIds = [...new Set(((responderRows.data ?? []) as Array<Pick<Tables<'request_responders'>, 'request_id'>>).map(r => r.request_id))];
    const asCrew = (await readRequestsById(organizationId, crewIds)).filter(r => isActiveStatus(r.status as ServiceRequestStatus));
    const byId = new Map<string, RequestRow>();
    for (const r of [...((asClient.data ?? []) as RequestRow[]), ...asCrew]) {
        if (isActiveStatus(r.status as ServiceRequestStatus)) byId.set(String(r.id), r);
    }
    return newestFirst([...byId.values()]).slice(0, DOCK_REQUESTS_MAX);
}

const newestFirst = (rows: RequestRow[]): RequestRow[] =>
    rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : (String(a.id) < String(b.id) ? -1 : 1)));

/** The org's start net slug (`settings.radioConfig.channelName`), that one key, never the blob's credentials. */
async function readStartSlug(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings')
        .select('value->>channelName')
        .eq('organization_id', organizationId)
        .eq('key', 'radioConfig')
        .maybeSingle();
    if (error) unreadable(organizationId, 'start net', error.code);
    const v: unknown = data ? (data as Record<string, unknown>).channelName : null;
    return typeof v === 'string' && v !== '' ? v : null;
}

/**
 * The nets `viewer` can hear (the floor, in bulk — see the file comment). Throws on a missing org or any
 * failed read. A Client hears only the nets of their own open requests (the dock); the board is never theirs
 * (comms: is Client-denied above the gate). A Client role that cannot be placed, or a roles read that failed,
 * is one of those throws and never a Client's list: the dock leaves whatever a list omits, so a list read on a
 * blip would cut the member the server's own re-check refused to judge. Nothing is listed either way, so this
 * still fails closed.
 */
export async function hearableNets(organizationId: string, viewer: HearViewer, opts: HearOptions): Promise<HeardNets> {
    if (!organizationId) throw new Error('hearableNets: organizationId is required');
    if (!viewer || !isPositiveInt(viewer.id)) throw new Error('hearableNets: a viewer is required');
    const perms = viewer.permissions ?? [];
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) unreadable(organizationId, 'client role', undefined);
    const client = viewer.roleId === clientRoleId;
    if (!(await holdsAnyNet(organizationId, viewer))) {
        return { nets: [], client, manager: false, meta: listMetaOf([], NET_READ_CAP), startRoom: null };
    }
    const manager = !client && permissionSatisfied(perms, 'comms:manage');
    const staff = !client && (manager || hasAnyStaffViewPerm(perms));
    const ownUnitId = !client && isRowId(viewer.unit?.id) ? (viewer.unit?.id as number) : null;
    const wantsConfig = staff || ownUnitId !== null;

    // ── The org's config: standing channels, radio-on units, their overlays ──
    let channels: ChannelRow[] = [];
    let units: UnitRow[] = [];
    let overlays: CommsNetRecord[] = [];
    if (wantsConfig) {
        // A comms manager reads every radio-on unit; anyone else only their own (one row).
        const unitsRead = manager
            ? supabase.from('units')
                .select(UNIT_NET_SELECT)
                .eq('organization_id', organizationId)
                .eq('has_radio_channel', true)
                .order('sort_order', { ascending: true })
                .order('name', { ascending: true })
                .order('id', { ascending: true })
                .limit(NET_READ_CAP)
            : ownUnitId !== null
                ? supabase.from('units')
                    .select(UNIT_NET_SELECT)
                    .eq('organization_id', organizationId)
                    .eq('has_radio_channel', true)
                    .eq('id', ownUnitId)
                    .order('id', { ascending: true })
                    .limit(1)
                : Promise.resolve({ data: [] as UnitRow[], error: null });
        const [channelsRes, unitsRes, overlayRows] = await Promise.all([
            supabase.from('radio_channels')
                .select('id, name, sort_order')
                .eq('organization_id', organizationId)
                .order('sort_order', { ascending: true })
                .order('name', { ascending: true })
                .order('id', { ascending: true })
                .limit(NET_READ_CAP),
            unitsRead,
            readOverlays(organizationId, ['standing', 'unit']),
        ]);
        if (channelsRes.error) unreadable(organizationId, 'channels', channelsRes.error.code);
        if (unitsRes.error) unreadable(organizationId, 'units', (unitsRes.error as { code?: string }).code);
        channels = (channelsRes.data ?? []) as ChannelRow[];
        units = (unitsRes.data ?? []) as UnitRow[];
        overlays = overlayRows;
    }
    const usableChannels = channels.filter(ch => isSafeSlug(ch.id));
    const channelIds = new Set(usableChannels.map(ch => ch.id));
    const channelOverlay = new Map<string, CommsNetRecord>();
    const unitOverlay = new Map<number, CommsNetRecord>();
    const writtenNets: CommsNetRecord[] = [];
    for (const o of overlays) {
        if (o.scope === 'standing' && o.carrier === 'livekit' && o.channelSlug !== null) channelOverlay.set(o.channelSlug, o);
        else if (o.scope === 'unit' && o.unitId !== null) unitOverlay.set(o.unitId, o);
        else if (o.scope === 'standing' && o.carrier !== 'livekit') writtenNets.push(o);
    }

    // ── Standing nets: staff, never a Client ──
    const standing: Array<BoardNet & { order: number }> = [];
    if (staff) {
        for (const ch of usableChannels) {
            standing.push({
                order: ch.sort_order ?? 0,
                key: netKeyOf({ kind: 'channel', slug: ch.id }),
                scope: 'standing',
                carrier: 'livekit',
                room: roomForChannel(ch.id),
                name: textOr(ch.name, NET_NAME_FALLBACK),
                legacyName: null,
                ...factsOf(channelOverlay.get(ch.id)),
            });
        }
        for (const o of writtenNets) {
            standing.push({
                order: o.sortOrder,
                key: netKeyOf({ kind: 'net', id: o.id }),
                scope: 'standing',
                carrier: o.carrier,
                room: null,
                name: textOr(o.name, CARRIER_WORDS[o.carrier]),
                legacyName: null,
                ...factsOf(o),
            });
        }
        standing.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name) || ((a.key ?? '') < (b.key ?? '') ? -1 : 1));
    }

    // ── Unit nets: radio on and not linked to a standing channel; a manager all, anyone else their own ──
    const unitNets: BoardNet[] = [];
    for (const u of units) {
        if (u.has_radio_channel === false) continue;
        // A unit linked to one of this org's usable channels uses THAT net (RadioWidget always did).
        if (u.linked_channel_id !== null && u.linked_channel_id !== undefined && channelIds.has(u.linked_channel_id)) continue;
        if (!manager) {
            if (u.id !== ownUnitId) continue;
            try {
                await assertUnitAccess(u.id, viewer.id, organizationId);
            } catch (e) {
                if ((e as { code?: unknown } | null)?.code === 'UNIT_RESTRICTED') continue;
                throw e;
            }
        }
        const o = unitOverlay.get(u.id);
        const name = textOr(u.name, NET_NAME_FALLBACK);
        unitNets.push({
            key: netKeyOf({ kind: 'unit', unitId: u.id }),
            scope: 'unit',
            carrier: 'livekit',
            room: roomForUnit(u.id),
            name,
            legacyName: o?.legacyName ?? legacyUnitName(name),
            ...factsOf(o),
            unitId: u.id,
        });
    }

    // ── Request nets: open only. The board: live rooms, a manager or a party; the dock: the member's own ──
    let requests: RequestRow[];
    if (opts.for === 'board') {
        const live = opts.liveRooms ?? null;
        const ids = live === null ? [] : [...new Set([...live].flatMap((room) => {
            const ref = parseRoomRef(room);
            return ref?.kind === 'request' ? [ref.id] : [];
        }))];
        const open = (await readRequestsById(organizationId, ids)).filter(r => isActiveStatus(r.status as ServiceRequestStatus));
        let heard = open;
        if (!manager) {
            // A Client only ever their own request's net: a responder row outlives a demotion.
            const crew = client ? new Set<string>() : await respondsTo(organizationId, viewer.id, open.filter(r => r.client_id !== viewer.id).map(r => String(r.id)));
            heard = open.filter(r => r.client_id === viewer.id || crew.has(String(r.id)));
        }
        requests = newestFirst(heard);
    } else {
        requests = await ownOpenRequests(organizationId, viewer.id, client);
    }
    const requestOverlay = await readRequestOverlays(organizationId, requests.map(r => String(r.id)));
    const requestNets: BoardNet[] = requests.flatMap((r): BoardNet[] => {
        const id = String(r.id);
        const room = roomForRequest(id);
        if (parseRoomRef(room)?.kind !== 'request') return [];
        const o = requestOverlay.get(id);
        const net: BoardNet = {
            key: null,
            scope: 'request',
            carrier: 'livekit',
            room,
            name: textOr(o?.name, requestNetName(id)),
            legacyName: o?.legacyName ?? legacyRequestName(id),
            ...factsOf(o),
            requestId: id,
        };
        if (opts.for === 'board' && isRowId(r.client_id)) net.clientUserId = r.client_id;
        return [net];
    });

    // ── Operation nets: the board only, live, this org's, Active and visible to the viewer ──
    const opNets: BoardNet[] = [];
    const live = opts.liveRooms ?? null;
    if (opts.for === 'board' && live !== null && !client && permissionSatisfied(perms, 'operations:view')) {
        const opIds = [...new Set([...live].flatMap((room) => {
            const ref = parseRoomRef(room);
            return ref?.kind === 'operation' ? [ref.id] : [];
        }))];
        if (opIds.length > 0 && await isModuleOn(organizationId, 'operations')) {
            const ops: OpRow[] = [];
            for (const chunk of chunksOf(opIds)) {
                const { data, error } = await supabase.from('operations')
                    .select('id, name, status, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)')
                    .eq('organization_id', organizationId)
                    .in('id', chunk)
                    .order('id', { ascending: true })
                    .limit(chunk.length);
                if (error) unreadable(organizationId, 'operations', error.code);
                ops.push(...((data ?? []) as unknown as OpRow[]));
            }
            const seen = ops.filter(op => op.status === OperationStatus.Active && viewerCanSeeOperation({
                ownerId: op.owner_id ?? undefined,
                organizationId,
                clearanceLevel: op.clearance_level,
                limitingMarkers: (op.limiting_markers ?? []).map(m => ({ id: m.marker_id })),
            }, { ...viewer, organizationId }));
            let pinOpen: { pin: Set<string>; open: Set<string> };
            try {
                pinOpen = await pinOpsOpenTo(organizationId, { ...viewer, organizationId }, seen);
            } catch {
                unreadable(organizationId, 'operation rosters', undefined);
            }
            for (const op of seen) {
                const id = String(op.id).toLowerCase();
                if (pinOpen.pin.has(id) && !pinOpen.open.has(id)) continue;
                const name = textOr(op.name, 'Operation');
                opNets.push({
                    key: null,
                    scope: 'operation',
                    carrier: 'livekit',
                    room: roomForOperation(id),
                    name,
                    legacyName: null,
                    ...factsOf(undefined),
                    operationId: id,
                    operationName: name,
                });
            }
            opNets.sort((a, b) => a.name.localeCompare(b.name) || ((a.room ?? '') < (b.room ?? '') ? -1 : 1));
        }
    }

    let startRoom: string | null = null;
    if (opts.for === 'dock' && staff) {
        const slug = await readStartSlug(organizationId);
        if (slug !== null && standing.some(n => n.room === roomForChannel(slug))) startRoom = roomForChannel(slug);
    }

    const largest = [channels, units, overlays].reduce<unknown[]>((a, b) => (b.length > a.length ? b : a), []);
    const meta = listMetaOf(largest, NET_READ_CAP);
    if (meta.saturated) log.warn('comms nets read saturated — the list may be missing nets', { organizationId, cap: NET_READ_CAP });
    return {
        nets: [...standing.map(({ order: _order, ...net }) => net), ...unitNets, ...requestNets, ...opNets],
        client,
        manager,
        meta,
        startRoom,
    };
}

/** A board row as the dock lists it: the dock never lists an operation's net, nor a request's client. */
function toVoiceNet(n: BoardNet): VoiceNet | null {
    if (n.scope === 'operation') return null;
    const net: VoiceNet = {
        key: n.key, carrier: n.carrier, room: n.room, name: n.name, legacyName: n.legacyName,
        purpose: n.purpose, frequency: n.frequency, callsign: n.callsign, address: n.address, port: n.port,
        url: n.url, discordChannelId: n.discordChannelId, scope: n.scope,
    };
    if (n.unitId !== undefined) net.unitId = n.unitId;
    if (n.requestId !== undefined) net.requestId = n.requestId;
    return net;
}

/**
 * subset `voice_nets` — the dock's list for the authed member (self-scoped by the server; any authed
 * member, a Client included: a Client's request nets ride it). The nets they can hear, the start net when
 * it is one of them, and the units they lead.
 */
export async function listVoiceNets(organizationId: string, viewer: HearViewer): Promise<VoiceNets> {
    if (!organizationId) throw new Error('listVoiceNets: organizationId is required');
    const heard = await hearableNets(organizationId, viewer, { for: 'dock' });
    const nets = heard.nets.map(toVoiceNet).filter((n): n is VoiceNet => n !== null);
    const leadsUnitIds = heard.client ? [] : await ledUnitIds(organizationId, viewer.id);
    return { nets, startRoom: heard.startRoom, leadsUnitIds };
}

// ---------------------------------------------------------------------------
// Unit leads
// ---------------------------------------------------------------------------

/** The units `userId` leads in this org (`units.leader_id`), by id. Throws on a failed read. */
export async function ledUnitIds(organizationId: string, userId: number): Promise<number[]> {
    if (!organizationId) throw new Error('ledUnitIds: organizationId is required');
    if (!isPositiveInt(userId)) return [];
    const { data, error } = await supabase.from('units')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('leader_id', userId)
        .order('id', { ascending: true })
        .limit(NET_READ_CAP);
    if (error) unreadable(organizationId, 'led units', error.code);
    return ((data ?? []) as Array<Pick<Tables<'units'>, 'id'>>).map(r => r.id);
}

/** The members an order names; one form or the other, never both. Null for anything else. */
export function parseMoveTargets(payload: { targetUserIds?: unknown; targetUserId?: unknown } | null | undefined): number[] | null {
    if (!payload || typeof payload !== 'object') return null;
    const { targetUserIds, targetUserId } = payload;
    if (targetUserIds !== undefined && targetUserId !== undefined) return null;
    const list: unknown = targetUserIds !== undefined ? targetUserIds : targetUserId !== undefined ? [targetUserId] : undefined;
    if (!Array.isArray(list) || list.length < 1 || list.length > COMMS_VOICE_LIMITS.moveTargetsMax) return null;
    if (!list.every(isRowId)) return null;
    if (new Set(list).size !== list.length) return null;
    return [...(list as number[])];
}

/** The comms actions a unit's lead may reach without comms:manage (the dispatcher's door; the handler re-checks). */
export const COMMS_UNIT_LEAD_ACTIONS: readonly string[] = ['comms:move', 'comms:call', 'comms:call_reach', 'comms:hail'];

/**
 * The dispatcher's door for a unit's LEAD: only for COMMS_UNIT_LEAD_ACTIONS, read lazily and only when
 * the caller lacks comms:manage. A move needs EVERY member named to sit in a unit the caller leads (read
 * in this org, removed members excluded), and so does a hail its one member; a call (and its reach) needs
 * the room of a unit the caller leads. True opens the door only: lib/radio.ts re-checks everything (in
 * org, not removed, never a Client, the net one they could join). A failed read throws (an opaque 500,
 * never a false 403).
 */
export async function commsUnitLeadCovers(organizationId: string, userId: number, action: string, payload: unknown): Promise<boolean> {
    if (!organizationId) throw new Error('commsUnitLeadCovers: organizationId is required');
    if (!COMMS_UNIT_LEAD_ACTIONS.includes(action) || !isPositiveInt(userId) || !payload || typeof payload !== 'object') return false;
    const p = payload as Record<string, unknown>;
    const led = await ledUnitIds(organizationId, userId);
    if (led.length === 0) return false;
    if (action === 'comms:move' || action === 'comms:hail') {
        const targets = action === 'comms:hail'
            ? (isPositiveInt(p.targetUserId) ? [p.targetUserId] : null)
            : parseMoveTargets({ targetUserIds: p.targetUserIds, targetUserId: p.targetUserId });
        if (targets === null) return false;
        const { data, error } = await supabase.from('users')
            .select('id, unit_id')
            .eq('organization_id', organizationId)
            .in('id', targets)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(targets.length);
        if (error) unreadable(organizationId, 'move targets', error.code);
        const rows = (data ?? []) as Array<Pick<Tables<'users'>, 'id' | 'unit_id'>>;
        return rows.length === targets.length && rows.every(r => r.unit_id !== null && led.includes(r.unit_id));
    }
    return typeof p.roomName === 'string' && led.some(id => roomForUnit(id) === p.roomName);
}

// ---------------------------------------------------------------------------
// A net's name, for an order's or a call's snapshot
// ---------------------------------------------------------------------------

/**
 * The name `room` goes by now, in this org: the channel's, the unit's, the request net's (its overlay, else
 * "Request SR-…"), the operation's. Read for a snapshot: a failed read throws, so an order is never stored
 * under a guessed name.
 */
export async function netNameOfRoom(organizationId: string, room: string): Promise<string> {
    if (!organizationId) throw new Error('netNameOfRoom: organizationId is required');
    const ref = parseRoomRef(room);
    if (ref === null) return NET_NAME_FALLBACK;
    if (ref.kind === 'request') {
        const overlays = await readRequestOverlays(organizationId, [ref.id]);
        return textOr(overlays.get(ref.id)?.name, requestNetName(ref.id));
    }
    const table = ref.kind === 'channel' ? 'radio_channels' : ref.kind === 'unit' ? 'units' : 'operations';
    const { data, error } = await supabase.from(table)
        .select('name')
        .eq('organization_id', organizationId)
        .eq('id', ref.id)
        .maybeSingle();
    if (error) unreadable(organizationId, 'net name', error.code);
    return textOr((data as { name?: unknown } | null)?.name, ref.kind === 'operation' ? 'Operation' : NET_NAME_FALLBACK);
}
