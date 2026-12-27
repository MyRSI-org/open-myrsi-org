
import { supabase } from './db/common.js';
import { decryptConfigSecrets, decryptSecret } from './crypto.js';
import { log as baseLog } from './log.js';
import { noteDiscordCredential } from './discordRestGuard.js';
import { serverKey } from './installation.js';

const log = baseLog.child({ module: 'lib.secrets' });

/** Each tenant secret's settings blob and field (lib/crypto.ts SENSITIVE_FIELDS decides which are encrypted at rest). */
const TENANT_SECRET_FIELDS: Readonly<Record<string, readonly [string, string]>> = Object.freeze({
    DISCORD_CLIENT_ID: ['discordConfig', 'clientId'],
    DISCORD_CLIENT_SECRET: ['discordConfig', 'clientSecret'],
    DISCORD_BOT_TOKEN: ['discordConfig', 'botToken'],
    DISCORD_GUILD_ID: ['discordConfig', 'guildId'],
    LIVEKIT_API_KEY: ['radioConfig', 'apiKey'],
    LIVEKIT_API_SECRET: ['radioConfig', 'apiSecret'],
    LIVEKIT_URL: ['radioConfig', 'url'],
    STARCOMMS_API_KEY: ['starCommsConfig', 'apiKey'],
    STARCOMMS_BASE_URL: ['starCommsConfig', 'baseUrl'],
});

/** One stored value decrypted alone: unreadable is null, logged with where it lives and never the value. */
function readSecretValue(organizationId: string, key: string, where: string, raw: unknown, decrypt: (v: string) => unknown = decryptSecret): string | null {
    if (typeof raw !== 'string' || raw === '') return null;
    try {
        const out = decrypt(raw);
        return typeof out === 'string' && out !== '' ? out : null;
    } catch (err) {
        log.warn('a tenant secret could not be read; that field is unread, every other resolves', { organizationId, key, where, err: (err as Error)?.message });
        return null;
    }
}

/**
 * A tenant's bot token, told to the Discord REST guard as that org's on every resolve: every call made with it, whichever path
 * makes it, then counts toward the org, so a token rotated per call is still held as the org. Only a hash is kept there.
 */
function tellGuardBotToken(organizationId: string, botToken: string | null): string | null {
    if (botToken) noteDiscordCredential(`Bot ${botToken}`, { organizationId });
    return botToken;
}

/** One stored field, decrypted only when SENSITIVE_FIELDS names it for its blob (decryptConfigSecrets' own rule). */
function readConfigField(organizationId: string, key: string, configKey: string, raw: unknown, field: string): string | null {
    return readSecretValue(organizationId, key, `${configKey}.${field}`, raw, (v) => decryptConfigSecrets(configKey, { [field]: v })[field]);
}

/**
 * The select that reads the named fields of a config blob and nothing else: each by its JSON path with `->`, so a field keeps its
 * JSON type (a number stored by hand is still no string, as when the whole blob was read) and is answered under its own name. A
 * path over a value that is no object answers null, as the field of a blob that is no object read before. The names come from
 * TENANT_SECRET_FIELDS, never from a caller.
 */
const fieldsSelect = (fields: readonly string[]): string => fields.map((f) => `${f}:value->${f}`).join(', ');

/** The org's row of one config blob as its named fields (the last row, as the read of every blob had it), or null for none or a failed read. */
async function readConfigFields(organizationId: string, configKey: string, fields: readonly string[]): Promise<Record<string, unknown> | null> {
    const { data } = await supabase.from('settings').select(fieldsSelect(fields)).eq('organization_id', organizationId).in('key', [configKey]);
    const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    return rows.length > 0 ? rows[rows.length - 1] : null;
}

/**
 * The bot's token and guild id in one read, for what has to tell "no bot" from "could not read" (the bot panel, Turn on). getOrgSecret answers null for a read that failed, and its many
 * callers lean on that; this one throws. A value that cannot be decrypted is still that field unread: null, logged, as getOrgSecret has it, because that is the org's real state. It reads
 * the two fields alone, never the rest of discordConfig (the client secret among it).
 */
export async function readBotSecrets(organizationId: string): Promise<{ botToken: string | null; guildId: string | null }> {
    if (!organizationId) throw new Error('readBotSecrets: organizationId is required');
    const ownToken = serverKey('DISCORD_BOT_TOKEN');
    const ownGuild = serverKey('DISCORD_GUILD_ID');
    if (ownToken && ownGuild) return { botToken: tellGuardBotToken(organizationId, ownToken), guildId: ownGuild };
    const { data, error } = await supabase.from('settings').select(fieldsSelect(['botToken', 'guildId'])).eq('organization_id', organizationId).in('key', ['discordConfig']);
    if (error) throw new Error(`readBotSecrets: ${error.code ?? 'read failed'}`);
    const rows = (data ?? []) as unknown as Array<{ botToken?: unknown; guildId?: unknown }>;
    const row = rows.length > 0 ? rows[0] : null;
    return {
        botToken: tellGuardBotToken(organizationId, ownToken ?? readConfigField(organizationId, 'DISCORD_BOT_TOKEN', 'discordConfig', row?.botToken, 'botToken')),
        guildId: ownGuild ?? readConfigField(organizationId, 'DISCORD_GUILD_ID', 'discordConfig', row?.guildId, 'guildId'),
    };
}

/**
 * The Gemini key: the dedicated geminiKey first (a raw string, maybe encrypted, or an object), then aiConfig.apiKey. Both rows are
 * small (geminiKey is the key alone; aiConfig its switch, model and an older stored key), so they are read whole, in one statement.
 */
async function readGeminiKey(organizationId: string): Promise<string | null> {
    const key = 'GEMINI_API_KEY';
    const { data } = await supabase.from('settings').select('key, value').eq('organization_id', organizationId).in('key', ['geminiKey', 'aiConfig']);
    const configs: Record<string, unknown> = {};
    for (const row of (data ?? []) as Array<{ key: string; value: unknown }>) configs[row.key] = row.value;
    const blobField = (configKey: string, blob: unknown, field: string): string | null =>
        blob && typeof blob === 'object' ? readConfigField(organizationId, key, configKey, (blob as Record<string, unknown>)[field], field) : null;
    const rawKey = configs['geminiKey'];
    const dedicated = typeof rawKey === 'string'
        ? readSecretValue(organizationId, key, 'geminiKey', rawKey)
        : blobField('geminiKey', rawKey, 'apiKey') || blobField('geminiKey', rawKey, 'key');
    return dedicated || blobField('aiConfig', configs['aiConfig'], 'apiKey');
}

/** What a tenant key answers once its stored value is read: the value, or the fallback rule for that key (never a platform key for a tenant's). */
function tenantAnswer(organizationId: string, key: string, secretValue: string | null): string | null {
    // 3. Return Tenant Secret if found
    if (secretValue) return key === 'DISCORD_BOT_TOKEN' ? tellGuardBotToken(organizationId, secretValue) : secretValue;

    // 4. Fallback behavior checks
    // For Client ID/Secret, we DO NOT want to fallback to Platform keys if we are in an Org context,
    // because that causes the mismatch error (Frontend uses Org ID, Backend uses Platform Secret).
    if (key === 'DISCORD_CLIENT_ID' || key === 'DISCORD_CLIENT_SECRET' || key === 'DISCORD_BOT_TOKEN' || key === 'DISCORD_GUILD_ID') {
        return null;
    }

    // Strict tenant isolation: never fall back to platform env for tenant-scoped keys.
    // STARCOMMS_* is always per-org (there is no platform shard) — a fallthrough to
    // process.env would let one org borrow another's / a platform key (cross-tenant).
    if (key.startsWith('LIVEKIT_') || key.startsWith('GEMINI_') || key.startsWith('STARCOMMS_')) {
        return null;
    }

    return process.env[key] || null;
}

/**
 * Several of one org's secrets, each answered exactly as getOrgSecret answers it alone, with one read per config blob they live in
 * (a LiveKit mint's key, secret and address: one statement, where three reads each took the whole of five blobs). Only the fields
 * asked for are read, and each is decrypted on its own: a corrupt value is that field unread (null, logged without its value),
 * never a throw that takes another secret down with it. A read that fails answers null for each of its keys, as it did.
 */
export async function getOrgSecrets<K extends string>(organizationId: string | undefined, keys: readonly K[]): Promise<Record<K, string | null>> {
    const out = {} as Record<K, string | null>;
    // 1. If no Org ID provided, use Platform Keys (Env)
    if (!organizationId) {
        for (const key of keys) out[key] = process.env[key] || null;
        return out;
    }
    // The server's own settings win over the saved keys, one by one; only the rest is read.
    const wanted: K[] = [];
    for (const key of keys) {
        const own = serverKey(key);
        if (own === undefined) wanted.push(key);
        else out[key] = key === 'DISCORD_BOT_TOKEN' ? tellGuardBotToken(organizationId, own) : own;
    }
    const byBlob = new Map<string, K[]>();
    for (const key of wanted) {
        const field = TENANT_SECRET_FIELDS[key];
        if (field) byBlob.set(field[0], [...(byBlob.get(field[0]) ?? []), key]);
    }
    const reads: Array<Promise<void>> = [...byBlob].map(async ([configKey, blobKeys]) => {
        const names = [...new Set(blobKeys.map((key) => TENANT_SECRET_FIELDS[key][1]))];
        let row: Record<string, unknown> | null = null;
        let failed: { err: unknown } | null = null;
        try {
            // 2. The one config blob, its asked fields alone.
            row = await readConfigFields(organizationId, configKey, names);
        } catch (e) {
            failed = { err: e };
        }
        for (const key of blobKeys) {
            try {
                if (failed !== null) throw failed.err;
                const name = TENANT_SECRET_FIELDS[key][1];
                out[key] = tenantAnswer(organizationId, key, readConfigField(organizationId, key, configKey, row?.[name], name));
            } catch (e) {
                log.error('secret fetch failed', { key, organizationId, err: e });
                out[key] = null;
            }
        }
    });
    for (const key of wanted) {
        if (TENANT_SECRET_FIELDS[key]) continue;
        reads.push((async () => {
            try {
                out[key] = tenantAnswer(organizationId, key, key === 'GEMINI_API_KEY' ? await readGeminiKey(organizationId) : null);
            } catch (e) {
                log.error('secret fetch failed', { key, organizationId, err: e });
                out[key] = null;
            }
        })());
    }
    await Promise.all(reads);
    return out;
}

/** One of the org's secrets (getOrgSecrets of one key): its config blob's one field, read and decrypted alone. */
export async function getOrgSecret(organizationId: string | undefined, key: string): Promise<string | null> {
    return (await getOrgSecrets(organizationId, [key]))[key];
}
