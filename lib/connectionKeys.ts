// The keys of the services this server talks to, as 15.8 let the Admin role set them. A key in the server's own settings wins and is
// changed only there; any other may be saved here. A saved key goes one way: the page is told that one is there, never what it is.
import { mustBeAdmin, isAdmin } from './adminRole.js';
import { BadRequest } from '../api/actions/badRequest.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { isDiscordId } from './discordConfigKeys.js';
import { discordFetch, discordUrl, listGuildChannels, readBotApplication } from './discord.js';
import { isDiscordBotOn } from './db/commsDiscord.js';
import { updateAIConfig, updateDiscordSettings, updateRadioConfig, updateStarCommsConfig } from './db/system.js';
import { refusedDenial } from './errors.js';
import { serverKey, THE_ORG_ID } from './installation.js';
import { unavailableSentence } from './occupancy.js';
import { rememberSavedLiveKit, readSavedLiveKit } from './liveKitAddress.js';
import { readLiveKitRooms } from './radio.js';
import { securityAudit } from './audit.js';
import { assertPublicLiveKitUrl, assertPublicShardUrl } from './ssrfGuard.js';
import { getOrgSecret } from './secrets.js';
import { getStarCommsStatus } from './starcomms.js';
import { supabase } from './supabaseServer.js';
import { UEX_KEY_SETTING, uexKey } from './uexKey.js';
import { fetchUexCategories } from './db/uex.js';

export const CONNECTIONS = ['discord', 'livekit', 'starcomms', 'gemini', 'uex'] as const;
export type ConnectionId = (typeof CONNECTIONS)[number];
interface FieldSpec { name: string; env: string; secret: boolean }
/** `row`: the settings row the values are saved in; a service with one key keeps it as that row's whole value. */
const SPEC: Readonly<Record<ConnectionId, { row: string; whole?: true; fields: readonly FieldSpec[] }>> = {
    discord: { row: 'discordConfig', fields: [
        { name: 'clientId', env: 'DISCORD_CLIENT_ID', secret: false }, { name: 'clientSecret', env: 'DISCORD_CLIENT_SECRET', secret: true },
        { name: 'botToken', env: 'DISCORD_BOT_TOKEN', secret: true }, { name: 'guildId', env: 'DISCORD_GUILD_ID', secret: false },
    ] },
    livekit: { row: 'radioConfig', fields: [
        { name: 'url', env: 'LIVEKIT_URL', secret: false }, { name: 'apiKey', env: 'LIVEKIT_API_KEY', secret: true }, { name: 'apiSecret', env: 'LIVEKIT_API_SECRET', secret: true },
    ] },
    starcomms: { row: 'starCommsConfig', fields: [
        { name: 'baseUrl', env: 'STARCOMMS_BASE_URL', secret: false }, { name: 'apiKey', env: 'STARCOMMS_API_KEY', secret: true },
    ] },
    gemini: { row: 'geminiKey', whole: true, fields: [{ name: 'apiKey', env: 'GEMINI_API_KEY', secret: true }] },
    uex: { row: UEX_KEY_SETTING, whole: true, fields: [{ name: 'apiKey', env: 'UEX_API_KEY', secret: true }] },
};

/** `server`: in the server's settings. `saved`: in the database. `unreadable`: saved, but this encryption key does not open it. */
export type KeyState = 'server' | 'saved' | 'unreadable' | 'none';
export interface KeyField { name: string; state: KeyState; /** Changed in the server's settings, not here. */ locked: boolean; /** Never given for a secret. */ value: string | null }
export type ConnectionKeysRead = { mayChange: false } | { mayChange: true; services: Record<ConnectionId, KeyField[]> };
export interface ConnectionTest { ok: boolean; words: string; /** No keys at all. */ off?: true }

const wordsOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Every service's saved values, opened: a secret that does not open is null. */
async function savedValues(): Promise<Record<ConnectionId, Record<string, string | null>>> {
    const { data, error } = await supabase.from('settings').select('key, value').eq('organization_id', THE_ORG_ID).in('key', [...CONNECTIONS.map((id) => SPEC[id].row), 'aiConfig']);
    if (error) throw Object.assign(new Error('the saved keys could not be read'), { code: error.code });
    const rows = new Map((data ?? []).map((r) => [r.key, r.value as unknown]));
    // Older installs kept the Gemini key beside the assistant's other settings.
    if (!rows.has('geminiKey')) rows.set('geminiKey', rows.get('aiConfig'));
    const out = {} as Record<ConnectionId, Record<string, string | null>>;
    for (const id of CONNECTIONS) {
        const row = rows.get(SPEC[id].row);
        out[id] = {};
        for (const f of SPEC[id].fields) {
            // An older Gemini row holds an object with the key inside.
            const raw = SPEC[id].whole && typeof row === 'string' ? row
                : row !== null && typeof row === 'object' ? (row as Record<string, unknown>)[f.name] ?? (SPEC[id].whole ? (row as Record<string, unknown>).key : undefined) : undefined;
            const text = wordsOf(raw);
            if (text === '') continue;
            try { out[id][f.name] = f.secret ? decryptSecret(text) : text; } catch { out[id][f.name] = null; }
        }
    }
    return out;
}

/** Set in the server's settings, or shut out by what is: Star Comms' address and key go together, so one of them there leaves both here unread. */
const heldByServer = (f: FieldSpec): boolean => serverKey(f.env) !== undefined;

export async function connectionKeys(userId: number): Promise<ConnectionKeysRead> {
    if (!(await isAdmin(userId))) return { mayChange: false };
    const saved = await savedValues();
    const services = {} as Record<ConnectionId, KeyField[]>;
    for (const id of CONNECTIONS) {
        services[id] = SPEC[id].fields.map((f) => {
            const locked = heldByServer(f);
            const own = serverKey(f.env);
            if (locked) return { name: f.name, state: own ? 'server' : 'none', locked, value: f.secret ? null : own ?? null };
            const has = Object.hasOwn(saved[id], f.name);
            return { name: f.name, state: !has ? 'none' : saved[id][f.name] === null ? 'unreadable' : 'saved', locked, value: f.secret ? null : saved[id][f.name] ?? null };
        });
    }
    return { mayChange: true, services };
}

function connectionOf(raw: unknown): ConnectionId {
    const id = CONNECTIONS.find((c) => c === raw);
    if (!id) throw new BadRequest('Choose which connection to change.');
    return id;
}

const KEY_MAX = 1_000;
/** What was typed, by field: a blank one is left as it is. Refused whole when one of them cannot be a key or may not be set here. */
function typedValues(id: ConnectionId, raw: unknown): Record<string, string> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequest('Enter the keys to save.');
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw)) {
        const f = SPEC[id].fields.find((x) => x.name === name);
        if (!f || typeof value !== 'string') throw new BadRequest('Enter the keys to save.');
        const text = value.trim();
        if (text === '') continue;
        if (heldByServer(f)) throw new BadRequest("This is set in the server's settings. Change it there and restart the server.");
        if (text.length > KEY_MAX || !/^[\x21-\x7e]+$/.test(text)) throw new BadRequest('That does not look like a key. Copy it again, without spaces.');
        out[name] = text;
    }
    if (Object.keys(out).length === 0) throw new BadRequest('Enter the keys to save.');
    return out;
}

const refused = (words: string, id: ConnectionId) =>
    refusedDenial(words, { auditEvent: 'connection_keys.refused', httpStatus: 409, clientCode: 'CONNECTION_KEYS_REFUSED', fields: { organizationId: THE_ORG_ID, service: id } });

/** Whether Discord takes this app's id and secret together. Wrong ones would shut everybody out at the next sign-in, so they are never saved untried. */
async function discordTakes(clientId: string, clientSecret: string): Promise<'yes' | 'no' | 'silent'> {
    try {
        const res = await discordFetch(discordUrl`/oauth2/token`, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials', scope: 'identify' }).toString(),
        }, { organizationId: THE_ORG_ID });
        if (res.ok) { await res.body?.cancel().catch(() => undefined); return 'yes'; }
        const said = ((await res.json().catch(() => null)) as { error?: unknown } | null)?.error;
        if (said === 'invalid_client') return 'no';
        // It knew the app and would not give it this kind of access: the id and the secret are right.
        return said === 'invalid_scope' || said === 'unauthorized_client' ? 'yes' : 'silent';
    } catch {
        return 'silent';
    }
}
const DISCORD_SILENT = 'Discord did not answer, so nothing was saved. Try again in a minute.';

async function saveDiscord(typed: Record<string, string>, saved: Record<string, string | null>): Promise<void> {
    for (const name of ['clientId', 'guildId']) if (typed[name] !== undefined && !isDiscordId(typed[name])) throw new BadRequest('A Discord id is 17 to 20 digits.');
    if (typed.clientId !== undefined || typed.clientSecret !== undefined) {
        const clientId = typed.clientId ?? serverKey('DISCORD_CLIENT_ID') ?? saved.clientId;
        const otherApp = typed.clientId !== undefined && typed.clientId !== saved.clientId;
        const clientSecret = typed.clientSecret ?? serverKey('DISCORD_CLIENT_SECRET') ?? (otherApp ? null : saved.clientSecret);
        if (!clientId || !clientSecret) throw refused('Enter the client ID and the client secret of the same Discord app together.', 'discord');
        const answer = await discordTakes(clientId, clientSecret);
        if (answer === 'no') throw refused('Discord does not accept this client ID with this secret. Nothing was saved.', 'discord');
        if (answer === 'silent') throw refused(DISCORD_SILENT, 'discord');
    }
    if (typed.botToken !== undefined) {
        const bot = await readBotApplication(typed.botToken);
        if (!bot.ok) throw refused(bot.status === 401 ? 'Discord does not accept this bot token. Nothing was saved.' : DISCORD_SILENT, 'discord');
    }
    await updateDiscordSettings(typed, THE_ORG_ID, { allowCredentials: true });
}

/** An address the guard turned away, in the page's words. */
function addressOr(check: () => string, words: string): string {
    try { return check(); } catch { throw new BadRequest(words); }
}
async function saveLiveKit(typed: Record<string, string>, saved: Record<string, string | null>): Promise<void> {
    if (typed.url !== undefined) {
        typed.url = addressOr(() => assertPublicLiveKitUrl(typed.url), 'The address must start with wss:// or https:// and be a public one, not a number.');
        // The saved key would be sent to whoever answers at the new address.
        if (typed.url !== saved.url && (['apiKey', 'apiSecret'] as const).some((n) => typed[n] === undefined && Object.hasOwn(saved, n))) throw refused('Enter the key and the secret again with a new address.', 'livekit');
    }
    await updateRadioConfig(typed, THE_ORG_ID, { allowCredentials: true });
    await pagesMayReachIt();
}
/** The next page that is loaded may reach the voice server in force now, and no other. */
async function pagesMayReachIt(): Promise<void> {
    if (!(await readSavedLiveKit().catch(() => false))) rememberSavedLiveKit();
}
async function saveStarComms(typed: Record<string, string>): Promise<void> {
    if (typed.baseUrl === undefined || typed.apiKey === undefined) throw refused('Enter the address and the key together.', 'starcomms');
    typed.baseUrl = addressOr(() => assertPublicShardUrl(typed.baseUrl), 'The address must start with https:// and be a public one, not a number.');
    await updateStarCommsConfig(typed, THE_ORG_ID);
}
async function saveUex(typed: Record<string, string>): Promise<void> {
    const { error } = await supabase.from('settings').upsert({ organization_id: THE_ORG_ID, key: UEX_KEY_SETTING, value: encryptSecret(typed.apiKey) }, { onConflict: 'organization_id,key' });
    if (error) throw Object.assign(new Error('the key could not be saved'), { code: error.code });
}

export type ConnectionSaved = { keys: ConnectionKeysRead; test: ConnectionTest };

export async function saveConnectionKeys(userId: number, service: unknown, values: unknown): Promise<ConnectionSaved> {
    await mustBeAdmin(userId, 'connection_keys.denied');
    const id = connectionOf(service);
    const typed = typedValues(id, values);
    const names = Object.keys(typed);
    const saved = (await savedValues())[id];
    if (id === 'discord') await saveDiscord(typed, saved);
    else if (id === 'livekit') await saveLiveKit(typed, saved);
    else if (id === 'starcomms') await saveStarComms(typed);
    else if (id === 'gemini') await updateAIConfig(typed, THE_ORG_ID, { allowCredentials: true });
    else await saveUex(typed);
    securityAudit({ event: 'connection_keys.saved', outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:save_connection_keys', service: id, fields: names });
    return { keys: await connectionKeys(userId), test: await testOf(id) };
}

/** The Gemini key of an older install, beside the assistant's other settings: it would answer again once the newer one is gone. */
async function dropOldGeminiKey(): Promise<void> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', 'aiConfig').maybeSingle();
    const value: unknown = data?.value;
    if (error || (value !== null && typeof value === 'object' && !Array.isArray(value) && 'apiKey' in value)) {
        const { apiKey: _gone, ...rest } = (value ?? {}) as Record<string, unknown>;
        const wrote = error ? { error } : await supabase.from('settings').update({ value: rest as never }).eq('organization_id', THE_ORG_ID).eq('key', 'aiConfig');
        if (wrote.error) throw Object.assign(new Error('the key could not be removed'), { code: wrote.error.code });
    }
}
async function dropSetting(key: string): Promise<void> {
    const { error } = await supabase.from('settings').delete().eq('organization_id', THE_ORG_ID).eq('key', key);
    if (error) throw Object.assign(new Error('the key could not be removed'), { code: error.code });
}

/** Takes the saved keys of one service out of the database. Discord's sign-in keys stay: without them nobody could come back to put new ones in. */
export async function clearConnectionKeys(userId: number, service: unknown): Promise<ConnectionKeysRead> {
    await mustBeAdmin(userId, 'connection_keys.denied');
    const id = connectionOf(service);
    if (id === 'discord') {
        if (await isDiscordBotOn(THE_ORG_ID)) throw refused('Turn the bot off first, then remove it.', id);
        await updateDiscordSettings({ botToken: '', guildId: '' }, THE_ORG_ID, { allowCredentials: true });
    } else if (id === 'livekit') {
        await updateRadioConfig({ url: '', apiKey: '', apiSecret: '' }, THE_ORG_ID, { allowCredentials: true });
        await pagesMayReachIt();
    } else if (id === 'starcomms') await updateStarCommsConfig({ baseUrl: '', apiKey: '' }, THE_ORG_ID);
    else {
        if (id === 'gemini') await dropOldGeminiKey();
        await dropSetting(SPEC[id].row);
    }
    securityAudit({ event: 'connection_keys.removed', outcome: 'allowed', organizationId: THE_ORG_ID, actorUserId: userId, action: 'admin:clear_connection_keys', service: id });
    return connectionKeys(userId);
}

const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';
const none = (name: string): ConnectionTest => ({ ok: false, off: true, words: `${name} is not set up.` });

/** Asks the service with the keys in force. The answer is ours: nothing another service said is passed on. */
export async function testOf(id: ConnectionId): Promise<ConnectionTest> {
    if (id === 'discord') {
        if (!(await getOrgSecret(THE_ORG_ID, 'DISCORD_BOT_TOKEN'))) return none('The bot');
        const seen = await listGuildChannels(THE_ORG_ID, { forceRefresh: true });
        return seen.error === null ? { ok: true, words: seen.guildName ? `The bot is in ${seen.guildName}.` : 'The bot is in your server.' } : { ok: false, words: seen.error };
    }
    if (id === 'livekit') {
        const read = await readLiveKitRooms(THE_ORG_ID);
        if (!read.configured) return none('LiveKit');
        return read.source === 'unavailable' ? { ok: false, words: unavailableSentence('livekit', read.reason) } : { ok: true, words: 'LiveKit is answering.' };
    }
    if (id === 'starcomms') {
        const read = await getStarCommsStatus(THE_ORG_ID);
        if (!read.configured) return none('Star Comms');
        return read.source === 'unavailable' ? { ok: false, words: unavailableSentence('starcomms', read.reason) } : { ok: true, words: `Star Comms is answering, with ${read.nets.length} ${read.nets.length === 1 ? 'net' : 'nets'}.` };
    }
    if (id === 'gemini') {
        const key = await getOrgSecret(THE_ORG_ID, 'GEMINI_API_KEY');
        if (!key) return none('Gemini');
        try {
            const res = await fetch(GEMINI_MODELS_URL, { headers: { 'x-goog-api-key': key }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
            await res.body?.cancel().catch(() => undefined);
            if (res.ok) return { ok: true, words: 'Gemini accepts the key.' };
            return { ok: false, words: [400, 401, 403].includes(res.status) ? 'Gemini does not accept the key.' : 'Gemini could not answer just now. Try again in a minute.' };
        } catch {
            return { ok: false, words: 'Gemini did not answer. Try again in a minute.' };
        }
    }
    if (!(await uexKey())) return none('UEX');
    try {
        await fetchUexCategories(true);
        return { ok: true, words: 'UEX accepts the key.' };
    } catch (e) {
        return { ok: false, words: /\breturned 40[13]\b/.test(e instanceof Error ? e.message : '') ? 'UEX does not accept the key.' : 'UEX did not answer. Try again in a minute.' };
    }
}

export async function testConnection(userId: number, service: unknown): Promise<ConnectionTest> {
    await mustBeAdmin(userId, 'connection_keys.denied');
    return testOf(connectionOf(service));
}
