// This server runs ONE organisation, set up by its own settings (environment variables). Everything that differs from the
// hosted service for that reason is answered here, so the rest of the code can stay the hosted code.
//
// Server only: the browser never imports this file.
import { resolveAppUrl, type ResolvedAppUrl } from './appUrl.js';

/** The organisation every row belongs to: the same id in every install, written by schema.sql and by the upgrade file. */
export const THE_ORG_ID = '00000000-0000-4000-8000-000000000001';

/** What a page may send as the organisation's short name. The server never looks an organisation up by it. */
export const THE_ORG_LABEL = 'org';

const setting = (name: string): string | null => {
    const v = process.env[name]?.trim();
    return v ? v : null;
};

// ── The address ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** APP_URL first, then the address saved in the settings; the caller decides what to do with the localhost fallback. */
export function resolvedAddress(stored?: unknown): ResolvedAppUrl {
    return resolveAppUrl(process.env.APP_URL, stored);
}

/** This server's public address with no trailing slash, or null when neither APP_URL nor the settings give a usable one. */
export function publicAddress(stored?: unknown): string | null {
    const r = resolvedAddress(stored);
    return r.source === 'fallback' ? null : r.url;
}

/**
 * Whether the browser gets its cookies marked Secure: SESSION_COOKIE_SECURE when it says so, else whether APP_URL is https.
 * A Secure cookie sent over plain http is dropped without a word and nobody can sign in, so this never assumes https.
 */
export function cookiesAreSecure(): boolean {
    const own = process.env.SESSION_COOKIE_SECURE;
    if (own === '1' || own === 'true') return true;
    if (own === '0' || own === 'false') return false;
    return (process.env.APP_URL ?? '').trim().toLowerCase().startsWith('https://');
}

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|.+\.localhost)$/;
/** Production cookies without the Secure mark, on an address others use: anybody on the way can read them. */
export function cookiesGoUnprotected(): boolean {
    if (process.env.NODE_ENV !== 'production' || cookiesAreSecure()) return false;
    const own = publicAddress();
    return own === null || !LOCAL_HOST.test(new URL(own).hostname);
}

/** How many reverse proxies stand in front (Express `trust proxy`). None unless the owner says so: a forwarded address is a client's own claim. */
export function trustProxyHops(): number {
    const n = Number(process.env.TRUST_PROXY_HOPS ?? '0');
    return Number.isInteger(n) && n >= 0 ? n : 0;
}

// ── The keys ───────────────────────────────────────────────────────────────────────────────────────────────────────────
// A key in the server's own settings wins over the one saved in the database, one by one, as in 15.x. Star Comms is the
// exception, also as in 15.x: its address and key belong together, so either one set here leaves both saved ones unread.

const DISCORD = { clientId: 'DISCORD_CLIENT_ID', clientSecret: 'DISCORD_CLIENT_SECRET', botToken: 'DISCORD_BOT_TOKEN', guildId: 'DISCORD_GUILD_ID' } as const;
const LIVEKIT = { url: 'LIVEKIT_URL', apiKey: 'LIVEKIT_API_KEY', apiSecret: 'LIVEKIT_API_SECRET' } as const;
const STARCOMMS = { baseUrl: 'STARCOMMS_BASE_URL', apiKey: 'STARCOMMS_API_KEY' } as const;
const BY_BLOB = { discordConfig: DISCORD, radioConfig: LIVEKIT, starCommsConfig: STARCOMMS } as const;
type Blob = keyof typeof BY_BLOB;

/** The example file's own LiveKit address, left in by many: it is nobody's server. */
const EXAMPLE_LIVEKIT = 'wss://your-livekit-host';
const keySetting = (name: string): string | null => {
    const v = setting(name);
    return name === LIVEKIT.url && v?.replace(/\/+$/, '') === EXAMPLE_LIVEKIT ? null : v;
};
const starCommsIsHere = (): boolean => keySetting(STARCOMMS.baseUrl) !== null || keySetting(STARCOMMS.apiKey) !== null;

/** One key from the server's settings. `undefined`: not set here, read the saved one. `null`: the saved one must not be read either. */
export function serverKey(name: string): string | null | undefined {
    const v = keySetting(name);
    if (v !== null) return v;
    return name.startsWith('STARCOMMS_') && starCommsIsHere() ? null : undefined;
}

/** The fields of one settings blob that the server's own settings give; empty for a blob they say nothing about. */
function serverFields(key: string): Record<string, string> {
    if (!Object.hasOwn(BY_BLOB, key)) return {};
    const out: Record<string, string> = {};
    for (const [field, name] of Object.entries(BY_BLOB[key as Blob])) {
        const v = keySetting(name);
        if (v !== null) out[field] = v;
    }
    return out;
}

/** Fields whose value may be shown to an admin; any other is said to be set, never shown. */
const SHOWABLE = new Set(['clientId', 'guildId', 'url', 'baseUrl']);
/** What stands in for a secret on a read that only asks whether one is there. */
export const SET_ON_SERVER = 'set-on-the-server';

/** A saved settings blob as the app should see it: the server's own keys over the saved ones. `reveal` gives the secrets themselves. */
export function withServerKeys<T extends object>(key: string, saved: T, reveal: boolean): T {
    const own = serverFields(key);
    if (Object.keys(own).length === 0) return saved;
    const base: Record<string, unknown> = { ...(saved as Record<string, unknown>) };
    if (key === 'starCommsConfig') { delete base.baseUrl; delete base.apiKey; }
    for (const [field, value] of Object.entries(own)) base[field] = reveal || SHOWABLE.has(field) ? value : SET_ON_SERVER;
    return base as T;
}

/** A voice service's settings row with the server's own keys over it; the row as it was when the server sets none. */
export function carrierRow(key: 'radioConfig' | 'starCommsConfig', row: unknown): unknown {
    if (Object.keys(serverFields(key)).length === 0) return row;
    const r = row !== null && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : {};
    const value = r.value !== null && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {};
    return { ...r, value: withServerKeys(key, value, true) };
}

/** Whether the server's settings alone are enough to reach this voice service: then the database need not answer. */
export const carrierIsHere = (key: 'radioConfig' | 'starCommsConfig'): boolean =>
    Object.keys(serverFields(key)).length === Object.keys(BY_BLOB[key]).length;

/** Whether the server's settings hold a bot token (no saved one is needed). */
export const botTokenIsHere = (): boolean => serverKey('DISCORD_BOT_TOKEN') !== undefined;

// ── Uploads ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** 15.x kept its pictures under `media/`, with no organisation in the key. They are this organisation's. */
const MEDIA_BEFORE_V16 = 'media/';

/** Whether a stored picture key is one of the two shapes this server writes or wrote (never a web address). */
export const isStoredMediaKey = (key: string): boolean => key.startsWith('org/') || key.startsWith(MEDIA_BEFORE_V16);

/** Whether a stored picture belongs to this organisation: its own folder, or the 15.x folder for the one organisation here. */
export function ownsMediaKey(organizationId: string, key: string): boolean {
    if (!organizationId || key.includes('..')) return false;
    return key.startsWith(`org/${organizationId}/`) || (organizationId === THE_ORG_ID && key.startsWith(MEDIA_BEFORE_V16));
}
