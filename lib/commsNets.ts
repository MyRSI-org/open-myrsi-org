/**
 * One module owns every word, list and derivation a net is made of, so the server (lib/radio.ts,
 * lib/db/comms.ts), the uplift census and the nets editor cannot drift apart.
 *
 *   - the carrier product names and the 1b capability grid, as data.
 *   - the room names, BYTE-EQUAL to what lib/radio.ts mints today (room names never change, so a
 *     live room is never split), and THE room parser that reads them back; the legacy guessed
 *     names, kept as a note for one pass.
 *   - the server-minted slug for a new standing LiveKit net, and the wire key of a net;
 *   - an operation's comms plan read as nets, and the enforced floor in plain words.
 *
 * Stored hear / speak rules ADVISE and never refuse. What is enforced is the scope's floor,
 * which lives in lib/radio.ts and is only DESCRIBED here (`floorWords`).
 *
 * Plain module, type-only imports, so it compiles under both tsconfigs (like lib/listMeta.ts).
 */
import type {
    CommsAccessMode, CommsAccessPreset, CommsAccessRule, CommsCarrier, CommsNetKey, CommsNetRecord,
    CommsNetScope, CommsPlanEntry, CommsPlanNet, CommsProvider,
} from '../types.js';


/** `comms_nets.scope` (1b: standing · unit · operation · request). */
export const COMMS_SCOPES = ['standing', 'unit', 'operation', 'request'] as const satisfies readonly CommsNetScope[];

/** `comms_nets.carrier`: the legacy provider words, `op_radio` read as `livekit`, + starcomms, in_game. */
export const COMMS_CARRIERS = [
    'livekit', 'starcomms', 'discord_voice', 'discord_text', 'teamspeak', 'mumble',
    'simple_radio', 'dcs_srs', 'in_game', 'external', 'other',
] as const satisfies readonly CommsCarrier[];

/** `comms_net_access.mode`. */
export const COMMS_ACCESS_MODES = ['hear', 'speak'] as const satisfies readonly CommsAccessMode[];

/** `comms_net_access.preset` (1o's five). */
export const COMMS_PRESETS = ['everyone', 'on_duty', 'unit', 'permission', 'role'] as const satisfies readonly CommsAccessPreset[];

/** The words an operation's comms plan was written in (`CommsProvider`), for reading a plan line. */
export const COMMS_PLAN_PROVIDERS = [
    'discord_voice', 'discord_text', 'op_radio', 'teamspeak', 'mumble', 'simple_radio', 'dcs_srs', 'external', 'other',
] as const satisfies readonly CommsProvider[];

const inList = <T extends string>(list: readonly T[], v: unknown): v is T =>
    typeof v === 'string' && (list as readonly string[]).includes(v);

export const isCommsScope = (v: unknown): v is CommsNetScope => inList(COMMS_SCOPES, v);
export const isCommsCarrier = (v: unknown): v is CommsCarrier => inList(COMMS_CARRIERS, v);
export const isCommsAccessMode = (v: unknown): v is CommsAccessMode => inList(COMMS_ACCESS_MODES, v);
export const isCommsPreset = (v: unknown): v is CommsAccessPreset => inList(COMMS_PRESETS, v);
export const isCommsPlanProvider = (v: unknown): v is CommsProvider => inList(COMMS_PLAN_PROVIDERS, v);

// ── The limits 011's CHECKs use (one number, two places) ─────────────────────────────────────────

export const COMMS_NET_LIMITS = {
    /** `char_length(btrim(name)) BETWEEN 1 AND 60`: writers trim first. */
    nameMax: 60,
    purposeMax: 140,
    frequencyMax: 32,
    callsignMax: 32,
    /** A DNS name's own bound. */
    addressMax: 253,
    urlMax: 500,
    legacyNameMax: 60,
    portMin: 1,
    portMax: 65_535,
    /** The slug CHECK's bound (the same as lib/radio.ts SAFE_TEXT_ID_RE, so radio:status can see every room). */
    slugMax: 200,
    /** `slugFromName`'s own bound, stricter than the CHECK. */
    newSlugMax: 40,
    /** `comms_net_access.permission` (the lib/releaseNotices.ts PERMISSION_STRING_MAX shape). */
    permissionMax: 64,
} as const;

/** `comms_nets.discord_channel_id`: a Discord snowflake. */
export const DISCORD_CHANNEL_ID_RE = /^[0-9]{17,20}$/;

/** `comms_net_access.permission` (the lib/releaseNotices.ts PERMISSION_STRING_RE shape). */
export const ACCESS_PERMISSION_RE = /^[a-z_]+(?::[a-z_]+)+$/;

// ── Carriers: the product name and the capability grid ──────────────

/**
 * The only words a carrier is shown by, everywhere a net is listed, joined, monitored or spoken on
 * (never "we do", never "our carrier", never a bare "voice"). `external` and `other` name no
 * product because they have none: they are a link and a written note.
 */
export const CARRIER_WORDS: Readonly<Record<CommsCarrier, string>> = {
    livekit: 'LiveKit',
    starcomms: 'Star Comms',
    discord_voice: 'Discord',
    discord_text: 'Discord text',
    teamspeak: 'TeamSpeak',
    mumble: 'Mumble',
    simple_radio: 'SimpleRadio',
    dcs_srs: 'DCS-SRS',
    in_game: 'In-game',
    external: 'External link',
    other: 'Other',
};

/** One cell of the grid ("WHAT THE APP CAN HONESTLY DO, PER CARRIER"). */
export type CarrierCell = 'yes' | 'no' | 'theirs' | 'live' | 'polled' | 'never' | 'none';

/** The grid's capability columns. */
export type CarrierCapability = 'carriesAudio' | 'crossNet' | 'seeWhosIn' | 'move';

/** 1b's four rows. A new carrier joins a row (or becomes one); screens branch on this, never on a carrier word. */
export type CarrierGridRow = 'livekit' | 'discord' | 'starcomms' | 'elsewhere';

export interface CarrierGridEntry {
    row: CarrierGridRow;
    carriesAudio: CarrierCell;
    crossNet: CarrierCell;
    seeWhosIn: CarrierCell;
    move: CarrierCell;
    /**
     * Cells that hold only once the Discord gateway worker runs. Until then a screen shows them as
     * not available yet, never as live (Law 02).
     */
    needsWorker: readonly CarrierCapability[];
}

/** The cell words, 1b's except `polled` (1b prints "8s POLL"; the interval is the screen's, so no number here). */
export const CARRIER_CELL_WORDS: Readonly<Record<CarrierCell, string>> = {
    yes: 'YES',
    no: 'NO',
    theirs: 'THEIRS',
    live: 'LIVE',
    polled: 'POLLED',
    never: 'NEVER',
    none: '·',
};

const LIVEKIT_ROW: CarrierGridEntry = {
    row: 'livekit', carriesAudio: 'yes', crossNet: 'yes', seeWhosIn: 'live', move: 'yes', needsWorker: [],
};
const DISCORD_VOICE_ROW: CarrierGridEntry = {
    row: 'discord', carriesAudio: 'theirs', crossNet: 'no', seeWhosIn: 'live', move: 'yes', needsWorker: ['seeWhosIn', 'move'],
};
/** Not a 1b row: a text channel is on Discord's row but carries no audio and has nobody "in" it. */
const DISCORD_TEXT_ROW: CarrierGridEntry = {
    row: 'discord', carriesAudio: 'no', crossNet: 'none', seeWhosIn: 'never', move: 'never', needsWorker: [],
};
const STARCOMMS_ROW: CarrierGridEntry = {
    row: 'starcomms', carriesAudio: 'theirs', crossNet: 'theirs', seeWhosIn: 'polled', move: 'yes', needsWorker: [],
};
/** "A written plan with a working join button": the app can't see inside these. */
const ELSEWHERE_ROW: CarrierGridEntry = {
    row: 'elsewhere', carriesAudio: 'theirs', crossNet: 'none', seeWhosIn: 'never', move: 'never', needsWorker: [],
};

/**
 * Per carrier, its 1b row. The grid's cost and "so it's for" columns are not carried: MyRSI meters
 * no voice, and those cells priced carriers.
 */
export const CARRIER_GRID: Readonly<Record<CommsCarrier, CarrierGridEntry>> = {
    livekit: LIVEKIT_ROW,
    starcomms: STARCOMMS_ROW,
    discord_voice: DISCORD_VOICE_ROW,
    discord_text: DISCORD_TEXT_ROW,
    teamspeak: ELSEWHERE_ROW,
    mumble: ELSEWHERE_ROW,
    simple_radio: ELSEWHERE_ROW,
    dcs_srs: ELSEWHERE_ROW,
    in_game: ELSEWHERE_ROW,
    external: ELSEWHERE_ROW,
    other: ELSEWHERE_ROW,
};

/** A comms-plan provider as a carrier: `op_radio` is the op's LiveKit room; an unknown or missing word is `other`. */
export function providerToCarrier(provider: unknown): CommsCarrier {
    if (!isCommsPlanProvider(provider)) return 'other';
    return provider === 'op_radio' ? 'livekit' : provider;
}

// ── Scope and preset words ───────────────────────────────────────────────────────────────────────

export const SCOPE_WORDS: Readonly<Record<CommsNetScope, string>> = {
    standing: 'Standing',
    unit: 'Unit',
    operation: 'Operation',
    request: 'Request',
};

/** 1o: "Five presets cover it: everyone · on duty · a unit · a permission · named roles." */
export const PRESET_WORDS: Readonly<Record<CommsAccessPreset, string>> = {
    everyone: 'Everyone',
    on_duty: 'On duty',
    unit: 'A unit',
    permission: 'A permission',
    role: 'Named roles',
};

/**
 * The rule the server ENFORCES for a net of this scope (lib/radio.ts), in plain words, for the
 * editor to state beside the advisory hear / speak lists. "Manages comms" is `radio:manage`.
 */
/** Who decides who joins a net MyRSI mints no token for, in a sentence that reads for every carrier. */
function floorWordsElsewhere(carrier: Exclude<CommsCarrier, 'livekit'>): string {
    switch (carrier) {
        case 'discord_voice':
        case 'discord_text':
            return 'Discord decides who can join, by the channel\'s own permissions, not MyRSI.';
        case 'in_game':
            return 'Anyone in the game on this frequency can hear it. MyRSI doesn\'t control who tunes in.';
        case 'external':
        case 'other':
            return 'Whoever runs it decides who can join, not MyRSI.';
        default:
            return `${CARRIER_WORDS[carrier]} decides who can join this net, not MyRSI.`;
    }
}

export function floorWords(scope: CommsNetScope, carrier: CommsCarrier = 'livekit'): string {
    // MyRSI gates only the rooms it mints tokens for (LiveKit). On any other carrier the carrier itself
    // decides who joins; saying MyRSI's rule there would claim a gate that does not exist.
    if (carrier !== 'livekit') return floorWordsElsewhere(carrier);
    switch (scope) {
        case 'standing':
            return 'Anyone with a staff permission can join. Clients can\'t.';
        case 'unit':
            return 'Members of this unit can join, and anyone who manages comms.';
        case 'request':
            return 'The client and the crew on this request can join while it\'s open, and anyone who manages comms.';
        case 'operation':
            return 'Anyone who can see this operation can join while it\'s active. Clients can\'t.';
    }
}

// ── Room names: BYTE-EQUAL to lib/radio.ts ──────────────────────────────────────────────────

/** lib/radio.ts `ROOM_PREFIX`: every standing, unit and request room. */
export const RADIO_ROOM_PREFIX = 'radio-';
/** An operation's one room (lib/radio.ts generateOpRadioToken). */
export const OP_RADIO_ROOM_PREFIX = 'op-radio-';
/** After `radio-`: a unit's room. The minter reads this before anything else. */
export const UNIT_ROOM_TAG = 'unit-';
/** After `radio-`: a request's room. The minter reads this second. */
export const REQUEST_ROOM_TAG = 'req-';
/**
 * A Discord voice net's "room": `discord-voice-<channel snowflake>`. Never minted and never a LiveKit room: an order onto a Discord
 * net names it, and the bot moves the member in Discord.
 */
export const DISCORD_VOICE_ROOM_PREFIX = 'discord-voice-';
const DISCORD_ROOM_CHANNEL_RE = /^[0-9]{17,20}$/;

/** The room an order onto a Discord voice net names. */
export const roomForDiscord = (channelId: string): string => `${DISCORD_VOICE_ROOM_PREFIX}${channelId}`;

/** The channel a Discord room names, or null for anything else (a LiveKit room included). Shape only. */
export function discordChannelOfRoom(room: unknown): string | null {
    if (typeof room !== 'string' || !room.startsWith(DISCORD_VOICE_ROOM_PREFIX)) return null;
    const id = room.slice(DISCORD_VOICE_ROOM_PREFIX.length);
    return DISCORD_ROOM_CHANNEL_RE.test(id) ? id : null;
}

/**
 * The room names today's minters produce, verbatim. None validates: a caller passes a value it has
 * already resolved (a `radio_channels.id`, a `units.id`, a `service_requests.id`, an operation's
 * uuid as Postgres prints it), and the minter's own parse decides what it may join.
 */
export const roomForChannel = (slug: string): string => `${RADIO_ROOM_PREFIX}${slug}`;
export const roomForUnit = (unitId: number): string => `${RADIO_ROOM_PREFIX}${UNIT_ROOM_TAG}${unitId}`;
export const roomForRequest = (requestId: string): string => `${RADIO_ROOM_PREFIX}${REQUEST_ROOM_TAG}${requestId}`;
export const roomForOperation = (operationId: string): string => `${OP_RADIO_ROOM_PREFIX}${operationId}`;

// ── Names ────────────────────────────────────────────────────────────────────────────────────────

/** The dock's and the console's guessed unit-net name ("SQD-2ND"), kept as a note for one pass. */
export const legacyUnitName = (unitName: string): string => `SQD-${unitName.substring(0, 3).toUpperCase()}`;

/**
 * The DOCK's guessed request-net name: "SR-K3F9QZ" → "OPS-K3F9QZ" (components/ui/RadioWidget.tsx).
 * Not the console's, which read "OPS-SR" for every request. An id with no "-" (none is minted so)
 * keeps the whole id rather than print "OPS-undefined".
 */
export function legacyRequestName(requestId: string): string {
    const part = requestId.split('-')[1];
    return `OPS-${part === undefined ? requestId : part}`;
}

/** A request net's name at first sight: the request's reference and nothing else — no client name. */
export const requestNetName = (requestId: string): string => `Request ${requestId}`;

// ── Slugs: the id of a standing LiveKit net, always made by the server ───────────────────────────

/**
 * Prefixes a NEW slug never starts with. `unit-` and `req-` are the minter's own room tags;
 * `net-` is held back for a room grammar keyed by the net's id.
 */
export const RESERVED_SLUG_PREFIXES = ['unit-', 'req-', 'net-'] as const;

/** Prepended to a name that would otherwise start a reserved prefix. */
const SLUG_ESCAPE = 'ch-';
/** A name with no usable character ("!!!", "", emoji only). */
const SLUG_FALLBACK = 'channel';

/**
 * lib/radio.ts `SAFE_TEXT_ID_RE`: what a room id may hold to be looked up (a PostgREST `in.(…)` list
 * cannot carry a quote or a backslash). 011's slug CHECK is the same class, `[^"\\[:cntrl:]]{1,200}`.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
export const SAFE_SLUG_RE = /^[^"\\\u0000-\u001f\u007f]{1,200}$/;

/** 011's slug CHECK's other half: the two room tags the minter reads first. */
const MINTER_TAG_RE = /^(?:unit|req)-/;

/**
 * A slug 011 accepts and radio:status can see: `SAFE_SLUG_RE`, and not starting `unit-` / `req-`.
 * Existing slugs are held to this (they may be upper-case, or start `net-`); new ones are stricter
 * again (`slugFromName`).
 */
export function isSafeSlug(slug: unknown): slug is string {
    return typeof slug === 'string' && SAFE_SLUG_RE.test(slug) && !MINTER_TAG_RE.test(slug);
}

/** True when `slug` starts with a prefix no new slug may take. */
export function isReservedSlug(slug: string): boolean {
    return RESERVED_SLUG_PREFIXES.some(p => slug.startsWith(p));
}

const clipSlug = (s: string, max: number): string => s.slice(0, max).replace(/-+$/, '');

/**
 * The slug for a new standing LiveKit net named `name`, unique among `taken` (the org's existing
 * `radio_channels.id`s, compared without case, so no two rooms differ only by case). The result is
 * lower-case `[a-z0-9]` runs joined by single hyphens, at most `newSlugMax` characters, never starts
 * a reserved prefix, and always passes `isSafeSlug`. Accents fold to their letter; anything else
 * outside `[a-z0-9]` becomes a separator. A collision takes `-2`, `-3`, … (the base is shortened
 * to make room). The room is `roomForChannel(slug)`.
 */
export function slugFromName(name: string, taken: Iterable<string>): string {
    const used = new Set<string>();
    for (const t of taken) used.add(t.toLowerCase());

    let base = String(name ?? '')
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (!base) base = SLUG_FALLBACK;
    // A reserved stem on its own ("unit") is fine, but its first collision is not.
    const stems = RESERVED_SLUG_PREFIXES.map(p => p.slice(0, -1));
    if (isReservedSlug(base) || stems.includes(base)) base = `${SLUG_ESCAPE}${base}`;
    base = clipSlug(base, COMMS_NET_LIMITS.newSlugMax);

    const free = (s: string): boolean => !used.has(s) && !isReservedSlug(s);
    if (free(base)) return base;
    // Every n gives a different candidate (each ends "-<n>", and a hyphen is never a digit), and none
    // is reserved (the base was escaped), so one of the first `used.size + 1` is free. The bound turns
    // a broken invariant into a refusal, never a hang.
    for (let n = 2; n <= used.size + 2; n++) {
        const suffix = `-${n}`;
        const candidate = `${clipSlug(base, COMMS_NET_LIMITS.newSlugMax - suffix.length)}${suffix}`;
        if (free(candidate)) return candidate;
    }
    throw new Error('slugFromName: no free slug');
}

// ── The wire key ─────────────────────────────────────────────────────────────────────────────────

/** A net's address, parsed (see `CommsNetKey` in types.ts). */
export type CommsNetRef =
    | { kind: 'channel'; slug: string }
    | { kind: 'unit'; unitId: number }
    | { kind: 'net'; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A canonical positive `units.id` (no leading zero; `integer` is int4). */
const UNIT_ID_RE = /^[1-9]\d{0,9}$/;
const INT4_MAX = 2_147_483_647;
/** Longer than any key this module makes (`channel:` + a 200-character slug). */
const NET_KEY_MAX = 220;

const isInt4Id = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= INT4_MAX;

export function netKeyOf(ref: CommsNetRef): CommsNetKey {
    switch (ref.kind) {
        case 'channel': return `channel:${ref.slug}`;
        case 'unit': return `unit:${ref.unitId}`;
        case 'net': return `net:${ref.id.toLowerCase()}`;
    }
}

/**
 * A key a client sent, parsed; null for anything malformed. A channel slug must be a safe slug, a
 * unit id a canonical positive int4, a net id a uuid (returned lower-case). The result names a net
 * the caller still has to resolve IN ITS ORG: parsing proves shape, never ownership.
 */
export function parseNetKey(key: unknown): CommsNetRef | null {
    if (typeof key !== 'string' || key.length > NET_KEY_MAX) return null;
    const colon = key.indexOf(':');
    if (colon < 0) return null;
    const kind = key.slice(0, colon);
    const rest = key.slice(colon + 1);
    if (kind === 'channel') return isSafeSlug(rest) ? { kind: 'channel', slug: rest } : null;
    if (kind === 'unit') {
        if (!UNIT_ID_RE.test(rest)) return null;
        const unitId = Number(rest);
        return unitId <= INT4_MAX ? { kind: 'unit', unitId } : null;
    }
    if (kind === 'net') return UUID_RE.test(rest) ? { kind: 'net', id: rest.toLowerCase() } : null;
    return null;
}

/**
 * A stored net's address: a standing LiveKit net by its channel, a unit net by its unit, anything
 * else by its own id. The same net therefore has the same key whether or not it has an overlay row.
 */
export function netRefOfRecord(rec: Pick<CommsNetRecord, 'id' | 'scope' | 'carrier' | 'channelSlug' | 'unitId'>): CommsNetRef {
    if (rec.scope === 'standing' && rec.carrier === 'livekit' && rec.channelSlug !== null) {
        return { kind: 'channel', slug: rec.channelSlug };
    }
    if (rec.scope === 'unit' && rec.unitId !== null) return { kind: 'unit', unitId: rec.unitId };
    return { kind: 'net', id: rec.id };
}

/** The LiveKit room a keyed net joins ("joins as radio-tac-1"), or null for a written carrier's net. */
export function roomForRef(ref: CommsNetRef): string | null {
    switch (ref.kind) {
        case 'channel': return roomForChannel(ref.slug);
        case 'unit': return roomForUnit(ref.unitId);
        case 'net': return null;
    }
}

// ── Rooms, parsed: THE room parser ─────────────────────────────────────────────────────────

/**
 * A room name the minters make, parsed: a standing channel (`radio-<channel id>`), a unit's net
 * (`radio-unit-<units.id>`), a request's (`radio-req-<service_requests.id>`) or an operation's
 * (`op-radio-<uuid>`). The same shape lib/radio.ts and lib/db/eam.ts each parsed with a copy of their
 * own.
 */
export type RoomRef =
    | { kind: 'channel'; id: string }
    | { kind: 'unit'; id: number }
    | { kind: 'request'; id: string }
    | { kind: 'operation'; id: string };

/**
 * The ONE room parser. The minter's own order: `op-radio-` first (a uuid, any case, returned lower-case);
 * then after `radio-`, `unit-` (a canonical positive int4: no sign, no leading zero), then `req-`, then
 * a channel id. A request or channel id is `SAFE_SLUG_RE` (1-200 characters, no quote, backslash or
 * control character: a PostgREST `in.(…)` list carries it). Anything else, a non-string included, is
 * null. A `radio-unit-…` or `radio-req-…` that fails its own rule is null, never read as a channel.
 * Shape only: it proves nothing about the org (a caller resolves the id in-org) or the caller (the floor).
 */
export function parseRoomRef(name: unknown): RoomRef | null {
    if (typeof name !== 'string') return null;
    if (name.startsWith(OP_RADIO_ROOM_PREFIX)) {
        const id = name.slice(OP_RADIO_ROOM_PREFIX.length);
        return UUID_RE.test(id) ? { kind: 'operation', id: id.toLowerCase() } : null;
    }
    if (!name.startsWith(RADIO_ROOM_PREFIX)) return null;
    const rest = name.slice(RADIO_ROOM_PREFIX.length);
    if (rest.startsWith(UNIT_ROOM_TAG)) {
        const raw = rest.slice(UNIT_ROOM_TAG.length);
        if (!UNIT_ID_RE.test(raw)) return null;
        const id = Number(raw);
        return id <= INT4_MAX ? { kind: 'unit', id } : null;
    }
    if (rest.startsWith(REQUEST_ROOM_TAG)) {
        const id = rest.slice(REQUEST_ROOM_TAG.length);
        return SAFE_SLUG_RE.test(id) ? { kind: 'request', id } : null;
    }
    return SAFE_SLUG_RE.test(rest) ? { kind: 'channel', id: rest } : null;
}

/**
 * A parsed room's name, as the minter makes it. `roomOfRef(parseRoomRef(x)) === x` exactly when `x` is
 * spelled canonically (an operation's uuid in lower case, as Postgres prints it): a room a lease, a move
 * or a call stores is always that spelling (lib/commsVoice.ts isCanonicalRoom).
 */
export function roomOfRef(ref: RoomRef): string {
    switch (ref.kind) {
        case 'channel': return roomForChannel(ref.id);
        case 'unit': return roomForUnit(ref.id);
        case 'request': return roomForRequest(ref.id);
        case 'operation': return roomForOperation(ref.id);
    }
}

// ── Hear / speak rules ────────────────────────────────────────────────────────────

const absent = (v: unknown): boolean => v === undefined || v === null;

/**
 * A rule rebuilt to 011's shape (a literal, never a spread), or null: `everyone` / `on_duty` carry
 * nothing, `unit` exactly a unit id, `permission` exactly a permission string, `role` exactly a role
 * id. Shape only — the writer still asserts the unit and role in-org and the permission catalogued.
 */
export function accessRuleOf(v: unknown): CommsAccessRule | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    const { preset, unitId, permission, roleId } = r;
    if (!isCommsPreset(preset)) return null;
    switch (preset) {
        case 'everyone':
        case 'on_duty':
            return absent(unitId) && absent(permission) && absent(roleId) ? { preset } : null;
        case 'unit':
            return isInt4Id(unitId) && absent(permission) && absent(roleId) ? { preset, unitId } : null;
        case 'permission':
            return typeof permission === 'string'
                && permission.length <= COMMS_NET_LIMITS.permissionMax
                && ACCESS_PERMISSION_RE.test(permission)
                && absent(unitId) && absent(roleId)
                ? { preset, permission }
                : null;
        case 'role':
            return isInt4Id(roleId) && absent(unitId) && absent(permission) ? { preset, roleId } : null;
    }
}

/** One rule's identity within a list: 011's `UNIQUE NULLS NOT DISTINCT (net_id, mode, preset, unit_id, permission, role_id)`. */
export const accessRuleKey = (rule: CommsAccessRule): string =>
    `${rule.preset}|${rule.unitId ?? ''}|${rule.permission ?? ''}|${rule.roleId ?? ''}`;

// ── An operation's comms plan, read as nets ────────────────────────────────────────────

const textOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

function portOf(v: unknown): number | null {
    const n = typeof v === 'string' && /^\d{1,5}$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isInteger(n) && n >= COMMS_NET_LIMITS.portMin && n <= COMMS_NET_LIMITS.portMax
        ? n
        : null;
}

function planNet(operationId: string, entry: CommsPlanEntry, provider: CommsProvider | null): CommsPlanNet {
    const carrier = providerToCarrier(provider);
    const purpose = textOf(entry.purpose);
    const label = textOf(entry.label);
    const channel = textOf(entry.channel);
    return {
        scope: 'operation',
        operationId,
        carrier,
        provider,
        room: carrier === 'livekit' ? roomForOperation(operationId) : null,
        // The plan's own title rule (purpose, then a v1 line's channel), then the carrier's name.
        name: purpose ?? label ?? channel ?? CARRIER_WORDS[carrier],
        purpose,
        label,
        channel,
        frequency: textOf(entry.frequency),
        callsign: textOf(entry.callsign),
        address: textOf(entry.address),
        port: portOf(entry.port),
        url: textOf(entry.url),
        discordChannelId: textOf(entry.discordChannelId),
        notes: textOf(entry.notes),
        lines: [entry],
    };
}

/**
 * The op's comms plan as nets, in plan order. Every line is kept verbatim on its net (`lines`), and
 * its fields are read onto the net. Every `op_radio` line collapses into ONE LiveKit net at the
 * first one's place (the op has exactly one room, `op-radio-<id>`); its fields come from that first
 * line and `lines.length` counts them. A v1 line (no provider) or an unknown word reads as `other`.
 * A plan that lists no `op_radio` line yields no LiveKit net. A non-object entry is no line.
 * `operationId` is used as given (the minter's room is `op-radio-` + the id verbatim).
 */
export function netsFromCommsPlan(op: { id: string; commsPlan?: readonly CommsPlanEntry[] | null }): CommsPlanNet[] {
    const plan: readonly unknown[] = Array.isArray(op.commsPlan) ? op.commsPlan : [];
    const nets: CommsPlanNet[] = [];
    let radio: CommsPlanNet | null = null;
    for (const raw of plan) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const entry = raw as CommsPlanEntry;
        const provider = isCommsPlanProvider(entry.provider) ? entry.provider : null;
        if (provider === 'op_radio' && radio) {
            radio.lines.push(entry);
            continue;
        }
        const net = planNet(op.id, entry, provider);
        if (provider === 'op_radio') radio = net;
        nets.push(net);
    }
    return nets;
}
