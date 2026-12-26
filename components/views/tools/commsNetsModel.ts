/**
 * The nets editor's pure half; the words a net is described by in a list, which written fields each
 * carrier's form shows, the draft → patch diff, the delete refusal with its way out, the reorder,
 * and a refused move's words. No React, no fetch: components/views/tools/CommsNetsEditor.tsx and
 * CommsNetForm.tsx render it, tests/commsNetsEditor.test.tsx pins it.
 *
 * Everything a net IS (vocabularies, carrier product names, the capability grid, room and legacy
 * names, the advisory rule shape) comes from lib/commsNets.ts and is never re-derived here.
 */
import type {
    CommsAccessMode, CommsAccessRule, CommsCarrier, CommsNet, CommsNetFields, CommsNetKey, CommsNetsEditorData,
    OrganizationalUnit,
} from '../../../types';
import {
    ACCESS_PERMISSION_RE, CARRIER_GRID, COMMS_CARRIERS, COMMS_NET_LIMITS, DISCORD_CHANNEL_ID_RE, REQUEST_ROOM_TAG,
    SAFE_SLUG_RE, UNIT_ROOM_TAG, accessRuleKey, isCommsCarrier, isCommsScope, legacyUnitName, parseNetKey,
    type CarrierGridRow,
} from '../../../lib/commsNets';
import { sanitizePublicLinkUrl } from '../../../lib/linkUrl';
import { placeOf } from '../../../lib/adminConsole/pages';
import { pickListMeta } from '../../../lib/listMeta';

// ── OPERATE › Comms has one section ──────────────────────────────────────────────────────────────
// The page is the nets, so there is no section to remember and nothing reads the key below any more.
// Admin › Radio still writes it before it opens Comms; then these two go.

export type CommsSection = 'nets';

/** localStorage key once read by the console / nets switch; written by Admin › Radio, read by nothing. */
export const COMMS_SECTION_KEY = 'myrsi:comms-section';

/** Kept only for Admin › Radio's one call: Comms opens on the nets whatever it writes. Never throws. */
export function rememberCommsSection(section: CommsSection): void {
    try {
        localStorage.setItem(COMMS_SECTION_KEY, JSON.stringify(section));
    } catch {
        // Private window or blocked storage: nothing reads it.
    }
}

// ── Landing the subset ───────────────────────────────────────────────────────────────────────────

const CHANNEL_KEY_TAG = 'channel:';
/** The longest legacy channel id the server's delete takes (lib/db/comms.ts LEGACY_SLUG_MAX). */
const LEGACY_CHANNEL_ID_MAX = 500;

/**
 * A legacy channel the server lists as UNUSABLE: its id starts `unit-` / `req-`, so the minter reads
 * its room as a unit's or a request's, or it holds a character no room id may, and it can never work
 * as a channel. Its key fails `parseNetKey` by design (no overlay may ever name it), so it lands
 * only on the server's flag, as a standing LiveKit row keyed `channel:<its id>`. The editor offers
 * it nothing but Delete.
 */
function isUnusableChannelRow(r: Record<string, unknown>): boolean {
    if (r.unusable !== true || r.scope !== 'standing' || r.carrier !== 'livekit') return false;
    if (typeof r.key !== 'string' || !r.key.startsWith(CHANNEL_KEY_TAG)) return false;
    const id = r.key.slice(CHANNEL_KEY_TAG.length);
    return id.length > 0 && id.length <= LEGACY_CHANNEL_ID_MAX && !id.includes('\u0000');
}

/** The pseudo-permission every session holds; never a rule (the server refuses it too). */
const ANY_SESSION_PERMISSION = 'user:manage:self';

/**
 * The names the "A permission" preset may offer, from the server's `permissionChoices` (the
 * catalogue its rule check reads): strings in the rule's shape (011's CHECK), never the any-session
 * pseudo-permission, each once, sorted by code point as the server sorts them. Anything else on the
 * wire is dropped; no list at all is an empty one (the preset is then hidden, never disabled).
 */
export function landPermissionChoices(v: unknown): string[] {
    if (!Array.isArray(v)) return [];
    const found = new Set<string>();
    for (const p of v) {
        if (typeof p === 'string' && p !== ANY_SESSION_PERMISSION && p.length <= COMMS_NET_LIMITS.permissionMax && ACCESS_PERMISSION_RE.test(p)) {
            found.add(p);
        }
    }
    return [...found].sort();
}

/**
 * The `comms_nets` subset (`{ commsNets: { nets, meta, permissionChoices } }`) as the editor may
 * render it, or null when the answer is not that shape. A row whose scope or carrier is outside the
 * vocabulary, whose key does not parse (unless the server flagged it unusable, above), or whose name
 * is not a string is dropped rather than rendered as garbage (it would index CARRIER_WORDS with an
 * unknown word). The meta goes through pickListMeta: malformed is null, and null is never "complete".
 */
export function landCommsNets(data: unknown): CommsNetsEditorData | null {
    if (!data || typeof data !== 'object') return null;
    const raw = (data as { commsNets?: unknown }).commsNets;
    if (!raw || typeof raw !== 'object') return null;
    const { nets, meta, permissionChoices } = raw as { nets?: unknown; meta?: unknown; permissionChoices?: unknown };
    if (!Array.isArray(nets)) return null;
    const kept = nets.filter((n): n is CommsNet => {
        if (!n || typeof n !== 'object') return false;
        const r = n as Record<string, unknown>;
        return (parseNetKey(r.key) !== null || isUnusableChannelRow(r))
            && isCommsScope(r.scope) && isCommsCarrier(r.carrier) && typeof r.name === 'string';
    });
    return { nets: kept, meta: pickListMeta(meta), permissionChoices: landPermissionChoices(permissionChoices) };
}

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────

const bySortOrder = (a: CommsNet, b: CommsNet): number => a.sortOrder - b.sortOrder;

/** A standing net the server flagged as unusable (see `isUnusableChannelRow`). */
export const isUnusable = (net: CommsNet): boolean => net.unusable === true;

/**
 * Why an unusable net can't be used, and the way out. Its id either reads as a unit's or a
 * request's room (the minter reads those tags first), or holds a character no room id may.
 */
export function unusableWords(net: CommsNet): string {
    const id = net.channelSlug ?? (net.key.startsWith(CHANNEL_KEY_TAG) ? net.key.slice(CHANNEL_KEY_TAG.length) : '');
    return id.startsWith(UNIT_ROOM_TAG) || id.startsWith(REQUEST_ROOM_TAG) || SAFE_SLUG_RE.test(id)
        ? 'Can\'t be used: its id reads as a unit or request room. Delete it and make a new one.'
        : 'Can\'t be used: its id has a character a net can\'t use. Delete it and make a new one.';
}

/** The standing nets that work, top first. A stable sort, so the server's order breaks a tie. */
export const standingNets = (nets: readonly CommsNet[]): CommsNet[] =>
    nets.filter((n) => n.scope === 'standing' && !isUnusable(n)).sort(bySortOrder);

/** The standing nets that can't work (listed last, never reordered, only deleted). */
export const unusableNets = (nets: readonly CommsNet[]): CommsNet[] =>
    nets.filter((n) => n.scope === 'standing' && isUnusable(n)).sort(bySortOrder);

/** The unit nets, by the unit's name. */
export const unitNets = (nets: readonly CommsNet[]): CommsNet[] =>
    nets.filter((n) => n.scope === 'unit').sort((a, b) => a.name.localeCompare(b.name));

/**
 * `order` with `from` moved to `toIndex` (clamped); null when nothing would change or `from` is
 * not in the list. Dropping a row ONTO another takes that row's place: from above it lands below,
 * from below it lands above. The up / down buttons and the drag both go through here, so they are
 * one code path.
 */
export function reorderKeys(order: readonly CommsNetKey[], from: CommsNetKey, toIndex: number): CommsNetKey[] | null {
    const at = order.indexOf(from);
    if (at < 0 || order.length < 2) return null;
    const to = Math.max(0, Math.min(Math.trunc(toIndex), order.length - 1));
    if (to === at) return null;
    const next = order.filter((k) => k !== from);
    next.splice(to, 0, from);
    return next;
}

/**
 * The key to take the focus once `key` is deleted: the row below it, else the one above, else
 * null (the list is empty; the caller focuses "New net").
 */
export function neighbourKey(order: readonly CommsNetKey[], key: CommsNetKey): CommsNetKey | null {
    const at = order.indexOf(key);
    if (at < 0) return order[0] ?? null;
    return order[at + 1] ?? order[at - 1] ?? null;
}

// ── How a net is described in a list ───────────────────────────────────────────────────

/**
 * The name the radio shows for a unit net TODAY: the dock and the console still guess it from the
 * unit's name ("SQD-2ND") until step 3 renames them. Null for a standing net, and for a unit
 * linked to a standing net (its members' radios open on that one, so no SQD name is shown).
 * Derived from the unit's current name, exactly as the dock does, never from a stored copy.
 */
export function radioNameOf(net: CommsNet, uses?: string | null): string | null {
    if (net.scope !== 'unit' || uses) return null;
    return legacyUnitName(net.name);
}

/**
 * The row's second line, 1c's grammar, without the scope word its own table already says:
 * "freq 122.8 · callsign DUSTOFF · Discord bound", "shown as SQD-2ND on the radio",
 * "uses Dispatch". `uses` names the standing net a unit is linked to (the dock opens that one for
 * the unit's members). Nothing here claims the radio shows the unit's own name.
 */
export function netSubtitleParts(net: CommsNet, uses?: string | null): string[] {
    const parts: string[] = [];
    const onRadio = radioNameOf(net, uses);
    if (onRadio) parts.push(`shown as ${onRadio} on the radio`);
    if (uses) parts.push(`uses ${uses}`);
    if (net.frequency) parts.push(`freq ${net.frequency}`);
    if (net.callsign) parts.push(`callsign ${net.callsign}`);
    if (net.discordChannelId) parts.push('Discord bound');
    return parts;
}

export const SUBTITLE_SEPARATOR = ' · ';

export const netSubtitle = (net: CommsNet, uses?: string | null): string =>
    netSubtitleParts(net, uses).join(SUBTITLE_SEPARATOR);

// ── Carriers: grouped by their grid row, and one sentence each ──

export const CARRIER_ROW_WORDS: Readonly<Record<CarrierGridRow, string>> = {
    livekit: 'LiveKit',
    discord: 'Discord',
    starcomms: 'Star Comms',
    elsewhere: 'Elsewhere',
};

const GRID_ROWS: readonly CarrierGridRow[] = ['livekit', 'discord', 'starcomms', 'elsewhere'];

export const CARRIER_GROUPS: ReadonlyArray<{ row: CarrierGridRow; carriers: readonly CommsCarrier[] }> =
    GRID_ROWS.map((row) => ({ row, carriers: COMMS_CARRIERS.filter((c) => CARRIER_GRID[c].row === row) }));

/**
 * What the carrier means for this net, in one sentence. Read off the grid, never off the carrier's
 * name, so a new carrier on an existing row says the right thing. Never "we do".
 */
export function carrierSentence(carrier: CommsCarrier): string {
    const grid = CARRIER_GRID[carrier];
    switch (grid.row) {
        case 'livekit':
            return 'Voice runs on the org\'s LiveKit server.';
        case 'discord':
            return grid.carriesAudio === 'no'
                ? 'A Discord text channel. This net keeps the link to it.'
                : 'Voice runs in Discord. This net keeps the join link.';
        case 'starcomms':
            return 'Voice runs on Star Comms. This net is the written record.';
        case 'elsewhere':
            return 'MyRSI can\'t see inside this one. It\'s written down so everyone dials the same thing.';
    }
}

/**
 * The edit dialog's carrier line. A standing net is told how to get another carrier (make a new
 * net); a unit net is not — create only makes standing nets, and a unit's own net is LiveKit.
 */
export function carrierNote(net: CommsNet): string {
    const sentence = carrierSentence(net.carrier);
    return net.scope === 'standing' ? `${sentence} A net keeps its carrier. To use another, make a new net.` : sentence;
}

// ── Unit nets: what the radio shows, and who can change the unit ─────────────────────────────────

/**
 * Where a unit's name, radio switch and linked channel are changed — the console's Units page, named the way the
 * console renders it (lib/adminConsole/pages.ts placeOf: "Admin Console › Structure › Units").
 */
const UNITS_PLACE = placeOf('structure.units');

/** The unit-nets section's intro, with the way to switch one that this viewer can take. */
export const unitNetsIntro = (canEditUnits: boolean): string => (canEditUnits
    ? `Listed by unit. A unit's net is switched on or off in ${UNITS_PLACE}.`
    : `Listed by unit. Someone who manages units switches a unit's net on or off in ${UNITS_PLACE}.`);

/**
 * A unit net's name line in the edit dialog: the name the radio shows today (never a claim that it
 * shows the unit's name), and who renames it — the unit's name is the net's.
 */
export function unitNameNote(net: CommsNet, uses: string | null | undefined, canEditUnits: boolean): string {
    const onRadio = radioNameOf(net, uses);
    const shown = onRadio ? `Shown as ${onRadio} on the radio. ` : '';
    return `${shown}${canEditUnits
        ? `Rename the unit in ${UNITS_PLACE} to rename its net.`
        : `Someone who manages units can rename it in ${UNITS_PLACE}.`}`;
}

// ── The form: which written fields a carrier shows, the draft, its problems, the patch ──────────

export type NetField = 'frequency' | 'callsign' | 'address' | 'port' | 'url' | 'discordChannelId';

/** The written fields a net of this carrier carries, in the order the form asks for them. */
export function fieldsFor(carrier: CommsCarrier): readonly NetField[] {
    switch (carrier) {
        case 'livekit': return ['frequency', 'callsign', 'discordChannelId'];
        case 'starcomms': return ['frequency', 'callsign'];
        case 'discord_voice':
        case 'discord_text': return ['discordChannelId', 'frequency', 'callsign'];
        case 'teamspeak':
        case 'mumble': return ['address', 'port', 'frequency', 'callsign'];
        case 'simple_radio':
        case 'dcs_srs': return ['frequency', 'address', 'port', 'callsign'];
        case 'in_game': return ['frequency', 'callsign'];
        case 'external': return ['url', 'frequency', 'callsign'];
        case 'other': return ['url', 'address', 'port', 'frequency', 'callsign'];
    }
}

/** Every field of the form as the text in its input. */
export interface NetDraft {
    name: string;
    purpose: string;
    frequency: string;
    callsign: string;
    address: string;
    port: string;
    url: string;
    discordChannelId: string;
}

export const EMPTY_DRAFT: NetDraft = {
    name: '', purpose: '', frequency: '', callsign: '', address: '', port: '', url: '', discordChannelId: '',
};

export function draftOf(net: CommsNet): NetDraft {
    return {
        name: net.name,
        purpose: net.purpose ?? '',
        frequency: net.frequency ?? '',
        callsign: net.callsign ?? '',
        address: net.address ?? '',
        port: net.port === null ? '' : String(net.port),
        url: net.url ?? '',
        discordChannelId: net.discordChannelId ?? '',
    };
}

export type DraftProblems = Partial<Record<keyof NetDraft, string>>;

const L = COMMS_NET_LIMITS;
const tooLong = (max: number): string => `Keep it to ${max} characters.`;
const PORT_RE = /^\d{1,5}$/;

/**
 * What is wrong with the draft, field by field, in the words the form shows; empty when it can be
 * sent. The same bounds 011's CHECKs hold (COMMS_NET_LIMITS), so the server refusing is the
 * exception. Only the fields the form shows are checked; `needsName` is a standing net's.
 */
export function draftProblems(d: NetDraft, fields: readonly NetField[], needsName: boolean): DraftProblems {
    const found: DraftProblems = {};
    if (needsName) {
        const name = d.name.trim();
        if (!name) found.name = 'Give it a name.';
        else if (name.length > L.nameMax) found.name = tooLong(L.nameMax);
    }
    if (d.purpose.trim().length > L.purposeMax) found.purpose = tooLong(L.purposeMax);
    for (const f of fields) {
        const v = d[f].trim();
        if (!v) continue;
        switch (f) {
            case 'frequency':
                if (v.length > L.frequencyMax) found.frequency = tooLong(L.frequencyMax);
                break;
            case 'callsign':
                if (v.length > L.callsignMax) found.callsign = tooLong(L.callsignMax);
                break;
            case 'address':
                if (v.length > L.addressMax) found.address = tooLong(L.addressMax);
                else if (/\s/.test(v)) found.address = 'An address has no spaces.';
                break;
            case 'port': {
                const n = PORT_RE.test(v) ? Number(v) : NaN;
                if (!(n >= L.portMin && n <= L.portMax)) found.port = `A port is a number from ${L.portMin} to ${L.portMax}.`;
                break;
            }
            case 'url':
                if (v.length > L.urlMax) found.url = tooLong(L.urlMax);
                else if (sanitizePublicLinkUrl(v) === null) found.url = 'Use an https:// link to a public site.';
                break;
            case 'discordChannelId':
                if (!DISCORD_CHANNEL_ID_RE.test(v)) found.discordChannelId = 'A Discord channel ID is 17 to 20 digits.';
                break;
        }
    }
    return found;
}

export type NetPatch = CommsNetFields & { name?: string };

/**
 * Only what changed, trimmed; an emptied field is `null` (clears it). The carrier is never in it,
 * and the name only when `renamable` (a standing net: a unit net's name is the unit's). Built
 * field by field, never spread from the draft.
 */
export function patchFrom(initial: NetDraft, draft: NetDraft, fields: readonly NetField[], renamable: boolean): NetPatch {
    const patch: NetPatch = {};
    const changed = (k: keyof NetDraft): string | null | undefined => {
        const next = draft[k].trim();
        if (next === initial[k].trim()) return undefined;
        return next === '' ? null : next;
    };
    if (renamable) {
        const name = changed('name');
        if (typeof name === 'string') patch.name = name;
    }
    const purpose = changed('purpose');
    if (purpose !== undefined) patch.purpose = purpose;
    for (const f of fields) {
        const v = changed(f);
        if (v === undefined) continue;
        switch (f) {
            case 'port': patch.port = v === null ? null : Number(v); break;
            case 'frequency': patch.frequency = v; break;
            case 'callsign': patch.callsign = v; break;
            case 'address': patch.address = v; break;
            case 'url': patch.url = v; break;
            case 'discordChannelId': patch.discordChannelId = v; break;
        }
    }
    return patch;
}

export const isEmptyPatch = (p: NetPatch): boolean => Object.keys(p).length === 0;

/** A field that saves itself (the save model): every one but the channel, which waits for Save. */
export type TypedNetField = Exclude<keyof NetDraft, 'discordChannelId'>;

/**
 * One typed field's write, from the value alone: trimmed, an emptied field `null` (clears it), the port a number. Never
 * compared with a read: the field sends only after a change, and a value typed while an earlier write is out must still go,
 * even when it equals the read from before that write. The value is checked first (`draftProblems`).
 */
export function fieldPatch(k: TypedNetField, value: string): NetPatch {
    const v = value.trim();
    const cleared = v === '' ? null : v;
    switch (k) {
        case 'name': return { name: v };
        case 'purpose': return { purpose: cleared };
        case 'port': return { port: cleared === null ? null : Number(cleared) };
        case 'frequency': return { frequency: cleared };
        case 'callsign': return { callsign: cleared };
        case 'address': return { address: cleared };
        case 'url': return { url: cleared };
    }
}

// ── The advisory lists ──────────────────────────────────────────────────────────────────────

/** Same rules, in any order (011's rule identity, `accessRuleKey`). */
export function sameRules(a: readonly CommsAccessRule[], b: readonly CommsAccessRule[]): boolean {
    if (a.length !== b.length) return false;
    const keys = new Set(a.map(accessRuleKey));
    return b.every((r) => keys.has(accessRuleKey(r)));
}

/** The server's code when a list changed under the editor (409): the save wrote nothing. */
export const STALE_LIST = 'STALE_LIST';

/**
 * Said once the dialog has reloaded a list the server refused as STALE_LIST: the viewer's change to
 * it is gone and the other person's version is on screen. Until that fresh copy lands (a re-read
 * that failed), the server's own sentence stays, which asks for the reload.
 */
export const STALE_LIST_RELOADED = 'Someone changed this list while you had it open. It now shows their version; make your change again.';

/** One list to save: replaced whole, with the keys of the list it was edited FROM (the base). */
export interface AccessSave {
    mode: CommsAccessMode;
    rules: CommsAccessRule[];
    /** `accessRuleKey`s of the list as the dialog loaded it; the server refuses STALE_LIST when it differs. */
    baseRuleKeys: string[];
}

/** The base a save carries: the loaded list's rule keys (order-free on the server). */
export const baseRuleKeysOf = (loaded: readonly CommsAccessRule[]): string[] => loaded.map(accessRuleKey);

const ACCESS_MODES: readonly CommsAccessMode[] = ['hear', 'speak'];

/**
 * After a STALE_LIST refusal, once the fresh copy of the net has landed: the lists the dialog
 * reloads from it. The refused one does, and so does every list with no unsaved change (one written
 * earlier in the same Save now matches its base; one never touched may have changed too). A list
 * with a change that was never sent (the Save stopped at the refusal) keeps that change, on the
 * base the viewer loaded, so its next save is still checked against what they saw.
 */
export function listsToReload(refused: CommsAccessMode, changed: Readonly<Record<CommsAccessMode, boolean>>): CommsAccessMode[] {
    return ACCESS_MODES.filter((m) => m === refused || !changed[m]);
}

/** A rule as a chip reads: the unit's or role's name when this viewer holds it, else its number. */
export function ruleWords(
    rule: CommsAccessRule,
    names: { units: ReadonlyMap<number, string>; roles: ReadonlyMap<number, string> },
): string {
    switch (rule.preset) {
        case 'everyone': return 'Everyone';
        case 'on_duty': return 'On duty';
        case 'unit': return rule.unitId === undefined ? 'A unit' : (names.units.get(rule.unitId) ?? `Unit ${rule.unitId}`);
        case 'permission': return rule.permission ?? 'A permission';
        case 'role': return rule.roleId === undefined ? 'A role' : (names.roles.get(rule.roleId) ?? `Role ${rule.roleId}`);
    }
}

// ── Deleting a standing net: the refusal and its way out ─────────────────────────

/** The server's code for the dependency refusal (409). */
export const NET_IN_USE = 'NET_IN_USE';

export interface DeleteBlockers {
    startNet: boolean;
    /** How many units' "Link existing channel" is this net. */
    linkedUnits: number;
    /** Their names, when this page knows them (its own units list); empty when only the count is known. */
    linkedUnitNames: readonly string[];
}

/** What this page's own copy of the units and the start net says blocks the delete. */
export function deleteBlockersOf(net: CommsNet, units: readonly OrganizationalUnit[]): DeleteBlockers {
    const slug = net.channelSlug;
    const linked = slug === undefined ? [] : units.filter((u) => u.linkedChannelId === slug);
    return { startNet: net.isStartNet, linkedUnits: linked.length, linkedUnitNames: linked.map((u) => u.name) };
}

const LINKED_UNITS_MAX = 100_000;

/**
 * The server's 409 NET_IN_USE as blockers, from the counts it carries (`startNet`, `linkedUnits`
 * beside the message): the refusal lands when this page's copy of the units or the start net was out
 * of date, so the page words it for this reader from the counts (no names — it had none to give).
 * Null for anything else, or when the counts are missing or say nothing blocks (the server's own
 * sentence is shown then).
 */
export function inUseBlockersOf(e: unknown): DeleteBlockers | null {
    const err = (e && typeof e === 'object' ? e : {}) as { code?: unknown; body?: unknown };
    if (err.code !== NET_IN_USE || !err.body || typeof err.body !== 'object') return null;
    const { startNet, linkedUnits } = err.body as { startNet?: unknown; linkedUnits?: unknown };
    if (typeof startNet !== 'boolean') return null;
    if (typeof linkedUnits !== 'number' || !Number.isInteger(linkedUnits) || linkedUnits < 0 || linkedUnits > LINKED_UNITS_MAX) return null;
    const b: DeleteBlockers = { startNet, linkedUnits, linkedUnitNames: [] };
    return isBlocked(b) ? b : null;
}

export const isBlocked = (b: DeleteBlockers): boolean => b.startNet || b.linkedUnits > 0;

const NAMES_SHOWN = 3;
function nameList(names: readonly string[]): string {
    if (names.length <= NAMES_SHOWN) {
        return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    }
    return `${names.slice(0, NAMES_SHOWN).join(', ')} and ${names.length - NAMES_SHOWN} more`;
}

/** What the way out depends on: who is reading, and what else the org has. */
export interface WayOut {
    /**
     * The viewer can open the console's Units page and change the link themselves (its gate,
     * admin:config:units — lib/adminConsole/pages.ts).
     */
    canEditUnits: boolean;
    /** Standing LiveKit nets other than this one (only a LiveKit net can be the start net). */
    otherLiveKitNets: number;
}

/**
 * Each reason the net can't go, with a way out this viewer can actually take, as the page states
 * it. Empty when nothing blocks. A unit's link is its "Linked channel" on the console's Units page
 * (components/modals/UnitModal.tsx), which only a viewer who can open that tab can reach, so anyone
 * else is told who can do it instead. The start net can only move to another LiveKit net; with
 * none, the first step is to make one. The units are named when the page knows them all, else
 * counted (the server's refusal carries only the count).
 */
export function blockerLines(b: DeleteBlockers, way: WayOut): string[] {
    const lines: string[] = [];
    if (b.startNet) {
        lines.push(way.otherLiveKitNets > 0
            ? 'People start on this net. Make another LiveKit net the start net first.'
            : 'People start on this net. Make a new LiveKit net and make it the start net first.');
    }
    const n = b.linkedUnits;
    if (n > 0) {
        const named = b.linkedUnitNames.length === n;
        const names = named ? nameList(b.linkedUnitNames) : '';
        const who = n === 1
            ? `${named ? names : 'A unit'} uses this as its unit net.`
            : `${n} units use this as their unit net${named ? `: ${names}` : ''}.`;
        const out = way.canEditUnits
            ? `Change ${n === 1 ? 'its' : 'their'} linked channel in ${UNITS_PLACE} first.`
            : `Someone who manages units can unlink ${n === 1 ? 'it' : 'them'} in ${UNITS_PLACE}.`;
        lines.push(`${who} ${out}`);
    }
    return lines;
}

/**
 * The code on the error a comms writer throws when MyRSI answered and this page could not read the
 * answer (contexts/DataContext.tsx COMMS_ANSWER_UNREADABLE). The request went and was answered, so no
 * screen may read that error as "it did not happen".
 */
export const ANSWER_UNREADABLE_CODE = 'ANSWER_UNREADABLE';

/**
 * A failed RPC in the words to show. A RENDERABLE refusal (a `code`, e.g. NET_IN_USE) is shown as
 * the server wrote it, from the response body, without the "(ref: …)" the transport appends; any
 * other failure keeps its reference so it can be quoted.
 */
export function refusalOf(e: unknown): { code: string | null; message: string } {
    const err = (e && typeof e === 'object' ? e : {}) as { code?: unknown; body?: { message?: unknown } };
    const code = typeof err.code === 'string' ? err.code : null;
    const bodyMessage = typeof err.body?.message === 'string' && err.body.message ? err.body.message : null;
    if (code && bodyMessage) return { code, message: bodyMessage };
    return { code, message: e instanceof Error && e.message ? e.message : 'Try again.' };
}

// ── A LiveKit participant as a member ─────────────────────────────────────────────────────────────

const MEMBER_ID_RE = /^[1-9]\d{0,9}$/;
const INT4_MAX = 2_147_483_647;

/** A LiveKit participant identity as the member id it was minted from (lib/radio.ts), or null. */
export function memberIdOf(identity: string): number | null {
    if (!MEMBER_ID_RE.test(identity)) return null;
    const n = Number(identity);
    return n <= INT4_MAX ? n : null;
}
