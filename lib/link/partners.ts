// The partners of this organisation: the list, pairing, our card and theirs, their roster and fleet, and who is calling us.
import { randomBytes } from 'node:crypto';
import { encryptSecret, decryptSecret } from '../crypto.js';
import { sanitizeImageUrl } from '../imageUrl.js';
import { SecurityDenial } from '../errors.js';
import { getSystemRoles } from '../db/common.js';
import { stripHtml, stripHtmlSingleLine } from '../textSanitize.js';
import { ORG, PARTNER_GONE_WORDS, callPartner, dropSetting, handleSupabaseError, log, nowIso, objectOf, openKey, ourOrigin, partnerOrigin, partnersChanged, reach, readSetting, refuse, supabase, writeSetting } from './store.js';
import { calledUs, currentPace, forgetAnswers, mayCall, recall, remember } from './state.js';
import { clashesOf, nameFrom, nameOf, theirNameOf } from './names.js';
import { agree, answerProof, callNonce, directionKeys, freshCode, freshPair, isOurKind, keyMark, masterOf, nonceSays, sameBytes, sharedSecret, starterProof } from './crypto.js';
import { isPartnerId } from './partnerId.js';
import { isMyrsi } from '../myrsiAlly/store.js';
import { LINK_CEILING_MAX, LINK_CHANNELS, LINK_KINDS, type LinkCard, type LinkChannels, type LinkEntry, type LinkFleet, type LinkHealth, type LinkKind, type LinkPartner, type LinkRoster, type LinkRosterMember } from './types.js';

const CODE_LIVES_MS = 15 * 60_000;
const CARD_KEY = 'allianceSelfProfile';
const CODE_KEY = 'allianceLocalPairingCode';
/** More partners than this are not a list anybody reads. */
export const PARTNERS_MAX = 200;
/** Those, and as many on myrsi.org as there may be, twice over. */
export const LISTED_MAX = 400;

export { isPartnerId };
/** An id as the database takes it. Anything else is a partner that is not here. */
export function partnerIdOf(raw: unknown): string {
    if (isPartnerId(raw)) return raw.toLowerCase();
    throw new SecurityDenial(PARTNER_GONE_WORDS, { auditEvent: 'authz.partner.denied', fields: { organizationId: ORG } });
}

// ── The list ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const ENTRY_COLS = 'id, label, peer_org_name, peer_org_tag, peer_blurb, status, type, last_contact_at';
const PARTNER_COLS = `${ENTRY_COLS}, base_url, inbound_max_clearance, outbound_max_clearance, channels, pairing_state, outbound_key_enc, entered_peer_code_expires, created_at, sync_health, sync_failures, sync_last_ok_at, sync_next_attempt_at, sync_alert`;

type Row = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const whole = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isSafeInteger(v) ? v : fallback);

/** Only the switches there are, and only `true` is on. */
export function channelsOf(raw: unknown): LinkChannels {
    const from = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    return Object.fromEntries(LINK_CHANNELS.map((c) => [c, from[c] === true]));
}

const entryOf = (r: Row): LinkEntry => ({
    id: String(r.id), name: nameOf(r), theirName: theirNameOf(r), tag: nameFrom(r.peer_org_tag, CARD_TAG) || null, blurb: text(r.peer_blurb),
    status: String(r.status), type: String(r.type), lastContactAt: text(r.last_contact_at),
});
const partnerOf = (r: Row, clash: LinkPartner['nameClash']): LinkPartner => ({
    ...entryOf(r), nameClash: clash, label: String(r.label ?? ''), baseUrl: String(r.base_url ?? ''),
    inboundMaxClearance: whole(r.inbound_max_clearance), outboundMaxClearance: whole(r.outbound_max_clearance),
    channels: channelsOf(r.channels), pairingState: String(r.pairing_state ?? 'idle'),
    codeEntered: typeof r.entered_peer_code_expires === 'string' && Date.parse(r.entered_peer_code_expires) > Date.now(),
    hasKey: !!r.outbound_key_enc, createdAt: String(r.created_at ?? ''),
    health: (['healthy', 'degraded', 'down'].includes(String(r.sync_health)) ? r.sync_health : 'unknown') as LinkHealth,
    ally: null, failures: whole(r.sync_failures), lastOkAt: text(r.sync_last_ok_at), nextAttemptAt: text(r.sync_next_attempt_at), alert: text(r.sync_alert),
});

/** Our own names: the org's, and the one on our card. */
async function ourNames(card: LinkCard): Promise<string[]> {
    const { data, error } = await supabase.from('organizations').select('name').eq('id', ORG).maybeSingle();
    if (error) log.warn('our own name could not be read', { code: error.code ?? null });
    return [text(data?.name) ?? '', card.orgName];
}

export async function listPartners(card: LinkCard): Promise<LinkPartner[]> {
    // Those that ended come after everybody else, and only the last of them
    const read = () => supabase.from('alliance_peers').select(PARTNER_COLS).eq('organization_id', ORG);
    const [live, ended] = await Promise.all([read().neq('status', 'Dissolved').order('created_at', { ascending: false }).limit(LISTED_MAX), read().eq('status', 'Dissolved').order('created_at', { ascending: false }).limit(PARTNERS_MAX)]);
    handleSupabaseError({ error: live.error ?? ended.error, message: 'The partners could not be read' });
    const rows = [...(live.data ?? []), ...(ended.data ?? [])] as unknown as Row[];
    const clashes = clashesOf(rows, rows.length > 0 ? await ourNames(card) : []);
    return rows.map((r) => partnerOf(r, clashes.get(String(r.id)) ?? null));
}

/** What every reader of Alliances sees: no address, no ceilings, no health, and nobody we have parted from. */
export async function listDirectory(): Promise<LinkEntry[]> {
    const { data, error } = await supabase.from('alliance_peers').select(ENTRY_COLS).eq('organization_id', ORG)
        .eq('status', 'Active').order('label', { ascending: true }).limit(LISTED_MAX);
    handleSupabaseError({ error, message: 'The partners could not be read' });
    return ((data ?? []) as unknown as Row[]).map(entryOf);
}

export interface PartnerPatch { label?: unknown; type?: unknown; inboundMaxClearance?: unknown; outboundMaxClearance?: unknown; channels?: unknown }

/** `lowered`: the ceiling we send up to came down, and what is shared already has to be looked at again. `operationsOff`: joint operations were switched off. */
export async function updatePartner(rawId: unknown, patch: PartnerPatch): Promise<{ id: string; lowered: boolean; operationsOff: boolean }> {
    const id = partnerIdOf(rawId);
    const set: Row = {};
    if (patch.label !== undefined) {
        const label = nameFrom(patch.label);
        if (!label) throw refuse('A partner needs a name.');
        set.label = label;
    }
    if (patch.type !== undefined) {
        if (!LINK_KINDS.includes(patch.type as LinkKind)) throw refuse('That is not a kind of relation.');
        set.type = patch.type;
    }
    for (const [from, to] of [['inboundMaxClearance', 'inbound_max_clearance'], ['outboundMaxClearance', 'outbound_max_clearance']] as const) {
        const v = patch[from];
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > LINK_CEILING_MAX) throw refuse('That is not a clearance level.');
        set[to] = v;
    }
    const channels = patch.channels === undefined ? null : channelsOf(patch.channels);
    if (channels) set.channels = channels;
    const { data: was, error: readError } = await supabase.from('alliance_peers').select('inbound_max_clearance, outbound_max_clearance, channels').eq('organization_id', ORG).eq('id', id).maybeSingle();
    handleSupabaseError({ error: readError, message: 'The partner could not be read' });
    if (!was) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId: id }, 404);
    // More is let in than before: what was passed by until now is older than the next question, so that asks from the beginning
    const before = channelsOf(was.channels);
    if ((typeof set.inbound_max_clearance === 'number' && set.inbound_max_clearance > whole(was.inbound_max_clearance)) || (channels && (['reports', 'warrants', 'bulletins'] as const).some((c) => channels[c] && !before[c]))) set.intel_synced_at = null;
    if (Object.keys(set).length > 0) {
        const { error } = await supabase.from('alliance_peers').update({ ...set, updated_at: nowIso() }).eq('organization_id', ORG).eq('id', id);
        handleSupabaseError({ error, message: 'The partner was not saved' });
        partnersChanged();
    }
    return { id, lowered: typeof set.outbound_max_clearance === 'number' && set.outbound_max_clearance < whole(was.outbound_max_clearance), operationsOff: channels !== null && !channels.operations && before.operations === true };
}

/** Nothing is shared and nothing above level 0 is taken in, until somebody turns it on. Held wherever a line ends or starts anew. */
const NOTHING_SHARED = { channels: {}, inbound_max_clearance: 0, outbound_max_clearance: 0 };

/** For the acts of a partner on its own server, asked for with an org on myrsi.org. */
export const NOT_HERE_WORDS = 'This partner is on myrsi.org.';

/** Parts from a partner: neither side's key opens anything here from now on. The row stays as the record. */
export async function revokePartner(rawId: unknown, byUserId: number | null): Promise<string> {
    const id = partnerIdOf(rawId);
    const { data: row, error } = await supabase.from('alliance_peers').select('id, base_url, inbound_key_id').eq('organization_id', ORG).eq('id', id).maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    if (!row) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId: id }, 404);
    // It ends by the words both sides know (lib/myrsiAlly/pairs.ts), never by ours alone
    if (isMyrsi(row)) throw refuse(NOT_HERE_WORDS, 'link.refused', { partnerId: id }, 409);
    // The partner row first: once it is not active, the key opens nothing whatever happens next
    const now = nowIso();
    const { error: wrote } = await supabase.from('alliance_peers').update({
        ...NOTHING_SHARED, status: 'Dissolved', pairing_state: 'revoked', outbound_key_enc: null, inbound_key_id: null,
        entered_peer_code_enc: null, entered_peer_code_expires: null, revoked_at: now, updated_at: now,
    }).eq('organization_id', ORG).eq('id', id);
    handleSupabaseError({ error: wrote, message: 'The partner was not removed' });
    if (row.inbound_key_id) await endKey(String(row.inbound_key_id), 'alliance_revoked', byUserId);
    // And one a pairing was saving at this very moment
    await endKeysOf(id, 'alliance_revoked', byUserId);
    forgetAnswers(id);
    const { error: cacheError } = await supabase.from('alliance_peer_directory_cache').delete().eq('organization_id', ORG).eq('peer_id', id);
    if (cacheError) log.warn('a former partner\'s roster stays in the cache', { partnerId: id, code: cacheError.code ?? null });
    partnersChanged();
    return id;
}

async function endKey(keyId: string, why: string, byUserId: number | null = null): Promise<void> {
    const { error } = await supabase.from('api_keys').update({ revoked_at: nowIso(), revoked_reason: why, revoked_by: byUserId })
        .eq('organization_id', ORG).eq('id', keyId).is('revoked_at', null);
    handleSupabaseError({ error, message: 'The partner\'s key was not ended' });
}

/** What a partner's keys are filed under. */
const keyLabel = (partnerId: string): string => `alliance:${partnerId}`;
async function endKeysOf(partnerId: string, why: string, byUserId: number | null): Promise<void> {
    const { error } = await supabase.from('api_keys').update({ revoked_at: nowIso(), revoked_reason: why, revoked_by: byUserId })
        .eq('organization_id', ORG).eq('label', keyLabel(partnerId)).is('revoked_at', null);
    handleSupabaseError({ error, message: 'The partner\'s keys were not ended' });
}

// ── Our card ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const CARD_NAME = 120, CARD_TAG = 32, CARD_BLURB = 500;

export async function ourCard(): Promise<LinkCard> {
    const v = await readSetting<Partial<LinkCard>>(CARD_KEY);
    return { orgName: v?.orgName ?? '', orgTag: v?.orgTag, iconUrl: v?.iconUrl, blurb: v?.blurb, directoryVisible: v?.directoryVisible === true };
}

export async function saveOurCard(raw: unknown): Promise<void> {
    const p = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    await writeSetting(CARD_KEY, {
        orgName: stripHtmlSingleLine(p.orgName, CARD_NAME),
        orgTag: stripHtmlSingleLine(p.orgTag, CARD_TAG) || undefined,
        iconUrl: sanitizeImageUrl(p.iconUrl) ?? undefined,
        blurb: stripHtml(p.blurb, CARD_BLURB) || undefined,
        directoryVisible: p.directoryVisible === true,
    } satisfies LinkCard);
    partnersChanged();
}

/** What a partner gets when it asks who we are: the saved card, or that it is not shown. */
export async function cardForPartners(): Promise<LinkCard> {
    const c = await ourCard();
    if (!c.directoryVisible) return { orgName: '', directoryVisible: false };
    return c;
}

/** A partner's card, held to the same sizes as ours and stripped of markup. Its picture is not kept: our members' browsers fetch nothing from an address it chose. */
export function cardFrom(raw: Record<string, unknown> | null): { peer_org_name: string | null; peer_org_tag: string | null; peer_blurb: string | null; peer_icon_url: null } {
    const p = raw ?? {};
    return {
        peer_org_name: nameFrom(p.orgName, CARD_NAME) || null,
        peer_org_tag: nameFrom(p.orgTag, CARD_TAG) || null,
        peer_blurb: stripHtml(p.blurb, CARD_BLURB) || null,
        peer_icon_url: null,
    };
}

export async function readTheirCard(partnerId: string): Promise<void> {
    const res = await callPartner(partnerId, '/api/alliance/profile');
    if (!res?.ok) return;
    const card = objectOf(res.body);
    if (!card) return;
    const now = nowIso();
    const { error } = await supabase.from('alliance_peers').update({ ...cardFrom(card), profile_fetched_at: now, last_contact_at: now, updated_at: now })
        .eq('organization_id', ORG).eq('id', partnerId);
    handleSupabaseError({ error, message: 'The partner\'s card was not saved' });
    partnersChanged();
}

// ── Pairing ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const NO_ADDRESS_WORDS = 'This server has no public https address yet. Set APP_URL first.';
/** A new code for whoever we are about to pair with. The one before it stops counting. */
export async function newCode(): Promise<{ code: string; expiresAt: string }> {
    if (!await ourOrigin()) throw refuse(NO_ADDRESS_WORDS);
    const code = freshCode();
    const expiresAt = new Date(Date.now() + CODE_LIVES_MS).toISOString();
    await writeSetting(CODE_KEY, { codeEnc: encryptSecret(code), expiresAt });
    return { code, expiresAt };
}
async function ourCode(): Promise<string | null> {
    const v = await readSetting<{ codeEnc?: unknown; expiresAt?: unknown }>(CODE_KEY);
    if (typeof v?.codeEnc !== 'string' || typeof v.expiresAt !== 'string') return null;
    if (!(Date.parse(v.expiresAt) > Date.now())) { await dropSetting(CODE_KEY); return null; }
    return decryptSecret(v.codeEnc);
}

export const BAD_ADDRESS_WORDS = 'That is not a public https address.';

/** An address as somebody types it: https is meant when it says nothing. */
const typedOrigin = (raw: unknown): string | null => partnerOrigin(typeof raw === 'string' && raw.trim() !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? `https://${raw.trim()}` : raw);

/** The partner we are paired with at this address, if there is one. */
export async function pairedAt(rawUrl: unknown): Promise<{ id: string; name: string } | null> {
    const origin = typedOrigin(rawUrl);
    if (!origin) return null;
    const { data, error } = await supabase.from('alliance_peers').select('id, label, peer_org_name').eq('organization_id', ORG).eq('base_url', origin).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error, message: 'The partners could not be read' });
    return data ? { id: String(data.id), name: nameOf(data) } : null;
}

/**
 * The source an earlier entry at this address left, when what it sent is still here. The address is what a server is known by, so the
 * new entry takes its number again, and everything it sent is its own as before. A number in a record proves nothing: whoever was
 * ever sent it knows it.
 */
async function sourceLeftAt(origin: string): Promise<string | null> {
    const { data, error } = await supabase.from('trusted_intel_feeds').select('id').eq('organization_id', ORG).eq('url', origin).eq('api_key', '').order('created_at', { ascending: false }).limit(1);
    handleSupabaseError({ error, message: 'The partner\'s earlier source could not be read' });
    return data?.[0] ? String(data[0].id) : null;
}

/**
 * Notes a partner with the code it gave us. Nothing is sent: both sides do this, then one of them connects. `partnerId` is an entry
 * whose server moved, named by whoever adds it: it goes on at the new address, with everything it sent.
 */
export async function addPartner(raw: { label?: unknown; baseUrl?: unknown; peerCode?: unknown; type?: unknown; partnerId?: unknown }): Promise<{ partnerId: string }> {
    const origin = typedOrigin(raw.baseUrl);
    if (!origin) throw refuse(BAD_ADDRESS_WORDS);
    if (origin === await ourOrigin()) throw refuse('That is this server\'s own address.');
    const code = typeof raw.peerCode === 'string' ? raw.peerCode.trim() : '';
    if (!code || code.length > 200) throw refuse('Enter the code the other side gave you.');
    const set = {
        label: nameFrom(raw.label) || new URL(origin).host,
        type: LINK_KINDS.includes(raw.type as LinkKind) ? raw.type as LinkKind : 'Alliance',
        entered_peer_code_enc: encryptSecret(code), entered_peer_code_expires: new Date(Date.now() + CODE_LIVES_MS).toISOString(),
        pairing_state: 'awaiting_peer', status: 'Pending', updated_at: nowIso(),
        // Asked for everything again: what it shared while there was no line would be older than the next question
        intel_synced_at: null,
    };
    const { data: known, error: readError } = await supabase.from('alliance_peers').select('id').eq('organization_id', ORG).eq('base_url', origin).maybeSingle();
    handleSupabaseError({ error: readError, message: 'The partners could not be read' });
    const moved = raw.partnerId === undefined || raw.partnerId === null ? null : partnerIdOf(raw.partnerId);
    if (moved) {
        const { data: named, error } = await supabase.from('alliance_peers').select('base_url').eq('organization_id', ORG).eq('id', moved).maybeSingle();
        handleSupabaseError({ error, message: 'The partner could not be read' });
        if (named && isMyrsi(named)) throw refuse(NOT_HERE_WORDS, 'link.refused', { partnerId: moved }, 409);
    }
    if (moved && known?.id !== moved) {
        if (known) throw refuse('Another partner is on the list with that address. Pair again from its page.', 'link.refused', { partnerId: moved }, 409);
        const { label, ...rest } = set;
        const { data: went, error } = await supabase.from('alliance_peers').update({ ...rest, ...(nameFrom(raw.label) ? { label } : {}), ...NOTHING_SHARED, base_url: origin }).eq('organization_id', ORG).eq('id', moved).neq('status', 'Active').select('id');
        handleSupabaseError({ error, message: 'The partner was not saved' });
        if ((went ?? []).length === 0) throw refuse('End the partnership first, then pair again at the new address.', 'link.refused', { partnerId: moved }, 409);
        partnersChanged();
        return { partnerId: moved };
    }
    if (known) {
        // Whatever we shared with it before, a new pairing shares nothing until somebody turns it on. Our name for it stays unless a new one is given
        const { label, ...rest } = set;
        const { error } = await supabase.from('alliance_peers').update({ ...rest, ...(nameFrom(raw.label) ? { label } : {}), ...NOTHING_SHARED }).eq('organization_id', ORG).eq('id', known.id);
        handleSupabaseError({ error, message: 'The partner was not saved' });
        partnersChanged();
        return { partnerId: String(known.id) };
    }
    const { data: all, error: countError } = await supabase.from('alliance_peers').select('id, base_url').eq('organization_id', ORG).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error: countError, message: 'The partners could not be counted' });
    if ((all ?? []).filter((p) => !isMyrsi(p)).length >= PARTNERS_MAX) throw refuse(`There is room for ${PARTNERS_MAX} partners. Delete one first.`, 'link.refused', {}, 409);
    const left = await sourceLeftAt(origin);
    const { data: made, error } = await supabase.from('alliance_peers').insert({ ...(left ? { id: left } : {}), ...set, organization_id: ORG, base_url: origin }).select('id').single();
    handleSupabaseError({ error, message: 'The partner was not added' });
    partnersChanged();
    return { partnerId: String(made!.id) };
}

/** Removes a partner's record once we have parted, or one that never paired. What it sent stays, and stays its own. */
export async function forgetPartner(rawId: unknown): Promise<void> {
    const id = partnerIdOf(rawId);
    const { data, error } = await supabase.from('alliance_peers').delete().eq('organization_id', ORG).eq('id', id).neq('status', 'Active').select('id');
    handleSupabaseError({ error, message: 'The partner was not deleted' });
    if ((data ?? []).length === 0) throw refuse('End the partnership first.', 'link.refused', { partnerId: id }, 409);
    partnersChanged();
}

/** One pairing step at a time: a code counts once, and two servers that both start end with one pair of keys. */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = turn.then(work, work);
    turn = mine.catch(() => undefined);
    return mine;
}

/** Which pairing the keys are for: the one started from this code, or in place of the key a paired partner has now. */
type For = { code: string } | { insteadOf: string };

/** Saves the keys if the partner still is what the pairing started from. If it was ended or paired meanwhile, false, and the new key is closed again. */
async function keepKeys(partnerId: string, keys: { ours: string; theirs: string }, startedHere: boolean, from: For): Promise<boolean> {
    const { data: was, error: readError } = await supabase.from('alliance_peers').select('inbound_key_id').eq('organization_id', ORG).eq('id', partnerId).maybeSingle();
    handleSupabaseError({ error: readError, message: 'The partner could not be read' });
    if (!was) return false;
    // The scope opens the partner's door and nothing else: not the outside feed
    const { data: key, error: keyError } = await supabase.from('api_keys')
        .insert({ organization_id: ORG, label: keyLabel(partnerId), key_hash: keyMark(keys.theirs), scopes: ['alliance'] }).select('id').single();
    handleSupabaseError({ error: keyError, message: 'The partner\'s key was not saved' });
    const now = nowIso();
    const q = supabase.from('alliance_peers').update({
        outbound_key_enc: encryptSecret(keys.ours), inbound_key_id: key!.id, status: 'Active', pairing_state: 'active', revoked_at: null,
        entered_peer_code_enc: null, entered_peer_code_expires: null, handshake_nonce: null, handshake_expires: null, is_local_initiator: startedHere,
        sync_health: 'healthy', sync_failures: 0, sync_next_attempt_at: null, sync_alert: null, last_contact_at: now, updated_at: now,
    }).eq('organization_id', ORG).eq('id', partnerId);
    const { data: kept, error } = await ('code' in from ? q.eq('status', 'Pending').eq('entered_peer_code_enc', from.code) : q.eq('status', 'Active').eq('inbound_key_id', from.insteadOf)).select('id');
    if (error || (kept ?? []).length === 0) {
        await endKey(String(key!.id), 'not_used');
        handleSupabaseError({ error, message: 'The partner was not saved' });
        return false;
    }
    if (was.inbound_key_id) await endKey(String(was.inbound_key_id), 'rekeyed');
    await dropSetting(CODE_KEY);
    forgetAnswers(partnerId);
    partnersChanged();
    return true;
}

async function pairingFailed(partnerId: string): Promise<void> {
    await supabase.from('alliance_peers').update({ pairing_state: 'failed', updated_at: nowIso() }).eq('organization_id', ORG).eq('id', partnerId).neq('status', 'Active');
    partnersChanged();
}

export const NO_ANSWER_WORDS = 'The other server did not answer. Check its address.';
export const NOT_CONFIRMED_WORDS = 'The other server did not accept the code. Both sides need the other\'s address and a code from the last 15 minutes.';
export const OTHER_ADDRESS_WORDS = 'The code is right, but the address you entered is not the one their server goes by. Ask the other side for its exact address, the APP_URL in its settings, then pair again with that one.';

export const PAIRING_CHANGED_WORDS = 'The pairing did not go through: this partner was changed here in the meantime. Swap new codes and try again.';
export const CONNECTING_WORDS = 'Already connecting. Wait a moment.';

/** Partners we are calling to pair with right now. In this process alone: an installation runs one. */
const connecting = new Set<string>();
/** What a server that is itself connecting answers the other side's call. The two addresses settle which of the calls counts. */
export const CROSSING = 'crossing';
const CROSSING_WAIT_MS = 20_000;
/** And what it answers a call that was meant for another address than its own. */
export const OTHER_ADDRESS = 'address';
/**
 * A 15.x server that called us while our call was on its way to it. Ours has paired us and used up both codes, and when its own is
 * refused it writes the pairing down as failed and never syncs by itself again. So that call is still answered: once, for a short
 * while, on proof of the same two codes, and only in place of the very key that our call made.
 */
const LATE_CALL_MS = 30_000;
interface Finished { mine: string; theirs: string; keyId: string; until: number }
const finished = new Map<string, Finished>();

interface PairRow { id: string; base_url: string; status: string; outbound_key_enc: string | null; inbound_key_id: string | null; entered_peer_code_enc: string | null; entered_peer_code_expires: string | null }
async function pairRow(partnerId: string): Promise<PairRow | null> {
    const { data, error } = await supabase.from('alliance_peers').select('id, base_url, status, outbound_key_enc, inbound_key_id, entered_peer_code_enc, entered_peer_code_expires')
        .eq('organization_id', ORG).eq('id', partnerId).maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    return data as PairRow | null;
}
const isPaired = (r: PairRow | null): boolean => r?.status === 'Active' && !!r.outbound_key_enc && !r.entered_peer_code_enc;

/** Starts the handshake with a partner whose code we have. When the other side has done so meanwhile, that is as good. */
export async function connectPartner(rawId: unknown): Promise<{ partnerId: string }> {
    const partnerId = partnerIdOf(rawId);
    const from = await ourOrigin();
    if (!from) throw refuse(NO_ADDRESS_WORDS);
    const started = await inTurn(async () => {
        const row = await pairRow(partnerId);
        if (!row) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId }, 404);
        if (isMyrsi(row)) throw refuse(NOT_HERE_WORDS, 'link.refused', { partnerId }, 409);
        if (isPaired(row)) return null;
        if (connecting.has(partnerId)) throw refuse(CONNECTING_WORDS, 'link.refused', { partnerId }, 409);
        const mine = await ourCode();
        if (!mine) throw refuse('Your own code has run out. Make a new one and give it to the other side.');
        if (!row.entered_peer_code_enc || !(Date.parse(String(row.entered_peer_code_expires)) > Date.now())) throw refuse('Their code has run out. Enter a new one.');
        const origin = partnerOrigin(row.base_url);
        if (!origin) throw refuse(BAD_ADDRESS_WORDS);
        const theirs = decryptSecret(row.entered_peer_code_enc);
        connecting.add(partnerId);
        return { origin, mine, theirs, code: row.entered_peer_code_enc };
    });
    if (!started) return { partnerId };
    try { await shakeHands(partnerId, from, started); } finally { connecting.delete(partnerId); }
    await readTheirCard(partnerId).catch((err: unknown) => log.warn('a new partner\'s card could not be read', { partnerId, kind: err instanceof Error ? err.name : typeof err }));
    return { partnerId };
}

async function shakeHands(partnerId: string, from: string, { origin, mine, theirs, code }: { origin: string; mine: string; theirs: string; code: string }): Promise<void> {
    const pair = freshPair();
    const secret = sharedSecret(mine, theirs);
    const nonce = callNonce(secret, mine, origin);
    let answer: Record<string, unknown> | null;
    let refusal = NOT_CONFIRMED_WORDS;
    try {
        // `settles`: we know what to do when both sides call at once. An older server passes over it
        const res = await reach(origin, '/api/alliance/pair', { method: 'POST', body: { fromBaseUrl: from, ephemeralPub: pair.pub, nonce, codeProof: starterProof(secret, pair.pub, nonce).toString('base64'), settles: true } });
        answer = objectOf(res.body) ?? {};
        if (!res.ok) {
            if (res.status === 409 && answer.error === CROSSING) await theirCallComesIn(partnerId);
            if (res.status === 409 && answer.error === OTHER_ADDRESS) refusal = OTHER_ADDRESS_WORDS;
            answer = {};
        }
    } catch (err) {
        if (isPaired(await pairRow(partnerId))) return;
        await pairingFailed(partnerId);
        log.warn('pairing: the other server did not answer', { partnerId, kind: err instanceof Error ? err.name : typeof err });
        throw refuse(NO_ANSWER_WORDS, 'link.pairing.failed', { partnerId }, 502);
    }
    const theirPub = text(answer.ephemeralPub), theirNonce = text(answer.nonce), theirProof = text(answer.mac);
    if (!theirPub || !theirNonce || !theirProof || !sameBytes(answerProof(secret, pair.pub, nonce, theirPub, theirNonce), Buffer.from(theirProof, 'base64'))) {
        if (isPaired(await pairRow(partnerId))) return;
        await pairingFailed(partnerId);
        throw refuse(refusal, 'link.pairing.failed', { partnerId }, 409);
    }
    const made = directionKeys(masterOf(agree(pair.privateKey, theirPub), secret));
    const keys = { ours: made.fromStarter, theirs: made.toStarter };
    const kept = await inTurn(async () => {
        if (!await keepKeys(partnerId, keys, true, { code })) return false;
        const keyId = (await pairRow(partnerId))?.inbound_key_id;
        if (keyId && !isOurKind(theirs)) finished.set(partnerId, { mine, theirs, keyId: String(keyId), until: Date.now() + LATE_CALL_MS });
        return true;
    });
    if (kept) return;
    // An older server took our call and made its own as well. Whichever keys it kept last are the ones that open its door
    const row = await pairRow(partnerId);
    if (!isPaired(row)) throw refuse(PAIRING_CHANGED_WORDS, 'link.pairing.failed', { partnerId }, 409);
    await new Promise((done) => { setTimeout(done, 1000); });
    const shut = async (key: string): Promise<boolean> => (await reach(origin, '/api/alliance/profile', { key }).catch(() => null))?.status === 403;
    const saved = openKey(String(row!.outbound_key_enc));
    if (saved !== null && await shut(saved) && !await shut(keys.ours)) await inTurn(() => keepKeys(partnerId, keys, true, { insteadOf: String(row!.inbound_key_id) }));
}

/** The other side's own call is the one that counts, and is on its way to us. */
async function theirCallComesIn(partnerId: string): Promise<void> {
    for (const until = Date.now() + CROSSING_WAIT_MS; Date.now() < until;) {
        if ((await pairRow(partnerId))?.status !== 'Pending') return;
        await new Promise((done) => { setTimeout(done, 300); });
    }
}

/** Why a pairing call is turned away. The caller is told none of it. */
export class PairingDenied extends Error {
    constructor(readonly why: string) { super(why); this.name = 'PairingDenied'; }
}
/** Our own call to the same partner is on its way and counts instead. Said only to a caller that has shown it holds both codes. */
export class PairingCrossed extends Error {
    constructor() { super(CROSSING); this.name = 'PairingCrossed'; }
}

/** The caller holds both codes and called another address than ours: somebody typed it wrong, or stands between the two servers. */
export class PairingMisdirected extends Error {
    constructor() { super(OTHER_ADDRESS); this.name = 'PairingMisdirected'; }
}

/** The other side started. It has to hold both codes, and its address has to be one we typed in. */
export async function answerPairing(raw: Record<string, unknown>): Promise<{ ephemeralPub: string; nonce: string; mac: string }> {
    const origin = partnerOrigin(raw.fromBaseUrl);
    if (!origin) throw new PairingDenied('address');
    const theirPub = text(raw.ephemeralPub), theirNonce = text(raw.nonce), theirProof = text(raw.codeProof);
    if (!theirPub || !theirNonce || !theirProof || theirPub.length > 500 || theirNonce.length > 200 || theirProof.length > 200) throw new PairingDenied('malformed');
    return inTurn(() => answerInTurn(origin, { theirPub, theirNonce, theirProof, settles: raw.settles === true }));
}

async function answerInTurn(origin: string, { theirPub, theirNonce, theirProof, settles }: { theirPub: string; theirNonce: string; theirProof: string; settles: boolean }): Promise<{ ephemeralPub: string; nonce: string; mac: string }> {
    const { data: row, error } = await supabase.from('alliance_peers').select('id, entered_peer_code_enc, entered_peer_code_expires').eq('organization_id', ORG).eq('base_url', origin).maybeSingle();
    handleSupabaseError({ error, message: 'The partner could not be read' });
    if (!row) throw new PairingDenied('not expected');
    const partnerId = String(row.id);
    const before = row.entered_peer_code_enc || settles ? undefined : finished.get(partnerId);
    let mine: string | null, theirs: string, from: For;
    if (before && before.until > Date.now()) {
        ({ mine, theirs } = before);
        from = { insteadOf: before.keyId };
    } else {
        mine = await ourCode();
        if (!mine) throw new PairingDenied('no code');
        if (!row.entered_peer_code_enc) throw new PairingDenied('not expected');
        if (!(Date.parse(String(row.entered_peer_code_expires)) > Date.now())) throw new PairingDenied('late');
        theirs = decryptSecret(String(row.entered_peer_code_enc));
        from = { code: String(row.entered_peer_code_enc) };
    }
    const secret = sharedSecret(mine, theirs);
    if (!sameBytes(starterProof(secret, theirPub, theirNonce), Buffer.from(theirProof, 'base64'))) throw new PairingDenied('proof');
    // A call of our own proves both codes as well as theirs would. Sent back to us it says nothing about whoever sends it
    if (nonceSays(secret, theirNonce, 'starter', mine)) throw new PairingDenied('our own call');
    if (isOurKind(theirs)) {
        if (!nonceSays(secret, theirNonce, 'starter', theirs)) throw new PairingDenied('no starter');
        if (!nonceSays(secret, theirNonce, 'called', await ourOrigin() ?? '')) throw new PairingMisdirected();
    }
    if (settles && connecting.has(partnerId) && (await ourOrigin() ?? '') < origin) throw new PairingCrossed();

    const pair = freshPair();
    const nonce = randomBytes(16).toString('base64');
    let agreed: Buffer;
    try { agreed = agree(pair.privateKey, theirPub); } catch { throw new PairingDenied('malformed'); }
    const keys = directionKeys(masterOf(agreed, secret));
    finished.delete(partnerId);
    if (!await keepKeys(partnerId, { ours: keys.toStarter, theirs: keys.fromStarter }, false, from)) throw new PairingDenied('changed');
    // Not waited for: the other side saves its half once it has this answer
    setTimeout(() => { void readTheirCard(partnerId).catch(() => undefined); }, 2000).unref();
    return { ephemeralPub: pair.pub, nonce, mac: answerProof(secret, theirPub, theirNonce, pair.pub, nonce).toString('base64') };
}

// ── Who is calling ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CallingPartner { id: string; channels: LinkChannels; outboundMaxClearance: number }

/** The active partner this key belongs to, or null: unknown, ended, run out, or a key for something else. Throws when it cannot tell. */
export async function partnerOfKey(key: unknown): Promise<CallingPartner | null> {
    if (typeof key !== 'string' || key === '' || key.length > 200) return null;
    const { data: row, error } = await supabase.from('api_keys').select('id, revoked_at, expires_at, scopes').eq('organization_id', ORG).eq('key_hash', keyMark(key)).maybeSingle();
    handleSupabaseError({ error, message: 'A partner\'s key could not be checked' });
    if (!row || row.revoked_at || (row.expires_at && !(Date.parse(String(row.expires_at)) > Date.now()))) return null;
    if (!Array.isArray(row.scopes) || !row.scopes.includes('alliance')) return null;
    const { data: partner, error: partnerError } = await supabase.from('alliance_peers').select('id, channels, outbound_max_clearance, sync_health')
        .eq('organization_id', ORG).eq('inbound_key_id', row.id).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error: partnerError, message: 'A partner could not be read' });
    if (!partner) return null;
    void supabase.from('api_keys').update({ last_used_at: nowIso() }).eq('organization_id', ORG).eq('id', row.id).then(({ error: e }) => { if (e) log.warn('a partner key\'s last use was not noted', { code: e.code ?? null }); });
    calledUs({ id: String(partner.id), sync_health: text(partner.sync_health) });
    return { id: String(partner.id), channels: channelsOf(partner.channels), outboundMaxClearance: whole(partner.outbound_max_clearance) };
}

// ── Roster and fleet, ours to them ─────────────────────────────────────────────────────────────────────────────────────

const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);
const PAGE = 1000;

/** Reads a whole table a thousand rows at a time. A page that fails fails the answer: never a short list that looks whole. */
async function everyRow(what: string, most: number, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
    const out: Row[] = [];
    for (let at = 0; at < most; at += PAGE) {
        const { data, error } = await page(at, at + PAGE - 1);
        handleSupabaseError({ error, message: what });
        const rows = (data ?? []) as Row[];
        out.push(...rows);
        if (rows.length < PAGE) break;
    }
    return out;
}

type Named = { name?: unknown; icon_url?: unknown; icon?: unknown } | null;
/** One member as a partner sees them. The number is their place in this answer, never our id. */
export function rosterMember(r: Row, place: number): LinkRosterMember {
    const rank = one(r.rank as Named | Named[]), unit = one(r.unit as Named | Named[]), role = one(r.role as Named | Named[]);
    const tags = (Array.isArray(r.specializations) ? r.specializations as Array<{ specialization?: Named | Named[] }> : [])
        .map((s) => one(s.specialization)).filter((s): s is NonNullable<Named> => !!text(s?.name)).slice(0, 3);
    return {
        id: place, rsiHandle: text(r.rsi_handle) ?? '', name: text(r.name) ?? '', avatarUrl: text(r.avatar_url),
        rankName: text(rank?.name), rankIcon: text(rank?.icon_url), unitName: text(unit?.name), roleName: text(role?.name),
        isDuty: r.is_duty === true, specializations: tags.map((t) => ({ name: String(t.name), icon: text(t.icon) })),
    };
}

/** Our roster for a partner it is switched on for: members who are here. Clients never. Null while it is off. */
export async function rosterFor(partner: Pick<CallingPartner, 'channels'>): Promise<LinkRoster | null> {
    if (partner.channels.roster !== true) return null;
    const client = (await getSystemRoles(ORG))?.client?.id;
    if (typeof client !== 'number') throw new Error('The Client role could not be placed.');
    const rows = await everyRow('The roster could not be read', 5000, (from, to) => supabase.from('users')
        .select('id, name, rsi_handle, avatar_url, is_duty, rank:ranks!users_rank_id_fkey(name, icon_url), unit:units!users_unit_id_fkey(name), role:roles!users_role_id_fkey(name), specializations:user_specializations(specialization:specialization_tags(name, icon))')
        .eq('organization_id', ORG).is('deleted_at', null).is('departed_at', null).neq('role_id', client).order('id', { ascending: true }).range(from, to));
    return { memberCount: rows.length, members: rows.map((r, i) => rosterMember(r, i + 1)), fetchedAt: nowIso() };
}

/** Our fleet for a partner it is switched on for: counts only, nobody's ship. Null while it is off. */
export async function fleetFor(partner: Pick<CallingPartner, 'channels'>): Promise<LinkFleet | null> {
    if (partner.channels.fleet !== true) return null;
    const ships = await everyRow('The fleet could not be read', 20_000, (from, to) => supabase.from('user_ships')
        .select('id, ship:platform_ships!user_ships_ship_id_fkey(career, role)').eq('organization_id', ORG).is('archived_at', null).order('id', { ascending: true }).range(from, to));
    const count = new Map<string, number>();
    for (const r of ships) {
        const ship = one(r.ship as Row | Row[]);
        const category = text(ship?.career) ?? text(ship?.role) ?? 'Other';
        count.set(category, (count.get(category) ?? 0) + 1);
    }
    const { data, error } = await supabase.from('fleet_groups').select('name, type, fleet_group_ships(count)').eq('organization_id', ORG).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(PAGE);
    handleSupabaseError({ error, message: 'The fleet groups could not be read' });
    const groups = ((data ?? []) as Row[]).map((g) => ({ name: text(g.name) ?? '', type: text(g.type) ?? '', totalShips: whole(one(g.fleet_group_ships as Row | Row[])?.count) }));
    return {
        groupCount: groups.length, totalShips: ships.length,
        shipsByCategory: [...count].map(([category, n]) => ({ category, count: n })).sort((a, b) => b.count - a.count), groups, fetchedAt: nowIso(),
    };
}

// ── Roster and fleet, theirs to us ─────────────────────────────────────────────────────────────────────────────────────

const listOf = (v: unknown, most: number): Row[] => (Array.isArray(v) ? v.slice(0, most).filter((x): x is Row => x !== null && typeof x === 'object' && !Array.isArray(x)) : []);
const line = (v: unknown, most = 120): string => (typeof v === 'string' || typeof v === 'number' ? stripHtmlSingleLine(String(v), most) : '');
const tally = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1_000_000, Math.max(0, Math.trunc(v))) : 0);
const when = (v: unknown): string => (typeof v === 'string' && v.length < 40 && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : nowIso());

/** A partner's roster rebuilt field by field: nothing it adds is kept, and no picture, which would be an address of its choosing. */
export function rosterFrom(raw: Record<string, unknown>): LinkRoster {
    const members = listOf(raw.members, 5000).map((m, i): LinkRosterMember => ({
        id: i + 1, rsiHandle: nameFrom(m.rsiHandle), name: nameFrom(m.name), avatarUrl: null,
        rankName: line(m.rankName) || null, rankIcon: null, unitName: line(m.unitName) || null, roleName: line(m.roleName) || null, isDuty: m.isDuty === true,
        specializations: listOf(m.specializations, 3).map((s) => ({ name: line(s.name, 60), icon: null })).filter((s) => s.name !== ''),
    }));
    return { memberCount: members.length, members, fetchedAt: when(raw.fetchedAt) };
}
export function fleetFrom(raw: Record<string, unknown>): LinkFleet {
    return {
        groupCount: tally(raw.groupCount), totalShips: tally(raw.totalShips),
        shipsByCategory: listOf(raw.shipsByCategory, 2000).map((c) => ({ category: line(c.category) || 'Other', count: tally(c.count) })),
        groups: listOf(raw.groups, 2000).map((g) => ({ name: line(g.name), type: line(g.type), totalShips: tally(g.totalShips) })), fetchedAt: when(raw.fetchedAt),
    };
}

type Kind = 'roster' | 'fleet';
type Shared = { roster: LinkRoster; fleet: LinkFleet };
const rebuild = { roster: rosterFrom, fleet: fleetFrom } as const;

/** A plain no holds for a while, and so does no answer: open pages do not ask again each time they read. */
const SAID_NO_MS = 10 * 60_000;
const NO_ANSWER_MS = 60_000;

/** Asks the partner again. Null: it does not share this with us, and what we had is dropped. Undefined: no answer, what we had stays. */
async function ask<K extends Kind>(partnerId: string, kind: K): Promise<Shared[K] | null | undefined> {
    const key = `${partnerId}:${kind}`;
    let res;
    try { res = await callPartner(partnerId, `/api/alliance/${kind}`); } catch (err) { remember(key, undefined, NO_ANSWER_MS); throw err; }
    const raw = res?.ok ? objectOf(res.body) : null;
    if (!raw && res?.status !== 403) { remember(key, undefined, NO_ANSWER_MS); return undefined; }
    remember(key, null, raw ? 0 : SAID_NO_MS);
    const kept = raw ? rebuild[kind](raw) as Shared[K] : null;
    const { error } = await supabase.from('alliance_peer_directory_cache').upsert({ organization_id: ORG, peer_id: partnerId, [kind]: kept, synced_at: nowIso() }, { onConflict: 'peer_id' });
    if (error) log.warn('a partner\'s answer was not kept', { partnerId, kind, code: error.code ?? null });
    return kept;
}

/**
 * A partner's roster or fleet as a reader of Alliances sees it: the copy we hold, fetched again once it is old. Null: it does not
 * share this. Undefined: we hold no copy and it did not answer.
 */
export async function theirs<K extends Kind>(rawId: unknown, kind: K): Promise<Shared[K] | null | undefined> {
    const partnerId = partnerIdOf(rawId);
    const { data: live, error: liveError } = await supabase.from('alliance_peers').select('id, base_url').eq('organization_id', ORG).eq('id', partnerId).eq('status', 'Active').maybeSingle();
    handleSupabaseError({ error: liveError, message: 'The partner could not be read' });
    if (!live) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId }, 404);
    // An org on myrsi.org shares neither
    if (isMyrsi(live)) return null;
    const { data, error } = await supabase.from('alliance_peer_directory_cache').select('roster, fleet, synced_at').eq('organization_id', ORG).eq('peer_id', partnerId).maybeSingle();
    handleSupabaseError({ error, message: 'The partner\'s copy could not be read' });
    const stored = data?.[kind] as Record<string, unknown> | null | undefined;
    // Rebuilt on the way out too: a copy an older version kept was not
    const held = stored ? rebuild[kind](stored) as Shared[K] : undefined;
    const age = Date.now() - Date.parse(String(data?.synced_at ?? ''));
    if (held && age < currentPace().directoryHours * 3_600_000) return held;
    const lately = recall(`${partnerId}:${kind}`);
    if (lately) return lately.value === null ? null : held;
    if (!mayCall(partnerId)) return held;
    try {
        const fresh = await ask(partnerId, kind);
        return fresh === undefined ? held : fresh;
    } catch { return held; }
}

/** The slow round: card, roster and fleet. Throws when the partner does not answer. */
export async function readTheirDirectory(partnerId: string): Promise<void> {
    await readTheirCard(partnerId);
    await ask(partnerId, 'roster');
    await ask(partnerId, 'fleet');
}
