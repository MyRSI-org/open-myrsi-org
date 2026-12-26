// =============================================================================
// The editor's read, the net writers, first sight.
// =============================================================================
// A net is read THROUGH the legacy stores and an overlay.
//   - a standing LiveKit net IS its `radio_channels` row (name, order; room `radio-<slug>`);
//   - a unit net IS its `units` row while `has_radio_channel` (name; room `radio-unit-<id>`);
//   - a standing net on any other carrier is a `comms_nets` row and nothing else;
//   - a request net gets a `comms_nets` row the first time a token is issued for it.
// `comms_nets` holds only what a legacy store cannot say (purpose, in-game frequency and callsign,
// address / port / link, the Discord binding, a written carrier's name and order), so each fact has
// exactly one owner: a LiveKit net's name is written to `radio_channels`, a unit net's name is the
// unit's, and an overlay row for either is made on its first edit ("adopted"). Nothing is back-filled.
//
// The stored hear / speak lists (`comms_net_access`) ADVISE and never refuse. What is enforced is the
// scope's floor in lib/radio.ts. Nothing in this file decides a join.
//
// Operation and request nets are never listed or counted here: the editor's read has standing and unit
// nets only. A net's carrier is fixed when it is made: no writer changes it.
//
// Every list the editor shows is WHOLE or the read fails: the rules are read for the listed nets only,
// in `.in()` chunks, each paged past PostgREST's max-rows against a head count (./exactReads.ts). A save
// of a list names the list its editor loaded (`baseRuleKeys`) and is refused (409 STALE_LIST) when the
// stored one differs, so a save never deletes a rule its editor did not see.
//
// A legacy channel whose id the minter reads as a unit or request room (`unit-…` / `req-…`, made by the
// old Admin › Radio form from a name like "Unit 1"), or that holds a character a net can't carry, can
// never work as a channel. It is listed flagged `unusable`, takes no overlay and no edit, and can be
// reordered and deleted (the only way out of it); NET_IN_USE still applies.
//
// Every export fails closed on a missing org, resolves every key it is sent IN the caller's org before
// it writes, and builds each row from an explicit allowlist. Realtime: every net write emits the id-only
// staff event `comms_update { netKey }` (null for a reorder: the list changed); a write that changes
// `radio_channels` also emits `reference_update`, because `main.radioChannels` changed with it.
// =============================================================================

import { supabase, handleSupabaseError, broadcastToOrg, safeFetch } from './common.js';
import { signalRoomCheck } from './commsCutSignal.js';
import { toCommsNet, toCommsNetAccess } from './mappers.js';
import type { Tables } from './rows.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { sanitizePublicLinkUrl } from '../linkUrl.js';
import { isActiveStatus } from '../requestStates.js';
import { placeOf } from '../adminConsole/pages.js';
import { readExactly, chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import {
    COMMS_NET_LIMITS, DISCORD_CHANNEL_ID_RE, ACCESS_PERMISSION_RE, CARRIER_WORDS, UNIT_ROOM_TAG, REQUEST_ROOM_TAG,
    isCommsCarrier, isCommsAccessMode, isSafeSlug, accessRuleOf, accessRuleKey,
    legacyUnitName, legacyRequestName, requestNetName, slugFromName,
    netKeyOf, parseNetKey, roomForChannel, type CommsNetRef,
} from '../commsNets.js';
import type { NetDiscordRolesRead } from '../commsBot/shapes.js';
import type {
    CommsAccessMode, CommsAccessRule, CommsCarrier, CommsNet, CommsNetAccessRecord, CommsNetKey, CommsNetRecord,
    CommsNetsEditorData, ListMeta, ServiceRequestStatus,
} from '../../types.js';

const log = baseLog.child({ module: 'db.comms' });

/**
 * Every list read here. The editor lists an org's hand-made nets (dozens), so this is a backstop, not
 * a page size; it is also PostgREST's response ceiling. A read that comes back full says so in `meta`.
 */
const NET_READ_CAP = 1_000;

/** The most rules one hear or speak list may hold. Five presets, a handful of units, roles or permissions. */
export const COMMS_ACCESS_RULES_MAX = 50;

/**
 * The rules the editor's read holds per net: its two lists at the cap, twice over (room for a list two
 * saves merged before STALE_LIST existed). It bounds memory; a read over it FAILS, never shortens.
 */
const RULES_READ_PER_NET = 4 * COMMS_ACCESS_RULES_MAX;

/** Said when a list changed since its editor loaded it (409 STALE_LIST). */
export const STALE_LIST_WORDS = 'Someone changed this list while you had it open. Reload it and try again.';

/** Every session satisfies it, so no rule names it. */
const ANY_SESSION_PERMISSION = 'user:manage:self';

/**
 * A permission an "A permission" rule may name, given it is in the catalogue. The ONE test both the
 * editor's picker (`readPermissionChoices`) and the writer (`assertRuleSubjects`) apply, so the picker
 * never offers a name the save refuses, nor hides one it takes.
 */
const isRulePermission = (name: unknown): name is string =>
    typeof name === 'string'
    && name !== ANY_SESSION_PERMISSION
    && name.length <= COMMS_NET_LIMITS.permissionMax
    && ACCESS_PERMISSION_RE.test(name);

/** A new LiveKit net's `radio_channels.color`: neutral. */
const NEUTRAL_NET_COLOR = '#94a3b8';
/** `radio_channels.type` for a net made here (the seeder's word). Nothing reads it. */
const NET_CHANNEL_TYPE = 'voice';
/** Reorder writes `(i + 1) * NET_SORT_STEP`, so a later insert can land between two nets. */
const NET_SORT_STEP = 10;
/** Reorder writes run this many at a time. */
const WRITE_BATCH = 20;

// One select per table, shared by every read of it (read-parity), each exactly what its mapper reads.
export const COMMS_NET_SELECT ='id, scope, carrier, channel_slug, unit_id, operation_id, request_id, name, legacy_name, purpose, frequency, callsign, address, port, url, discord_channel_id, sort_order';
const COMMS_ACCESS_SELECT = 'id, net_id, mode, preset, unit_id, permission, role_id';

type OverlayRow = Pick<Tables<'comms_nets'>,
    | 'id' | 'scope' | 'carrier' | 'channel_slug' | 'unit_id' | 'operation_id' | 'request_id'
    | 'name' | 'legacy_name' | 'purpose' | 'frequency' | 'callsign' | 'address' | 'port' | 'url'
    | 'discord_channel_id' | 'sort_order'>;
type AccessRow = Pick<Tables<'comms_net_access'>, 'id' | 'net_id' | 'mode' | 'preset' | 'unit_id' | 'permission' | 'role_id'>;
type ChannelRow = Pick<Tables<'radio_channels'>, 'id' | 'name' | 'sort_order'>;
type UnitRow = Pick<Tables<'units'>, 'id' | 'name' | 'sort_order'>;

// ---------------------------------------------------------------------------
// Realtime
// ---------------------------------------------------------------------------

/** One net changed (or, with `netKey` null, the standing order). `channelsChanged`: `radio_channels` was written. */
function emitNetChange(organizationId: string, netKey: CommsNetKey | null, channelsChanged: boolean): void {
    if (channelsChanged) broadcastToOrg(organizationId, 'reference_update', {});
    broadcastToOrg(organizationId, 'comms_update', { netKey });
}

// ---------------------------------------------------------------------------
// Input: every value a client sends is re-checked here, whatever the UI did
// ---------------------------------------------------------------------------

// Postgres text refuses NUL, and no control character belongs in a net's words.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** 011's `char_length` counts code points, not UTF-16 units. */
const codePoints = (s: string): number => Array.from(s).length;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function asRecord(raw: unknown, message: string): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(message);
    return raw as Record<string, unknown>;
}

function cleanNetName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw new Error('Give the net a name.');
    if (codePoints(name) > COMMS_NET_LIMITS.nameMax) throw new Error(`Keep the name to ${COMMS_NET_LIMITS.nameMax} characters.`);
    if (CONTROL_CHARS.test(name)) throw new Error('The name has a character that can\'t be saved.');
    return name;
}

/** undefined = not sent; null or blank = cleared; otherwise trimmed text within `max`. */
function optionalText(raw: unknown, max: number, what: string): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw !== 'string') throw new Error(`The ${what} must be text.`);
    const text = raw.trim();
    if (!text) return null;
    if (codePoints(text) > max) throw new Error(`Keep the ${what} to ${max} characters.`);
    if (CONTROL_CHARS.test(text)) throw new Error(`The ${what} has a character that can't be saved.`);
    return text;
}

function optionalAddress(raw: unknown): string | null | undefined {
    const text = optionalText(raw, COMMS_NET_LIMITS.addressMax, 'address');
    if (text && /\s/.test(text)) throw new Error('The address can\'t contain spaces.');
    return text;
}

function optionalPort(raw: unknown): number | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw === '') return null;
    const n = typeof raw === 'string' && /^\d{1,5}$/.test(raw.trim()) ? Number(raw.trim()) : raw;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < COMMS_NET_LIMITS.portMin || n > COMMS_NET_LIMITS.portMax) {
        throw new Error(`The port must be a whole number from ${COMMS_NET_LIMITS.portMin} to ${COMMS_NET_LIMITS.portMax}.`);
    }
    return n;
}

/** A join link: https or discord only, never a private host (lib/linkUrl.ts). */
function optionalLink(raw: unknown): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || (typeof raw === 'string' && raw.trim() === '')) return null;
    const url = sanitizePublicLinkUrl(raw);
    if (url === null || codePoints(url) > COMMS_NET_LIMITS.urlMax) {
        throw new Error('The link must be a public https:// or discord:// address.');
    }
    return url;
}

function optionalDiscordChannel(raw: unknown): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || raw === '') return null;
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!DISCORD_CHANNEL_ID_RE.test(id)) throw new Error('A Discord channel id is 17 to 20 digits.');
    return id;
}

/** The overlay fields a net may carry, each checked, in their column names. undefined = leave as is. */
interface OverlayFields {
    purpose?: string | null;
    frequency?: string | null;
    callsign?: string | null;
    address?: string | null;
    port?: number | null;
    url?: string | null;
    discord_channel_id?: string | null;
}

/** Which fields a net may carry: a LiveKit net (standing or unit) has no address, port or link. */
type FieldSet = 'livekit' | 'written';
const LIVEKIT_ONLY_REFUSED = ['address', 'port', 'url'] as const;

/**
 * Read the seven field keys off a client object and nothing else. A LiveKit net that is SENT an
 * address, port or link is refused (null — a clear — is let through, and writes nothing).
 */
function cleanFields(raw: Record<string, unknown>, set: FieldSet): OverlayFields {
    if (set === 'livekit') {
        for (const k of LIVEKIT_ONLY_REFUSED) {
            if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') {
                throw new Error('A LiveKit net has no address, port or link.');
            }
        }
    }
    const out: OverlayFields = {};
    const purpose = optionalText(raw.purpose, COMMS_NET_LIMITS.purposeMax, 'purpose');
    const frequency = optionalText(raw.frequency, COMMS_NET_LIMITS.frequencyMax, 'frequency');
    const callsign = optionalText(raw.callsign, COMMS_NET_LIMITS.callsignMax, 'callsign');
    const discord = optionalDiscordChannel(raw.discordChannelId);
    if (purpose !== undefined) out.purpose = purpose;
    if (frequency !== undefined) out.frequency = frequency;
    if (callsign !== undefined) out.callsign = callsign;
    if (discord !== undefined) out.discord_channel_id = discord;
    if (set === 'written') {
        const address = optionalAddress(raw.address);
        const port = optionalPort(raw.port);
        const url = optionalLink(raw.url);
        if (address !== undefined) out.address = address;
        if (port !== undefined) out.port = port;
        if (url !== undefined) out.url = url;
    }
    return out;
}

const hasFields = (f: OverlayFields): boolean => Object.keys(f).length > 0;

/** A net's carrier and scope are what it IS: no patch may carry either. */
function refuseIdentityChange(patch: Record<string, unknown>): void {
    if (hasOwn(patch, 'carrier')) throw new Error('A net\'s carrier can\'t be changed. Make a new net on the other carrier instead.');
    if (hasOwn(patch, 'scope')) throw new Error('A net can\'t move to another scope. Make a new net instead.');
}

function actorOf(actorId: unknown): number | null {
    return typeof actorId === 'number' && Number.isSafeInteger(actorId) && actorId > 0 ? actorId : null;
}

/** Longest legacy channel id a key may name. `radio_channels.id` is unbounded text; this bounds a request. */
const LEGACY_SLUG_MAX = 500;
const CHANNEL_KEY_PREFIX = 'channel:';

/**
 * A `channel:` key naming a legacy channel whose id `parseNetKey` refuses (it starts `unit-` / `req-`, or
 * holds a character a net can't carry). Its id is only ever compared with `.eq()` against this org's
 * rows, which takes any text. Used by the writers that act on the `radio_channels` row alone.
 */
function parseLegacyChannelKey(rawKey: unknown): { kind: 'channel'; slug: string } | null {
    if (typeof rawKey !== 'string' || !rawKey.startsWith(CHANNEL_KEY_PREFIX)) return null;
    const slug = rawKey.slice(CHANNEL_KEY_PREFIX.length);
    return slug.length > 0 && slug.length <= LEGACY_SLUG_MAX && !slug.includes('\u0000') ? { kind: 'channel', slug } : null;
}

/** Why an unusable legacy channel can only be deleted. */
function unusableNetWords(slug: string): string {
    return slug.startsWith(UNIT_ROOM_TAG) || slug.startsWith(REQUEST_ROOM_TAG)
        ? 'This net can only be deleted: its id reads as a unit or request room. Make a new net instead.'
        : 'This net can only be deleted: its id has a character a net can\'t use. Make a new net instead.';
}

/** A key the overlay writers (edit, lists) act on: a net that can carry an overlay. */
function requireNetRef(rawKey: unknown): CommsNetRef {
    const ref = parseNetKey(rawKey);
    if (ref) return ref;
    const legacy = parseLegacyChannelKey(rawKey);
    if (legacy) throw new Error(unusableNetWords(legacy.slug));
    throw new Error('That net was not found.');
}

/** A key the row writers (reorder, delete) act on: a net, or an unusable legacy channel. */
function requireRowRef(rawKey: unknown): CommsNetRef {
    const ref = parseNetKey(rawKey) ?? parseLegacyChannelKey(rawKey);
    if (!ref) throw new Error('That net was not found.');
    return ref;
}

// ---------------------------------------------------------------------------
// Resolution: every key is looked up IN the caller's org before anything is written
// ---------------------------------------------------------------------------

/** A key that names nothing in this org. Never the slug in the audit: it is client text. */
function netNotFound(organizationId: string, fn: string, ref: CommsNetRef): SecurityDenial {
    return new SecurityDenial('That net was not found in this organization.', {
        auditEvent: 'authz.cross_org.denied',
        fields: {
            fn, organizationId, netKind: ref.kind,
            ...(ref.kind === 'unit' ? { unitId: ref.unitId } : {}),
            ...(ref.kind === 'net' ? { netId: ref.id } : {}),
        },
    });
}

type EditableNet =
    | { kind: 'channel'; slug: string; key: CommsNetKey }
    | { kind: 'unit'; unitId: number; key: CommsNetKey }
    | { kind: 'net'; id: string; key: CommsNetKey; carrier: CommsCarrier };

/** A standing or unit net the editor may change: in the caller's org, and still a net. */
async function resolveEditableNet(organizationId: string, ref: CommsNetRef, fn: string): Promise<EditableNet> {
    switch (ref.kind) {
        case 'channel': {
            const { data, error } = await supabase.from('radio_channels')
                .select('id')
                .eq('organization_id', organizationId)
                .eq('id', ref.slug)
                .maybeSingle();
            handleSupabaseError({ error, message: 'Failed to read the net' });
            if (!data) throw netNotFound(organizationId, fn, ref);
            return { kind: 'channel', slug: ref.slug, key: netKeyOf(ref) };
        }
        case 'unit': {
            const { data, error } = await supabase.from('units')
                .select('id, has_radio_channel')
                .eq('organization_id', organizationId)
                .eq('id', ref.unitId)
                .maybeSingle();
            handleSupabaseError({ error, message: 'Failed to read the net' });
            if (!data) throw netNotFound(organizationId, fn, ref);
            if (data.has_radio_channel === false) {
                throw new Error('This unit\'s net is switched off. Turn it on in the unit editor first.');
            }
            return { kind: 'unit', unitId: ref.unitId, key: netKeyOf(ref) };
        }
        case 'net': {
            const { data, error } = await supabase.from('comms_nets')
                .select('id, scope, carrier')
                .eq('organization_id', organizationId)
                .eq('id', ref.id)
                .maybeSingle();
            handleSupabaseError({ error, message: 'Failed to read the net' });
            if (!data) throw netNotFound(organizationId, fn, ref);
            // A LiveKit standing net is addressed by its channel; an operation or request net is not
            // edited here.
            if (data.scope !== 'standing' || data.carrier === 'livekit') {
                throw new Error('Only standing and unit nets are edited here.');
            }
            return { kind: 'net', id: ref.id, key: netKeyOf(ref), carrier: data.carrier as CommsCarrier };
        }
    }
}

// ---------------------------------------------------------------------------
// The Discord binding: asked before a channel is written, the note after
// ---------------------------------------------------------------------------

/** Loaded on use: lib/commsBot/bindings.ts reaches lib/discord.ts, which this barrel member must not import at load. */
const bindings = () => import('../commsBot/bindings.js');

/** A channel the patch names (not a clear) is refused in words unless it is this org's guild's, of the net's kind, and no other net's. */
async function guardBinding(organizationId: string, fields: OverlayFields, carrier: CommsCarrier, selfNetId: string | null): Promise<void> {
    if (typeof fields.discord_channel_id !== 'string') return;
    await (await bindings()).assertChannelBindable(organizationId, fields.discord_channel_id, { carrier, selfNetId });
}

/** The overlay row of a standing LiveKit or unit net, if it has been adopted. */
async function findOverlayId(organizationId: string, net: Extract<EditableNet, { kind: 'channel' | 'unit' }>): Promise<string | null> {
    let q = supabase.from('comms_nets').select('id').eq('organization_id', organizationId);
    q = net.kind === 'channel'
        ? q.eq('scope', 'standing').eq('channel_slug', net.slug)
        : q.eq('scope', 'unit').eq('unit_id', net.unitId);
    const { data, error } = await q.maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the net' });
    return data ? String(data.id) : null;
}

/**
 * Adopt a standing LiveKit or unit net: its overlay row, made on the first edit, with `fields`. An
 * adopted net is updated in place. Two first edits at once meet on the full UNIQUE (`organization_id,
 * channel_slug` / `unit_id`): the loser's 23505 is read as "already adopted" and it updates instead.
 */
async function writeOverlay(
    organizationId: string,
    actorId: number | null,
    net: Extract<EditableNet, { kind: 'channel' | 'unit' }>,
    fields: OverlayFields,
): Promise<string> {
    const update = async (id: string): Promise<string> => {
        if (!hasFields(fields)) return id;
        const { data, error } = await supabase.from('comms_nets')
            .update({ ...fields, updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('organization_id', organizationId)
            .select('id')
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to save the net' });
        if (!data) throw new Error('Failed to save the net');
        return id;
    };

    const existing = await findOverlayId(organizationId, net);
    if (existing) return update(existing);

    const row = {
        organization_id: organizationId,
        scope: net.kind === 'channel' ? 'standing' : 'unit',
        carrier: 'livekit',
        channel_slug: net.kind === 'channel' ? net.slug : null,
        unit_id: net.kind === 'unit' ? net.unitId : null,
        created_by: actorId,
        ...fields,
    };
    const { data, error } = await supabase.from('comms_nets').insert(row).select('id').single();
    if (error && error.code === '23505') {
        const raced = await findOverlayId(organizationId, net);
        if (raced) return update(raced);
    }
    handleSupabaseError({ error, message: 'Failed to save the net' });
    if (!data) throw new Error('Failed to save the net');
    return String(data.id);
}

// ---------------------------------------------------------------------------
// The start net (`settings.radioConfig.channelName`, set through admin:update_radio_config)
// ---------------------------------------------------------------------------

/** The slug people start on, or null. Reads that one key of the blob, never its credentials. */
async function readStartChannel(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings')
        .select('value->>channelName')
        .eq('organization_id', organizationId)
        .eq('key', 'radioConfig')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the start net' });
    const v: unknown = data ? (data as Record<string, unknown>).channelName : null;
    return typeof v === 'string' && v !== '' ? v : null;
}

/** Said when a start net names no channel of this org. */
export const NOT_ORG_NET_WORDS = 'That net isn\'t one of this org\'s nets.';

/**
 * admin:update_radio_config's `channelName` (the net people start on), checked before it is stored:
 * `''` or null clears it; anything else must be the id of one of this org's standing LiveKit channels,
 * and one that works as a net. Returns the value to store. Org-scoped: throws without an org.
 */
export async function checkStartNet(organizationId: string, raw: unknown): Promise<string | null> {
    if (!organizationId) throw new Error('checkStartNet: organizationId is required');
    if (raw === null) return null;
    if (raw === '') return '';
    function notOurs(): never {
        throw new SecurityDenial(NOT_ORG_NET_WORDS, {
            auditEvent: 'authz.cross_org.denied',
            fields: { fn: 'checkStartNet', organizationId },
        });
    }
    if (typeof raw !== 'string' || raw.length > LEGACY_SLUG_MAX || raw.includes('\u0000')) notOurs();
    const { data, error } = await supabase.from('radio_channels')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('id', raw)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the net' });
    if (!data) notOurs();
    if (!isSafeSlug(raw)) throw new Error('That net can\'t be used, so nobody can start on it. Pick another.');
    return raw;
}

// ---------------------------------------------------------------------------
// The editor's read (subset `comms_nets`, radio:manage)
// ---------------------------------------------------------------------------

function groupAccess(rows: readonly AccessRow[]): Map<string, { hear: CommsAccessRule[]; speak: CommsAccessRule[] }> {
    const byNet = new Map<string, { hear: CommsAccessRule[]; speak: CommsAccessRule[] }>();
    for (const row of rows) {
        const rec: CommsNetAccessRecord = toCommsNetAccess(row);
        const lists = byNet.get(rec.netId) ?? { hear: [], speak: [] };
        if (rec.mode === 'hear') lists.hear.push(rec.rule);
        else if (rec.mode === 'speak') lists.speak.push(rec.rule);
        byNet.set(rec.netId, lists);
    }
    return byNet;
}

/**
 * The hear / speak rules of `netIds` (overlay ids of THIS org), every one of them: `.in()` chunks of at
 * most IN_LIST_CHUNK ids, each read to its head count in pages (a max-rows below any page size cannot
 * shorten it). A failure, a read over RULES_READ_PER_NET per net, or rows that changed mid-read throws:
 * the editor gets whole lists or none, never a short one it would save back over the rest.
 */
async function readRulesOf(organizationId: string, netIds: readonly string[]): Promise<AccessRow[]> {
    if (!organizationId) throw new Error('readRulesOf: organizationId is required');
    const out: AccessRow[] = [];
    for (const chunk of chunksOf(netIds, IN_LIST_CHUNK)) {
        try {
            const rows = await readExactly<AccessRow>("the nets' hear and speak lists", chunk.length * RULES_READ_PER_NET,
                () => supabase.from('comms_net_access')
                    .select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId)
                    .in('net_id', chunk),
                (from, to) => supabase.from('comms_net_access')
                    .select(COMMS_ACCESS_SELECT)
                    .eq('organization_id', organizationId)
                    .in('net_id', chunk)
                    .order('id')
                    .range(from, to));
            out.push(...rows);
        } catch (e) {
            log.warn('comms nets: the hear / speak lists could not be read whole', { organizationId, nets: chunk.length, kind: e instanceof Error ? e.name : typeof e });
            throw new Error('Failed to read the nets', { cause: e });
        }
    }
    return out;
}

/**
 * The names the editor's "A permission" preset offers: the catalogue `assertRuleSubjects` checks a
 * save against (`permissions`, global — the code-defined list every role draws its grants from, so
 * no org filter exists to apply), kept to `isRulePermission`, sorted by code point (the database's
 * collation may order `:` and `_` differently). Names only. A failed read FAILS the editor read: an
 * empty list would hide the preset and say nothing. The catalogue is ~90 names; a read that comes
 * back full is logged (the picker may then be missing names; the writer still takes any catalogued one).
 */
async function readPermissionChoices(): Promise<string[]> {
    const { data, error } = await supabase.from('permissions')
        .select('name')
        .order('name')
        .limit(NET_READ_CAP);
    handleSupabaseError({ error, message: 'Failed to read the nets' });
    if (!Array.isArray(data)) throw new Error('Failed to read the nets');
    if (data.length >= NET_READ_CAP) log.warn('permission catalogue read saturated — the permission picker may be missing names', { cap: NET_READ_CAP });
    const names = (data as Array<{ name: unknown }>).map(r => r.name).filter(isRulePermission);
    return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Every standing and unit net of the org, read through the legacy stores and the overlay, with the
 * advisory hear / speak lists. No operation or request net, no count of one. Standing nets come first
 * in their order, then unit nets in the unit order. A legacy channel no net can be carried on is
 * listed `unusable`, with no overlay and empty lists.
 *
 * `meta` is about NETS: it describes the window of the three reads the list is built from (channels,
 * units, overlays — the org's own config with no per-row filter, so a count here withholds nothing).
 * `cap` is each read's bound, `returned` the fullest read's row count, and `saturated` is true when ANY
 * of them came back full (the list may then be missing nets). The lists are never in it: they are read
 * whole, for the listed nets only, or the read fails (`readRulesOf`).
 *
 * `permissionChoices` is what the "A permission" preset offers (`readPermissionChoices`): the names a
 * save of that rule is checked against, so the picker and the writer never disagree.
 */
export async function listNetsForEditor(organizationId: string): Promise<CommsNetsEditorData> {
    if (!organizationId) throw new Error('listNetsForEditor: organizationId is required');

    const [channelsRes, unitsRes, overlayRows, startSlug, permissionChoices] = await Promise.all([
        supabase.from('radio_channels')
            .select('id, name, sort_order')
            .eq('organization_id', organizationId)
            .order('sort_order').order('name').order('id')
            .limit(NET_READ_CAP),
        supabase.from('units')
            .select('id, name, sort_order')
            .eq('organization_id', organizationId)
            .eq('has_radio_channel', true)
            .order('sort_order').order('name').order('id')
            .limit(NET_READ_CAP),
        // The list is then the legacy nets alone.
        safeFetch<OverlayRow[]>(
            supabase.from('comms_nets')
                .select(COMMS_NET_SELECT)
                .eq('organization_id', organizationId)
                .in('scope', ['standing', 'unit'])
                .order('sort_order').order('id')
                .limit(NET_READ_CAP),
            [], 'comms_nets (editor)'),
        readStartChannel(organizationId),
        readPermissionChoices(),
    ]);
    handleSupabaseError({ error: channelsRes.error, message: 'Failed to read the nets' });
    handleSupabaseError({ error: unitsRes.error, message: 'Failed to read the nets' });
    const channels = (channelsRes.data ?? []) as ChannelRow[];
    const units = (unitsRes.data ?? []) as UnitRow[];
    const overlays: CommsNetRecord[] = (overlayRows ?? []).map(toCommsNet);

    const channelOverlay = new Map<string, CommsNetRecord>();
    const unitOverlay = new Map<number, CommsNetRecord>();
    const writtenNets: CommsNetRecord[] = [];
    for (const o of overlays) {
        if (o.scope === 'standing' && o.carrier === 'livekit' && o.channelSlug !== null) channelOverlay.set(o.channelSlug, o);
        else if (o.scope === 'unit' && o.unitId !== null) unitOverlay.set(o.unitId, o);
        else if (o.scope === 'standing' && o.carrier !== 'livekit') writtenNets.push(o);
    }

    // The lists of the nets this read LISTS, and no others (a switched-off unit's overlay keeps its rules,
    // unread). Before 011 there is no overlay, so nothing is read.
    const listedOverlayIds = [
        ...channels.flatMap(ch => {
            const o = isSafeSlug(ch.id) ? channelOverlay.get(ch.id) : undefined;
            return o ? [o.id] : [];
        }),
        ...units.flatMap(u => {
            const o = unitOverlay.get(u.id);
            return o ? [o.id] : [];
        }),
        ...writtenNets.map(o => o.id),
    ];
    const access = groupAccess(await readRulesOf(organizationId, [...new Set(listedOverlayIds)]));
    const accessOf = (overlay: CommsNetRecord | undefined) => {
        const lists = overlay ? access.get(overlay.id) : undefined;
        return { hear: lists ? [...lists.hear] : [], speak: lists ? [...lists.speak] : [] };
    };

    const standing: CommsNet[] = [];
    for (const ch of channels) {
        if (!isSafeSlug(ch.id)) {
            // A legacy channel the minter reads as a unit or request room (or that no net can carry):
            // listed so it can be deleted, with nothing of an overlay (011 refuses one for it).
            standing.push({
                key: netKeyOf({ kind: 'channel', slug: ch.id }),
                scope: 'standing',
                carrier: 'livekit',
                name: ch.name,
                legacyName: null,
                purpose: null,
                frequency: null,
                callsign: null,
                address: null,
                port: null,
                url: null,
                discordChannelId: null,
                sortOrder: ch.sort_order ?? 0,
                isStartNet: startSlug !== null && ch.id === startSlug,
                channelSlug: ch.id,
                unusable: true,
                access: { hear: [], speak: [] },
            });
            continue;
        }
        const o = channelOverlay.get(ch.id);
        standing.push({
            key: netKeyOf({ kind: 'channel', slug: ch.id }),
            scope: 'standing',
            carrier: 'livekit',
            name: ch.name,
            legacyName: null,
            purpose: o?.purpose ?? null,
            frequency: o?.frequency ?? null,
            callsign: o?.callsign ?? null,
            address: o?.address ?? null,
            port: o?.port ?? null,
            url: o?.url ?? null,
            discordChannelId: o?.discordChannelId ?? null,
            sortOrder: ch.sort_order ?? 0,
            isStartNet: startSlug !== null && ch.id === startSlug,
            channelSlug: ch.id,
            access: accessOf(o),
        });
    }
    for (const o of writtenNets) {
        standing.push({
            key: netKeyOf({ kind: 'net', id: o.id }),
            scope: 'standing',
            carrier: o.carrier,
            name: o.name ?? CARRIER_WORDS[o.carrier],
            legacyName: null,
            purpose: o.purpose,
            frequency: o.frequency,
            callsign: o.callsign,
            address: o.address,
            port: o.port,
            url: o.url,
            discordChannelId: o.discordChannelId,
            sortOrder: o.sortOrder,
            isStartNet: false,
            access: accessOf(o),
        });
    }
    standing.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    const unitNets: CommsNet[] = units.map((u): CommsNet => {
        const o = unitOverlay.get(u.id);
        return {
            key: netKeyOf({ kind: 'unit', unitId: u.id }),
            scope: 'unit',
            carrier: 'livekit',
            name: u.name,
            // The name the dock and the console guessed, kept as a note for one pass.
            legacyName: o?.legacyName ?? legacyUnitName(u.name),
            purpose: o?.purpose ?? null,
            frequency: o?.frequency ?? null,
            callsign: o?.callsign ?? null,
            address: o?.address ?? null,
            port: o?.port ?? null,
            url: o?.url ?? null,
            discordChannelId: o?.discordChannelId ?? null,
            sortOrder: u.sort_order ?? 0,
            isStartNet: startSlug !== null && startSlug === `unit-${u.id}`,
            unitId: u.id,
            access: accessOf(o),
        };
    });

    // Nets, never rules: the three net reads, each bounded by NET_READ_CAP.
    const counts = [channels.length, units.length, (overlayRows ?? []).length];
    const returned = Math.min(NET_READ_CAP, Math.max(...counts));
    const meta: ListMeta = { cap: NET_READ_CAP, returned, saturated: returned >= NET_READ_CAP, oldestIncludedAt: null };
    if (meta.saturated) log.warn('comms nets read saturated — the editor list is TRUNCATED', { organizationId, cap: NET_READ_CAP, counts });
    return { nets: [...standing, ...unitNets], meta, permissionChoices };
}

// ---------------------------------------------------------------------------
// Writers (comms:*, radio:manage)
// ---------------------------------------------------------------------------

/** What a create or edit is sent. Every value is checked here; nothing is spread into a row. */
export interface CommsNetInput {
    name?: unknown;
    carrier?: unknown;
    purpose?: unknown;
    frequency?: unknown;
    callsign?: unknown;
    address?: unknown;
    port?: unknown;
    url?: unknown;
    discordChannelId?: unknown;
}

/** The org's channel slugs (to mint a free one) and the bottom of the standing order. */
async function readStandingLayout(organizationId: string): Promise<{ slugs: string[]; maxOrder: number }> {
    const [channels, written] = await Promise.all([
        supabase.from('radio_channels')
            .select('id, sort_order')
            .eq('organization_id', organizationId)
            .order('id')
            .limit(NET_READ_CAP),
        supabase.from('comms_nets')
            .select('sort_order')
            .eq('organization_id', organizationId)
            .eq('scope', 'standing')
            .neq('carrier', 'livekit')
            .order('sort_order', { ascending: false })
            .limit(1),
    ]);
    handleSupabaseError({ error: channels.error, message: 'Failed to read the nets' });
    handleSupabaseError({ error: written.error, message: 'Failed to read the nets' });
    const rows = (channels.data ?? []) as Array<Pick<Tables<'radio_channels'>, 'id' | 'sort_order'>>;
    const top = ((written.data ?? []) as Array<Pick<Tables<'comms_nets'>, 'sort_order'>>)[0]?.sort_order ?? 0;
    const maxOrder = rows.reduce((m, r) => Math.max(m, r.sort_order ?? 0), top);
    return { slugs: rows.map(r => r.id), maxOrder };
}

/**
 * The `radio_channels` row of a new LiveKit net, under a slug the SERVER mints from its name (a client
 * never names a room: `slugFromName` refuses the minter's `unit-` / `req-` tags and holds `net-` back).
 * A 23505 on the slug (a create that raced this one) takes the next free suffix, once.
 */
async function insertChannel(organizationId: string, name: string, sortOrder: number, taken: string[]): Promise<string> {
    const used = [...taken];
    for (let attempt = 0; attempt < 2; attempt++) {
        const slug = slugFromName(name, used);
        const { error } = await supabase.from('radio_channels').insert({
            id: slug,
            organization_id: organizationId,
            name,
            type: NET_CHANNEL_TYPE,
            color: NEUTRAL_NET_COLOR,
            sort_order: sortOrder,
        });
        if (!error) return slug;
        if (error.code !== '23505') handleSupabaseError({ error, message: 'Failed to create the net' });
        used.push(slug);
    }
    throw new Error('Two nets with that name were made at once. Try again.');
}

/**
 * comms:create_net — a standing net, placed last. LiveKit: the channel row FIRST, then the overlay
 * (only when the net carries a field the channel cannot hold). If the overlay write fails the net
 * still exists, read through its channel, and the create SUCCEEDS with `detailsSaved: false` (the
 * client says so): throwing there would invite a retry that makes a second net. Any other carrier:
 * one `comms_nets` row. Returns the net's key (and a LiveKit net's minted slug).
 */
export async function createStandingNet(
    organizationId: string,
    actorId: number | null,
    input: CommsNetInput,
): Promise<{ key: CommsNetKey; channelSlug: string | null; detailsSaved: boolean }> {
    if (!organizationId) throw new Error('createStandingNet: organizationId is required');
    const raw = asRecord(input, 'Give the net a name.');
    const name = cleanNetName(raw.name);
    if (!isCommsCarrier(raw.carrier)) throw new Error('Pick the carrier the net runs on.');
    const carrier: CommsCarrier = raw.carrier;
    const fields = cleanFields(raw, carrier === 'livekit' ? 'livekit' : 'written');
    await guardBinding(organizationId, fields, carrier, null);
    const actor = actorOf(actorId);
    const layout = await readStandingLayout(organizationId);
    const sortOrder = layout.maxOrder + NET_SORT_STEP;

    if (carrier === 'livekit') {
        const slug = await insertChannel(organizationId, name, sortOrder, layout.slugs);
        const key = netKeyOf({ kind: 'channel', slug });
        let detailsSaved = true;
        if (hasFields(fields)) {
            const { error } = await supabase.from('comms_nets').insert({
                organization_id: organizationId,
                scope: 'standing',
                carrier: 'livekit',
                channel_slug: slug,
                created_by: actor,
                ...fields,
            });
            if (error) {
                detailsSaved = false;
                log.warn('comms net overlay write failed after its channel was made', { organizationId, code: error.code });
            }
        }
        emitNetChange(organizationId, key, true);
        return { key, channelSlug: slug, detailsSaved };
    }

    const { data, error } = await supabase.from('comms_nets')
        .insert({
            organization_id: organizationId,
            scope: 'standing',
            carrier,
            name,
            sort_order: sortOrder,
            created_by: actor,
            ...fields,
        })
        .select('id')
        .single();
    handleSupabaseError({ error, message: 'Failed to create the net' });
    if (!data) throw new Error('Failed to create the net');
    const key = netKeyOf({ kind: 'net', id: String(data.id) });
    if (carrier === 'discord_voice' && typeof fields.discord_channel_id === 'string') {
        await (await bindings()).syncBindingNote(organizationId, String(data.id), null);
    }
    if (carrier === 'discord_text' && typeof fields.discord_channel_id === 'string') {
        await (await bindings()).syncBindingTopic(organizationId, String(data.id), null);
    }
    emitNetChange(organizationId, key, false);
    return { key, channelSlug: null, detailsSaved: true };
}

/**
 * comms:update_net — `patch` read through the net's allowlist: a standing LiveKit net takes a name
 * (written to `radio_channels`) and the overlay fields but no address, port or link; a unit net takes
 * the overlay fields (its name is the unit's); a written carrier's net takes its name and every field.
 * The carrier and scope never change. A LiveKit or unit net is adopted on its first edit.
 */
export async function updateNet(
    organizationId: string,
    actorId: number | null,
    rawKey: unknown,
    rawPatch: unknown,
): Promise<{ key: CommsNetKey }> {
    if (!organizationId) throw new Error('updateNet: organizationId is required');
    const ref = requireNetRef(rawKey);
    const patch = asRecord(rawPatch, 'Nothing to change.');
    refuseIdentityChange(patch);
    const actor = actorOf(actorId);
    const net = await resolveEditableNet(organizationId, ref, 'updateNet');

    if (net.kind === 'unit') {
        if (patch.name !== undefined) throw new Error('A unit net takes its unit\'s name. Rename the unit to rename its net.');
        const fields = cleanFields(patch, 'livekit');
        if (!hasFields(fields)) return { key: net.key };
        await guardBinding(organizationId, fields, 'livekit', await findOverlayId(organizationId, net));
        await writeOverlay(organizationId, actor, net, fields);
        emitNetChange(organizationId, net.key, false);
        return { key: net.key };
    }

    if (net.kind === 'channel') {
        const name = patch.name !== undefined ? cleanNetName(patch.name) : undefined;
        const fields = cleanFields(patch, 'livekit');
        if (name === undefined && !hasFields(fields)) return { key: net.key };
        await guardBinding(organizationId, fields, 'livekit', await findOverlayId(organizationId, net));
        if (name !== undefined) {
            const { data, error } = await supabase.from('radio_channels')
                .update({ name })
                .eq('id', net.slug)
                .eq('organization_id', organizationId)
                .select('id')
                .maybeSingle();
            handleSupabaseError({ error, message: 'Failed to rename the net' });
            if (!data) throw netNotFound(organizationId, 'updateNet', ref);
        }
        if (hasFields(fields)) await writeOverlay(organizationId, actor, net, fields);
        emitNetChange(organizationId, net.key, name !== undefined);
        return { key: net.key };
    }

    const name = patch.name !== undefined ? cleanNetName(patch.name) : undefined;
    const fields = cleanFields(patch, 'written');
    if (name === undefined && !hasFields(fields)) return { key: net.key };
    await guardBinding(organizationId, fields, net.carrier, net.id);
    // A Discord voice net's note, and a Discord text net's channel topic, follow its channel and its name (bound, renamed, unbound).
    const bindingMoves = name !== undefined || fields.discord_channel_id !== undefined;
    const noteMoves = net.carrier === 'discord_voice' && bindingMoves;
    const topicMoves = net.carrier === 'discord_text' && bindingMoves;
    const before = noteMoves || topicMoves ? await (await bindings()).readBindingBefore(organizationId, net.id) : null;
    const { data, error } = await supabase.from('comms_nets')
        .update({ ...fields, ...(name !== undefined ? { name } : {}), updated_at: new Date().toISOString() })
        .eq('id', net.id)
        .eq('organization_id', organizationId)
        .eq('scope', 'standing')
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to save the net' });
    if (!data) throw netNotFound(organizationId, 'updateNet', ref);
    if (noteMoves) await (await bindings()).syncBindingNote(organizationId, net.id, before);
    if (topicMoves) await (await bindings()).syncBindingTopic(organizationId, net.id, before);
    emitNetChange(organizationId, net.key, false);
    return { key: net.key };
}

type StandingRef = Exclude<CommsNetRef, { kind: 'unit' }>;

/**
 * comms:reorder_nets — the standing nets, top first. Each lands in its own store's `sort_order`
 * (`radio_channels` for a LiveKit net, `comms_nets` for the rest) as `(i + 1) * 10`. Every key must
 * name a standing net of this org; one that does not refuses the whole reorder before any write. An
 * unusable legacy channel is listed among them, so it is reordered with them.
 */
export async function reorderStandingNets(organizationId: string, rawKeys: unknown): Promise<{ count: number }> {
    if (!organizationId) throw new Error('reorderStandingNets: organizationId is required');
    if (!Array.isArray(rawKeys) || rawKeys.length === 0) throw new Error('Nothing to reorder.');
    if (rawKeys.length > NET_READ_CAP) throw new Error('Too many nets to reorder at once.');
    const refs: StandingRef[] = [];
    const seen = new Set<string>();
    for (const raw of rawKeys) {
        const ref = requireRowRef(raw);
        if (ref.kind === 'unit') throw new Error('Unit nets follow the unit order. Reorder them in the unit editor.');
        const key = netKeyOf(ref);
        if (seen.has(key)) throw new Error('A net appears twice in the new order.');
        seen.add(key);
        refs.push(ref);
    }

    const [channels, written] = await Promise.all([
        supabase.from('radio_channels')
            .select('id')
            .eq('organization_id', organizationId)
            .order('id')
            .limit(NET_READ_CAP),
        supabase.from('comms_nets')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('scope', 'standing')
            .neq('carrier', 'livekit')
            .order('id')
            .limit(NET_READ_CAP),
    ]);
    handleSupabaseError({ error: channels.error, message: 'Failed to read the nets' });
    handleSupabaseError({ error: written.error, message: 'Failed to read the nets' });
    const channelIds = new Set(((channels.data ?? []) as Array<{ id: string }>).map(r => r.id));
    const writtenIds = new Set(((written.data ?? []) as Array<{ id: string }>).map(r => String(r.id).toLowerCase()));
    for (const ref of refs) {
        const known = ref.kind === 'channel' ? channelIds.has(ref.slug) : writtenIds.has(ref.id);
        if (!known) throw netNotFound(organizationId, 'reorderStandingNets', ref);
    }

    const now = new Date().toISOString();
    const writes = refs.map((ref, i) => async () => {
        const sortOrder = (i + 1) * NET_SORT_STEP;
        const { error } = ref.kind === 'channel'
            ? await supabase.from('radio_channels')
                .update({ sort_order: sortOrder })
                .eq('id', ref.slug)
                .eq('organization_id', organizationId)
            : await supabase.from('comms_nets')
                .update({ sort_order: sortOrder, updated_at: now })
                .eq('id', ref.id)
                .eq('organization_id', organizationId)
                .eq('scope', 'standing');
        handleSupabaseError({ error, message: 'Failed to reorder the nets' });
    });
    for (let i = 0; i < writes.length; i += WRITE_BATCH) {
        await Promise.all(writes.slice(i, i + WRITE_BATCH).map(w => w()));
    }
    emitNetChange(organizationId, null, refs.some(r => r.kind === 'channel'));
    return { count: refs.length };
}

/**
 * NET_IN_USE in the Nets editor's own words (components/views/tools/commsNetsModel.ts `blockerLines`),
 * one sentence pair per blocker. The editor words the refusal itself, for the person reading, from the
 * counts the refusal carries (`startNet`, `linkedUnits`); these are what it shows when it cannot, so
 * they give the way out anyone can follow: the server does not know who is reading, and a unit's link
 * is changed only on the console's Units page (UNITS_PLACE: named through placeOf, as the console renders it).
 */
export const START_NET_IN_USE_WORDS = 'People start on this net. Make another LiveKit net the start net first.';

/** The console page a unit's link is changed on, in the words the console renders. */
const UNITS_PLACE = placeOf('structure.units');

function netInUseMessage(startNet: boolean, linkedUnits: number): string {
    const lines: string[] = [];
    if (startNet) lines.push(START_NET_IN_USE_WORDS);
    if (linkedUnits === 1) {
        lines.push(`A unit uses this as its unit net. Someone who manages units can unlink it in ${UNITS_PLACE}.`);
    } else if (linkedUnits > 1) {
        lines.push(`${linkedUnits} units use this as their unit net. Someone who manages units can unlink them in ${UNITS_PLACE}.`);
    }
    return lines.join(' ');
}

/**
 * comms:delete_net — a standing net. A LiveKit net is its channel: deleting the `radio_channels` row
 * cascades its overlay and rules. REFUSED while it is the net people start on or any unit links to it.
 * Nobody is cut off mid-call: the room lingers until it empties, and the minter refuses new joins. A
 * unit's net is switched off, never deleted, here. An unusable legacy channel (`unit-…` / `req-…`) is
 * deleted the same way: this is its only way out.
 */
export async function deleteStandingNet(organizationId: string, rawKey: unknown): Promise<{ key: CommsNetKey }> {
    if (!organizationId) throw new Error('deleteStandingNet: organizationId is required');
    const ref = requireRowRef(rawKey);
    if (ref.kind === 'unit') throw new Error('A unit\'s net is switched off in the unit editor, not deleted here.');
    const net = await resolveEditableNet(organizationId, ref, 'deleteStandingNet');

    if (net.kind === 'channel') {
        const [startSlug, linked] = await Promise.all([
            readStartChannel(organizationId),
            supabase.from('units')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .eq('linked_channel_id', net.slug),
        ]);
        handleSupabaseError({ error: linked.error, message: 'Failed to read the net' });
        if (typeof linked.count !== 'number') throw new Error('Failed to read the net');
        const startNet = startSlug === net.slug;
        const linkedUnits = linked.count;
        if (startNet || linkedUnits > 0) {
            // The counts ride on the refusal (409 body `{ code, message, startNet, linkedUnits }`) so the
            // editor can word the way out for its reader; `message` is the fallback it shows otherwise.
            throw new RenderableDenial(netInUseMessage(startNet, linkedUnits), {
                auditEvent: 'comms.delete.in_use_refused',
                outcome: 'refused',
                clientCode: 'NET_IN_USE',
                httpStatus: 409,
                fields: { organizationId, startNet, linkedUnits },
                data: { startNet, linkedUnits },
            });
        }
        const { error } = await supabase.from('radio_channels')
            .delete()
            .eq('id', net.slug)
            .eq('organization_id', organizationId);
        handleSupabaseError({ error, message: 'Failed to delete the net' });
        // Whoever is on it loses it, at once. Never a DeleteRoom: on a shared LiveKit project this name can be another
        // org's room (channel ids repeat across orgs), and those people stay.
        signalRoomCheck(organizationId, roomForChannel(net.slug), 'net_deleted');
        emitNetChange(organizationId, net.key, true);
        return { key: net.key };
    }

    if (net.kind === 'net') {
        const before = net.carrier === 'discord_voice' || net.carrier === 'discord_text' ? await (await bindings()).readBindingBefore(organizationId, net.id) : null;
        const { error } = await supabase.from('comms_nets')
            .delete()
            .eq('id', net.id)
            .eq('organization_id', organizationId)
            .eq('scope', 'standing');
        handleSupabaseError({ error, message: 'Failed to delete the net' });
        if (before !== null && net.carrier === 'discord_voice') await (await bindings()).dropBindingNote(organizationId, before);
        if (before !== null && net.carrier === 'discord_text') await (await bindings()).dropBindingTopic(organizationId, before);
        emitNetChange(organizationId, net.key, false);
    }
    return { key: net.key };
}

/**
 * Every unit, role and permission a rule list names, confirmed BEFORE anything is written: a unit or
 * role in this org, a permission a role can actually hold (catalogued, and `isRulePermission` — the
 * test the editor's picker applies to the same catalogue). A miss refuses the whole list.
 */
async function assertRuleSubjects(organizationId: string, rules: readonly CommsAccessRule[]): Promise<void> {
    const unitIds = [...new Set(rules.flatMap(r => (r.preset === 'unit' && r.unitId !== undefined ? [r.unitId] : [])))];
    const roleIds = [...new Set(rules.flatMap(r => (r.preset === 'role' && r.roleId !== undefined ? [r.roleId] : [])))];
    const perms = [...new Set(rules.flatMap(r => (r.preset === 'permission' && r.permission !== undefined ? [r.permission] : [])))];

    const inOrg = async (table: 'units' | 'roles', ids: number[], field: string, message: string) => {
        if (ids.length === 0) return;
        const { data, error } = await supabase.from(table)
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id')
            .limit(NET_READ_CAP);
        handleSupabaseError({ error, message: 'Failed to check the list' });
        const found = new Set(((data ?? []) as Array<{ id: number }>).map(r => r.id));
        for (const id of ids) {
            if (!found.has(id)) {
                throw new SecurityDenial(message, {
                    auditEvent: 'authz.cross_org.denied',
                    fields: { fn: 'setNetAccess', organizationId, [field]: id },
                });
            }
        }
    };
    await inOrg('units', unitIds, 'unitId', 'A unit in that list is not in this organization.');
    await inOrg('roles', roleIds, 'roleId', 'A role in that list is not in this organization.');

    if (perms.length > 0) {
        const { data, error } = await supabase.from('permissions')
            .select('name')
            .in('name', perms)
            .order('name')
            .limit(NET_READ_CAP);
        handleSupabaseError({ error, message: 'Failed to check the list' });
        const known = new Set(((data ?? []) as Array<{ name: string }>).map(r => r.name));
        for (const p of perms) {
            if (!known.has(p) || !isRulePermission(p)) {
                throw new SecurityDenial('Pick a permission a role can hold.', {
                    auditEvent: 'authz.comms.permission_refused',
                    fields: { fn: 'setNetAccess', organizationId },
                });
            }
        }
    }
}

type StoredRule = Pick<Tables<'comms_net_access'>, 'id' | 'preset' | 'unit_id' | 'permission' | 'role_id'>;

/** The longest rule key a base may carry (`accessRuleKey`: a preset, a unit id, a permission, a role id). */
const RULE_KEY_MAX = 200;
const RELOAD_WORDS = 'Reload the list and try again.';

/** The rule keys the editor loaded (`baseRuleKeys`), as a set. Anything but a list of short strings is refused. */
function baseKeysOf(raw: unknown): Set<string> {
    if (!Array.isArray(raw) || raw.length > NET_READ_CAP) throw new Error(RELOAD_WORDS);
    const keys = new Set<string>();
    for (const k of raw) {
        if (typeof k !== 'string' || k.length > RULE_KEY_MAX) throw new Error(RELOAD_WORDS);
        keys.add(k);
    }
    return keys;
}

/** One stored list (a net, a mode), whole: counted, then paged to the count. */
async function readStoredList(organizationId: string, netId: string, mode: CommsAccessMode): Promise<StoredRule[]> {
    if (!organizationId) throw new Error('readStoredList: organizationId is required');
    try {
        return await readExactly<StoredRule>("the net's list", NET_READ_CAP,
            () => supabase.from('comms_net_access')
                .select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId)
                .eq('net_id', netId)
                .eq('mode', mode),
            (from, to) => supabase.from('comms_net_access')
                .select('id, preset, unit_id, permission, role_id')
                .eq('organization_id', organizationId)
                .eq('net_id', netId)
                .eq('mode', mode)
                .order('id')
                .range(from, to));
    } catch (e) {
        throw new Error('Failed to read the list', { cause: e });
    }
}

const storedKeyOf = (row: StoredRule, netId: string, mode: CommsAccessMode): string =>
    accessRuleKey(toCommsNetAccess({ ...row, net_id: netId, mode }).rule);

/** The list as stored must be the list its editor loaded (order-free), or the save is refused (409 STALE_LIST). */
function assertListUnchanged(organizationId: string, stored: readonly StoredRule[], netId: string, mode: CommsAccessMode, base: ReadonlySet<string>): void {
    const storedKeys = new Set(stored.map(row => storedKeyOf(row, netId, mode)));
    const same = storedKeys.size === base.size && [...storedKeys].every(k => base.has(k));
    if (!same) throw staleList(organizationId);
}

function staleList(organizationId: string): RenderableDenial {
    return new RenderableDenial(STALE_LIST_WORDS, {
        auditEvent: 'comms.access.stale_refused',
        outcome: 'refused',
        clientCode: 'STALE_LIST',
        httpStatus: 409,
        fields: { organizationId },
    });
}

/**
 * comms:set_net_access — replaces ONE list (hear or speak) of a standing or unit net with `rules`.
 * ADVISORY: it records who is expected to listen or speak and refuses nobody a join.
 *
 * `rawBaseRuleKeys` is the list its editor LOADED (`accessRuleKey`s). The stored list is read whole
 * and compared, order-free, BEFORE any write — the adoption included; any difference refuses the save
 * (409 STALE_LIST), so a save never deletes a rule its editor did not see (another manager's edit, a
 * list that loaded short) and two saves from one base cannot merge past the cap. A net adopted by this
 * save is read again after the adoption, in case another save adopted it first.
 *
 * The write is a diff that deletes the removed rules first and then inserts the added ones, so a failure
 * half way leaves the list NARROWER than both the old and the new one, never wider.
 */
export async function setNetAccess(
    organizationId: string,
    actorId: number | null,
    rawKey: unknown,
    rawMode: unknown,
    rawRules: unknown,
    rawBaseRuleKeys?: unknown,
): Promise<{ key: CommsNetKey; count: number }> {
    if (!organizationId) throw new Error('setNetAccess: organizationId is required');
    const ref = requireNetRef(rawKey);
    if (!isCommsAccessMode(rawMode)) throw new Error('Pick hear or speak.');
    const mode = rawMode;
    if (!Array.isArray(rawRules)) throw new Error('Send the list as a list of rules.');
    if (rawRules.length > COMMS_ACCESS_RULES_MAX) throw new Error(`Keep a list to ${COMMS_ACCESS_RULES_MAX} rules.`);
    const wanted = new Map<string, CommsAccessRule>();
    for (const raw of rawRules) {
        const rule = accessRuleOf(raw);
        if (!rule) throw new Error('That rule isn\'t one of the five presets.');
        wanted.set(accessRuleKey(rule), rule);
    }
    const base = baseKeysOf(rawBaseRuleKeys);
    const actor = actorOf(actorId);
    const net = await resolveEditableNet(organizationId, ref, 'setNetAccess');
    await assertRuleSubjects(organizationId, [...wanted.values()]);

    // The stored list, before anything is written: none for a net with no overlay yet.
    const overlayId = net.kind === 'net' ? net.id : await findOverlayId(organizationId, net);
    let netId: string;
    let existing: StoredRule[];
    if (overlayId !== null) {
        netId = overlayId;
        existing = await readStoredList(organizationId, netId, mode);
        assertListUnchanged(organizationId, existing, netId, mode, base);
    } else {
        assertListUnchanged(organizationId, [], '', mode, base);
        if (net.kind === 'net') throw netNotFound(organizationId, 'setNetAccess', ref);
        netId = await writeOverlay(organizationId, actor, net, {});
        existing = await readStoredList(organizationId, netId, mode);
        assertListUnchanged(organizationId, existing, netId, mode, base);
    }

    const have = new Set<string>();
    const removed: number[] = [];
    for (const row of existing) {
        const k = storedKeyOf(row, netId, mode);
        if (wanted.has(k) && !have.has(k)) have.add(k);
        else removed.push(row.id);
    }
    const added = [...wanted.entries()].filter(([k]) => !have.has(k)).map(([, r]) => r);

    if (removed.length > 0) {
        const { error: delError } = await supabase.from('comms_net_access')
            .delete()
            .eq('organization_id', organizationId)
            .eq('net_id', netId)
            .in('id', removed);
        handleSupabaseError({ error: delError, message: 'Failed to save the list' });
    }
    if (added.length > 0) {
        const rows = added.map(r => ({
            organization_id: organizationId,
            net_id: netId,
            mode,
            preset: r.preset,
            unit_id: r.preset === 'unit' ? r.unitId ?? null : null,
            permission: r.preset === 'permission' ? r.permission ?? null : null,
            role_id: r.preset === 'role' ? r.roleId ?? null : null,
            created_by: actor,
        }));
        const { error: insError } = await supabase.from('comms_net_access').insert(rows);
        // Another save added the same rule between the read and this insert.
        if (insError && insError.code === '23505') throw staleList(organizationId);
        handleSupabaseError({ error: insError, message: 'Failed to save the list' });
    }
    if (removed.length > 0 || added.length > 0) emitNetChange(organizationId, net.key, false);
    return { key: net.key, count: wanted.size };
}

// ---------------------------------------------------------------------------
// First sight
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 1g "Who may hear it": the Discord roles the role map grants the net's hear list
// ---------------------------------------------------------------------------

/** The role map's rows one read may hold for one net's roles (a list holds at most COMMS_ACCESS_RULES_MAX). Over it, the read fails. */
const ROLE_MAP_READ_CAP = 500;

/**
 * comms:net_discord_roles (admin:config:discord with comms:manage, api/actions/comms.ts): each role on the net's STORED hear list, in its order, with
 * the Discord roles the org's role map (`rank_mappings`, the Discord sync's own table; no new sync) grants it, each synced when its Discord role is
 * on the guild's role list as last synced (`synced_discord_roles`), named from there. No Discord id leaves this function: the answer is names and
 * colours. Every read is org-scoped and the net resolved in the org (a foreign key is a SecurityDenial); a failed read throws, never an empty answer
 * for "could not tell".
 */
export async function readNetDiscordRoles(organizationId: string, rawKey: unknown): Promise<NetDiscordRolesRead> {
    if (!organizationId) throw new Error('readNetDiscordRoles: organizationId is required');
    const net = await resolveEditableNet(organizationId, requireNetRef(rawKey), 'readNetDiscordRoles');
    const netId = net.kind === 'net' ? net.id : await findOverlayId(organizationId, net);
    if (netId === null) return { roles: [] };
    const hear = await readStoredList(organizationId, netId, 'hear');
    const roleIds = [...new Set(hear.flatMap((r) => (r.preset === 'role' && typeof r.role_id === 'number' ? [r.role_id] : [])))];
    if (roleIds.length === 0) return { roles: [] };
    const { data: maps, error } = await supabase.from('rank_mappings')
        .select('discord_role_id, role_id')
        .eq('organization_id', organizationId)
        .in('role_id', roleIds)
        .order('discord_role_id', { ascending: true })
        .limit(ROLE_MAP_READ_CAP + 1);
    if (error) throw new Error('Failed to read the Discord role map', { cause: error });
    if ((maps ?? []).length > ROLE_MAP_READ_CAP) throw new Error('The Discord role map is too long to read here.');
    const discordIds = [...new Set((maps ?? []).map((m) => m.discord_role_id))];
    const synced = new Map<string, { name: string; color: string | null }>();
    if (discordIds.length > 0) {
        const { data, error: syncedError } = await supabase.from('synced_discord_roles')
            .select('id, name, color')
            .eq('organization_id', organizationId)
            .in('id', discordIds)
            .order('id', { ascending: true })
            .limit(ROLE_MAP_READ_CAP);
        if (syncedError) throw new Error('Failed to read the synced Discord roles', { cause: syncedError });
        for (const r of data ?? []) synced.set(r.id, { name: r.name, color: typeof r.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.color) && r.color !== '#000000' ? r.color : null });
    }
    return {
        roles: roleIds.map((roleId) => ({
            roleId,
            discord: (maps ?? []).filter((m) => m.role_id === roleId).map((m) => {
                const known = synced.get(m.discord_role_id);
                return known ? { name: known.name, color: known.color, synced: true } : { name: null, color: null, synced: false };
            }),
        })),
    };
}

/** A request id as the minter reads it (`SR-K3F9QZ`): plain characters only, never PostgREST syntax. */
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A request's net gets its row the first time a token is issued for its room. lib/radio.ts calls
 * this AFTER an authorised mint, never from the shared resolver and never on a refusal. Best effort:
 * it never throws, and a failure is logged (ids only) and retried by the next mint. The request is
 * re-read IN the org and must still be open. One row per request, whatever the race: the upsert
 * targets the full `UNIQUE (request_id)` and ignores a duplicate. `created_by` is NULL (the system:
 * whoever joined first, a Client included, never becomes the row's author), and the name carries the
 * reference only, never the client's name. No realtime: request nets are not listed.
 */
export async function ensureRequestNet(organizationId: string, requestId: string): Promise<void> {
    try {
        if (!organizationId) {
            log.warn('ensureRequestNet skipped: missing organizationId');
            return;
        }
        if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
            log.warn('ensureRequestNet skipped: unreadable request id', { organizationId });
            return;
        }
        const name = requestNetName(requestId);
        const legacyName = legacyRequestName(requestId);
        if (codePoints(name) > COMMS_NET_LIMITS.nameMax || codePoints(legacyName) > COMMS_NET_LIMITS.legacyNameMax) {
            log.warn('ensureRequestNet skipped: request id too long for a net name', { organizationId });
            return;
        }
        const { data: request, error: readError } = await supabase.from('service_requests')
            .select('id, status')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (readError) {
            log.warn('ensureRequestNet: request read failed', { organizationId, code: readError.code });
            return;
        }
        if (!request || !isActiveStatus(request.status as ServiceRequestStatus)) return;
        const { error } = await supabase.from('comms_nets').upsert({
            organization_id: organizationId,
            scope: 'request',
            carrier: 'livekit',
            request_id: requestId,
            name,
            legacy_name: legacyName,
        }, { onConflict: 'request_id', ignoreDuplicates: true });
        if (error) log.warn('ensureRequestNet: first-sight write failed', { organizationId, code: error.code });
    } catch (e) {
        log.warn('ensureRequestNet: first-sight write failed', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}
